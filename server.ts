import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { z } from 'zod';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import {
  commitFirestoreWrites,
  docPath,
  getFirestoreDoc,
  getStringField,
} from './src/server/firestoreRest.ts';
import {
  computeWebhookSignature,
  isEnvWebhookSecretConfigured,
  processPaymentWebhook,
  type WebhookPayload,
} from './src/server/webhookService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ADMIN_EMAIL = 'abhayk78554@gmail.com';
const PORT = Number(process.env.PORT || 3000);

// Initialize firebase-admin solely for verifyIdToken() (requires zero IAM).
const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

interface RawBodyRequest extends Request {
  rawBody?: string;
  user?: DecodedIdToken;
  idToken?: string;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Parse JSON while preserving exact rawBody for HMAC-SHA256 webhook signature verification.
app.use(
  express.json({
    limit: '256kb',
    verify: (req: RawBodyRequest, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);

function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return undefined;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : undefined;
}

function isVerifiedAdmin(decoded: DecodedIdToken | undefined): boolean {
  if (!decoded) return false;
  return decoded.email_verified === true && decoded.email === ADMIN_EMAIL;
}

async function requireAdmin(
  req: RawBodyRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({
      ok: false,
      error: 'Authentication required. Please sign in as an administrator.',
    });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!isVerifiedAdmin(decoded)) {
      res.status(403).json({
        ok: false,
        error: 'Administrator permissions required for this action.',
      });
      return;
    }
    req.user = decoded;
    req.idToken = token;
    next();
  } catch (err) {
    console.error('Token verification failed:', err);
    res.status(401).json({
      ok: false,
      error: 'Invalid or expired authentication token.',
    });
  }
}

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    service: 'prowider',
    webhookSecretConfigured: isEnvWebhookSecretConfigured(),
  });
});

// POST /api/subscribe — creates a pending payment record in Firestore.
const subscribeSchema = z.object({
  providerId: z.string().regex(/^provider-[1-8]$/),
  amount: z.number().int().min(100).max(10000000).optional(),
});

app.post('/api/subscribe', requireAdmin, async (req: RawBodyRequest, res: Response) => {
  const parsed = subscribeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid providerId or amount.' });
    return;
  }

  const { providerId, amount = 4900 } = parsed.data;
  const idToken = req.idToken!;

  try {
    const providerDoc = await getFirestoreDoc('providers', providerId, idToken);
    if (!providerDoc) {
      res.status(404).json({ ok: false, error: `Provider ${providerId} not found.` });
      return;
    }

    const providerName = getStringField(providerDoc, 'name') || providerId;
    const paymentId = `pay_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

    const commitRes = await commitFirestoreWrites(
      [
        {
          update: {
            name: docPath('payments', paymentId),
            fields: {
              id: { stringValue: paymentId },
              providerId: { stringValue: providerId },
              providerName: { stringValue: providerName },
              amount: { integerValue: String(amount) },
              currency: { stringValue: 'USD' },
              status: { stringValue: 'pending' },
              webhookEventId: { stringValue: '' },
              failureReason: { stringValue: '' },
            },
          },
          currentDocument: { exists: false },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        },
        {
          update: {
            name: docPath('providers', providerId),
            fields: {
              subscriptionStatus: { stringValue: 'pending_payment' },
            },
          },
          updateMask: { fieldPaths: ['subscriptionStatus'] },
          currentDocument: providerDoc.updateTime ? { updateTime: providerDoc.updateTime } : { exists: true },
          updateTransforms: [
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        },
      ],
      idToken
    );

    if (!commitRes.ok) {
      console.error('Failed to create pending payment:', commitRes.errorText);
      res.status(500).json({ ok: false, error: 'Failed to record pending subscription payment.' });
      return;
    }

    res.status(201).json({
      ok: true,
      payment: {
        id: paymentId,
        providerId,
        providerName,
        amount,
        currency: 'USD',
        status: 'pending',
      },
      message: `Pending payment ${paymentId} created for ${providerName}. Awaiting verified payment webhook before resetting quota.`,
    });
  } catch (err) {
    console.error('Subscribe error:', err);
    res.status(500).json({ ok: false, error: 'Unexpected error while creating subscription request.' });
  }
});

// POST /api/webhook/payment-success — payment gateway callback verified via HMAC-SHA256.
app.post('/api/webhook/payment-success', async (req: RawBodyRequest, res: Response) => {
  const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
  const timestamp = req.header('x-webhook-timestamp');
  const signatureHeader = req.header('x-webhook-signature');
  const token = extractBearerToken(req);

  let isAdminCaller = false;
  if (token) {
    try {
      const decoded = await adminAuth.verifyIdToken(token);
      isAdminCaller = isVerifiedAdmin(decoded);
    } catch {
      isAdminCaller = false;
    }
  }

  const result = await processPaymentWebhook({
    rawBody,
    timestamp,
    signatureHeader,
    idToken: token,
    isAdminCaller,
  });

  res.status(result.httpStatus).json(result.body);
});

// POST /api/test-tools/dispatch-webhook — protected server-side signer for /test-tools.
// Keeps WEBHOOK_SECRET strictly on the server while exercising the exact webhook verification pipeline.
const dispatchSchema = z.object({
  scenario: z.enum(['success', 'failed', 'duplicate', 'invalid_signature']),
  paymentId: z.string().regex(/^[a-zA-Z0-9_-]{4,128}$/),
  providerId: z.string().regex(/^provider-[1-8]$/),
  eventId: z.string().regex(/^[a-zA-Z0-9_-]{4,128}$/).optional(),
  failureReason: z.string().max(300).optional(),
});

app.post(
  '/api/test-tools/dispatch-webhook',
  requireAdmin,
  async (req: RawBodyRequest, res: Response) => {
    const parsed = dispatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid webhook simulation payload.' });
      return;
    }

    const { scenario, paymentId, providerId, eventId: suppliedEventId, failureReason } = parsed.data;
    const eventId =
      suppliedEventId ||
      `evt_${scenario}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

    const webhookPayload: WebhookPayload = {
      eventId,
      paymentId,
      providerId,
      eventType: scenario === 'failed' ? 'payment.failed' : 'payment.succeeded',
      ...(scenario === 'failed'
        ? { failureReason: failureReason || 'Insufficient funds reported by gateway' }
        : {}),
    };

    const rawBody = JSON.stringify(webhookPayload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const validSignature = computeWebhookSignature(timestamp, rawBody);
    const signatureHeader =
      scenario === 'invalid_signature'
        ? `sha256=${crypto.randomBytes(32).toString('hex')}`
        : validSignature;

    const result = await processPaymentWebhook({
      rawBody,
      timestamp,
      signatureHeader,
      idToken: req.idToken,
      isAdminCaller: true,
    });

    res.status(result.httpStatus).json({
      ...result.body,
      simulatedScenario: scenario,
      eventId,
    });
  }
);

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req: Request, res: Response, next: NextFunction) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Prowider server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
