import {
  PLAN_FEATURES,
  isLimitResource,
  isMavlyFeature,
  planKeyFromStoredName,
  type MavlyFeature,
  type MavlyLimitResource,
  type MavlyPlanKey,
} from './catalog.ts';
import { monthlyCreditsForPlan } from '../credits/allowances.ts';

/**
 * Central entitlement resolver.
 *
 * It takes records that were read from the database and decides, in one
 * place, what the authenticated user may do. Authorization fails closed: an
 * unknown plan, an unknown status, a missing billing period or a database
 * error never grants a paid feature.
 */

/**
 * Where a user's effective plan came from. An administrative grant is never
 * reported as a paid subscription.
 */
export type PlanSource = 'admin_grant' | 'dodo_subscription' | 'default_free';

export const PLAN_SOURCE_LABELS: Record<PlanSource, string> = {
  admin_grant: 'Admin-granted',
  dodo_subscription: 'Paid subscription',
  default_free: 'Free',
};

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

/**
 * One administrator plan assignment. An active, unexpired row outranks the
 * verified Dodo entitlement; an expired or revoked row is ignored entirely.
 */
export interface AdminPlanAssignmentRecord {
  id: string;
  plan_key: string | null;
  status: string | null;
  starts_at: string | null;
  expires_at: string | null;
  custom_features: string[] | null;
  custom_credit_allocation: number | string | null;
  custom_limits: Record<string, unknown> | null;
}

export interface CreditSnapshot {
  subscriptionCredits: string;
  adminPlanCredits?: string;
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
  adminPlanCredits: string;
  purchasedCredits: string;
  availableCredits: string;
  customCreditAllocation: string | null;
  /** Which source decided the effective plan. */
  planSource: PlanSource;
  /** True only for a verified paid subscription, never for an admin grant. */
  paidSubscriptionActive: boolean;
  /** The assignment behind an admin_grant source, when there is one. */
  adminAssignmentId: string | null;
  /** Expiry of the active admin assignment, if it has one. */
  adminAssignmentExpiresAt: string | null;
  /** Monthly plan allowance for the effective plan, before consumption. */
  planMonthlyCredits: string | null;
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

function configuredFreeAllowance(limits: LimitRecord[] = []): string | null {
  const row = limits.find(
    (candidate) =>
      candidate.plan_key === 'free' &&
      candidate.resource === 'monthly_usage_credits'
  );
  const value = row ? readLimitValue(row.limit_value) : null;
  return value === null ? null : String(value);
}

export function resolveEntitlements(input: {
  userId: string;
  entitlement: EntitlementRecord | null;
  customGrant?: CustomGrantRecord | null;
  limits?: LimitRecord[];
  /** Active administrator assignment, when one exists. */
  adminAssignment?: AdminPlanAssignmentRecord | null;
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

  // Precedence: active admin override, then verified Dodo billing, then Free.
  // An expired or revoked override is ignored, so the caller silently falls
  // back to whatever billing actually verifies.
  const adminGrant = activeAdminGrant(input.adminAssignment, now);

  if (!input.entitlement) {
    if (adminGrant) {
      return {
        ok: true,
        entitlements: adminEntitlements({
          userId: input.userId,
          grant: adminGrant,
          credits,
          planLimits: input.limits ?? [],
        }),
      };
    }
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
        adminPlanCredits: credits.adminPlanCredits ?? '0',
        purchasedCredits: credits.purchasedCredits,
        availableCredits: credits.availableCredits,
        customCreditAllocation: null,
        planSource: 'default_free',
        paidSubscriptionActive: false,
        adminAssignmentId: null,
        adminAssignmentExpiresAt: null,
        planMonthlyCredits: configuredFreeAllowance(input.limits),
      },
    };
  }

  // An active administrator assignment wins over billing regardless of the
  // billing period, so a Free user with a grant is never gated by a period
  // that only describes the Dodo subscription.
  if (adminGrant) {
    return {
      ok: true,
      entitlements: adminEntitlements({
        userId: input.userId,
        grant: adminGrant,
        credits,
        planLimits: input.limits ?? [],
      }),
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
    if (adminGrant) {
      return {
        ok: true,
        entitlements: adminEntitlements({
          userId: input.userId,
          grant: adminGrant,
          credits,
          planLimits: input.limits ?? [],
        }),
      };
    }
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
        adminPlanCredits: credits.adminPlanCredits ?? '0',
        purchasedCredits: credits.purchasedCredits,
        availableCredits: credits.availableCredits,
        customCreditAllocation: null,
        planSource: 'default_free',
        paidSubscriptionActive: false,
        adminAssignmentId: null,
        adminAssignmentExpiresAt: null,
        planMonthlyCredits: configuredFreeAllowance(input.limits),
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
      adminPlanCredits: credits.adminPlanCredits ?? '0',
      purchasedCredits: credits.purchasedCredits,
      availableCredits: credits.availableCredits,
      customCreditAllocation,
      planSource: periodActive && planKey ? 'dodo_subscription' : 'default_free',
      paidSubscriptionActive: periodActive && Boolean(planKey),
      adminAssignmentId: null,
      adminAssignmentExpiresAt: null,
      planMonthlyCredits:
        periodActive && planKey ? monthlyCreditsForPlan(planKey) : null,
    },
  };
}

/**
 * The active administrator assignment, or null when there is none.
 *
 * A row only counts while it is `active`, has started and has not expired.
 * Server time (UTC) decides, so a stale frontend cache can never keep paid
 * features alive past expiry.
 */
export function activeAdminGrant(
  assignment: AdminPlanAssignmentRecord | null | undefined,
  now: Date
): {
  id: string;
  /** `free` is a valid assignment that grants no paid features. */
  planKey: MavlyPlanKey | 'free';
  expiresAt: string | null;
  monthlyCredits: string | null;
  features: MavlyFeature[];
  limits: Partial<Record<MavlyLimitResource, number>>;
} | null {
  if (!assignment) return null;
  if ((assignment.status ?? '').trim().toLowerCase() !== 'active') return null;

  const storedPlan = (assignment.plan_key ?? '').trim().toLowerCase();
  if (storedPlan === 'free' || storedPlan === 'none') {
    // A Free assignment is active but carries no features or allowance.
    const starts = assignment.starts_at ? new Date(assignment.starts_at) : null;
    if (starts && (Number.isNaN(starts.getTime()) || starts.getTime() > now.getTime())) {
      return null;
    }
    let freeExpiry: string | null = null;
    if (assignment.expires_at) {
      const expires = new Date(assignment.expires_at);
      if (Number.isNaN(expires.getTime()) || expires.getTime() <= now.getTime()) {
        return null;
      }
      freeExpiry = assignment.expires_at;
    }
    return {
      id: assignment.id,
      planKey: 'free',
      expiresAt: freeExpiry,
      monthlyCredits: null,
      features: [],
      limits: {},
    };
  }

  const planKey = planKeyFromStoredName(assignment.plan_key);
  if (!planKey) return null;

  if (assignment.starts_at) {
    const starts = new Date(assignment.starts_at);
    if (Number.isNaN(starts.getTime()) || starts.getTime() > now.getTime()) {
      return null;
    }
  }

  let expiresAt: string | null = null;
  if (assignment.expires_at) {
    const expires = new Date(assignment.expires_at);
    if (Number.isNaN(expires.getTime()) || expires.getTime() <= now.getTime()) {
      return null;
    }
    expiresAt = assignment.expires_at;
  }

  // Custom grants carry only what an administrator explicitly approved.
  const features: MavlyFeature[] =
    planKey === 'custom'
      ? (assignment.custom_features ?? []).filter(isMavlyFeature)
      : [...PLAN_FEATURES[planKey]];

  const limits: Partial<Record<MavlyLimitResource, number>> = {};
  if (planKey === 'custom') {
    for (const [resource, raw] of Object.entries(
      assignment.custom_limits ?? {}
    )) {
      if (!isLimitResource(resource)) continue;
      const value = readLimitValue(raw);
      if (value !== null) limits[resource] = value;
    }
  }

  const monthlyCredits =
    planKey === 'custom'
      ? assignment.custom_credit_allocation === null ||
        assignment.custom_credit_allocation === undefined
        ? null
        : String(assignment.custom_credit_allocation)
      : monthlyCreditsForPlan(planKey);

  return {
    id: assignment.id,
    planKey,
    expiresAt,
    monthlyCredits,
    features,
    limits,
  };
}

/** Effective entitlements for an active administrator assignment. */
function adminEntitlements(input: {
  userId: string;
  grant: NonNullable<ReturnType<typeof activeAdminGrant>>;
  credits: CreditSnapshot;
  planLimits: LimitRecord[];
}): EffectiveEntitlements {
  const { grant } = input;
  // `free` is the assignment's stored spelling; the effective plan uses `none`.
  const planKey: EffectivePlanKey = grant.planKey === 'free' ? 'none' : grant.planKey;
  const limits = { ...grant.limits };
  if (grant.planKey !== 'custom') {
    for (const row of input.planLimits) {
      if (row.plan_key !== grant.planKey) continue;
      if (!isLimitResource(row.resource)) continue;
      const value = readLimitValue(row.limit_value);
      if (value !== null) limits[row.resource] = value;
    }
  }
  const planMonthlyCredits =
    grant.monthlyCredits ??
    (grant.planKey === 'free' && limits.monthly_usage_credits !== undefined
      ? String(limits.monthly_usage_credits)
      : null);
  return {
    userId: input.userId,
    // An admin grant never invents a Dodo subscription id.
    subscriptionId: null,
    planKey,
    planName: PLAN_NAMES[planKey],
    subscriptionStatus: 'active',
    billingInterval: null,
    currentPeriodStart: null,
    currentPeriodEnd: grant.expiresAt,
    cancelAtPeriodEnd: false,
    entitled: grant.features.length > 0,
    denialReason: grant.features.length > 0 ? null : 'ADMIN_GRANT_HAS_NO_FEATURES',
    entitlements: grant.features,
    limits,
    configuredLimits: Object.keys(limits) as MavlyLimitResource[],
    subscriptionCredits: input.credits.subscriptionCredits,
    adminPlanCredits: input.credits.adminPlanCredits ?? '0',
    purchasedCredits: input.credits.purchasedCredits,
    availableCredits: input.credits.availableCredits,
    customCreditAllocation:
      grant.planKey === 'custom' ? grant.monthlyCredits : null,
    planSource: 'admin_grant',
    paidSubscriptionActive: false,
    adminAssignmentId: grant.id,
    adminAssignmentExpiresAt: grant.expiresAt,
    planMonthlyCredits,
  };
}

export function hasEntitlement(
  entitlements: EffectiveEntitlements,
  feature: MavlyFeature
): boolean {
  return entitlements.entitled && entitlements.entitlements.includes(feature);
}
