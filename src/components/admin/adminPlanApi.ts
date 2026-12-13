import {
  AdminApiError,
  requestAdminJson,
} from './adminAnalyticsApi';

/**
 * Administrator plan assignment client.
 *
 * Talks to the existing admin entitlement endpoints. An assignment is an
 * administrative grant: the server records it as `admin_grant` and never as a
 * paid subscription.
 */

export type AdminPlanKey = 'free' | 'starter' | 'pro' | 'agency' | 'custom';

export interface AdminPlanAssignment {
  id: string;
  userId: string;
  planKey: AdminPlanKey;
  status: string;
  source: 'admin_grant';
  startsAt: string;
  expiresAt: string | null;
  assignedBy: string;
  reason: string;
  monthlyCredits: string | null;
  features: string[];
  limits: Record<string, number>;
  active: boolean;
}

export interface AdminPlanHistoryEntry {
  id: string;
  assignmentId: string;
  previousPlan: string | null;
  newPlan: string;
  previousSource: string | null;
  newSource: string;
  previousAllowance: string | null;
  newAllowance: string | null;
  reason: string;
  actorId: string;
  createdAt: string;
}

export interface AdminPlanAssignmentState {
  userId: string;
  effectivePlan: string;
  effectivePlanName: string;
  planSource: 'admin_grant' | 'dodo_subscription' | 'default_free';
  paidSubscriptionActive: boolean;
  effectiveFeatures: string[];
  effectiveLimits: Record<string, number>;
  planMonthlyCredits: string | null;
  configuredFreeAllowance: string | null;
  credits: {
    period: string;
    granted: string;
    consumed: string;
    remaining: string;
  };
  assignment: AdminPlanAssignment | null;
  history: AdminPlanHistoryEntry[];
}

export interface AdminCreditAdjustment {
  userId: string;
  amount: number;
  category: string;
  applied: string;
  planModified: false;
}

interface RawAssignment {
  id?: unknown;
  userId?: unknown;
  planKey?: unknown;
  status?: unknown;
  source?: unknown;
  startsAt?: unknown;
  expiresAt?: unknown;
  assignedBy?: unknown;
  reason?: unknown;
  monthlyCredits?: unknown;
  features?: unknown;
  limits?: unknown;
  active?: unknown;
}

function asString(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : '';
}

function asNullableString(value: unknown): string | null {
  return value === null || value === undefined || value === ''
    ? null
    : String(value);
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function asNumberRecord(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).flatMap(([key, raw]) => {
      const number = typeof raw === 'number' ? raw : Number(raw);
      return Number.isFinite(number) && number >= 0
        ? [[key, number]]
        : [];
    })
  );
}

function mapAssignment(raw: RawAssignment): AdminPlanAssignment {
  return {
    id: asString(raw.id),
    userId: asString(raw.userId),
    planKey: asString(raw.planKey) as AdminPlanKey,
    status: asString(raw.status) || 'active',
    // The server is the only authority on the source.
    source: 'admin_grant',
    startsAt: asString(raw.startsAt),
    expiresAt: asNullableString(raw.expiresAt),
    assignedBy: asString(raw.assignedBy),
    reason: asString(raw.reason),
    monthlyCredits: asNullableString(raw.monthlyCredits),
    features: Array.isArray(raw.features)
      ? raw.features.filter((item): item is string => typeof item === 'string')
      : [],
    limits:
      raw.limits && typeof raw.limits === 'object'
        ? (raw.limits as Record<string, number>)
        : {},
    active: raw.active === true,
  };
}

export async function fetchPlanAssignment(
  accessToken: string,
  userId: string
): Promise<AdminPlanAssignmentState> {
  const payload = await requestAdminJson<{
    effectivePlan?: unknown;
    effectivePlanName?: unknown;
    planSource?: unknown;
    paidSubscriptionActive?: unknown;
    effectiveFeatures?: unknown;
    effectiveLimits?: unknown;
    planMonthlyCredits?: unknown;
    configuredFreeAllowance?: unknown;
    credits?: {
      period?: unknown;
      granted?: unknown;
      consumed?: unknown;
      remaining?: unknown;
    };
    assignment?: RawAssignment | null;
    history?: unknown;
  }>(
    `/api/admin/entitlements/users/${encodeURIComponent(userId)}/plan-assignment`,
    accessToken
  );

  const source = asString(payload.planSource);
  const history = Array.isArray(payload.history)
    ? (payload.history as Array<Record<string, unknown>>).map((entry) => ({
        id: asString(entry.id),
        assignmentId: asString(entry.assignmentId),
        previousPlan: asNullableString(entry.previousPlan),
        newPlan: asString(entry.newPlan),
        previousSource: asNullableString(entry.previousSource),
        newSource: asString(entry.newSource),
        previousAllowance: asNullableString(entry.previousAllowance),
        newAllowance: asNullableString(entry.newAllowance),
        reason: asString(entry.reason),
        actorId: asString(entry.actorId),
        createdAt: asString(entry.createdAt),
      }))
    : [];

  return {
    userId,
    effectivePlan: asString(payload.effectivePlan) || 'none',
    effectivePlanName: asString(payload.effectivePlanName) || 'Free',
    planSource:
      source === 'admin_grant' || source === 'dodo_subscription'
        ? source
        : 'default_free',
    paidSubscriptionActive: payload.paidSubscriptionActive === true,
    effectiveFeatures: asStringArray(payload.effectiveFeatures),
    effectiveLimits: asNumberRecord(payload.effectiveLimits),
    planMonthlyCredits: asNullableString(payload.planMonthlyCredits),
    configuredFreeAllowance: asNullableString(payload.configuredFreeAllowance),
    credits: {
      period: asString(payload.credits?.period),
      granted: asString(payload.credits?.granted) || '0',
      consumed: asString(payload.credits?.consumed) || '0',
      remaining: asString(payload.credits?.remaining) || '0',
    },
    assignment: payload.assignment ? mapAssignment(payload.assignment) : null,
    history,
  };
}

export interface AssignPlanInput {
  planKey: AdminPlanKey;
  durationDays: 7 | 30 | 90 | null;
  reason: string;
  idempotencyKey: string;
  custom?: {
    features: string[];
    creditAllocation: number | null;
    limits: Record<string, number>;
  } | null;
}

export async function assignUserPlan(
  accessToken: string,
  userId: string,
  input: AssignPlanInput
): Promise<{
  assignment: AdminPlanAssignment;
  credits: {
    period: string;
    allowance: string | null;
    consumed: string;
    previousAllowance: string;
    targetAllowance: string;
    delta: string;
  };
  planSource: 'admin_grant';
  paidSubscriptionModified: false;
}> {
  const payload = await requestAdminJson<{
    assignment?: RawAssignment;
    credits?: {
      period?: unknown;
      allowance?: unknown;
      consumed?: unknown;
      previousAllowance?: unknown;
      targetAllowance?: unknown;
      delta?: unknown;
    };
    planSource?: unknown;
    paidSubscriptionModified?: unknown;
  }>(
    `/api/admin/entitlements/users/${encodeURIComponent(userId)}/plan-assignment`,
    accessToken,
    { method: 'POST', body: input }
  );

  if (!payload.assignment) {
    throw new AdminApiError(
      502,
      'INVALID_PLAN_ASSIGNMENT_RESPONSE',
      'The plan assignment was not confirmed by the server.'
    );
  }

  const credits = payload.credits ?? {};
  return {
    assignment: mapAssignment(payload.assignment),
    credits: {
      period: asString(credits.period),
      allowance: asNullableString(credits.allowance),
      consumed: asString(credits.consumed) || '0',
      previousAllowance: asString(credits.previousAllowance) || '0',
      targetAllowance: asString(credits.targetAllowance) || '0',
      delta: asString(credits.delta) || '0',
    },
    planSource: 'admin_grant',
    paidSubscriptionModified: false,
  };
}

export async function clearUserPlanAssignment(
  accessToken: string,
  userId: string,
  reason: string
): Promise<{ cleared: boolean; effectivePlan: string; planSource: string }> {
  const payload = await requestAdminJson<{
    cleared?: unknown;
    effectivePlan?: unknown;
    planSource?: unknown;
  }>(
    `/api/admin/entitlements/users/${encodeURIComponent(userId)}/plan-assignment`,
    accessToken,
    { method: 'DELETE', body: { reason } }
  );

  return {
    cleared: payload.cleared === true,
    effectivePlan: asString(payload.effectivePlan) || 'none',
    planSource: asString(payload.planSource) || 'default_free',
  };
}

export async function adjustUserCredits(
  accessToken: string,
  userId: string,
  input: {
    amount: number;
    category: string;
    reason: string;
    reference?: string | null;
    idempotencyKey: string;
  }
): Promise<AdminCreditAdjustment> {
  const payload = await requestAdminJson<{
    amount?: unknown;
    category?: unknown;
    applied?: unknown;
    planModified?: unknown;
  }>(
    `/api/admin/entitlements/users/${encodeURIComponent(userId)}/credit-adjustments`,
    accessToken,
    { method: 'POST', body: input }
  );

  return {
    userId,
    amount: typeof payload.amount === 'number' ? payload.amount : input.amount,
    category: asString(payload.category) || input.category,
    applied: asString(payload.applied) || '0',
    planModified: false,
  };
}