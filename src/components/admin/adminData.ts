export const ADMIN_ROUTES = {
  auth: '/adminsh/auth',
  overview: '/adminsh/dashboard',
  users: '/adminsh/dashboard/users',
  payments: '/adminsh/dashboard/payments',
  controls: '/adminsh/dashboard/controls',
  security: '/adminsh/dashboard/security',
  activity: '/adminsh/dashboard/activity',
} as const;

export type AdminRoute = (typeof ADMIN_ROUTES)[keyof typeof ADMIN_ROUTES];
export type AdminDashboardRoute = Exclude<AdminRoute, typeof ADMIN_ROUTES.auth>;

export interface AdminSession {
  id: string;
  name: string;
  email: string;
  initials: string;
  roleLabel: string;
  signedInAt: string;
}

/* -------------------------------------------------------------------------- */
/* Mavly Plan Source of Truth (Synced with PricingSection.tsx)                */
/* -------------------------------------------------------------------------- */
export type MavlyPlanTier = 'Free' | 'Starter' | 'Pro' | 'Agency' | 'Custom';

export interface AdminPlanDefinition {
  id: MavlyPlanTier;
  name: MavlyPlanTier;
  monthlyUsdLabel: string;
  yearlyMonthlyUsdLabel: string;
  summary: string;
  isPaid: boolean;
}

export const ADMIN_MAVLY_PLANS: readonly AdminPlanDefinition[] = [
  {
    id: 'Free',
    name: 'Free',
    monthlyUsdLabel: '$0 / mo',
    yearlyMonthlyUsdLabel: '$0 / mo',
    summary: 'Unpaid trial workspace access prior to selecting a plan.',
    isPaid: false,
  },
  {
    id: 'Starter',
    name: 'Starter',
    monthlyUsdLabel: '$19 / mo',
    yearlyMonthlyUsdLabel: '$15.20 / mo billed yearly',
    summary: 'For turning early ideas into structured websites.',
    isPaid: true,
  },
  {
    id: 'Pro',
    name: 'Pro',
    monthlyUsdLabel: '$29 / mo',
    yearlyMonthlyUsdLabel: '$23.20 / mo billed yearly',
    summary: 'For builders refining layouts, tokens, and source code.',
    isPaid: true,
  },
  {
    id: 'Agency',
    name: 'Agency',
    monthlyUsdLabel: '$59 / mo',
    yearlyMonthlyUsdLabel: '$47.20 / mo billed yearly',
    summary: 'For teams crafting multiple client-ready systems.',
    isPaid: true,
  },
  {
    id: 'Custom',
    name: 'Custom',
    monthlyUsdLabel: 'Custom pricing',
    yearlyMonthlyUsdLabel: 'Custom annual agreement',
    summary: 'Tailored to an organization’s specific requirements.',
    isPaid: true,
  },
] as const;

export const PLAN_RANK: Record<MavlyPlanTier, number> = {
  Free: 0,
  Starter: 1,
  Pro: 2,
  Agency: 3,
  Custom: 4,
};

/* -------------------------------------------------------------------------- */
/* Reporting Periods & Analytics Sample Data                                  */
/* -------------------------------------------------------------------------- */
export type ReportingPeriodId = '7d' | '30d' | '3m' | '6m' | '1y';

export const REPORTING_PERIODS: readonly {
  id: ReportingPeriodId;
  label: string;
  shortLabel: string;
  comparisonLabel: string;
}[] = [
  {
    id: '7d',
    label: 'Last 7 Days',
    shortLabel: '7D',
    comparisonLabel: 'vs previous 7 days',
  },
  {
    id: '30d',
    label: 'Last 30 Days',
    shortLabel: '30D',
    comparisonLabel: 'vs previous 30 days',
  },
  {
    id: '3m',
    label: 'Last 3 Months',
    shortLabel: '3M',
    comparisonLabel: 'vs previous 3 months',
  },
  {
    id: '6m',
    label: 'Last 6 Months',
    shortLabel: '6M',
    comparisonLabel: 'vs previous 6 months',
  },
  {
    id: '1y',
    label: 'Last 1 Year',
    shortLabel: '1Y',
    comparisonLabel: 'vs previous 12 months',
  },
];

export interface RevenuePoint {
  dateLabel: string;
  usdGross: number;
  usdRefunds: number;
  usdNet: number;
  inrGross: number;
  inrRefunds: number;
  inrNet: number;
}

export interface PeriodRevenueSummary {
  gross: number;
  refunds: number;
  net: number;
  deltaPercent: string;
  successfulTx: number;
  failedOrRefundedTx: number;
}

export interface PeriodAnalyticsSnapshot {
  periodId: ReportingPeriodId;
  /** False when the payment source is not installed or cannot be read. */
  available?: boolean;
  /** False when the bucketed revenue series cannot be read. */
  seriesAvailable?: boolean;
  unavailableReason?: string;
  usd: PeriodRevenueSummary;
  inr: PeriodRevenueSummary;
  newUsers: number;
  newUsersDelta: string;
  paidSubscribersDelta: string;
  series: RevenuePoint[];
}

export function formatUsd(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

/* -------------------------------------------------------------------------- */
/* Users & Plan Management Sample Data                                        */
/* -------------------------------------------------------------------------- */
export type AdminUserStatus = 'Active' | 'Suspended';

/**
 * A real Mavly account returned by the admin API. `credits` is null whenever
 * Mavly has no durable credit-balance source for that account; the UI renders
 * an honest em dash instead of inventing a number.
 */
export interface AdminUserRecord {
  id: string;
  name: string;
  email: string;
  initials: string;
  plan: MavlyPlanTier;
  credits: number | null;
  joinedDate: string; // YYYY-MM-DD
  joinedAt?: string;
  status: AdminUserStatus;
  accountStatus?: 'active' | 'suspended';
  billingCycle: 'Monthly' | 'Yearly' | 'None';
  billingCurrency: 'USD' | 'INR' | '—';
  renewalLabel: string;
  websitesCount: number;
  suspensionReason?: string | null;
  suspendedAt?: string | null;
  reactivatedAt?: string | null;
}

export interface AdminUsersSummary {
  total: number;
  free: number;
  paid: number;
  suspended: number;
}

export interface AdminUserAuditEntry {
  id: string;
  action: 'suspended' | 'reactivated';
  reason: string | null;
  performedBy: string | null;
  performedByEmail: string | null;
  createdAt: string;
}

export interface AdminUserDetail {
  user: AdminUserRecord;
  audit: AdminUserAuditEntry[];
}

export interface AdminUserFilters {
  search: string;
  plan: 'all' | MavlyPlanTier;
  status: 'all' | AdminUserStatus;
  joinDate: 'all' | '7d' | '30d' | '90d';
}

/* -------------------------------------------------------------------------- */
/* Payments & Transactions (verified backend records)                         */
/* -------------------------------------------------------------------------- */

/**
 * UI status buckets. They mirror public.mavly_payment_ui_status(): only a
 * verified captured payment is Succeeded, an authorized payment stays Pending,
 * and a payment with a verified refund is Refunded.
 *
 * Dodo Payments is Mavly's planned provider. No provider is called from the
 * browser; the Payments page only renders records the backend has verified.
 */
export type PaymentStatus = 'Succeeded' | 'Pending' | 'Failed' | 'Refunded';
export type PaymentCurrency = 'USD' | 'INR';
export type PaymentPlanFilter =
  | 'Starter'
  | 'Pro'
  | 'Agency'
  | 'Custom'
  | 'Credit pack';

export interface AdminPaymentRefundInfo {
  amount: number;
  amountMinor: number;
  status: string | null;
  statusLabel: string;
  refundDate: string | null;
}

export interface AdminPaymentTransaction {
  id: string;
  /** Real provider reference (or stored transaction reference). */
  transactionId: string;
  provider: string;
  providerLabel: string;
  providerIntegrated: boolean;
  providerPaymentId: string;
  providerOrderId: string | null;
  providerInvoiceId: string | null;
  userEmail: string | null;
  /** True when the payment is not linked to a Mavly account yet. */
  needsReconciliation: boolean;
  planLabel: string;
  purchaseTypeLabel: string;
  amount: number;
  amountMinor: number;
  currency: PaymentCurrency;
  paymentDate: string; // YYYY-MM-DD
  status: PaymentStatus;
  providerStatus: string;
  paymentMethod: string | null;
  refundInfo: AdminPaymentRefundInfo | null;
}

export interface AdminPaymentsSummary {
  successful: number;
  pending: number;
  failed: number;
  refunds: number;
  total: number;
}

export interface AdminPaymentFilters {
  search: string;
  currency: 'all' | PaymentCurrency;
  status: 'all' | PaymentStatus;
  plan: 'all' | PaymentPlanFilter;
  dateRange: 'all' | '7d' | '30d' | '90d';
}

export interface AdminPaymentRefundRow {
  id: string;
  providerRefundId: string;
  amount: number;
  amountMinor: number;
  currency: PaymentCurrency;
  statusLabel: string;
  reason: string | null;
  processedAt: string | null;
  createdAt: string | null;
}

export interface AdminPaymentDetail {
  payment: AdminPaymentTransaction;
  refunds: AdminPaymentRefundRow[];
}

/* -------------------------------------------------------------------------- */
/* Platform Controls — Global Announcements (Supabase-backed)                 */
/* -------------------------------------------------------------------------- */
export type BannerType =
  | 'Informational'
  | 'Warning'
  | 'Maintenance'
  | 'Critical';
export type BannerPlacement =
  | 'Both'
  | 'Homepage'
  | 'Dashboard'
  | 'Workspace';
export type AnnouncementStatus =
  | 'Draft'
  | 'Scheduled'
  | 'Active'
  | 'Inactive'
  | 'Expired';

/**
 * Authoritative announcement record returned by /api/admin/platform-announcements.
 * `status` is computed by the database, never by the browser.
 */
export interface AdminPlatformAnnouncement {
  id: string;
  heading: string;
  message: string;
  type: BannerType;
  placement: BannerPlacement;
  startsAt: string | null;
  endsAt: string | null;
  isActive: boolean;
  publishedAt: string | null;
  status: AnnouncementStatus;
  revision: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AdminAnnouncementInput {
  heading: string;
  message: string;
  type: BannerType;
  placement: BannerPlacement;
  startsAt: string | null;
  endsAt: string | null;
  isActive: boolean;
  expectedRevision?: number | null;
}
