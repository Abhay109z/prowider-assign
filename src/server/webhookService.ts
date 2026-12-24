import crypto from 'node:crypto';
import { z } from 'zod';
import {
  commitFirestoreWrites,
  docPath,
  getFirestoreDoc,
  getIntField,
  getStringField,
  type CommitWrite,
} from './firestoreRest.ts';

// Keep secret strictly in server process memory; configure WEBHOOK_SECRET in environment secrets for production.
const RUNTIME_WEBHOOK_SECRET =
  process.env.WEBHOOK_SECRET && process.env.WEBHOOK_SECRET.trim().length > 0
    ? process.env.WEBHOOK_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

export const webhookPayloadSchema = z.object({
  eventId: z.string().regex(/^[a-zA-Z0-9_-]{4,128}$/),
  paymentId: z.string().regex(/^[a-zA-Z0-9_-]{4,128}$/),
  providerId: z.string().regex(/^provider-[1-8]$/),
  eventType: z.enum(['payment.succeeded', 'payment.failed']),
  amount: z.number().int().min(100).max(10000000).optional(),
  currency: z.string().min(3).max(8).optional(),
  failureReason: z.string().max(300).optional(),
});

export type WebhookPayload = z.infer<typeof webhookPayloadSchema>;

export function isEnvWebhookSecretConfigured(): boolean {
  return Boolean(process.env.WEBHOOK_SECRET && process.env.WEBHOOK_SECRET.trim().length > 0);
}

export function computeWebhookSignature(timestamp: string, rawBody: string): string {
  const hmac = crypto
    .createHmac('sha256', RUNTIME_WEBHOOK_SECRET)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  return `sha256=${hmac}`;
}

export function hashPayload(rawBody: string): string {
  return crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex').slice(0, 64);
}

export function verifyWebhookSignature(
  timestamp: string | undefined,
  signatureHeader: string | undefined,
  rawBody: string
): { valid: boolean; reason: string } {
  if (!timestamp || !signatureHeader) {
    return { valid: false, reason: 'Missing X-Webhook-Timestamp or X-Webhook-Signature header.' };
  }

  const tsNum = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(tsNum)) {
    return { valid: false, reason: 'Invalid X-Webhook-Timestamp header format.' };
  }

  // Reject stale webhook timestamps older than 5 minutes (replay protection).
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - tsNum) > 300) {
    return { valid: false, reason: 'Webhook timestamp outside 5-minute tolerance window.' };
  }

  const expected = computeWebhookSignature(timestamp, rawBody);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signatureHeader.trim(), 'utf8');

  if (expectedBuf.length !== providedBuf.length) {
    return { valid: false, reason: 'Signature digest length mismatch.' };
  }

  const match = crypto.timingSafeEqual(expectedBuf, providedBuf);
  if (!match) {
    return { valid: false, reason: 'HMAC-SHA256 signature verification failed.' };
  }

  return { valid: true, reason: 'HMAC-SHA256 signature verified.' };
}

export interface WebhookProcessResult {
  httpStatus: number;
  body: {
    ok: boolean;
    code:
      | 'PROCESSED'
      | 'FAILED_PAYMENT_RECORDED'
      | 'DUPLICATE_IGNORED'
      | 'INVALID_SIGNATURE'
      | 'INVALID_PAYLOAD'
      | 'PAYMENT_NOT_FOUND'
      | 'PAYMENT_ALREADY_SETTLED'
      | 'PROVIDER_NOT_FOUND'
      | 'AUTH_REQUIRED'
      | 'DATABASE_ERROR';
    message: string;
    eventId?: string;
    paymentId?: string;
    providerId?: string;
    quotaResetTo?: number;
    duplicate?: boolean;
    signaturePrefix?: string;
  };
}

export async function processPaymentWebhook(params: {
  rawBody: string;
  timestamp: string | undefined;
  signatureHeader: string | undefined;
  idToken: string | undefined;
  isAdminCaller: boolean;
}): Promise<WebhookProcessResult> {
  const { rawBody, timestamp, signatureHeader, idToken, isAdminCaller } = params;
  const sigPrefix = signatureHeader ? `${signatureHeader.slice(0, 18)}...` : 'none';

  // 1. Validate HMAC-SHA256 signature strictly before parsing mutations.
  const sigCheck = verifyWebhookSignature(timestamp, signatureHeader, rawBody);
  if (!sigCheck.valid) {
    return {
      httpStatus: 401,
      body: {
        ok: false,
        code: 'INVALID_SIGNATURE',
        message: sigCheck.reason,
        signaturePrefix: sigPrefix,
      },
    };
  }

  // 2. Parse & validate payload shape.
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return {
      httpStatus: 400,
      body: {
        ok: false,
        code: 'INVALID_PAYLOAD',
        message: 'Webhook body must be valid JSON.',
        signaturePrefix: sigPrefix,
      },
    };
  }

  const validated = webhookPayloadSchema.safeParse(parsedJson);
  if (!validated.success) {
    return {
      httpStatus: 400,
      body: {
        ok: false,
        code: 'INVALID_PAYLOAD',
        message: 'Webhook payload failed validation checks.',
        signaturePrefix: sigPrefix,
      },
    };
  }

  const payload = validated.data;

  // 3. Require verified admin token to write privileged subscription/quota updates to Firestore.
  if (!idToken || !isAdminCaller) {
    return {
      httpStatus: 403,
      body: {
        ok: false,
        code: 'AUTH_REQUIRED',
        message: 'Verified admin Authorization token is required to persist webhook updates.',
        eventId: payload.eventId,
        paymentId: payload.paymentId,
        signaturePrefix: sigPrefix,
      },
    };
  }

  const payloadHash = hashPayload(rawBody);

  try {
    // 4. Idempotency check: reject immediately if webhookEvents/{eventId} already exists.
    const existingEvent = await getFirestoreDoc('webhookEvents', payload.eventId, idToken);
    if (existingEvent) {
      return {
        httpStatus: 200,
        body: {
          ok: true,
          duplicate: true,
          code: 'DUPLICATE_IGNORED',
          eventId: payload.eventId,
          paymentId: payload.paymentId,
          providerId: payload.providerId,
          message: `Duplicate webhook event ${payload.eventId} ignored. Quota was not reset again.`,
          signaturePrefix: sigPrefix,
        },
      };
    }

    // 5. Fetch payment & provider records.
    const [paymentDoc, providerDoc] = await Promise.all([
      getFirestoreDoc('payments', payload.paymentId, idToken),
      getFirestoreDoc('providers', payload.providerId, idToken),
    ]);

    if (!paymentDoc) {
      return {
        httpStatus: 404,
        body: {
          ok: false,
          code: 'PAYMENT_NOT_FOUND',
          eventId: payload.eventId,
          paymentId: payload.paymentId,
          message: `Pending payment ${payload.paymentId} not found.`,
          signaturePrefix: sigPrefix,
        },
      };
    }

    if (!providerDoc) {
      return {
        httpStatus: 404,
        body: {
          ok: false,
          code: 'PROVIDER_NOT_FOUND',
          eventId: payload.eventId,
          paymentId: payload.paymentId,
          providerId: payload.providerId,
          message: `Provider ${payload.providerId} not found.`,
          signaturePrefix: sigPrefix,
        },
      };
    }

    const currentPaymentStatus = getStringField(paymentDoc, 'status');
    const paymentProviderId = getStringField(paymentDoc, 'providerId');

    if (paymentProviderId !== payload.providerId) {
      return {
        httpStatus: 400,
        body: {
          ok: false,
          code: 'INVALID_PAYLOAD',
          eventId: payload.eventId,
          paymentId: payload.paymentId,
          message: 'Webhook providerId does not match the payment record.',
          signaturePrefix: sigPrefix,
        },
      };
    }

    if (currentPaymentStatus !== 'pending') {
      return {
        httpStatus: 409,
        body: {
          ok: false,
          duplicate: true,
          code: 'PAYMENT_ALREADY_SETTLED',
          eventId: payload.eventId,
          paymentId: payload.paymentId,
          providerId: payload.providerId,
          message: `Payment ${payload.paymentId} is already settled as "${currentPaymentStatus}". Quota unchanged.`,
          signaturePrefix: sigPrefix,
        },
      };
    }

    const monthlyQuota = getIntField(providerDoc, 'monthlyQuota') || 10;

    // 6. Atomic commit:
    //    - Create webhookEvents/{eventId} with currentDocument: { exists: false }
    //    - Update payments/{paymentId} with optimistic updateTime precondition
    //    - Update providers/{providerId} (reset quota to 10 ONLY on payment.succeeded)
    const writes: CommitWrite[] = [
      {
        update: {
          name: docPath('webhookEvents', payload.eventId),
          fields: {
            eventId: { stringValue: payload.eventId },
            paymentId: { stringValue: payload.paymentId },
            providerId: { stringValue: payload.providerId },
            eventType: { stringValue: payload.eventType },
            signatureValid: { booleanValue: true },
            processingStatus: {
              stringValue:
                payload.eventType === 'payment.succeeded' ? 'processed' : 'failed_payment',
            },
            payloadHash: { stringValue: payloadHash },
            note: {
              stringValue:
                payload.eventType === 'payment.succeeded'
                  ? `Subscription activated and monthly quota reset to ${monthlyQuota}.`
                  : `Payment failed: ${payload.failureReason || 'Card declined by issuer'}. Quota unchanged.`,
            },
          },
        },
        currentDocument: { exists: false },
        updateTransforms: [
          { fieldPath: 'processedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      },
      {
        update: {
          name: docPath('payments', payload.paymentId),
          fields: {
            status: {
              stringValue:
                payload.eventType === 'payment.succeeded' ? 'succeeded' : 'failed',
            },
            webhookEventId: { stringValue: payload.eventId },
            failureReason: {
              stringValue:
                payload.eventType === 'payment.failed'
                  ? (payload.failureReason || 'Card declined by issuer').slice(0, 300)
                  : '',
            },
          },
        },
        updateMask: {
          fieldPaths: ['status', 'webhookEventId', 'failureReason'],
        },
        currentDocument: paymentDoc.updateTime ? { updateTime: paymentDoc.updateTime } : { exists: true },
        updateTransforms: [
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      },
    ];

    if (payload.eventType === 'payment.succeeded') {
      writes.push({
        update: {
          name: docPath('providers', payload.providerId),
          fields: {
            subscriptionStatus: { stringValue: 'active' },
            leadsReceived: { integerValue: '0' },
            remainingQuota: { integerValue: String(monthlyQuota) },
            monthlyQuota: { integerValue: String(monthlyQuota) },
          },
        },
        updateMask: {
          fieldPaths: [
            'subscriptionStatus',
            'leadsReceived',
            'remainingQuota',
            'monthlyQuota',
          ],
        },
        currentDocument: providerDoc.updateTime ? { updateTime: providerDoc.updateTime } : { exists: true },
        updateTransforms: [
          { fieldPath: 'lastSubscriptionAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      });
    } else {
      writes.push({
        update: {
          name: docPath('providers', payload.providerId),
          fields: {
            subscriptionStatus: { stringValue: 'past_due' },
          },
        },
        updateMask: {
          fieldPaths: ['subscriptionStatus'],
        },
        currentDocument: providerDoc.updateTime ? { updateTime: providerDoc.updateTime } : { exists: true },
        updateTransforms: [
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      });
    }

    const commitRes = await commitFirestoreWrites(writes, idToken);

    if (!commitRes.ok) {
      if (commitRes.alreadyExists || commitRes.failedPrecondition) {
        return {
          httpStatus: 200,
          body: {
            ok: true,
            duplicate: true,
            code: 'DUPLICATE_IGNORED',
            eventId: payload.eventId,
            paymentId: payload.paymentId,
            providerId: payload.providerId,
            message: `Concurrent duplicate webhook ${payload.eventId} prevented atomically.`,
            signaturePrefix: sigPrefix,
          },
        };
      }
      console.error('Webhook Firestore commit failed:', commitRes.status, commitRes.errorText);
      return {
        httpStatus: 500,
        body: {
          ok: false,
          code: 'DATABASE_ERROR',
          eventId: payload.eventId,
          paymentId: payload.paymentId,
          message: 'Failed to persist verified webhook update.',
          signaturePrefix: sigPrefix,
        },
      };
    }

    if (payload.eventType === 'payment.succeeded') {
      return {
        httpStatus: 200,
        body: {
          ok: true,
          code: 'PROCESSED',
          eventId: payload.eventId,
          paymentId: payload.paymentId,
          providerId: payload.providerId,
          quotaResetTo: monthlyQuota,
          message: `Payment verified. ${getStringField(providerDoc, 'name')} subscription activated and monthly quota reset to ${monthlyQuota}.`,
          signaturePrefix: sigPrefix,
        },
      };
    }

    return {
      httpStatus: 200,
      body: {
        ok: true,
        code: 'FAILED_PAYMENT_RECORDED',
        eventId: payload.eventId,
        paymentId: payload.paymentId,
        providerId: payload.providerId,
        message: `Failed payment event recorded for ${getStringField(providerDoc, 'name')}. Monthly quota was NOT reset.`,
        signaturePrefix: sigPrefix,
      },
    };
  } catch (err) {
    console.error('Webhook processing error:', err);
    return {
      httpStatus: 500,
      body: {
        ok: false,
        code: 'DATABASE_ERROR',
        message: 'Unexpected database error while processing webhook.',
        signaturePrefix: sigPrefix,
      },
    };
  }
}
