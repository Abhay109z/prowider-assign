import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { Lock, RefreshCw } from 'lucide-react';
import { authFetch, db } from '../lib/firebase.ts';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors.ts';
import {
  PROVIDER_IDS,
  SAMPLE_CITIES,
  SAMPLE_CUSTOMERS,
  SERVICE_IDS,
  SERVICE_RULES,
} from '../lib/constants.ts';
import {
  retryNotification,
  retryPendingAllocation,
  seedInitialCatalog,
  submitEnquiryTransaction,
  toggleProviderActive,
} from '../lib/leadEngine.ts';
import type {
  LeadAssignmentRecord,
  LeadRecord,
  PaymentRecord,
  ProviderRecord,
  ServiceId,
  WebhookEventRecord,
} from '../lib/types.ts';
import { useAuth } from '../components/AuthContext.tsx';

interface OperationLog {
  id: string;
  timestamp: string;
  operation: string;
  outcome: 'success' | 'warning' | 'error';
  summary: string;
  detail?: string;
}

function makeUniqueMobile(seedIndex: number): string {
  const prefix = String(Math.floor(70 + Math.random() * 29));
  const timePart = String(Date.now() % 100000).padStart(5, '0');
  const idxPart = String(seedIndex % 100).padStart(2, '0');
  const randDigit = String(Math.floor(Math.random() * 10));
  return `${prefix}${timePart}${idxPart}${randDigit}`;
}

function formatDate(ts: { toDate?: () => Date } | null | undefined): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(ts.toDate());
  } catch {
    return '—';
  }
}

export function TestToolsPage() {
  const { user, authReady, isAdmin, signIn, signInLoading, authError } = useAuth();

  const [providers, setProviders] = useState<ProviderRecord[]>([]);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [assignments, setAssignments] = useState<LeadAssignmentRecord[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [webhookEvents, setWebhookEvents] = useState<WebhookEventRecord[]>([]);

  const [batchService, setBatchService] = useState<ServiceId | 'mixed'>('mixed');
  const [selectedProviderId, setSelectedProviderId] = useState<string>('provider-1');
  const [selectedPaymentId, setSelectedPaymentId] = useState<string>('');
  const [lastWebhookEventId, setLastWebhookEventId] = useState<string>('');

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [logs, setLogs] = useState<OperationLog[]>([]);
  const [dbError, setDbError] = useState<string | null>(null);

  const addLog = (
    operation: string,
    outcome: OperationLog['outcome'],
    summary: string,
    detail?: string
  ) => {
    setLogs((prev) => [
      {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toLocaleTimeString('en-IN', { hour12: false }),
        operation,
        outcome,
        summary,
        detail,
      },
      ...prev.slice(0, 24),
    ]);
  };

  useEffect(() => {
    if (!authReady || !isAdmin) return;

    const handleSnapErr = (err: unknown, path: string) => {
      setDbError(`Unable to sync ${path}. Please check connection and refresh.`);
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch {
        // Logged via handleFirestoreError.
      }
    };

    const unsubProv = onSnapshot(
      query(collection(db, 'providers'), where('id', 'in', PROVIDER_IDS)),
      (snap) => {
        setDbError(null);
        setProviders(
          snap.docs
            .map((d) => d.data() as ProviderRecord)
            .sort((a, b) => a.id.localeCompare(b.id))
        );
      },
      (err) => handleSnapErr(err, 'providers')
    );

    const unsubLeads = onSnapshot(
      query(collection(db, 'leads'), where('serviceId', 'in', SERVICE_IDS)),
      (snap) => {
        setLeads(
          snap.docs
            .map((d) => d.data() as LeadRecord)
            .sort(
              (a, b) =>
                (b.createdAt?.toMillis?.() ?? Date.now()) -
                (a.createdAt?.toMillis?.() ?? Date.now())
            )
        );
      },
      (err) => handleSnapErr(err, 'leads')
    );

    const unsubAssign = onSnapshot(
      query(collection(db, 'leadAssignments'), where('serviceId', 'in', SERVICE_IDS)),
      (snap) => {
        setAssignments(
          snap.docs
            .map((d) => d.data() as LeadAssignmentRecord)
            .sort(
              (a, b) =>
                (b.assignedAt?.toMillis?.() ?? Date.now()) -
                (a.assignedAt?.toMillis?.() ?? Date.now())
            )
        );
      },
      (err) => handleSnapErr(err, 'leadAssignments')
    );

    const unsubPayments = onSnapshot(
      query(collection(db, 'payments'), where('currency', '==', 'USD')),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as PaymentRecord)
          .sort(
            (a, b) =>
              (b.createdAt?.toMillis?.() ?? Date.now()) -
              (a.createdAt?.toMillis?.() ?? Date.now())
          );
        setPayments(list);
        if (list.length > 0) {
          setSelectedPaymentId((prev) => prev || list[0].id);
        }
      },
      (err) => handleSnapErr(err, 'payments')
    );

    const unsubEvents = onSnapshot(
      query(
        collection(db, 'webhookEvents'),
        where('eventType', 'in', ['payment.succeeded', 'payment.failed'])
      ),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as WebhookEventRecord)
          .sort(
            (a, b) =>
              (b.processedAt?.toMillis?.() ?? Date.now()) -
              (a.processedAt?.toMillis?.() ?? Date.now())
          );
        setWebhookEvents(list);
        if (list.length > 0) {
          setLastWebhookEventId((prev) => prev || list[0].eventId);
        }
      },
      (err) => handleSnapErr(err, 'webhookEvents')
    );

    return () => {
      unsubProv();
      unsubLeads();
      unsubAssign();
      unsubPayments();
      unsubEvents();
    };
  }, [authReady, isAdmin]);

  const pendingLeads = useMemo(
    () => leads.filter((l) => l.status === 'pending_allocation'),
    [leads]
  );

  const failedNotifications = useMemo(
    () => assignments.filter((a) => a.notificationStatus === 'failed'),
    [assignments]
  );

  const selectedPayment = payments.find((p) => p.id === selectedPaymentId) ?? payments[0];

  const handleSeed = async () => {
    setBusyAction('seed');
    try {
      const { createdCount } = await seedInitialCatalog();
      addLog(
        'Initialize Catalog',
        'success',
        createdCount > 0
          ? `Created ${createdCount} missing service, provider, and cursor records.`
          : 'All 3 services, 8 providers, and 3 rotation cursors already exist.'
      );
    } catch (err) {
      addLog(
        'Initialize Catalog',
        'error',
        err instanceof Error ? err.message : 'Initialization failed.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateBatch = async (count: number, simulateNotifFailure = false) => {
    setBusyAction(simulateNotifFailure ? 'notif_fail' : `batch_${count}`);
    const started = performance.now();
    try {
      const tasks = Array.from({ length: count }, (_, idx) => {
        const svc: ServiceId =
          batchService === 'mixed'
            ? SERVICE_IDS[idx % SERVICE_IDS.length]
            : batchService;
        return submitEnquiryTransaction({
          customerName: SAMPLE_CUSTOMERS[idx % SAMPLE_CUSTOMERS.length],
          mobile: makeUniqueMobile(idx),
          city: SAMPLE_CITIES[idx % SAMPLE_CITIES.length],
          serviceId: svc,
          description: `Automated ${count}-lead load test enquiry #${idx + 1} for ${SERVICE_RULES[svc].name}.`,
          simulateNotificationFailure: simulateNotifFailure,
        });
      });

      const settled = await Promise.allSettled(tasks);
      let distributed = 0;
      let pending = 0;
      let duplicates = 0;
      let errors = 0;

      for (const item of settled) {
        if (item.status === 'fulfilled') {
          const res = item.value;
          if (res.ok && res.status === 'distributed') distributed += 1;
          else if (res.ok && res.status === 'pending_allocation') pending += 1;
          else if (res.errorCode === 'DUPLICATE_ENQUIRY') duplicates += 1;
          else errors += 1;
        } else {
          errors += 1;
        }
      }

      const elapsed = Math.round(performance.now() - started);
      const outcome = errors > 0 ? 'error' : pending > 0 ? 'warning' : 'success';
      const detail =
        count === 1 && settled[0]?.status === 'fulfilled'
          ? settled[0].value.message
          : `${distributed} distributed · ${pending} pending · ${duplicates} duplicate blocked · ${errors} failed (${elapsed} ms)`;

      addLog(
        simulateNotifFailure
          ? 'Lead With Notification Failure'
          : count === 1
            ? 'Generate 1 Test Lead'
            : `Generate ${count} Simultaneous Leads`,
        outcome,
        detail
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleDuplicateTest = async () => {
    setBusyAction('dup_test');
    const mobile = `99${String(Date.now()).slice(-8)}`;
    try {
      const [r1, r2, r3] = await Promise.allSettled([
        submitEnquiryTransaction({
          customerName: 'Duplicate Check User',
          mobile,
          city: 'Mumbai',
          serviceId: 'service-1',
          description: 'First request for Service 1 (should succeed).',
        }),
        submitEnquiryTransaction({
          customerName: 'Duplicate Check User',
          mobile,
          city: 'Mumbai',
          serviceId: 'service-1',
          description: 'Simultaneous duplicate request for Service 1 (must be rejected).',
        }),
        submitEnquiryTransaction({
          customerName: 'Duplicate Check User',
          mobile,
          city: 'Mumbai',
          serviceId: 'service-2',
          description: 'Same mobile number for Service 2 (should be allowed).',
        }),
      ]);

      const describe = (r: PromiseSettledResult<{ ok: boolean; status?: string; errorCode?: string }>) =>
        r.status === 'fulfilled'
          ? r.value.ok
            ? r.value.status || 'ok'
            : r.value.errorCode || 'rejected'
          : 'error';

      const s1a = describe(r1);
      const s1b = describe(r2);
      const s2 = describe(r3);
      const passed =
        ((s1a === 'distributed' || s1a === 'pending_allocation') && s1b === 'DUPLICATE_ENQUIRY') ||
        ((s1b === 'distributed' || s1b === 'pending_allocation') && s1a === 'DUPLICATE_ENQUIRY');

      addLog(
        'Simultaneous Duplicate Check',
        passed ? 'success' : 'warning',
        `Mobile ${mobile}: Service 1 (#1=${s1a}, #2=${s1b}) · Service 2 (${s2}).`,
        'Database composite key {serviceId}_{mobile} guarantees only one Service 1 entry commits.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateSubscription = async () => {
    setBusyAction('subscribe');
    try {
      const res = await authFetch('/api/subscribe', {
        method: 'POST',
        body: JSON.stringify({ providerId: selectedProviderId, amount: 4900 }),
      });
      const data = await res.json();
      if (!res.ok) {
        addLog('POST /api/subscribe', 'error', data.error || `HTTP ${res.status}`);
        return;
      }
      setSelectedPaymentId(data.payment.id);
      addLog(
        'POST /api/subscribe',
        'success',
        data.message,
        `Payment ID: ${data.payment.id} · Status: pending (quota unchanged until verified webhook)`
      );
    } catch (err) {
      addLog(
        'POST /api/subscribe',
        'error',
        err instanceof Error ? err.message : 'Subscription request failed.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleDispatchWebhook = async (
    scenario: 'success' | 'failed' | 'duplicate' | 'invalid_signature',
    overrideEvent?: { eventId: string; paymentId: string; providerId: string }
  ) => {
    const targetPaymentId = overrideEvent?.paymentId ?? selectedPayment?.id;
    const targetProviderId = overrideEvent?.providerId ?? selectedPayment?.providerId;
    const targetEventId =
      overrideEvent?.eventId ?? (scenario === 'duplicate' ? lastWebhookEventId : undefined);

    if (!targetPaymentId || !targetProviderId) {
      addLog(
        'Webhook Simulation',
        'warning',
        'Create a pending subscription payment first before sending a webhook.'
      );
      return;
    }

    if (scenario === 'duplicate' && !targetEventId) {
      addLog(
        'Duplicate Webhook Test',
        'warning',
        'Run a Successful or Failed payment webhook first so we have an event ID to replay.'
      );
      return;
    }

    setBusyAction(`wh_${scenario}`);
    try {
      const res = await authFetch('/api/test-tools/dispatch-webhook', {
        method: 'POST',
        body: JSON.stringify({
          scenario,
          paymentId: targetPaymentId,
          providerId: targetProviderId,
          ...(scenario === 'duplicate' && targetEventId ? { eventId: targetEventId } : {}),
        }),
      });
      const data = await res.json();

      if ((scenario === 'success' || scenario === 'failed') && data.eventId) {
        setLastWebhookEventId(data.eventId);
      }

      const outcome: OperationLog['outcome'] =
        scenario === 'invalid_signature'
          ? res.status === 401
            ? 'success'
            : 'error'
          : scenario === 'duplicate'
            ? data.duplicate
              ? 'success'
              : 'warning'
            : data.ok
              ? 'success'
              : 'error';

      addLog(
        `Webhook (${scenario.replace('_', ' ')}) · HTTP ${res.status}`,
        outcome,
        data.message || data.error || 'Completed.',
        data.eventId
          ? `Event: ${data.eventId} · Signature: ${data.signaturePrefix || 'n/a'}`
          : undefined
      );
    } catch (err) {
      addLog(
        `Webhook (${scenario})`,
        'error',
        err instanceof Error ? err.message : 'Request failed.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleProvider = async (provider: ProviderRecord) => {
    setBusyAction(`toggle_${provider.id}`);
    try {
      await toggleProviderActive(provider.id, !provider.isActive);
      addLog(
        `Toggle ${provider.name}`,
        'success',
        `${provider.name} is now ${!provider.isActive ? 'Active' : 'Inactive'}.`
      );
    } catch (err) {
      addLog(
        `Toggle ${provider.name}`,
        'error',
        err instanceof Error ? err.message : 'Update failed.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetryPending = async (lead: LeadRecord) => {
    setBusyAction(`retry_lead_${lead.id}`);
    try {
      const res = await retryPendingAllocation(lead);
      addLog(
        'Retry Pending Allocation',
        res.ok && res.status === 'distributed' ? 'success' : 'warning',
        res.message
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetryNotification = async (assignment: LeadAssignmentRecord) => {
    setBusyAction(`retry_notif_${assignment.id}`);
    try {
      await retryNotification(assignment);
      addLog(
        'Retry Notification',
        'success',
        `Notification resent for ${assignment.providerName} (${assignment.customerName}). Existing assignment updated without duplication.`
      );
    } catch (err) {
      addLog(
        'Retry Notification',
        'error',
        err instanceof Error ? err.message : 'Retry failed.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  if (!authReady) {
    return (
      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-16 text-sm text-ink-muted">
        Checking access permissions...
      </main>
    );
  }

  if (!isAdmin) {
    return (
      <main className="max-w-2xl mx-auto px-4 sm:px-6 py-16">
        <div className="bg-surface border border-line rounded-md p-8">
          <div className="flex items-center gap-2.5 text-ink mb-3">
            <Lock className="w-5 h-5 text-brand" />
            <h1 className="text-xl font-semibold">Protected Testing Panel</h1>
          </div>
          <p className="text-sm text-ink-secondary leading-relaxed">
            This panel controls subscription payments, webhook signature testing,
            provider availability, quota resets, and simultaneous load simulations. It
            is restricted to verified administrators so ordinary visitors cannot activate
            subscriptions or modify provider quotas.
          </p>
          {user && !isAdmin && (
            <p className="mt-4 p-3 rounded-md bg-[#fef2f2] border border-[#fecaca] text-xs text-[#7f1d1d]">
              Signed in as <strong>{user.email}</strong>, which does not have
              administrator permissions for this workspace.
            </p>
          )}
          {authError && (
            <p className="mt-4 p-3 rounded-md bg-[#fef2f2] border border-[#fecaca] text-xs text-[#7f1d1d]">
              {authError}
            </p>
          )}
          <div className="mt-6">
            <button
              type="button"
              onClick={() => void signIn()}
              disabled={signInLoading}
              className="px-5 py-2.5 text-sm font-medium text-white bg-brand rounded-md hover:bg-brand-hover disabled:opacity-60"
            >
              {signInLoading ? 'Signing in...' : 'Sign in with Google'}
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-ink">
            Testing & Operations Tools
          </h1>
          <p className="mt-2 text-base text-ink-secondary">
            Exercise concurrent lead distribution, duplicate database constraints,
            HMAC-signed payment webhooks, quota resets, and failure recovery without
            Postman.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleSeed()}
          disabled={busyAction !== null}
          className="px-4 py-2 text-sm font-medium text-ink bg-surface border border-line-strong rounded-md hover:border-brand disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          {busyAction === 'seed' ? 'Initializing...' : 'Initialize Services & Providers'}
        </button>
      </div>

      {dbError && (
        <div
          role="alert"
          className="bg-[#fef2f2] border border-[#fecaca] rounded-md px-4 py-3 text-sm text-[#7f1d1d]"
        >
          {dbError}
        </div>
      )}

      {/* Section 1: Lead Distribution & Concurrency */}
      <section className="bg-surface border border-line rounded-md p-6">
        <div className="pb-4 mb-5 border-b border-line flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">
              01. Lead Generation & Concurrency Tests
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              Fires parallel Firestore transactions to verify atomic distribution,
              persistent rotation, and unique mobile + service enforcement.
            </p>
          </div>
          <select
            value={batchService}
            onChange={(e) => setBatchService(e.target.value as ServiceId | 'mixed')}
            aria-label="Target service for batch tests"
            className="px-3 py-1.5 text-xs bg-surface border border-line-strong rounded-md text-ink"
          >
            <option value="mixed">Mixed (Services 1, 2 & 3)</option>
            <option value="service-1">Service 1 only</option>
            <option value="service-2">Service 2 only</option>
            <option value="service-3">Service 3 only</option>
          </select>
        </div>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleGenerateBatch(1)}
            className="px-4 py-2 text-xs font-medium text-white bg-brand rounded-md hover:bg-brand-hover disabled:opacity-50"
          >
            {busyAction === 'batch_1' ? 'Generating...' : 'Generate 1 Test Lead'}
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleGenerateBatch(10)}
            className="px-4 py-2 text-xs font-medium text-white bg-brand rounded-md hover:bg-brand-hover disabled:opacity-50"
          >
            {busyAction === 'batch_10' ? 'Running 10...' : 'Generate 10 Simultaneously'}
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleGenerateBatch(20)}
            className="px-4 py-2 text-xs font-medium text-white bg-brand rounded-md hover:bg-brand-hover disabled:opacity-50"
          >
            {busyAction === 'batch_20' ? 'Running 20...' : 'Generate 20 Simultaneously'}
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleDuplicateTest()}
            className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-line-strong rounded-md hover:border-brand disabled:opacity-50"
          >
            {busyAction === 'dup_test' ? 'Testing...' : 'Test Duplicate Mobile Rule'}
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleGenerateBatch(1, true)}
            className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-line-strong rounded-md hover:border-brand disabled:opacity-50"
          >
            {busyAction === 'notif_fail'
              ? 'Simulating...'
              : 'Simulate Notification Failure'}
          </button>
        </div>
      </section>

      {/* Section 2: Subscription & Payment Webhook Simulation */}
      <section className="bg-surface border border-line rounded-md p-6">
        <div className="pb-4 mb-5 border-b border-line">
          <h2 className="text-base font-semibold text-ink">
            02. Subscription & Payment Webhook Verification
          </h2>
          <p className="text-xs text-ink-muted mt-0.5">
            Creates pending payments via <code className="font-mono">POST /api/subscribe</code>{' '}
            and dispatches server-signed HMAC-SHA256 callbacks through the{' '}
            <code className="font-mono">POST /api/webhook/payment-success</code> verification pipeline.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
          <div className="space-y-3">
            <label htmlFor="subProvider" className="block text-xs font-medium text-ink">
              Step A — Create pending subscription payment
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <select
                id="subProvider"
                value={selectedProviderId}
                onChange={(e) => setSelectedProviderId(e.target.value)}
                className="px-3 py-2 text-sm bg-surface border border-line-strong rounded-md text-ink"
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} — {p.remainingQuota}/{p.monthlyQuota} left
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busyAction !== null || providers.length === 0}
                onClick={() => void handleCreateSubscription()}
                className="px-4 py-2 text-xs font-medium text-white bg-brand rounded-md hover:bg-brand-hover disabled:opacity-50"
              >
                {busyAction === 'subscribe'
                  ? 'Creating...'
                  : 'Request Subscription ($49.00)'}
              </button>
            </div>
          </div>

          <div className="space-y-3">
            <label htmlFor="targetPayment" className="block text-xs font-medium text-ink">
              Step B — Target payment record for webhook test
            </label>
            <select
              id="targetPayment"
              value={selectedPaymentId}
              onChange={(e) => setSelectedPaymentId(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono bg-surface border border-line-strong rounded-md text-ink"
            >
              {payments.length === 0 ? (
                <option value="">No payments created yet</option>
              ) : (
                payments.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id} · {p.providerName} · {p.status}
                  </option>
                ))
              )}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-3 pb-6 border-b border-line">
          <button
            type="button"
            disabled={busyAction !== null || !selectedPayment}
            onClick={() => void handleDispatchWebhook('success')}
            className="px-4 py-2 text-xs font-medium text-white bg-[#15803d] rounded-md hover:bg-[#166534] disabled:opacity-45"
          >
            Simulate Successful Payment
          </button>
          <button
            type="button"
            disabled={busyAction !== null || !selectedPayment}
            onClick={() => void handleDispatchWebhook('failed')}
            className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-line-strong rounded-md hover:border-brand disabled:opacity-45"
          >
            Simulate Failed Payment
          </button>
          <button
            type="button"
            disabled={busyAction !== null || !selectedPayment || !lastWebhookEventId}
            onClick={() => void handleDispatchWebhook('duplicate')}
            className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-line-strong rounded-md hover:border-brand disabled:opacity-45"
          >
            Trigger Duplicate Webhook
          </button>
          <button
            type="button"
            disabled={busyAction !== null || !selectedPayment}
            onClick={() => void handleDispatchWebhook('invalid_signature')}
            className="px-4 py-2 text-xs font-medium text-[#b91c1c] bg-surface border border-[#fecaca] rounded-md hover:bg-[#fef2f2] disabled:opacity-45"
          >
            Test Invalid Signature (401)
          </button>
        </div>

        {/* Webhook Event Ledger */}
        <div className="mt-5 grid grid-cols-1 xl:grid-cols-2 gap-6">
          <div>
            <h3 className="text-xs font-semibold text-ink mb-2.5">
              Payment Records ({payments.length})
            </h3>
            <div className="overflow-x-auto border border-line rounded-md">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="bg-canvas border-b border-line text-ink-muted">
                    <th className="py-2 px-3 font-medium">Payment ID</th>
                    <th className="py-2 px-3 font-medium">Provider</th>
                    <th className="py-2 px-3 font-medium">Status</th>
                    <th className="py-2 px-3 font-medium">Event ID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {payments.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-4 px-3 text-ink-muted">
                        No subscription payments yet.
                      </td>
                    </tr>
                  ) : (
                    payments.slice(0, 8).map((p) => (
                      <tr key={p.id}>
                        <td className="py-2 px-3 font-mono text-ink truncate max-w-[160px]" title={p.id}>
                          {p.id}
                        </td>
                        <td className="py-2 px-3 text-ink-secondary">{p.providerName}</td>
                        <td
                          className={`py-2 px-3 font-medium ${
                            p.status === 'succeeded'
                              ? 'text-[#15803d]'
                              : p.status === 'failed'
                                ? 'text-[#b91c1c]'
                                : 'text-[#b45309]'
                          }`}
                        >
                          {p.status}
                        </td>
                        <td className="py-2 px-3 font-mono text-ink-muted truncate max-w-[150px]" title={p.webhookEventId}>
                          {p.webhookEventId || '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h3 className="text-xs font-semibold text-ink mb-2.5">
              Webhook Idempotency Audit Log ({webhookEvents.length})
            </h3>
            <div className="overflow-x-auto border border-line rounded-md">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="bg-canvas border-b border-line text-ink-muted">
                    <th className="py-2 px-3 font-medium">Event ID</th>
                    <th className="py-2 px-3 font-medium">Type</th>
                    <th className="py-2 px-3 font-medium">Result</th>
                    <th className="py-2 px-3 font-medium">Time</th>
                    <th className="py-2 px-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {webhookEvents.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-4 px-3 text-ink-muted">
                        No webhook events processed yet.
                      </td>
                    </tr>
                  ) : (
                    webhookEvents.slice(0, 8).map((ev) => (
                      <tr key={ev.eventId}>
                        <td className="py-2 px-3 font-mono text-ink truncate max-w-[140px]" title={ev.eventId}>
                          {ev.eventId}
                        </td>
                        <td className="py-2 px-3 text-ink-secondary">{ev.eventType}</td>
                        <td
                          className={`py-2 px-3 font-medium ${
                            ev.processingStatus === 'processed'
                              ? 'text-[#15803d]'
                              : ev.processingStatus === 'failed_payment'
                                ? 'text-[#b91c1c]'
                                : 'text-[#b45309]'
                          }`}
                        >
                          {ev.processingStatus}
                        </td>
                        <td className="py-2 px-3 text-ink-muted tabular-nums whitespace-nowrap">
                          {formatDate(ev.processedAt)}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              void handleDispatchWebhook('duplicate', {
                                eventId: ev.eventId,
                                paymentId: ev.paymentId,
                                providerId: ev.providerId,
                              })
                            }
                            className="text-brand underline hover:text-brand-hover disabled:opacity-50"
                          >
                            Replay
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      {/* Section 3: Operation Results Log */}
      <section className="bg-surface border border-line rounded-md p-6">
        <div className="pb-3 mb-4 border-b border-line flex items-center justify-between">
          <h2 className="text-base font-semibold text-ink">03. Recent Test Results</h2>
          {logs.length > 0 && (
            <button
              type="button"
              onClick={() => setLogs([])}
              className="text-xs text-ink-muted hover:text-ink"
            >
              Clear results
            </button>
          )}
        </div>
        {logs.length === 0 ? (
          <p className="text-sm text-ink-muted">
            Run any test action above to inspect the live response here.
          </p>
        ) : (
          <div className="divide-y divide-line">
            {logs.map((entry) => (
              <div key={entry.id} className="py-3 flex flex-col sm:flex-row sm:items-baseline gap-2 sm:gap-4 text-sm">
                <span className="font-mono text-xs text-ink-muted tabular-nums shrink-0">
                  {entry.timestamp}
                </span>
                <span
                  className={`text-xs font-semibold shrink-0 w-44 ${
                    entry.outcome === 'success'
                      ? 'text-[#15803d]'
                      : entry.outcome === 'warning'
                        ? 'text-[#b45309]'
                        : 'text-[#b91c1c]'
                  }`}
                >
                  {entry.operation}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-ink">{entry.summary}</p>
                  {entry.detail && (
                    <p className="text-xs text-ink-muted font-mono mt-0.5 break-all">
                      {entry.detail}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 4: Provider Quotas & Recovery */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-6 bg-surface border border-line rounded-md overflow-hidden">
          <div className="px-5 py-4 border-b border-line">
            <h2 className="text-base font-semibold text-ink">
              04. Provider Quotas & Status
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="bg-canvas border-b border-line text-ink-muted">
                  <th className="py-2.5 px-4 font-medium">Provider</th>
                  <th className="py-2.5 px-3 font-medium">Used / Quota</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Toggle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {providers.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 px-4 font-medium text-ink">{p.name}</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-ink-secondary">
                      {p.leadsReceived} / {p.monthlyQuota} ({p.remainingQuota} left)
                    </td>
                    <td
                      className={`py-2.5 px-3 font-medium ${
                        p.isActive ? 'text-[#15803d]' : 'text-[#b91c1c]'
                      }`}
                    >
                      {p.isActive ? 'Active' : 'Inactive'}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleToggleProvider(p)}
                        className="text-xs font-medium text-brand underline hover:text-brand-hover disabled:opacity-50"
                      >
                        {p.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="lg:col-span-6 bg-surface border border-line rounded-md p-5 space-y-6">
          <div>
            <h2 className="text-base font-semibold text-ink mb-2">
              05. Pending Allocations ({pendingLeads.length})
            </h2>
            {pendingLeads.length === 0 ? (
              <p className="text-xs text-ink-muted">
                No leads are currently pending allocation. Deactivate a mandatory
                provider (e.g. Provider 1) and submit Service 1 to test.
              </p>
            ) : (
              <div className="divide-y divide-line border border-line rounded-md">
                {pendingLeads.map((lead) => (
                  <div key={lead.id} className="p-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink">
                        {lead.customerName} · {lead.serviceName}
                      </p>
                      <p className="text-xs text-[#92400e] mt-0.5 truncate" title={lead.pendingReason}>
                        {lead.pendingReason}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleRetryPending(lead)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-brand border border-line rounded-sm hover:border-brand shrink-0"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Retry
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-line">
            <h2 className="text-base font-semibold text-ink mb-2">
              Failed Notifications ({failedNotifications.length})
            </h2>
            {failedNotifications.length === 0 ? (
              <p className="text-xs text-ink-muted">
                No failed email notifications. Use &ldquo;Simulate Notification
                Failure&rdquo; above to test retry recovery without duplicating leads.
              </p>
            ) : (
              <div className="divide-y divide-line border border-line rounded-md">
                {failedNotifications.map((a) => (
                  <div key={a.id} className="p-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink">
                        {a.providerName} · {a.customerName} ({a.serviceName})
                      </p>
                      <p className="text-xs text-[#b91c1c] mt-0.5 truncate">
                        {a.notificationError} (attempts: {a.notificationAttempts})
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleRetryNotification(a)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-brand border border-line rounded-sm hover:border-brand shrink-0"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Retry
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
