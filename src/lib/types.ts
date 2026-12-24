import type { Timestamp } from 'firebase/firestore';

export type ServiceId = 'service-1' | 'service-2' | 'service-3';
export type AllocationRole = 'mandatory' | 'rotation';
export type LeadStatus = 'distributed' | 'pending_allocation';
export type NotificationStatus = 'sent' | 'failed' | 'pending';
export type SubscriptionStatus = 'active' | 'pending_payment' | 'past_due';
export type PaymentStatus = 'pending' | 'succeeded' | 'failed';
export type WebhookEventType = 'payment.succeeded' | 'payment.failed';
export type WebhookProcessingStatus =
  | 'processed'
  | 'duplicate_ignored'
  | 'failed_payment'
  | 'invalid_signature';

export interface ServiceRecord {
  id: ServiceId;
  name: string;
  description: string;
  mandatoryProviderIds: string[];
  rotationProviderIds: string[];
  createdAt?: Timestamp | null;
}

export interface ProviderRecord {
  id: string;
  name: string;
  serviceIds: ServiceId[];
  monthlyQuota: number;
  leadsReceived: number;
  remainingQuota: number;
  isActive: boolean;
  subscriptionStatus: SubscriptionStatus;
  lastSubscriptionAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface AllocationStateRecord {
  serviceId: ServiceId;
  lastCursorIndex: number;
  totalDistributed: number;
  totalPending: number;
  updatedAt?: Timestamp | null;
}

export interface LeadRecord {
  id: string;
  customerName: string;
  mobile: string;
  city: string;
  serviceId: ServiceId;
  serviceName: string;
  description: string;
  status: LeadStatus;
  pendingReason: string;
  assignedProviderIds: string[];
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface LeadAssignmentRecord {
  id: string;
  leadId: string;
  providerId: string;
  providerName: string;
  serviceId: ServiceId;
  serviceName: string;
  customerName: string;
  mobile: string;
  city: string;
  description: string;
  allocationRole: AllocationRole;
  notificationStatus: NotificationStatus;
  notificationError: string;
  notificationAttempts: number;
  assignedAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface PaymentRecord {
  id: string;
  providerId: string;
  providerName: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  webhookEventId: string;
  failureReason: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface WebhookEventRecord {
  eventId: string;
  paymentId: string;
  providerId: string;
  eventType: WebhookEventType;
  signatureValid: boolean;
  processingStatus: WebhookProcessingStatus;
  payloadHash: string;
  note: string;
  processedAt?: Timestamp | null;
}

export interface EnquiryInput {
  customerName: string;
  mobile: string;
  city: string;
  serviceId: ServiceId;
  description: string;
  simulateNotificationFailure?: boolean;
}

export interface LeadSubmissionResult {
  ok: boolean;
  leadId?: string;
  status?: LeadStatus;
  serviceId?: ServiceId;
  serviceName?: string;
  mobile?: string;
  assignedProviders?: Array<{ id: string; name: string; role: AllocationRole }>;
  pendingReason?: string;
  notificationFailed?: boolean;
  errorCode?: 'DUPLICATE_ENQUIRY' | 'VALIDATION_ERROR' | 'NOT_SEEDED' | 'DATABASE_ERROR';
  message: string;
}
