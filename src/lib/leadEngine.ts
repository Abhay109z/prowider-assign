import {
  doc,
  runTransaction,
  serverTimestamp,
  writeBatch,
  getDoc,
  updateDoc,
  increment,
} from 'firebase/firestore';
import { z } from 'zod';
import { db } from './firebase.ts';
import { handleFirestoreError, OperationType } from './firestoreErrors.ts';
import {
  DEFAULT_MONTHLY_QUOTA,
  PROVIDER_SEEDS,
  SERVICE_IDS,
  SERVICE_RULES,
} from './constants.ts';
import type {
  AllocationRole,
  AllocationStateRecord,
  EnquiryInput,
  LeadAssignmentRecord,
  LeadRecord,
  LeadSubmissionResult,
  ProviderRecord,
  ServiceId,
} from './types.ts';

export const enquirySchema = z.object({
  customerName: z.string().trim().min(2, 'Customer name must be at least 2 characters.').max(120),
  mobile: z
    .string()
    .trim()
    .transform((v) => v.replace(/\D/g, ''))
    .refine((v) => /^[0-9]{10}$/.test(v), 'Enter a valid 10-digit mobile number.'),
  city: z.string().trim().min(2, 'City must be at least 2 characters.').max(80),
  serviceId: z.enum(['service-1', 'service-2', 'service-3'], {
    message: 'Please select a service type.',
  }),
  description: z
    .string()
    .trim()
    .min(5, 'Description must be at least 5 characters.')
    .max(1000, 'Description must be under 1000 characters.'),
  simulateNotificationFailure: z.boolean().optional(),
});

function generateId(prefix: string): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 10)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}_${Date.now()}_${randomPart}`;
}

/**
 * Seeds the 3 services, 8 providers (quota = 10), and 3 persistent allocation cursors.
 * Safe to invoke repeatedly: only creates missing documents without wiping existing leads.
 */
export async function seedInitialCatalog(): Promise<{ createdCount: number }> {
  try {
    const batch = writeBatch(db);
    let createdCount = 0;

    for (const serviceId of SERVICE_IDS) {
      const rule = SERVICE_RULES[serviceId];
      const serviceRef = doc(db, 'services', serviceId);
      const serviceSnap = await getDoc(serviceRef);
      if (!serviceSnap.exists()) {
        batch.set(serviceRef, {
          id: rule.id,
          name: rule.name,
          description: rule.description,
          mandatoryProviderIds: rule.mandatoryProviderIds,
          rotationProviderIds: rule.rotationProviderIds,
          createdAt: serverTimestamp(),
        });
        createdCount += 1;
      }

      const stateRef = doc(db, 'allocationState', serviceId);
      const stateSnap = await getDoc(stateRef);
      if (!stateSnap.exists()) {
        batch.set(stateRef, {
          serviceId,
          lastCursorIndex: 0,
          totalDistributed: 0,
          totalPending: 0,
          updatedAt: serverTimestamp(),
        });
        createdCount += 1;
      }
    }

    for (const seed of PROVIDER_SEEDS) {
      const provRef = doc(db, 'providers', seed.id);
      const provSnap = await getDoc(provRef);
      if (!provSnap.exists()) {
        batch.set(provRef, {
          id: seed.id,
          name: seed.name,
          serviceIds: seed.serviceIds,
          monthlyQuota: DEFAULT_MONTHLY_QUOTA,
          leadsReceived: 0,
          remainingQuota: DEFAULT_MONTHLY_QUOTA,
          isActive: true,
          subscriptionStatus: 'active',
          updatedAt: serverTimestamp(),
        });
        createdCount += 1;
      }
    }

    if (createdCount > 0) {
      await batch.commit();
    }

    return { createdCount };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'services/providers');
  }
}

class DuplicateEnquiryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DuplicateEnquiryError';
  }
}

class CatalogMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogMissingError';
  }
}

function selectProvidersForService(
  serviceId: ServiceId,
  providersById: Map<string, ProviderRecord>,
  lastCursorIndex: number
):
  | {
      eligible: true;
      selected: Array<{ provider: ProviderRecord; role: AllocationRole }>;
      nextCursorIndex: number;
    }
  | { eligible: false; reason: string } {
  const rule = SERVICE_RULES[serviceId];
  const selected: Array<{ provider: ProviderRecord; role: AllocationRole }> = [];
  const pickedIds = new Set<string>();

  // 1. Validate every mandatory provider first — never silently violate allocation rules.
  for (const mandatoryId of rule.mandatoryProviderIds) {
    const provider = providersById.get(mandatoryId);
    if (!provider) {
      return {
        eligible: false,
        reason: `Mandatory provider ${mandatoryId} is missing from the database.`,
      };
    }
    if (!provider.isActive) {
      return {
        eligible: false,
        reason: `Mandatory provider ${provider.name} is currently inactive for ${rule.name}.`,
      };
    }
    if (provider.remainingQuota <= 0 || provider.leadsReceived >= provider.monthlyQuota) {
      return {
        eligible: false,
        reason: `Mandatory provider ${provider.name} has exhausted monthly quota (${provider.leadsReceived}/${provider.monthlyQuota}).`,
      };
    }
    selected.push({ provider, role: 'mandatory' });
    pickedIds.add(provider.id);
  }

  // 2. Fair persistent rotation across remaining pool starting from lastCursorIndex.
  const pool = rule.rotationProviderIds;
  const needed = rule.requiredRotationCount;
  const startIdx = pool.length > 0 ? lastCursorIndex % pool.length : 0;
  let stepsAdvanced = 0;

  for (let offset = 0; offset < pool.length && selected.length < 3; offset += 1) {
    const idx = (startIdx + offset) % pool.length;
    const candidateId = pool[idx];
    if (pickedIds.has(candidateId)) continue;
    const provider = providersById.get(candidateId);
    if (!provider || !provider.isActive) continue;
    if (provider.remainingQuota <= 0 || provider.leadsReceived >= provider.monthlyQuota) continue;
    selected.push({ provider, role: 'rotation' });
    pickedIds.add(provider.id);
    stepsAdvanced = offset + 1;
  }

  const rotationPicked = selected.filter((item) => item.role === 'rotation').length;
  if (rotationPicked < needed || selected.length !== 3) {
    return {
      eligible: false,
      reason: `Insufficient eligible rotation providers for ${rule.name}: need ${needed}, found ${rotationPicked} active with remaining quota.`,
    };
  }

  return {
    eligible: true,
    selected,
    nextCursorIndex: lastCursorIndex + Math.max(stepsAdvanced, 1),
  };
}

/**
 * Atomically validates uniqueness ({serviceId}_{mobile}), saves the lead,
 * selects 3 eligible providers via mandatory + persistent rotation rules,
 * decrements quotas, and records assignments inside one Firestore transaction.
 */
export async function submitEnquiryTransaction(
  rawInput: EnquiryInput
): Promise<LeadSubmissionResult> {
  const parsed = enquirySchema.safeParse(rawInput);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || 'Please check all required fields.';
    return {
      ok: false,
      errorCode: 'VALIDATION_ERROR',
      message: firstIssue,
    };
  }

  const input = parsed.data;
  const rule = SERVICE_RULES[input.serviceId];
  const uniqueKeyId = `${input.serviceId}_${input.mobile}`;
  const leadId = generateId('lead');

  try {
    const txResult = await runTransaction(
      db,
      async (tx) => {
        // ---- READ PHASE (must precede all writes) ----
        const uniqueRef = doc(db, 'leadUniqueKeys', uniqueKeyId);
        const stateRef = doc(db, 'allocationState', input.serviceId);
        const allCandidateIds = [
          ...rule.mandatoryProviderIds,
          ...rule.rotationProviderIds,
        ];

        const [uniqueSnap, stateSnap, ...providerSnaps] = await Promise.all([
          tx.get(uniqueRef),
          tx.get(stateRef),
          ...allCandidateIds.map((pid) => tx.get(doc(db, 'providers', pid))),
        ]);

        if (uniqueSnap.exists()) {
          throw new DuplicateEnquiryError(
            `An enquiry from ${input.mobile} for ${rule.name} has already been submitted.`
          );
        }

        if (!stateSnap.exists()) {
          throw new CatalogMissingError(
            'Services and providers have not been initialized yet. Sign in as admin and initialize the catalog first.'
          );
        }

        const providersById = new Map<string, ProviderRecord>();
        for (const snap of providerSnaps) {
          if (snap.exists()) {
            providersById.set(snap.id, snap.data() as ProviderRecord);
          }
        }

        if (providersById.size === 0) {
          throw new CatalogMissingError(
            'Providers have not been initialized yet. Sign in as admin and initialize the catalog first.'
          );
        }

        const stateData = stateSnap.data() as AllocationStateRecord;
        const allocation = selectProvidersForService(
          input.serviceId,
          providersById,
          stateData.lastCursorIndex || 0
        );

        // ---- WRITE PHASE (all atomic) ----
        const leadRef = doc(db, 'leads', leadId);
        tx.set(uniqueRef, {
          leadId,
          serviceId: input.serviceId,
          mobile: input.mobile,
          createdAt: serverTimestamp(),
        });

        if (allocation.eligible) {
          const assignedIds = allocation.selected.map((s) => s.provider.id);

          tx.set(leadRef, {
            id: leadId,
            customerName: input.customerName,
            mobile: input.mobile,
            city: input.city,
            serviceId: input.serviceId,
            serviceName: rule.name,
            description: input.description,
            status: 'distributed',
            pendingReason: '',
            assignedProviderIds: assignedIds,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          for (const item of allocation.selected) {
            const p = item.provider;
            const provRef = doc(db, 'providers', p.id);
            tx.update(provRef, {
              leadsReceived: p.leadsReceived + 1,
              remainingQuota: p.remainingQuota - 1,
              updatedAt: serverTimestamp(),
            });

            const assignmentId = `${leadId}_${p.id}`;
            const assignRef = doc(db, 'leadAssignments', assignmentId);
            const failed = Boolean(input.simulateNotificationFailure);
            tx.set(assignRef, {
              id: assignmentId,
              leadId,
              providerId: p.id,
              providerName: p.name,
              serviceId: input.serviceId,
              serviceName: rule.name,
              customerName: input.customerName,
              mobile: input.mobile,
              city: input.city,
              description: input.description,
              allocationRole: item.role,
              notificationStatus: failed ? 'failed' : 'sent',
              notificationError: failed
                ? 'Simulated SMTP relay timeout — lead saved safely for retry.'
                : '',
              notificationAttempts: 1,
              assignedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }

          tx.update(stateRef, {
            lastCursorIndex: allocation.nextCursorIndex,
            totalDistributed: (stateData.totalDistributed || 0) + 1,
            updatedAt: serverTimestamp(),
          });

          return {
            status: 'distributed' as const,
            assignedProviders: allocation.selected.map((s) => ({
              id: s.provider.id,
              name: s.provider.name,
              role: s.role,
            })),
            pendingReason: '',
            notificationFailed: Boolean(input.simulateNotificationFailure),
          };
        }

        // Pending allocation — no partial deliveries, no quota decremented!
        tx.set(leadRef, {
          id: leadId,
          customerName: input.customerName,
          mobile: input.mobile,
          city: input.city,
          serviceId: input.serviceId,
          serviceName: rule.name,
          description: input.description,
          status: 'pending_allocation',
          pendingReason: allocation.reason,
          assignedProviderIds: [],
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        tx.update(stateRef, {
          totalPending: (stateData.totalPending || 0) + 1,
          updatedAt: serverTimestamp(),
        });

        return {
          status: 'pending_allocation' as const,
          assignedProviders: [],
          pendingReason: allocation.reason,
          notificationFailed: false,
        };
      },
      { maxAttempts: 12 }
    );

    if (txResult.status === 'distributed') {
      const names = txResult.assignedProviders.map((p) => p.name).join(', ');
      return {
        ok: true,
        leadId,
        status: 'distributed',
        serviceId: input.serviceId,
        serviceName: rule.name,
        mobile: input.mobile,
        assignedProviders: txResult.assignedProviders,
        notificationFailed: txResult.notificationFailed,
        message: txResult.notificationFailed
          ? `Lead saved and assigned to ${names}. Simulated email notification failed and is ready to retry.`
          : `Lead submitted and distributed atomically to ${names}.`,
      };
    }

    return {
      ok: true,
      leadId,
      status: 'pending_allocation',
      serviceId: input.serviceId,
      serviceName: rule.name,
      mobile: input.mobile,
      assignedProviders: [],
      pendingReason: txResult.pendingReason,
      message: `Enquiry saved as pending allocation: ${txResult.pendingReason}`,
    };
  } catch (err) {
    if (err instanceof DuplicateEnquiryError) {
      return {
        ok: false,
        errorCode: 'DUPLICATE_ENQUIRY',
        serviceId: input.serviceId,
        mobile: input.mobile,
        message: err.message,
      };
    }
    if (err instanceof CatalogMissingError) {
      return {
        ok: false,
        errorCode: 'NOT_SEEDED',
        message: err.message,
      };
    }
    console.error('Lead submission transaction failed:', err);
    return {
      ok: false,
      errorCode: 'DATABASE_ERROR',
      message:
        err instanceof Error
          ? err.message
          : 'Database transaction failed. Please retry.',
    };
  }
}

/**
 * Retries a failed notification on an existing LeadAssignment without duplicating the assignment or touching quota.
 */
export async function retryNotification(assignment: LeadAssignmentRecord): Promise<void> {
  const assignRef = doc(db, 'leadAssignments', assignment.id);
  try {
    await updateDoc(assignRef, {
      notificationStatus: 'sent',
      notificationError: '',
      notificationAttempts: increment(1),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `leadAssignments/${assignment.id}`);
  }
}

/**
 * Admin action: toggles a provider's active status (to test inactive mandatory/rotation rules).
 */
export async function toggleProviderActive(
  providerId: string,
  nextActive: boolean
): Promise<void> {
  const provRef = doc(db, 'providers', providerId);
  try {
    await updateDoc(provRef, {
      isActive: nextActive,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `providers/${providerId}`);
  }
}

/**
 * Admin action: atomically retries distributing a pending lead once eligible providers are available.
 */
export async function retryPendingAllocation(
  lead: LeadRecord
): Promise<LeadSubmissionResult> {
  const rule = SERVICE_RULES[lead.serviceId];
  try {
    const res = await runTransaction(
      db,
      async (tx) => {
        const leadRef = doc(db, 'leads', lead.id);
        const stateRef = doc(db, 'allocationState', lead.serviceId);
        const candidateIds = [
          ...rule.mandatoryProviderIds,
          ...rule.rotationProviderIds,
        ];

        const [leadSnap, stateSnap, ...providerSnaps] = await Promise.all([
          tx.get(leadRef),
          tx.get(stateRef),
          ...candidateIds.map((pid) => tx.get(doc(db, 'providers', pid))),
        ]);

        if (!leadSnap.exists()) {
          return {
            ok: false,
            errorCode: 'DATABASE_ERROR' as const,
            message: 'Lead record no longer exists.',
          };
        }

        const currentLead = leadSnap.data() as LeadRecord;
        if (currentLead.status === 'distributed') {
          return {
            ok: true,
            leadId: lead.id,
            status: 'distributed' as const,
            message: 'Lead is already distributed.',
          };
        }

        const providersById = new Map<string, ProviderRecord>();
        for (const snap of providerSnaps) {
          if (snap.exists()) {
            providersById.set(snap.id, snap.data() as ProviderRecord);
          }
        }

        const stateData = stateSnap.data() as AllocationStateRecord;
        const allocation = selectProvidersForService(
          lead.serviceId,
          providersById,
          stateData.lastCursorIndex || 0
        );

        if (!allocation.eligible) {
          tx.update(leadRef, {
            pendingReason: allocation.reason,
            updatedAt: serverTimestamp(),
          });
          return {
            ok: false,
            leadId: lead.id,
            status: 'pending_allocation' as const,
            pendingReason: allocation.reason,
            message: `Still pending: ${allocation.reason}`,
          };
        }

        const assignedIds = allocation.selected.map((s) => s.provider.id);
        tx.update(leadRef, {
          status: 'distributed',
          pendingReason: '',
          assignedProviderIds: assignedIds,
          updatedAt: serverTimestamp(),
        });

        for (const item of allocation.selected) {
          const p = item.provider;
          tx.update(doc(db, 'providers', p.id), {
            leadsReceived: p.leadsReceived + 1,
            remainingQuota: p.remainingQuota - 1,
            updatedAt: serverTimestamp(),
          });

          const assignmentId = `${lead.id}_${p.id}`;
          tx.set(doc(db, 'leadAssignments', assignmentId), {
            id: assignmentId,
            leadId: lead.id,
            providerId: p.id,
            providerName: p.name,
            serviceId: lead.serviceId,
            serviceName: rule.name,
            customerName: currentLead.customerName,
            mobile: currentLead.mobile,
            city: currentLead.city,
            description: currentLead.description,
            allocationRole: item.role,
            notificationStatus: 'sent',
            notificationError: '',
            notificationAttempts: 1,
            assignedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        tx.update(stateRef, {
          lastCursorIndex: allocation.nextCursorIndex,
          totalDistributed: (stateData.totalDistributed || 0) + 1,
          updatedAt: serverTimestamp(),
        });

        return {
          ok: true,
          leadId: lead.id,
          status: 'distributed' as const,
          assignedProviders: allocation.selected.map((s) => ({
            id: s.provider.id,
            name: s.provider.name,
            role: s.role,
          })),
          message: `Pending lead distributed atomically to ${allocation.selected
            .map((s) => s.provider.name)
            .join(', ')}.`,
        };
      },
      { maxAttempts: 10 }
    );
    return res;
  } catch (err) {
    console.error('Retry pending allocation failed:', err);
    return {
      ok: false,
      errorCode: 'DATABASE_ERROR',
      message: err instanceof Error ? err.message : 'Failed to retry allocation.',
    };
  }
}
