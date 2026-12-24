import { useEffect, useState, type FormEvent } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { AlertCircle, CheckCircle2, Clock } from 'lucide-react';
import { db } from '../lib/firebase.ts';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors.ts';
import { PROVIDER_IDS, SERVICE_IDS, SERVICE_RULES } from '../lib/constants.ts';
import { seedInitialCatalog, submitEnquiryTransaction } from '../lib/leadEngine.ts';
import type {
  AllocationStateRecord,
  LeadSubmissionResult,
  ProviderRecord,
  ServiceId,
} from '../lib/types.ts';
import { useAuth } from '../components/AuthContext.tsx';
import type { AppRoute } from '../components/Navbar.tsx';

interface RequestServicePageProps {
  onNavigate: (path: AppRoute) => void;
}

export function RequestServicePage({ onNavigate }: RequestServicePageProps) {
  const { isAdmin, signIn, signInLoading } = useAuth();

  const [customerName, setCustomerName] = useState('');
  const [mobile, setMobile] = useState('');
  const [city, setCity] = useState('');
  const [serviceId, setServiceId] = useState<ServiceId | ''>('');
  const [description, setDescription] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<LeadSubmissionResult | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [seedMessage, setSeedMessage] = useState<string | null>(null);

  const [providers, setProviders] = useState<ProviderRecord[]>([]);
  const [allocationStates, setAllocationStates] = useState<AllocationStateRecord[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [dbError, setDbError] = useState<string | null>(null);

  useEffect(() => {
    const provQuery = query(
      collection(db, 'providers'),
      where('id', 'in', PROVIDER_IDS)
    );
    const unsubProv = onSnapshot(
      provQuery,
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as ProviderRecord)
          .sort((a, b) => a.id.localeCompare(b.id));
        setProviders(list);
        setLoadingMeta(false);
      },
      (err) => {
        setLoadingMeta(false);
        setDbError('Unable to sync live provider availability. Please check your connection and try again.');
        try {
          handleFirestoreError(err, OperationType.LIST, 'providers');
        } catch {
          // Logged via handleFirestoreError; surfaced in dbError banner.
        }
      }
    );

    const stateQuery = query(
      collection(db, 'allocationState'),
      where('serviceId', 'in', SERVICE_IDS)
    );
    const unsubState = onSnapshot(
      stateQuery,
      (snap) => {
        setAllocationStates(snap.docs.map((d) => d.data() as AllocationStateRecord));
      },
      (err) => {
        setDbError('Unable to sync service allocation state.');
        try {
          handleFirestoreError(err, OperationType.LIST, 'allocationState');
        } catch {
          // Logged via handleFirestoreError; surfaced in dbError banner.
        }
      }
    );

    return () => {
      unsubProv();
      unsubState();
    };
  }, []);

  const handleSeed = async () => {
    setSeeding(true);
    setSeedMessage(null);
    try {
      const { createdCount } = await seedInitialCatalog();
      setSeedMessage(
        createdCount > 0
          ? `Initialized ${createdCount} service, provider, and cursor records.`
          : 'Services and providers are already initialized.'
      );
    } catch (err) {
      setSeedMessage(
        err instanceof Error ? err.message : 'Unable to initialize catalog.'
      );
    } finally {
      setSeeding(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setResult(null);

    if (!serviceId) {
      setResult({
        ok: false,
        errorCode: 'VALIDATION_ERROR',
        message: 'Please select a Service Type before submitting your enquiry.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitEnquiryTransaction({
        customerName,
        mobile,
        city,
        serviceId,
        description,
      });
      setResult(res);
      if (res.ok) {
        setCustomerName('');
        setMobile('');
        setCity('');
        setServiceId('');
        setDescription('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const providersById = new Map(providers.map((p) => [p.id, p]));
  const stateByService = new Map(allocationStates.map((s) => [s.serviceId, s]));

  const computeServiceAvailability = (sid: ServiceId) => {
    const rule = SERVICE_RULES[sid];
    const mandatoryReady = rule.mandatoryProviderIds.every((pid) => {
      const p = providersById.get(pid);
      return p ? p.isActive && p.remainingQuota > 0 : false;
    });
    const rotationReadyCount = rule.rotationProviderIds.filter((pid) => {
      const p = providersById.get(pid);
      return p ? p.isActive && p.remainingQuota > 0 : false;
    }).length;
    const ready = mandatoryReady && rotationReadyCount >= rule.requiredRotationCount;
    return { mandatoryReady, rotationReadyCount, needed: rule.requiredRotationCount, ready };
  };

  const needsSeed = !loadingMeta && providers.length === 0;

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <div className="mb-8">
        <h1 className="text-3xl font-semibold tracking-tight text-ink">
          Request a Service
        </h1>
        <p className="mt-2 text-base text-ink-secondary max-w-2xl">
          Submit a customer enquiry below. Valid requests are recorded atomically and
          distributed to three eligible service providers using mandatory and fair
          rotation rules.
        </p>
      </div>

      {dbError && (
        <div
          role="alert"
          className="mb-6 bg-[#fef2f2] border border-[#fecaca] rounded-md px-4 py-3 text-sm text-[#7f1d1d]"
        >
          {dbError}
        </div>
      )}

      {needsSeed && (
        <div className="mb-8 bg-surface border border-line rounded-md p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-ink">
              Initial setup required
            </h2>
            <p className="text-sm text-ink-secondary mt-1">
              The 3 services and 8 providers (monthly quota of 10 each) have not been
              initialized yet.
            </p>
          </div>
          {isAdmin ? (
            <button
              type="button"
              onClick={() => void handleSeed()}
              disabled={seeding}
              className="px-4 py-2 text-sm font-medium text-white bg-brand rounded-md hover:bg-brand-hover disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {seeding ? 'Initializing...' : 'Initialize Services & Providers'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void signIn()}
              disabled={signInLoading}
              className="px-4 py-2 text-sm font-medium text-white bg-brand rounded-md hover:bg-brand-hover disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              Sign in as Admin to Initialize
            </button>
          )}
        </div>
      )}

      {seedMessage && (
        <div className="mb-6 bg-surface border border-line rounded-md px-4 py-3 text-sm text-ink-secondary">
          {seedMessage}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Enquiry Form */}
        <section className="lg:col-span-7 bg-surface border border-line rounded-md p-6 sm:p-8">
          <div className="pb-5 mb-6 border-b border-line flex items-baseline justify-between gap-4">
            <h2 className="text-lg font-semibold text-ink">Customer Enquiry Details</h2>
            <span className="text-xs text-ink-muted whitespace-nowrap">
              All fields required
            </span>
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5" noValidate>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label
                  htmlFor="customerName"
                  className="block text-sm font-medium text-ink mb-1.5"
                >
                  Customer Name
                </label>
                <input
                  id="customerName"
                  name="customerName"
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="e.g. Rohan Kulkarni"
                  maxLength={120}
                  required
                  className="w-full px-3.5 py-2.5 text-sm bg-surface border border-line-strong rounded-md text-ink placeholder:text-ink-muted focus:border-brand transition-colors"
                />
              </div>

              <div>
                <label
                  htmlFor="mobile"
                  className="block text-sm font-medium text-ink mb-1.5"
                >
                  Mobile Number
                </label>
                <input
                  id="mobile"
                  name="mobile"
                  type="tel"
                  inputMode="numeric"
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value)}
                  placeholder="10-digit number (e.g. 9999999999)"
                  maxLength={15}
                  required
                  className="w-full px-3.5 py-2.5 text-sm font-mono tabular-nums bg-surface border border-line-strong rounded-md text-ink placeholder:text-ink-muted placeholder:font-sans focus:border-brand transition-colors"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label
                  htmlFor="city"
                  className="block text-sm font-medium text-ink mb-1.5"
                >
                  City
                </label>
                <input
                  id="city"
                  name="city"
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="e.g. Bengaluru"
                  maxLength={80}
                  required
                  className="w-full px-3.5 py-2.5 text-sm bg-surface border border-line-strong rounded-md text-ink placeholder:text-ink-muted focus:border-brand transition-colors"
                />
              </div>

              <div>
                <label
                  htmlFor="serviceId"
                  className="block text-sm font-medium text-ink mb-1.5"
                >
                  Service Type
                </label>
                <select
                  id="serviceId"
                  name="serviceId"
                  value={serviceId}
                  onChange={(e) => setServiceId(e.target.value as ServiceId | '')}
                  required
                  className="w-full px-3.5 py-2.5 text-sm bg-surface border border-line-strong rounded-md text-ink focus:border-brand transition-colors"
                >
                  <option value="">Select a service...</option>
                  <option value="service-1">Service 1</option>
                  <option value="service-2">Service 2</option>
                  <option value="service-3">Service 3</option>
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="description"
                className="block text-sm font-medium text-ink mb-1.5"
              >
                Description of the Requirement
              </label>
              <textarea
                id="description"
                name="description"
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe scope, timeline, budget, or specific requirements..."
                maxLength={1000}
                required
                className="w-full px-3.5 py-2.5 text-sm bg-surface border border-line-strong rounded-md text-ink placeholder:text-ink-muted focus:border-brand transition-colors resize-y"
              />
              <p className="mt-1.5 text-xs text-ink-muted tabular-nums">
                {description.length} / 1000 characters · Duplicate mobile + same service
                enquiries are blocked at the database layer.
              </p>
            </div>

            {result && (
              <div
                role="status"
                className={`p-4 rounded-md border text-sm ${
                  result.ok && result.status === 'distributed'
                    ? 'bg-[#f0fdf4] border-[#bbf7d0] text-[#14532d]'
                    : result.ok && result.status === 'pending_allocation'
                      ? 'bg-[#fffbeb] border-[#fde68a] text-[#78350f]'
                      : 'bg-[#fef2f2] border-[#fecaca] text-[#7f1d1d]'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  {result.ok && result.status === 'distributed' ? (
                    <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-[#15803d]" />
                  ) : result.ok && result.status === 'pending_allocation' ? (
                    <Clock className="w-4 h-4 mt-0.5 shrink-0 text-[#b45309]" />
                  ) : (
                    <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[#b91c1c]" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">
                      {result.ok && result.status === 'distributed'
                        ? 'Enquiry submitted and distributed'
                        : result.ok && result.status === 'pending_allocation'
                          ? 'Enquiry saved as pending allocation'
                          : result.errorCode === 'DUPLICATE_ENQUIRY'
                            ? 'Duplicate enquiry rejected'
                            : 'Submission failed'}
                    </p>
                    <p className="mt-1 leading-relaxed">{result.message}</p>
                    {result.ok &&
                      result.assignedProviders &&
                      result.assignedProviders.length > 0 && (
                        <div className="mt-3 pt-3 border-t border-[#bbf7d0] flex flex-wrap gap-x-5 gap-y-1 text-xs">
                          {result.assignedProviders.map((p) => (
                            <span key={p.id}>
                              <strong className="font-semibold">{p.name}</strong> ·{' '}
                              {p.role === 'mandatory' ? 'Mandatory' : 'Rotation'}
                            </span>
                          ))}
                        </div>
                      )}
                    {result.ok && result.leadId && (
                      <div className="mt-3 flex flex-wrap items-center gap-4 text-xs">
                        <span className="font-mono tabular-nums opacity-80">
                          ID: {result.leadId}
                        </span>
                        <button
                          type="button"
                          onClick={() => onNavigate('/dashboard')}
                          className="underline font-medium"
                        >
                          View in provider dashboard
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="pt-2 flex flex-wrap items-center justify-between gap-4">
              <button
                type="submit"
                disabled={submitting}
                className="px-6 py-2.5 text-sm font-medium text-white bg-brand rounded-md hover:bg-brand-hover disabled:opacity-60 transition-colors"
              >
                {submitting ? 'Submitting and distributing...' : 'Submit Enquiry'}
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/dashboard')}
                className="text-sm font-medium text-ink-secondary hover:text-ink underline underline-offset-4"
              >
                Open live dashboard
              </button>
            </div>
          </form>
        </section>

        {/* Allocation Rules & Live Eligibility */}
        <aside className="lg:col-span-5 bg-surface border border-line rounded-md p-6 sm:p-7">
          <div className="pb-4 mb-5 border-b border-line">
            <h2 className="text-base font-semibold text-ink">
              Distribution Rules & Eligibility
            </h2>
            <p className="mt-1 text-xs text-ink-muted">
              Every accepted enquiry is delivered atomically to exactly three active
              providers with remaining monthly quota.
            </p>
          </div>

          <div className="divide-y divide-line">
            {SERVICE_IDS.map((sid) => {
              const rule = SERVICE_RULES[sid];
              const avail = computeServiceAvailability(sid);
              const state = stateByService.get(sid);

              return (
                <div key={sid} className="py-4 first:pt-0 last:pb-0">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="text-sm font-semibold text-ink">{rule.name}</h3>
                    {providers.length > 0 && (
                      <span
                        className={`text-xs font-medium ${
                          avail.ready ? 'text-[#15803d]' : 'text-[#b45309]'
                        }`}
                      >
                        {avail.ready ? 'Ready' : 'Will queue pending'}
                      </span>
                    )}
                  </div>

                  <dl className="mt-2 space-y-1 text-xs text-ink-secondary">
                    <div className="flex justify-between gap-4">
                      <dt className="text-ink-muted">Mandatory</dt>
                      <dd className="text-right font-medium text-ink">
                        {rule.mandatoryProviderIds
                          .map((pid) => pid.replace('provider-', 'Provider '))
                          .join(' and ')}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-ink-muted">
                        Rotation ({rule.requiredRotationCount} needed)
                      </dt>
                      <dd className="text-right">
                        {rule.rotationProviderIds
                          .map((pid) => pid.replace('provider-', 'P'))
                          .join(', ')}
                      </dd>
                    </div>
                    {providers.length > 0 && (
                      <div className="flex justify-between gap-4 tabular-nums">
                        <dt className="text-ink-muted">Eligible pool</dt>
                        <dd className="font-mono text-ink">
                          {avail.rotationReadyCount}/{rule.rotationProviderIds.length}{' '}
                          available · cursor {state?.lastCursorIndex ?? 0}
                        </dd>
                      </div>
                    )}
                  </dl>
                </div>
              );
            })}
          </div>

          <div className="mt-6 pt-5 border-t border-line text-xs text-ink-secondary space-y-1.5">
            <p className="font-semibold text-ink">Enforced invariants</p>
            <p>Duplicate mobile + service enquiries are rejected atomically.</p>
            <p>Same mobile submitting a different service is allowed.</p>
            <p>Inactive or quota-exhausted mandatory providers queue leads as pending.</p>
          </div>
        </aside>
      </div>
    </main>
  );
}
