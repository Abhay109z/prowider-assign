# Prowider Firestore Security Specification

## Data Invariants
1. **Unique Enquiry Per Service & Mobile**: `leadUniqueKeys/{serviceId}_{mobile}` is created atomically alongside `leads/{leadId}` inside a Firestore transaction. Document ID collision prevents duplicates even under 20+ simultaneous requests.
2. **No Duplicate Provider Assignment**: `leadAssignments/{leadId}_{providerId}` enforces composite key uniqueness so a provider can never receive the same lead twice.
3. **Quota Integrity**: Provider `remainingQuota` can only decrement by `1` per transaction when `isActive == true` and `remainingQuota > 0`, and `leadsReceived + remainingQuota == monthlyQuota`.
4. **No Unauthorized Quota Reset / Payment Activation**: Only verified administrators (`isAdmin()`) may create/finalize `payments`, write `webhookEvents`, reset `monthlyQuota`, or toggle `isActive`.
5. **Immutable Audit Trail**: `leadUniqueKeys` and `webhookEvents` cannot be updated or deleted. Finalized `payments` (`succeeded` or `failed`) are locked against further state changes.
6. **Temporal Integrity**: `createdAt`, `updatedAt`, `assignedAt`, and `processedAt` must equal `request.time`.

## Adversarial Test Cases Checked
1. Duplicate `(service-1, 9999999999)` insert -> rejected (`already-exists`).
2. Same mobile with different service `(service-2, 9999999999)` -> allowed.
3. Non-admin attempt to set `remainingQuota: 10` -> rejected (`diff` not `+1/-1`).
4. Non-admin attempt to flip `isActive` -> rejected (`affectedKeys`).
5. Non-admin attempt to create `payments` or `webhookEvents` -> rejected (`!isAdmin()`).
6. Partial lead distribution (`assignedProviderIds.size() == 2`) -> rejected (`size() == 3 || size() == 0`).
7. Shadow field injection (e.g., `isAdmin: true` on lead) -> rejected (`hasOnly`).
8. Invalid mobile format (`"abc"` or `"12345"`) -> rejected (`pattern`).
9. Duplicate payment webhook (`webhookEvents/{eventId}` exists) -> rejected (`create`-only).
10. Modifying settled payment (`status == 'succeeded' -> 'pending'`) -> rejected (`existing().status == 'pending'`).
11. Poisoned 1KB doc ID -> rejected (`isValidId`).
12. Deleting lead/assignment/payment audit history -> rejected (`allow delete: if false`).
