import { requestTotalumApi } from './totalumApi';

/**
 * Browser client for the authoritative Mavly credit ledger.
 * The browser never computes a balance or a deduction; it only reads the
 * server's verified answer.
 */

export interface CreditSummary {
  userId: string;
  subscriptionCredits: string;
  adminPlanCredits: string;
  purchasedCredits: string;
  reservedCredits: string;
  availableSubscriptionCredits: string;
  availableAdminPlanCredits: string;
  availablePurchasedCredits: string;
  /** Permanent referral bonus credits in their own non-expiring bucket. */
  referralCredits?: string;
  availableReferralCredits?: string;
  totalAvailableCredits: string;
  currency: string;
  planName: string;
  subscriptionStatus: string;
  billingCycle: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  nextCreditAllocationAt?: string | null;
  nextBillingDate?: string | null;
  subscriptionEndDate?: string | null;
  periodAllocatedCredits: string;
  periodUsedCredits: string;
  active: boolean;
  pendingSettlement: boolean;
  latestUsage: {
    mavlyCredits: string;
    totalumCredits: string | null;
    description: string | null;
    createdAt: string;
  } | null;
}

export interface CreditLedgerTransaction {
  id: string;
  project_id: string | null;
  totalum_project_id: string | null;
  totalum_run_id: string | null;
  operation_id: string | null;
  transaction_type: string;
  credit_source: string;
  mavly_credits: number | string;
  totalum_credits: number | string | null;
  conversion_rate: number | string | null;
  status: string;
  description: string | null;
  created_at: string;
}

export async function fetchCreditSummary(
  accessToken: string | null
): Promise<CreditSummary> {
  return requestTotalumApi<CreditSummary>('/api/credits/summary', accessToken);
}

export async function fetchCreditTransactions(
  accessToken: string | null,
  limit = 50
): Promise<CreditLedgerTransaction[]> {
  const response = await requestTotalumApi<{
    transactions: CreditLedgerTransaction[];
  }>(`/api/credits/transactions?limit=${limit}`, accessToken);
  return response.transactions ?? [];
}

/** Formats a ledger value for display without inventing precision. */
export function formatCredits(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '0';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '0';
  return Number.isInteger(numeric)
    ? String(numeric)
    : numeric.toFixed(2).replace(/\.?0+$/, '');
}
