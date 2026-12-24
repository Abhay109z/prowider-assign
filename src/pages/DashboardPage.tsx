import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { RefreshCw, Search } from 'lucide-react';
import { db } from '../lib/firebase.ts';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors.ts';
import { PROVIDER_IDS, SERVICE_IDS, SERVICE_RULES } from '../lib/constants.ts';
import {
  retryNotification,
  retryPendingAllocation,
  seedInitialCatalog,
} from '../lib/leadEngine.ts';
import type {
  LeadAssignmentRecord,
  LeadRecord,
  ProviderRecord,
  ServiceId,
} from '../lib/types.ts';
import { useAuth } from '../components/AuthContext.tsx';
import type { AppRoute } from '../components/Navbar.tsx';

const PAGE_SIZE = 5;

function formatDate(ts: { toDate?: () => Date } | null | undefined): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(ts.toDate());
  } catch {
    return '—';
  }
}

interface DashboardPageProps {
  onNavigate: (path: AppRoute) => void;
}

export function DashboardPage({ onNavigate }: DashboardPageProps) {
  const { isAdmin, signIn, signInLoading } = useAuth();

  const [providers, setProviders] = useState<ProviderRecord[]>([]);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [assignments, setAssignments] = useState<LeadAssignmentRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [searchQuery, setSearchQuery] = useState('');
  const [serviceFilter, setServiceFilter] = useState<'all' | ServiceId>('all');
  const [selectedProviderFilter, setSelectedProviderFilter] = useState<'all' | string>('all');
  const [pageByProvider, setPageByProvider] = useState<Record<string, number>>({});

  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [dbError, setDbError] = useState<string | null>(null);
  const [syncReady, setSyncReady] = useState(false);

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
        setLoading(false);
        setSyncReady(true);
        setDbError(null);
      },
      (err) => {
        setLoading(false);
        setSyncReady(false);
        setDbError('Unable to load live provider data. Check network connection or refresh.');
        try {
          handleFirestoreError(err, OperationType.LIST, 'providers');
        } catch {
          // Logged via handleFirestoreError.
        }
      }
    );

    const leadsQuery = query(
      collection(db, 'leads'),
      where('serviceId', 'in', SERVICE_IDS)
    );
    const unsubLeads = onSnapshot(
      leadsQuery,
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as LeadRecord)
          .sort((a, b) => {
            const ta = a.createdAt?.toMillis?.() ?? Date.now();
            const tb = b.createdAt?.toMillis?.() ?? Date.now();
            return tb - ta;
          });
        setLeads(list);
      },
      (err) => {
        setDbError('Unable to sync live enquiries.');
        try {
          handleFirestoreError(err, OperationType.LIST, 'leads');
        } catch {
          // Logged via handleFirestoreError.
        }
      }
    );

    const assignQuery = query(
      collection(db, 'leadAssignments'),
      where('serviceId', 'in', SERVICE_IDS)
    );
    const unsubAssign = onSnapshot(
      assignQuery,
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as LeadAssignmentRecord)
          .sort((a, b) => {
            const ta = a.assignedAt?.toMillis?.() ?? Date.now();
            const tb = b.assignedAt?.toMillis?.() ?? Date.now();
            return tb - ta;
          });
        setAssignments(list);
      },
      (err) => {
        setDbError('Unable to sync live provider lead assignments.');
        try {
          handleFirestoreError(err, OperationType.LIST, 'leadAssignments');
        } catch {
          // Logged via handleFirestoreError.
        }
      }
    );

    return () => {
      unsubProv();
      unsubLeads();
      unsubAssign();
    };
  }, []);

  const assignmentsByProvider = useMemo(() => {
    const map = new Map<string, LeadAssignmentRecord[]>();
    const q = searchQuery.trim().toLowerCase();

    for (const a of assignments) {
      if (serviceFilter !== 'all' && a.serviceId !== serviceFilter) continue;
      if (q) {
        const hay = `${a.customerName} ${a.mobile} ${a.city} ${a.serviceName} ${a.description}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const bucket = map.get(a.providerId) ?? [];
      bucket.push(a);
      map.set(a.providerId, bucket);
    }
    return map;
  }, [assignments, searchQuery, serviceFilter]);

  const pendingLeads = useMemo(
    () =>
      leads.filter((l) => {
        if (l.status !== 'pending_allocation') return false;
        if (serviceFilter !== 'all' && l.serviceId !== serviceFilter) return false;
        if (searchQuery.trim()) {
          const q = searchQuery.trim().toLowerCase();
          return `${l.customerName} ${l.mobile} ${l.city} ${l.serviceName} ${l.description} ${l.pendingReason}`
            .toLowerCase()
            .includes(q);
        }
        return true;
      }),
    [leads, serviceFilter, searchQuery]
  );

  const stats = useMemo(() => {
    const distributed = leads.filter((l) => l.status === 'distributed').length;
    const pending = leads.filter((l) => l.status === 'pending_allocation').length;
    const remainingCapacity = providers.reduce((sum, p) => sum + (p.remainingQuota || 0), 0);
    const totalCapacity = providers.reduce((sum, p) => sum + (p.monthlyQuota || 0), 0);
    const failedNotifs = assignments.filter((a) => a.notificationStatus === 'failed').length;
    return { total: leads.length, distributed, pending, remainingCapacity, totalCapacity, failedNotifs };
  }, [leads, providers, assignments]);

  const visibleProviders = useMemo(() => {
    return providers.filter((p) => {
      if (selectedProviderFilter !== 'all' && p.id !== selectedProviderFilter) return false;
      if (serviceFilter !== 'all' && !p.serviceIds.includes(serviceFilter)) return false;
      return true;
    });
  }, [providers, selectedProviderFilter, serviceFilter]);

  const handleSeed = async () => {
    setActionBusyId('seed');
    setBannerMessage(null);
    try {
      const { createdCount } = await seedInitialCatalog();
      setBannerMessage(
        createdCount > 0
          ? `Initialized ${createdCount} catalog records.`
          : 'Catalog is already initialized.'
      );
    } catch (err) {
      setBannerMessage(err instanceof Error ? err.message : 'Initialization failed.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRetryNotification = async (assignment: LeadAssignmentRecord) => {
    setActionBusyId(assignment.id);
    setBannerMessage(null);
    try {
      await retryNotification(assignment);
      setBannerMessage(
        `Notification retried and delivered for ${assignment.providerName} (${assignment.customerName}). No duplicate assignment created.`
      );
    } catch (err) {
      setBannerMessage(err instanceof Error ? err.message : 'Retry failed.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRetryPending = async (lead: LeadRecord) => {
    setActionBusyId(lead.id);
    setBannerMessage(null);
    try {
      const res = await retryPendingAllocation(lead);
      setBannerMessage(res.message);
    } finally {
      setActionBusyId(null);
    }
  };

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-8">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-ink">
            Provider Dashboard
          </h1>
          <p className="mt-2 text-base text-ink-secondary">
            Live view of all eight providers, monthly quotas, and delivered leads.
            Updates arrive automatically without refreshing.
          </p>
          <p className="mt-1 text-xs text-ink-muted">
            {dbError
              ? 'Live sync unavailable'
              : syncReady
                ? 'Live sync active'
                : 'Connecting to database...'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('/request-service')}
          className="px-4 py-2 text-sm font-medium text-white bg-brand rounded-md hover:bg-brand-hover transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          New Enquiry
        </button>
      </div>

      {/* KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 bg-surface border border-line rounded-md divide-y sm:divide-y-0 sm:divide-x divide-line mb-8">
        <div className="p-5">
          <p className="text-xs text-ink-muted">Total Enquiries</p>
          <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-ink">
            {stats.total}
          </p>
          <p className="mt-1 text-xs text-ink-secondary tabular-nums">
            {stats.distributed} distributed · {stats.pending} pending
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs text-ink-muted">Active Assignments</p>
          <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-ink">
            {assignments.length}
          </p>
          <p className="mt-1 text-xs text-ink-secondary tabular-nums">
            3 deliveries per distributed lead
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs text-ink-muted">Remaining Network Quota</p>
          <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-ink">
            {stats.remainingCapacity}
            <span className="text-sm font-normal text-ink-muted">
              {' '}
              / {stats.totalCapacity || 80}
            </span>
          </p>
          <p className="mt-1 text-xs text-ink-secondary tabular-nums">
            {providers.filter((p) => p.isActive).length} of {providers.length || 8} providers active
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs text-ink-muted">Exceptions</p>
          <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-ink">
            {stats.pending + stats.failedNotifs}
          </p>
          <p className="mt-1 text-xs text-ink-secondary tabular-nums">
            {stats.failedNotifs} failed notifications
          </p>
        </div>
      </section>

      {dbError && (
        <div
          role="alert"
          className="mb-6 bg-[#fef2f2] border border-[#fecaca] rounded-md px-4 py-3 text-sm text-[#7f1d1d]"
        >
          {dbError}
        </div>
      )}

      {bannerMessage && (
        <div
          role="status"
          className="mb-6 bg-surface border border-line rounded-md px-4 py-3 flex items-center justify-between gap-4 text-sm text-ink"
        >
          <span>{bannerMessage}</span>
          <button
            type="button"
            onClick={() => setBannerMessage(null)}
            className="text-xs text-ink-muted hover:text-ink"
          >
            Dismiss
          </button>
        </div>
      )}

      {!loading && providers.length === 0 && (
        <div className="mb-8 bg-surface border border-line rounded-md p-8 text-center">
          <h2 className="text-lg font-semibold text-ink">No providers configured yet</h2>
          <p className="mt-2 text-sm text-ink-secondary max-w-md mx-auto">
            Initialize the 3 services and 8 providers with a monthly quota of 10 each to
            start accepting and distributing leads.
          </p>
          <div className="mt-5">
            {isAdmin ? (
              <button
                type="button"
                onClick={() => void handleSeed()}
                disabled={actionBusyId === 'seed'}
                className="px-5 py-2.5 text-sm font-medium text-white bg-brand rounded-md hover:bg-brand-hover disabled:opacity-60"
              >
                {actionBusyId === 'seed'
                  ? 'Initializing...'
                  : 'Initialize Services & Providers'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void signIn()}
                disabled={signInLoading}
                className="px-5 py-2.5 text-sm font-medium text-white bg-brand rounded-md hover:bg-brand-hover disabled:opacity-60"
              >
                Sign in as Admin to Initialize
              </button>
            )}
          </div>
        </div>
      )}

      {/* Search & Filters */}
      {providers.length > 0 && (
        <section className="mb-6 flex flex-col lg:flex-row lg:items-center gap-4">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPageByProvider({});
              }}
              placeholder="Search customer, mobile, city, or requirement..."
              aria-label="Search leads"
              className="w-full pl-9 pr-3.5 py-2 text-sm bg-surface border border-line-strong rounded-md text-ink placeholder:text-ink-muted focus:border-brand"
            />
          </div>

          <div
            className="flex flex-wrap items-center gap-1 p-1 bg-surface-muted rounded-md border border-line"
            role="tablist"
            aria-label="Filter by service"
          >
            {(['all', 'service-1', 'service-2', 'service-3'] as const).map((sid) => {
              const active = serviceFilter === sid;
              return (
                <button
                  key={sid}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setServiceFilter(sid);
                    setPageByProvider({});
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-sm whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-surface text-ink border border-line'
                      : 'text-ink-secondary hover:text-ink border border-transparent'
                  }`}
                >
                  {sid === 'all' ? 'All Services' : SERVICE_RULES[sid].name}
                </button>
              );
            })}
          </div>

          <select
            value={selectedProviderFilter}
            onChange={(e) => setSelectedProviderFilter(e.target.value)}
            aria-label="Filter by provider"
            className="px-3 py-2 text-sm bg-surface border border-line-strong rounded-md text-ink focus:border-brand"
          >
            <option value="all">All 8 Providers</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.remainingQuota} left)
              </option>
            ))}
          </select>
        </section>
      )}

      {/* Pending Allocations Queue */}
      {pendingLeads.length > 0 && (
        <section className="mb-8 bg-surface border border-[#fde68a] rounded-md overflow-hidden">
          <div className="px-5 py-3.5 bg-[#fffbeb] border-b border-[#fde68a] flex items-center justify-between gap-4">
            <h2 className="text-sm font-semibold text-[#78350f]">
              Pending Lead Allocations ({pendingLeads.length})
            </h2>
            <span className="text-xs text-[#92400e]">
              Held safely to prevent rule violations
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead>
                <tr className="border-b border-line text-xs text-ink-muted">
                  <th className="py-2.5 px-5 font-medium">Customer</th>
                  <th className="py-2.5 px-4 font-medium">Mobile</th>
                  <th className="py-2.5 px-4 font-medium">Service</th>
                  <th className="py-2.5 px-4 font-medium">Reason</th>
                  <th className="py-2.5 px-4 font-medium">Submitted</th>
                  {isAdmin && <th className="py-2.5 px-5 font-medium text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {pendingLeads.map((lead) => (
                  <tr key={lead.id} className="hover:bg-canvas/50">
                    <td className="py-3 px-5 font-medium text-ink">{lead.customerName}</td>
                    <td className="py-3 px-4 font-mono tabular-nums text-ink-secondary">
                      {lead.mobile}
                    </td>
                    <td className="py-3 px-4 text-ink-secondary">{lead.serviceName}</td>
                    <td className="py-3 px-4 text-[#92400e] max-w-md">{lead.pendingReason}</td>
                    <td className="py-3 px-4 text-xs text-ink-muted whitespace-nowrap">
                      {formatDate(lead.createdAt)}
                    </td>
                    {isAdmin && (
                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => void handleRetryPending(lead)}
                          disabled={actionBusyId === lead.id}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-brand bg-brand-tint border border-line rounded-md hover:border-brand disabled:opacity-50"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          Retry
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Provider Sections */}
      {loading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-36 bg-surface border border-line rounded-md animate-pulse"
            />
          ))}
        </div>
      ) : (
        <div className="space-y-6">
          {visibleProviders.map((provider) => {
            const rows = assignmentsByProvider.get(provider.id) ?? [];
            const currentPage = pageByProvider[provider.id] ?? 1;
            const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
            const safePage = Math.min(currentPage, totalPages);
            const pagedRows = rows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
            const pctUsed =
              provider.monthlyQuota > 0
                ? Math.min(100, Math.round((provider.leadsReceived / provider.monthlyQuota) * 100))
                : 0;

            return (
              <section
                key={provider.id}
                className="bg-surface border border-line rounded-md overflow-hidden"
              >
                {/* Provider header */}
                <div className="px-5 py-4 border-b border-line flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <h2 className="text-base font-semibold text-ink">
                        {provider.name}
                      </h2>
                      <span className="text-xs text-ink-muted">
                        {provider.serviceIds
                          .map((sid) => SERVICE_RULES[sid]?.name ?? sid)
                          .join(' · ')}
                      </span>
                      <span
                        className={`text-xs font-medium ${
                          provider.isActive ? 'text-[#15803d]' : 'text-[#b91c1c]'
                        }`}
                      >
                        {provider.isActive ? 'Active' : 'Inactive'}
                      </span>
                      {provider.subscriptionStatus !== 'active' && (
                        <span className="text-xs font-medium text-[#b45309]">
                          {provider.subscriptionStatus === 'pending_payment'
                            ? 'Pending payment'
                            : 'Payment past due'}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Quota summary */}
                  <div className="flex flex-wrap items-center gap-6 shrink-0">
                    <div className="flex items-center gap-5 text-xs tabular-nums">
                      <div>
                        <span className="text-ink-muted">Quota </span>
                        <span className="font-mono font-semibold text-ink">
                          {provider.monthlyQuota}
                        </span>
                      </div>
                      <div>
                        <span className="text-ink-muted">Received </span>
                        <span className="font-mono font-semibold text-ink">
                          {provider.leadsReceived}
                        </span>
                      </div>
                      <div>
                        <span className="text-ink-muted">Remaining </span>
                        <span
                          className={`font-mono font-semibold ${
                            provider.remainingQuota === 0
                              ? 'text-[#b91c1c]'
                              : provider.remainingQuota <= 2
                                ? 'text-[#b45309]'
                                : 'text-[#15803d]'
                          }`}
                        >
                          {provider.remainingQuota}
                        </span>
                      </div>
                    </div>
                    <div
                      className="w-28 h-1.5 bg-surface-muted rounded-sm overflow-hidden"
                      aria-label={`${pctUsed}% quota used`}
                    >
                      <div
                        className={`h-full transition-all ${
                          provider.remainingQuota === 0
                            ? 'bg-[#b91c1c]'
                            : provider.remainingQuota <= 2
                              ? 'bg-[#b45309]'
                              : 'bg-brand'
                        }`}
                        style={{ width: `${pctUsed}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Received Leads Table */}
                {pagedRows.length === 0 ? (
                  <div className="px-5 py-6 text-sm text-ink-muted">
                    {searchQuery || serviceFilter !== 'all'
                      ? 'No received leads match the current search or service filter.'
                      : 'No leads received yet. Submit an enquiry to see it appear here automatically.'}
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead>
                          <tr className="border-b border-line bg-canvas/50 text-xs text-ink-muted">
                            <th className="py-2.5 px-5 font-medium">Customer</th>
                            <th className="py-2.5 px-4 font-medium">Mobile</th>
                            <th className="py-2.5 px-4 font-medium">City</th>
                            <th className="py-2.5 px-4 font-medium">Service</th>
                            <th className="py-2.5 px-4 font-medium">Description</th>
                            <th className="py-2.5 px-4 font-medium">Role</th>
                            <th className="py-2.5 px-4 font-medium">Notification</th>
                            <th className="py-2.5 px-5 font-medium">Received</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {pagedRows.map((row) => (
                            <tr key={row.id} className="hover:bg-canvas/40">
                              <td className="py-3 px-5 font-medium text-ink whitespace-nowrap">
                                {row.customerName}
                              </td>
                              <td className="py-3 px-4 font-mono tabular-nums text-ink-secondary whitespace-nowrap">
                                {row.mobile}
                              </td>
                              <td className="py-3 px-4 text-ink-secondary whitespace-nowrap">
                                {row.city}
                              </td>
                              <td className="py-3 px-4 text-ink-secondary whitespace-nowrap">
                                {row.serviceName}
                              </td>
                              <td className="py-3 px-4 text-ink-secondary max-w-xs truncate" title={row.description}>
                                {row.description}
                              </td>
                              <td className="py-3 px-4 text-xs text-ink-muted whitespace-nowrap">
                                {row.allocationRole === 'mandatory' ? 'Mandatory' : 'Rotation'}
                              </td>
                              <td className="py-3 px-4 text-xs whitespace-nowrap">
                                {row.notificationStatus === 'sent' ? (
                                  <span className="text-[#15803d] font-medium">Sent</span>
                                ) : (
                                  <div className="flex items-center gap-2">
                                    <span className="text-[#b91c1c] font-medium">
                                      Failed
                                    </span>
                                    {isAdmin && (
                                      <button
                                        type="button"
                                        onClick={() => void handleRetryNotification(row)}
                                        disabled={actionBusyId === row.id}
                                        className="text-brand underline hover:text-brand-hover disabled:opacity-50"
                                      >
                                        Retry
                                      </button>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="py-3 px-5 text-xs text-ink-muted whitespace-nowrap tabular-nums">
                                {formatDate(row.assignedAt)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {totalPages > 1 && (
                      <div className="px-5 py-3 border-t border-line flex items-center justify-between text-xs text-ink-muted">
                        <span className="tabular-nums">
                          Showing {(safePage - 1) * PAGE_SIZE + 1}–
                          {Math.min(safePage * PAGE_SIZE, rows.length)} of {rows.length}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={safePage <= 1}
                            onClick={() =>
                              setPageByProvider((prev) => ({
                                ...prev,
                                [provider.id]: safePage - 1,
                              }))
                            }
                            className="px-2.5 py-1 border border-line rounded-sm bg-surface text-ink disabled:opacity-40"
                          >
                            Previous
                          </button>
                          <span className="tabular-nums">
                            {safePage} / {totalPages}
                          </span>
                          <button
                            type="button"
                            disabled={safePage >= totalPages}
                            onClick={() =>
                              setPageByProvider((prev) => ({
                                ...prev,
                                [provider.id]: safePage + 1,
                              }))
                            }
                            className="px-2.5 py-1 border border-line rounded-sm bg-surface text-ink disabled:opacity-40"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </section>
            );
          })}
        </div>
      )}
    </main>
  );
}
