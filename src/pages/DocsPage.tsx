export function DocsPage() {
  return (
    <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-10">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight text-ink">
          System Architecture & API Documentation
        </h1>
        <p className="mt-2 text-base text-ink-secondary">
          Technical reference covering database schema, atomic lead allocation,
          simultaneous request safety, and webhook signature verification.
        </p>
      </div>

      <section className="bg-surface border border-line rounded-md p-6 sm:p-8 space-y-4">
        <h2 className="text-lg font-semibold text-ink">01. Database Design</h2>
        <p className="text-sm text-ink-secondary leading-relaxed">
          All state is persisted in Cloud Firestore with strict security rules and
          transactional uniqueness keys. No in-memory storage, JSON files, or SQLite
          databases are used.
        </p>
        <div className="overflow-x-auto border border-line rounded-md">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="bg-canvas border-b border-line text-ink-muted">
                <th className="py-2.5 px-4 font-medium">Collection</th>
                <th className="py-2.5 px-4 font-medium">Document Key</th>
                <th className="py-2.5 px-4 font-medium">Purpose & Guarantee</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line text-ink-secondary">
              <tr>
                <td className="py-2.5 px-4 font-mono text-ink">services</td>
                <td className="py-2.5 px-4 font-mono">service-1..3</td>
                <td className="py-2.5 px-4">Service catalog with mandatory & rotation provider pools.</td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 font-mono text-ink">providers</td>
                <td className="py-2.5 px-4 font-mono">provider-1..8</td>
                <td className="py-2.5 px-4">Monthly quota (10), leadsReceived, remainingQuota, active state, subscription status.</td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 font-mono text-ink">allocationState</td>
                <td className="py-2.5 px-4 font-mono">service-1..3</td>
                <td className="py-2.5 px-4">Persistent round-robin cursor index surviving restarts.</td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 font-mono text-ink">leadUniqueKeys</td>
                <td className="py-2.5 px-4 font-mono">{'{serviceId}_{mobile}'}</td>
                <td className="py-2.5 px-4">Database-level uniqueness lock rejecting duplicate mobile + service submissions atomically.</td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 font-mono text-ink">leads</td>
                <td className="py-2.5 px-4 font-mono">lead_*</td>
                <td className="py-2.5 px-4">Submitted enquiries marked distributed or pending_allocation with explicit reason.</td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 font-mono text-ink">leadAssignments</td>
                <td className="py-2.5 px-4 font-mono">{'{leadId}_{providerId}'}</td>
                <td className="py-2.5 px-4">Composite key prevents duplicate deliveries to the same provider and tracks notification retries.</td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 font-mono text-ink">payments</td>
                <td className="py-2.5 px-4 font-mono">pay_*</td>
                <td className="py-2.5 px-4">Subscription payment records created pending and settled strictly by verified webhook.</td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 font-mono text-ink">webhookEvents</td>
                <td className="py-2.5 px-4 font-mono">{'{eventId}'}</td>
                <td className="py-2.5 px-4">Append-only idempotency ledger blocking duplicate event processing.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="bg-surface border border-line rounded-md p-6 sm:p-8 space-y-3">
        <h2 className="text-lg font-semibold text-ink">
          02. Lead Distribution & Concurrency Control
        </h2>
        <p className="text-sm text-ink-secondary leading-relaxed">
          Every enquiry executes inside a single serializable Firestore transaction (
          <code className="font-mono text-ink">maxAttempts: 12</code>). All reads occur
          before any writes: uniqueness lock, service allocation cursor, and candidate
          provider records.
        </p>
        <ul className="list-disc pl-5 text-sm text-ink-secondary space-y-1.5">
          <li>
            Duplicate mobile + same service submissions fail immediately on{' '}
            <code className="font-mono text-ink">leadUniqueKeys</code>, even when 20
            requests arrive simultaneously.
          </li>
          <li>
            Mandatory providers are verified active and within quota before allocating. If
            a mandatory provider is inactive or exhausted, the lead is saved as{' '}
            <code className="font-mono text-ink">pending_allocation</code> with the
            reason recorded and zero quotas decremented.
          </li>
          <li>
            Remaining providers are chosen by advancing the persistent{' '}
            <code className="font-mono text-ink">lastCursorIndex</code> stored in{' '}
            <code className="font-mono text-ink">allocationState</code>, ensuring fair
            rotation across server restarts.
          </li>
          <li>
            Firestore security rules verify{' '}
            <code className="font-mono text-ink">leadsReceived + remainingQuota == monthlyQuota</code>{' '}
            and permit non-admin updates only as exact{' '}
            <code className="font-mono text-ink">+1 / -1</code> transitions.
          </li>
        </ul>
      </section>

      <section className="bg-surface border border-line rounded-md p-6 sm:p-8 space-y-4">
        <h2 className="text-lg font-semibold text-ink">
          03. Payment APIs & Webhook Security
        </h2>
        <div className="space-y-4 text-sm text-ink-secondary">
          <div className="p-4 bg-canvas border border-line rounded-md">
            <p className="font-mono font-semibold text-ink">POST /api/subscribe</p>
            <p className="mt-1">
              Requires verified admin Bearer ID token. Creates a{' '}
              <code className="font-mono text-ink">pending</code> payment record and marks
              the provider <code className="font-mono text-ink">pending_payment</code>.
              Does not activate the subscription or reset quota.
            </p>
          </div>
          <div className="p-4 bg-canvas border border-line rounded-md">
            <p className="font-mono font-semibold text-ink">
              POST /api/webhook/payment-success
            </p>
            <p className="mt-1">
              Verifies <code className="font-mono text-ink">X-Webhook-Signature</code>{' '}
              (HMAC-SHA256 over{' '}
              <code className="font-mono text-ink">{'{timestamp}.{rawBody}'}</code>) using{' '}
              <code className="font-mono text-ink">crypto.timingSafeEqual</code> against
              server-side <code className="font-mono text-ink">WEBHOOK_SECRET</code>,
              enforces a 5-minute replay tolerance window, checks{' '}
              <code className="font-mono text-ink">webhookEvents/{'{eventId}'}</code>{' '}
              idempotency, and atomically resets monthly quota to 10 only on{' '}
              <code className="font-mono text-ink">payment.succeeded</code>.
            </p>
          </div>
        </div>
      </section>
    </main>
  );
}
