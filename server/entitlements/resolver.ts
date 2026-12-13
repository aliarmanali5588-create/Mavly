import {
  PLAN_FEATURES,
  isMavlyFeature,
  isLimitResource,
  planKeyFromStoredName,
  type MavlyFeature,
  type MavlyLimitResource,
  type MavlyPlanKey,
} from './catalog.ts';

/**
 * Central entitlement resolver.
 *
 * It takes records that were read from the database and decides, in one
 * place, what the authenticated user may do. Authorization fails closed: an
 * unknown plan, an unknown status, a missing billing period or a database
 * error never grants a paid feature.
 */

export interface EntitlementRecord {
  plan: string | null;
  status: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  billing_cycle: string | null;
  cancel_at_next_billing_date: boolean | null;
  provider_subscription_id: string | null;
}

export interface CustomGrantRecord {
  status: string | null;
  features: string[] | null;
  credit_allocation: number | string | null;
  limits: Record<string, unknown> | null;
}

export interface LimitRecord {
  plan_key: string;
  resource: string;
  limit_value: number | string;
}

export interface CreditSnapshot {
  subscriptionCredits: string;
  purchasedCredits: string;
  availableCredits: string;
}

export type EffectivePlanKey = MavlyPlanKey | 'none';
export type EffectiveStatus =
  | 'active'
  | 'trialing'
  | 'cancelled'
  | 'expired'
  | 'past_due'
  | 'unpaid'
  | 'paused'
  | 'none';

export interface EffectiveEntitlements {
  userId: string;
  subscriptionId: string | null;
  planKey: EffectivePlanKey;
  planName: string;
  subscriptionStatus: EffectiveStatus;
  billingInterval: 'monthly' | 'yearly' | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** True only when the verified record grants paid features now. */
  entitled: boolean;
  /** Why access is closed. Null when entitled. */
  denialReason: string | null;
  entitlements: MavlyFeature[];
  limits: Partial<Record<MavlyLimitResource, number>>;
  /** Limits the administrator has not configured are absent, not defaulted. */
  configuredLimits: MavlyLimitResource[];
  subscriptionCredits: string;
  purchasedCredits: string;
  availableCredits: string;
  customCreditAllocation: string | null;
}

export type ResolveResult =
  | { ok: true; entitlements: EffectiveEntitlements }
  | { ok: false; code: string; message: string };

const PLAN_NAMES: Record<EffectivePlanKey, string> = {
  starter: 'Starter',
  pro: 'Pro',
  agency: 'Agency',
  custom: 'Custom',
  none: 'Free',
};

const ACTIVE_STATUSES = new Set(['active', 'trialing', 'cancelled']);

function normalizeStatus(value: string | null): EffectiveStatus {
  const status = (value ?? '').trim().toLowerCase();
  switch (status) {
    case 'active':
    case 'trialing':
    case 'cancelled':
    case 'canceled':
      return status === 'canceled' ? 'cancelled' : (status as EffectiveStatus);
    case 'expired':
    case 'past_due':
    case 'unpaid':
    case 'paused':
      return status as EffectiveStatus;
    default:
      return 'none';
  }
}

function isPeriodActive(
  status: EffectiveStatus,
  periodEnd: string | null,
  now: Date
): boolean {
  if (!ACTIVE_STATUSES.has(status)) return false;
  if (!periodEnd) return false;
  const end = new Date(periodEnd);
  if (Number.isNaN(end.getTime())) return false;
  return end.getTime() > now.getTime();
}

function readLimitValue(value: unknown): number | null {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : NaN;
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  return Math.floor(numeric);
}

export function resolveEntitlements(input: {
  userId: string;
  entitlement: EntitlementRecord | null;
  customGrant?: CustomGrantRecord | null;
  limits?: LimitRecord[];
  credits?: CreditSnapshot | null;
  now?: Date;
}): ResolveResult {
  if (!input.userId) {
    return {
      ok: false,
      code: 'ENTITLEMENT_INPUT_INVALID',
      message: 'A verified user is required to resolve entitlements.',
    };
  }

  const now = input.now ?? new Date();
  const credits = input.credits ?? {
    subscriptionCredits: '0',
    purchasedCredits: '0',
    availableCredits: '0',
  };

  if (!input.entitlement) {
    return {
      ok: true,
      entitlements: {
        userId: input.userId,
        subscriptionId: null,
        planKey: 'none',
        planName: PLAN_NAMES.none,
        subscriptionStatus: 'none',
        billingInterval: null,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        entitled: false,
        denialReason: 'NO_ACTIVE_SUBSCRIPTION',
        entitlements: [],
        limits: {},
        configuredLimits: [],
        subscriptionCredits: credits.subscriptionCredits,
        purchasedCredits: credits.purchasedCredits,
        availableCredits: credits.availableCredits,
        customCreditAllocation: null,
      },
    };
  }

  const planKey = planKeyFromStoredName(input.entitlement.plan);
  const subscriptionStatus = normalizeStatus(input.entitlement.status);
  const periodActive = isPeriodActive(
    subscriptionStatus,
    input.entitlement.current_period_end,
    now
  );

  const billingInterval =
    input.entitlement.billing_cycle === 'yearly'
      ? 'yearly'
      : input.entitlement.billing_cycle === 'monthly'
        ? 'monthly'
        : null;

  const cancelAtPeriodEnd =
    input.entitlement.cancel_at_next_billing_date === true ||
    subscriptionStatus === 'cancelled';

  if (!planKey) {
    return {
      ok: true,
      entitlements: {
        userId: input.userId,
        subscriptionId: input.entitlement.provider_subscription_id,
        planKey: 'none',
        planName: PLAN_NAMES.none,
        subscriptionStatus,
        billingInterval,
        currentPeriodStart: input.entitlement.current_period_start,
        currentPeriodEnd: input.entitlement.current_period_end,
        cancelAtPeriodEnd,
        entitled: false,
        denialReason: 'UNKNOWN_PLAN',
        entitlements: [],
        limits: {},
        configuredLimits: [],
        subscriptionCredits: credits.subscriptionCredits,
        purchasedCredits: credits.purchasedCredits,
        availableCredits: credits.availableCredits,
        customCreditAllocation: null,
      },
    };
  }

  // Limits are loaded per plan. A missing row means "not configured", so the
  // limit is not enforced and not advertised.
  const limits: Partial<Record<MavlyLimitResource, number>> = {};
  for (const row of input.limits ?? []) {
    if (row.plan_key !== planKey) continue;
    if (!isLimitResource(row.resource)) continue;
    const value = readLimitValue(row.limit_value);
    if (value !== null) limits[row.resource] = value;
  }
  const configuredLimits = Object.keys(limits) as MavlyLimitResource[];

  let features: MavlyFeature[] = [];
  let customCreditAllocation: string | null = null;
  let denialReason: string | null = null;

  if (!periodActive) {
    denialReason =
      subscriptionStatus === 'none' || !input.entitlement.current_period_end
        ? 'NO_VERIFIED_BILLING_PERIOD'
        : 'SUBSCRIPTION_NOT_ACTIVE';
  } else if (planKey === 'custom') {
    const grant = input.customGrant;
    if (!grant || grant.status !== 'active') {
      denialReason = 'CUSTOM_ENTITLEMENT_NOT_CONFIGURED';
    } else {
      features = (grant.features ?? []).filter(isMavlyFeature);
      const customLimits: Partial<
        Record<MavlyLimitResource, number>
      > = {};
      for (const [resource, raw] of Object.entries(grant.limits ?? {})) {
        if (!isLimitResource(resource)) continue;
        const value = readLimitValue(raw);
        if (value !== null) customLimits[resource] = value;
      }
      for (const [resource, value] of Object.entries(customLimits) as Array<
        [MavlyLimitResource, number]
      >) {
        limits[resource] = value;
      }
      customCreditAllocation =
        grant.credit_allocation === null ||
        grant.credit_allocation === undefined
          ? null
          : String(grant.credit_allocation);
    }
  } else {
    features = [...PLAN_FEATURES[planKey]];
  }

  return {
    ok: true,
    entitlements: {
      userId: input.userId,
      subscriptionId: input.entitlement.provider_subscription_id,
      planKey,
      planName: PLAN_NAMES[planKey],
      subscriptionStatus,
      billingInterval,
      currentPeriodStart: input.entitlement.current_period_start,
      currentPeriodEnd: input.entitlement.current_period_end,
      cancelAtPeriodEnd,
      entitled: features.length > 0 && denialReason === null,
      denialReason,
      entitlements: features,
      limits,
      configuredLimits:
        planKey === 'custom'
          ? (Object.keys(limits) as MavlyLimitResource[])
          : configuredLimits,
      subscriptionCredits: credits.subscriptionCredits,
      purchasedCredits: credits.purchasedCredits,
      availableCredits: credits.availableCredits,
      customCreditAllocation,
    },
  };
}

export function hasEntitlement(
  entitlements: EffectiveEntitlements,
  feature: MavlyFeature
): boolean {
  return entitlements.entitled && entitlements.entitlements.includes(feature);
}
