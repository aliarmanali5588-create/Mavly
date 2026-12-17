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
  tagline: string;
  currency: 'USD';
  /** Monthly price in USD minor units (cents). Authoritative. */
  monthlyMinor: number;
  /** Yearly total in USD minor units (cents), billed once a year. */
  yearlyMinor: number;
  /** Authoritative monthly credit allowance. */
  monthlyCredits: number;
  /** Official feature list advertised for this plan. */
  features: readonly string[];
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
    tagline: 'For individuals and small businesses.',
    currency: 'USD',
    monthlyMinor: 1900,
    yearlyMinor: 18240,
    monthlyCredits: 100,
    features: [
      'AI Website Generation',
      'Website Preview',
      'Production Publishing',
      'Mavly Subdomain',
      'Basic Website Templates',
      'Real Database & Backend',
      'Authentication & Forms',
      'AI Follow-up Editing',
      'Up to 10 projects',
    ],
    productIdEnvVar: 'DODO_STARTER_PRODUCT_ID',
    yearlyProductIdEnvVar: 'DODO_STARTER_YEARLY_PRODUCT_ID',
  },
  pro: {
    id: 'pro',
    recordName: 'Pro',
    name: 'Pro',
    tagline: 'For freelancers and professional website builders.',
    currency: 'USD',
    monthlyMinor: 2900,
    yearlyMinor: 27840,
    monthlyCredits: 150,
    features: [
      'Everything in Starter',
      'Custom Domain',
      'Complete Source Code Download',
      'GitHub Integration',
      'All Available Templates',
      'Database Explorer',
      'Code Explorer',
      'Development & Production Environments',
      'Advanced Project Management',
      'Up to 50 projects',
    ],
    productIdEnvVar: 'DODO_PRO_PRODUCT_ID',
    yearlyProductIdEnvVar: 'DODO_PRO_YEARLY_PRODUCT_ID',
  },
  agency: {
    id: 'agency',
    recordName: 'Agency',
    name: 'Agency',
    tagline: 'For freelancers and agencies managing multiple client projects.',
    currency: 'USD',
    monthlyMinor: 5900,
    yearlyMinor: 56640,
    monthlyCredits: 260,
    features: [
      'Everything in Pro',
      'Multiple Client Project Groups',
      'Higher Project Limits',
      'Up to 200 projects',
      'Client Project Organization',
      'Custom Domains for Client Projects',
      'GitHub Integration for Client Projects',
      'Priority Support',
      'Higher Usage Limits',
    ],
    productIdEnvVar: 'DODO_AGENCY_PRODUCT_ID',
    yearlyProductIdEnvVar: 'DODO_AGENCY_YEARLY_PRODUCT_ID',
  },
};

export const MAVLY_PLAN_LIST: readonly MavlyPlanDefinition[] = MAVLY_PLAN_IDS.map(
  (id) => MAVLY_PLANS[id]
);

export interface PublicMavlyPlan {
  id: MavlyPlanId;
  name: string;
  tagline: string;
  currency: 'USD';
  monthlyMinor: number;
  yearlyMinor: number;
  monthlyCredits: number;
  features: readonly string[];
}

export function getPublicPlanCatalog(): PublicMavlyPlan[] {
  return MAVLY_PLAN_LIST.map((plan) => ({
    id: plan.id,
    name: plan.name,
    tagline: plan.tagline,
    currency: plan.currency,
    monthlyMinor: plan.monthlyMinor,
    yearlyMinor: plan.yearlyMinor,
    monthlyCredits: plan.monthlyCredits,
    features: plan.features,
  }));
}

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

export const MAVLY_PLAN_RANK: Record<MavlyPlanId, number> = {
  starter: 1,
  pro: 2,
  agency: 3,
};

export type DodoProrationBillingMode =
  | 'prorated_immediately'
  | 'prorated_immediately_keep_cycle'
  | 'full_immediately'
  | 'difference_immediately'
  | 'do_not_bill';

export interface PlanChangePolicy {
  isUpgrade: boolean;
  prorationBillingMode: DodoProrationBillingMode;
  collectViaPaymentLink: boolean;
  effectiveAt: 'immediately';
  onPaymentFailure: 'prevent_change';
}

/**
 * Resolves Mavly's proration policy deterministically for both preview and execution.
 *
 * Policy:
 *   - Plan tier upgrades (`Starter -> Pro`, `Starter -> Agency`, `Pro -> Agency`)
 *     and same-tier `monthly -> yearly` commitments use `prorated_immediately`,
 *     crediting unused time from the previous cycle toward a full new cycle and
 *     collecting via Dodo payment link (`on_payment_failure: 'prevent_change'`).
 *   - Tier downgrades (`Agency -> Pro`, `Agency -> Starter`, `Pro -> Starter`)
 *     and same-tier `yearly -> monthly` transitions use
 *     `prorated_immediately_keep_cycle`, preserving the existing renewal date.
 */
export function resolvePlanChangePolicy(input: {
  currentPlan: MavlyPlanId | null;
  currentCycle: MavlyBillingCycle;
  targetPlan: MavlyPlanId;
  targetCycle: MavlyBillingCycle;
}): PlanChangePolicy {
  let isUpgrade: boolean;
  if (!input.currentPlan) {
    isUpgrade = true;
  } else if (MAVLY_PLAN_RANK[input.targetPlan] !== MAVLY_PLAN_RANK[input.currentPlan]) {
    isUpgrade = MAVLY_PLAN_RANK[input.targetPlan] > MAVLY_PLAN_RANK[input.currentPlan];
  } else if (input.targetCycle !== input.currentCycle) {
    isUpgrade = input.targetCycle === 'yearly';
  } else {
    isUpgrade =
      authoritativeAmountMinor(input.targetPlan, input.targetCycle) >=
      authoritativeAmountMinor(input.currentPlan, input.currentCycle);
  }

  return {
    isUpgrade,
    prorationBillingMode: isUpgrade
      ? 'prorated_immediately'
      : 'prorated_immediately_keep_cycle',
    collectViaPaymentLink: isUpgrade,
    effectiveAt: 'immediately',
    onPaymentFailure: 'prevent_change',
  };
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