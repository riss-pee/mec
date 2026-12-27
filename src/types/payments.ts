export type ContentAccessTier = 'free' | 'paid';

export type PaymentProvider = 'razorpay' | 'stripe' | 'manual';

export type SubscriptionStatus =
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'canceled'
  | 'expired';

export type PaymentOrderStatus =
  | 'created'
  | 'pending'
  | 'paid'
  | 'failed'
  | 'refunded';

export type EntitlementTargetType = 'all_access' | 'course' | 'game' | 'lesson';

export interface BillingPlan {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  currency: string;
  billingInterval: 'month' | 'year' | 'one_time';
  features: string[];
  isActive: boolean;
}

export interface PaymentOrder {
  id: string;
  userId: string;
  planId: string | null;
  courseId: string | null;
  provider: PaymentProvider;
  providerOrderId: string | null;
  amountCents: number;
  currency: string;
  status: PaymentOrderStatus;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface UserSubscription {
  id: string;
  userId: string;
  planId: string;
  provider: PaymentProvider;
  providerSubscriptionId: string | null;
  status: SubscriptionStatus;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UserEntitlement {
  id: string;
  userId: string;
  targetType: EntitlementTargetType;
  targetId: string;
  sourceOrderId: string | null;
  sourceSubscriptionId: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}
