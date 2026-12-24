# Prowider — Lead Generation & Automatic Distribution Platform

Prowider is a full-stack lead generation and automated distribution system built with React, TypeScript, Express, and Firebase Cloud Firestore. It distributes incoming customer enquiries to exactly three eligible service providers using mandatory assignments, persistent fair rotation, atomic transactions, real-time dashboard updates, and HMAC-verified payment webhooks.

## Features Implemented

- **`/request-service` (Public Customer Enquiry Form)** — Customer name, 10-digit mobile number, city, unselected-by-default service dropdown (`Service 1`, `Service 2`, `Service 3`), and requirement description with atomic submission and distribution.
- **Database-Level Duplicate Prevention** — Same mobile + same service is rejected atomically via composite key `leadUniqueKeys/{serviceId}_{mobile}`, even under simultaneous requests. Same mobile submitting different services is allowed.
- **Automatic Lead Distribution Rules** —
  - **Service 1**: Mandatory `Provider 1` + 2 rotating from `Providers 2, 3, 4`
  - **Service 2**: Mandatory `Provider 5` + 2 rotating from `Providers 6, 7, 8`
  - **Service 3**: Mandatory `Providers 1 & 4` + 1 rotating from `Providers 2, 3, 5, 6, 7, 8`
  - Monthly quota cap of **10 leads per provider**, inactive providers excluded, persistent round-robin cursor stored in `allocationState`, and safe `pending_allocation` queueing with explicit reason when rules cannot be met.
- **`/dashboard` (Live Common Provider Dashboard)** — All 8 providers displayed with services offered, monthly quota, leads received, remaining quota, and paginated received leads table. Live updates arrive automatically via Firestore `onSnapshot` listeners with search, service filter tabs, and provider filter.
- **Subscription & Payment Webhook Pipeline** — `POST /api/subscribe` creates pending payments; `POST /api/webhook/payment-success` enforces HMAC-SHA256 signature verification (`crypto.timingSafeEqual`), 5-minute replay tolerance, and append-only event idempotency (`webhookEvents/{eventId}`).
- **Notification Failure Recovery** — Failed notifications are logged on existing `leadAssignments` documents so leads are never lost and can be retried without creating duplicate assignments or double-decrementing quotas.
- **`/test-tools` (Protected Testing Panel)** — Admin-gated panel (verified Google Sign-In) supporting single/10/20 simultaneous lead bursts, duplicate mobile tests, simulated notification failures, subscription creation, successful/failed/duplicate/invalid-signature webhook tests, provider activation toggles, and recovery retries.
- **`/docs`** — In-app architecture and API reference.

## Database Design (Cloud Firestore)

All data is persisted in Cloud Firestore (`firestore.rules` enforces strict validation and invariants):

- `services/{serviceId}` — Service definitions and mandatory/rotation pools.
- `providers/{providerId}` — Provider profiles, monthly quota (`10`), `leadsReceived`, `remainingQuota`, `isActive`, and `subscriptionStatus`.
- `allocationState/{serviceId}` — Persistent round-robin cursor (`lastCursorIndex`) and aggregate counters.
- `leadUniqueKeys/{serviceId}_{mobile}` — Atomic uniqueness lock preventing duplicate mobile + service submissions.
- `leads/{leadId}` — Enquiries marked `distributed` or `pending_allocation` with explicit `pendingReason`.
- `leadAssignments/{leadId}_{providerId}` — Composite-keyed lead deliveries with notification status, error message, and retry count.
- `payments/{paymentId}` — Pending/succeeded/failed subscription records (admin & verified webhook only).
- `webhookEvents/{eventId}` — Immutable idempotency ledger keyed by gateway event ID.

## Distribution & Concurrency Strategy

Each enquiry executes inside a Firestore transaction (`runTransaction` with `maxAttempts: 12`):
1. Reads `leadUniqueKeys/{serviceId}_{mobile}`, `allocationState/{serviceId}`, and all candidate `providers`.
2. Rejects immediately if the unique key exists (serializable isolation prevents races across simultaneous requests).
3. Verifies every mandatory provider is active and has `remainingQuota > 0`, then selects remaining providers via persistent round-robin rotation.
4. Atomically writes the unique key, lead, 3 assignments, quota updates (`+1 received / -1 remaining`), and cursor advance—or saves the lead as `pending_allocation` with zero partial assignments and zero quota decrements.

Firestore Security Rules further enforce `leadsReceived + remainingQuota == monthlyQuota`, `affectedKeys().hasOnly(...)`, exact `+1 / -1` non-admin quota transitions, and `request.time` server timestamps.

## Webhook Security & Idempotency

- `WEBHOOK_SECRET` is read strictly from server environment variables (`process.env.WEBHOOK_SECRET`) and never exposed to the client.
- `X-Webhook-Signature` (`sha256=<hex>`) is computed over `{X-Webhook-Timestamp}.{rawBody}` and verified with `crypto.timingSafeEqual`.
- Timestamps outside a 5-minute tolerance window are rejected.
- `webhookEvents/{eventId}` is created atomically with `currentDocument: { exists: false }`; repeated calls with the same `eventId` return `duplicate_ignored` without modifying payments or resetting provider quotas again.
- Failed payments (`payment.failed`) mark the payment `failed` and provider `past_due` without resetting quota.

## API Documentation

### `GET /api/health`
Returns server status and whether `WEBHOOK_SECRET` is configured in the environment.

### `POST /api/subscribe`
Requires `Authorization: Bearer <Firebase Admin ID Token>`.
```json
{ "providerId": "provider-1", "amount": 4900 }
```
Creates a `pending` payment record and marks the provider `pending_payment`. Does not reset quota.

### `POST /api/webhook/payment-success`
Headers: `X-Webhook-Timestamp: <unix-seconds>`, `X-Webhook-Signature: sha256=<hmac-sha256>`.
```json
{
  "eventId": "evt_123456",
  "paymentId": "pay_123456",
  "providerId": "provider-1",
  "eventType": "payment.succeeded"
}
```
Returns `401` on invalid/missing/stale signature, `200` with `duplicate: true` on replayed `eventId`, `409` if the payment is already settled, or `200` when processed atomically (resetting quota to `10` strictly on `payment.succeeded`).

### `POST /api/test-tools/dispatch-webhook`
Admin-only server-side test runner that constructs a canonical payload, signs it on the server (or intentionally tampers the signature for `invalid_signature`), and executes the real `processPaymentWebhook` pipeline.

## Local Setup

1. Install dependencies: `npm install`
2. Configure `.env` using `.env.example` (set `WEBHOOK_SECRET` to a strong random value).
3. Ensure `firebase-applet-config.json` points to your Firebase project and deploy `firestore.rules`.
4. Start the full-stack server (Express + Vite): `npm run dev`
5. Open `/test-tools`, sign in as admin, and click **Initialize Services & Providers** to seed the 3 services and 8 providers.
