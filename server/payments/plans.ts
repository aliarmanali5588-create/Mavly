/**
 * Mavly plan catalog — the single server-side source of truth for what a plan
 * is, what it costs, and which Dodo product fulfils it.
 *
 * Rules enforced here, and nowhere else:
 *   * A price or plan is NEVER accepted from the browser. The client sends a
 *     plan id; this module decides the product id and the authoritative amount.
 *   * Product ids come from the environment. A missing product id disables
 *     checkout for that plan instead of falling back to a guess.
 *   * Display prices are derived from the same constants the server bills
 *     against, so the pricing page and the ledger cannot drift apart.
 */

export const MAVLY_PLAN_IDS = ['starter', 'pro', 'agency'] as const;
export type MavlyPlanId = (typeof MAVLY_PLAN_IDS)[number];

/** Mirrors the `plan` check constraint in public.mavly_payments. */
export type MavlyPlanRecordName = 'Starter' | 'Pro' | 'Agency';

export interface MavlyPlanDefinition {
  id: MavlyPlanId;
  /** Stored form, matching the database check constraint. */
  recordName: MavlyPlanRecordName;
  name: string;
  /** Monthly price in USD minor units (cents). Authoritative. */
  monthlyMinor: number;
  /** Yearly total in USD minor units (cents), billed once a year. */
  yearlyMinor: number;
  /** Environment variable holding the Dodo subscription product id. */
  productIdEnvVar: 'DODO_STARTER_PRODUCT_ID' | 'DODO_PRO_PRODUCT_ID' | 'DODO_AGENCY_PRODUCT_ID';
  /**
   * Environment variable holding the Dodo product for the YEARLY billing
   * cycle of the same plan. Dodo treats a yearly plan as its own product,
   * so monthly and yearly ids are configured separately.
   */
  yearlyProductIdEnvVar:
    | 'DODO_STARTER_YEARLY_PRODUCT_ID'
    | 'DODO_PRO_YEARLY_PRODUCT_ID'
    | 'DODO_AGENCY_YEARLY_PRODUCT_ID';
}

export const MAVLY_PLANS: Record<MavlyPlanId, MavlyPlanDefinition> = {
  starter: {
    id: 'starter',
    recordName: 'Starter',
    name: 'Starter',
    monthlyMinor: 1900,
    yearlyMinor: 18240,
    productIdEnvVar: 'DODO_STARTER_PRODUCT_ID',
    yearlyProductIdEnvVar: 'DODO_STARTER_YEARLY_PRODUCT_ID',
  },
  pro: {
    id: 'pro',
    recordName: 'Pro',
    name: 'Pro',
    monthlyMinor: 2900,
    yearlyMinor: 27840,
    productIdEnvVar: 'DODO_PRO_PRODUCT_ID',
    yearlyProductIdEnvVar: 'DODO_PRO_YEARLY_PRODUCT_ID',
  },
  agency: {
    id: 'agency',
    recordName: 'Agency',
    name: 'Agency',
    monthlyMinor: 5900,
    yearlyMinor: 56640,
    productIdEnvVar: 'DODO_AGENCY_PRODUCT_ID',
    yearlyProductIdEnvVar: 'DODO_AGENCY_YEARLY_PRODUCT_ID',
  },
};

export type MavlyBillingCycle = 'monthly' | 'yearly';

export function isMavlyPlanId(value: unknown): value is MavlyPlanId {
  return (
    typeof value === 'string' &&
    (MAVLY_PLAN_IDS as readonly string[]).includes(value)
  );
}

export function isMavlyBillingCycle(value: unknown): value is MavlyBillingCycle {
  return value === 'monthly' || value === 'yearly';
}

/**
 * The amount the customer is charged, in minor units, for one cycle.
 * Yearly is billed as a single annual payment.
 */
export function authoritativeAmountMinor(
  planId: MavlyPlanId,
  cycle: MavlyBillingCycle
): number {
  const plan = MAVLY_PLANS[planId];
  return cycle === 'yearly' ? plan.yearlyMinor : plan.monthlyMinor;
}

/** Maps a stored `plan` column value back to a catalog id. */
export function planIdFromRecordName(value: unknown): MavlyPlanId | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return isMavlyPlanId(normalized) ? normalized : null;
}

export function planRecordName(planId: MavlyPlanId): MavlyPlanRecordName {
  return MAVLY_PLANS[planId].recordName;
}

export type DodoEnvironment = 'test_mode' | 'live_mode';

export const DODO_TEST_BASE_URL = 'https://test.dodopayments.com';
export const DODO_LIVE_BASE_URL = 'https://live.dodopayments.com';

export function resolveDodoEnvironment(raw: unknown): DodoEnvironment {
  const normalized = String(raw ?? '').trim().toLowerCase();
  if (normalized === 'live' || normalized === 'live_mode' || normalized === 'production') {
    return 'live_mode';
  }
  // Test mode is the default so a misconfigured deployment can never charge
  // a real card by accident.
  return 'test_mode';
}

export function resolveDodoBaseUrl(environment: DodoEnvironment): string {
  return environment === 'live_mode' ? DODO_LIVE_BASE_URL : DODO_TEST_BASE_URL;
}

/**
 * Dodo subscription status → the `status` check constraint on
 * public.mavly_subscriptions ('active','trialing','past_due','cancelled',
 * 'canceled','expired','paused','unpaid').
 *
 * An unmapped provider status returns null: the caller must then leave the
 * stored status alone rather than inventing one.
 */
export function mapDodoSubscriptionStatus(
  providerStatus: unknown
): 'active' | 'trialing' | 'past_due' | 'cancelled' | 'expired' | 'paused' | 'unpaid' | null {
  if (typeof providerStatus !== 'string') return null;
  switch (providerStatus.trim().toLowerCase()) {
    case 'active':
      return 'active';
    case 'trialing':
    case 'pending':
      return 'trialing';
    case 'past_due':
      return 'past_due';
    case 'on_hold':
    case 'unpaid':
      return 'unpaid';
    case 'paused':
      return 'paused';
    case 'cancelled':
    case 'canceled':
      return 'cancelled';
    case 'expired':
    case 'failed':
      return 'expired';
    default:
      return null;
  }
}

/**
 * Dodo payment status (IntentStatus) → the `status` check constraint on
 * public.mavly_payments.
 */
export function mapDodoPaymentStatus(
  providerStatus: unknown
): 'pending' | 'succeeded' | 'failed' | 'cancelled' | null {
  if (typeof providerStatus !== 'string') return null;
  switch (providerStatus.trim().toLowerCase()) {
    case 'succeeded':
    case 'captured':
      return 'succeeded';
    case 'failed':
      return 'failed';
    case 'cancelled':
    case 'canceled':
      return 'cancelled';
    case 'processing':
    case 'requires_customer_action':
    case 'requires_merchant_action':
    case 'requires_payment_method':
    case 'requires_confirmation':
    case 'requires_capture':
    case 'partially_captured':
    case 'partially_captured_and_capturable':
      return 'pending';
    default:
      return null;
  }
}

/** Formats minor units as a plain USD string, e.g. 1900 → "$19". */
export function formatUsdFromMinor(minor: number): string {
  const dollars = Math.round(minor) / 100;
  return `$${Number.isInteger(dollars) ? dollars : dollars.toFixed(2)}`;
}