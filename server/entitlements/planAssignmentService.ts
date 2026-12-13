import type { SupabaseClient } from '@supabase/supabase-js';
import {
  allowanceForPlan,
  featuresForPlan,
  readPlanLimits,
  validateCustomConfig,
  type AssignmentResult,
  type AssignmentView,
  type PlanAssignmentPlanKey,
} from './adminPlanAssignment.ts';
import type { MavlyFeature, MavlyLimitResource } from './catalog.ts';

export interface AssignPlanInput {
  userId: string;
  actorId: string;
  planKey: PlanAssignmentPlanKey;
  durationDays: number | null;
  reason: string;
  idempotencyKey: string;
  custom?: {
    features: MavlyFeature[];
    creditAllocation: string | null;
    limits: Partial<Record<MavlyLimitResource, number>>;
  } | null;
}

export interface AssignmentCreditsView {
  period: string;
  periodStart: string;
  periodEnd: string;
  allowance: string | null;
  consumed: string;
  previousAllowance: string;
  targetAllowance: string;
  delta: string;
}

function asString(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function asNullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function configuredLimits(
  planKey: PlanAssignmentPlanKey,
  rows: Array<{ plan_key: string; resource: string; limit_value: number | string }>
): Partial<Record<MavlyLimitResource, number>> {
  const limits: Partial<Record<MavlyLimitResource, number>> = {};
  for (const row of rows) {
    if (row.plan_key !== planKey) continue;
    const value = Number(row.limit_value);
    if (Number.isFinite(value) && value >= 0) {
      limits[row.resource as MavlyLimitResource] = Math.floor(value);
    }
  }
  return limits;
}

function mapAssignment(
  raw: Record<string, unknown>,
  input: AssignPlanInput,
  allowance: string | null,
  planLimits: Array<{ plan_key: string; resource: string; limit_value: number | string }>
): AssignmentView {
  const plan = String(raw.plan_key ?? input.planKey) as PlanAssignmentPlanKey;
  const custom = {
    features: input.custom?.features ?? [],
    limits: input.custom?.limits ?? {},
  };
  const configured = plan === 'custom' ? custom.limits : configuredLimits(plan, planLimits);
  return {
    id: asString(raw.id),
    userId: asString(raw.user_id) || input.userId,
    planKey: plan,
    status: asString(raw.status) || 'active',
    source: 'admin_grant',
    startsAt: asString(raw.starts_at),
    expiresAt: asNullableString(raw.expires_at),
    assignedBy: asString(raw.assigned_by) || input.actorId,
    reason: asString(raw.reason) || input.reason,
    monthlyCredits: allowance,
    features: featuresForPlan(plan, custom).features,
    limits: configured,
    active: asString(raw.status) === 'active',
  };
}

function failure(
  status: number,
  code: string,
  message: string
): { ok: false; status: number; code: string; message: string } {
  return { ok: false, status, code, message };
}

export async function assignPlan(
  db: SupabaseClient,
  input: AssignPlanInput
): Promise<
  AssignmentResult<{
    assignment: AssignmentView;
    credits: AssignmentCreditsView;
  }>
> {
  let planLimits: Array<{
    plan_key: string;
    resource: string;
    limit_value: number | string;
  }>;
  try {
    planLimits = await readPlanLimits(db);
  } catch (error) {
    console.error('[admin-plan-assignment] plan limits read failed', {
      userId: input.userId,
      error: error instanceof Error ? error.message : String(error),
    });
    return failure(
      503,
      'PLAN_LIMITS_READ_FAILED',
      'Plan limits could not be read.'
    );
  }

  let custom = input.custom ?? null;
  if (input.planKey === 'custom') {
    const validated = validateCustomConfig({
      features: custom?.features,
      creditAllocation: custom?.creditAllocation,
      limits: custom?.limits,
    });
    if (!validated.ok) return failure(400, validated.code, validated.message);
    custom = {
      features: validated.features,
      creditAllocation: validated.creditAllocation,
      limits: validated.limits,
    };
  } else {
    custom = null;
  }

  const freeAllowance = planLimits.find(
    (row) =>
      row.plan_key === 'free' && row.resource === 'monthly_usage_credits'
  )?.limit_value;
  const allowance = allowanceForPlan(
    input.planKey,
    custom?.creditAllocation ?? null,
    freeAllowance
  );
  let rpcData: unknown = null;
  let rpcError: { code?: string; message?: string } | null = null;
  try {
    const rpcResult = await db.rpc('admin_assign_plan_atomic', {
      p_user_id: input.userId,
      p_actor_id: input.actorId,
      p_plan_key: input.planKey,
      p_duration_days: input.durationDays,
      p_reason: input.reason,
      p_idempotency_key: input.idempotencyKey,
      p_custom_features: custom?.features ?? [],
      p_custom_credit_allocation: custom?.creditAllocation ?? null,
      p_custom_limits: custom?.limits ?? {},
      p_new_allowance: allowance,
    });
    rpcData = rpcResult.data;
    rpcError = rpcResult.error;
  } catch (error) {
    console.error('[admin-plan-assignment] atomic RPC unavailable', {
      userId: input.userId,
      error: error instanceof Error ? error.message : String(error),
    });
    return failure(
      503,
      'ASSIGNMENT_TRANSACTION_UNAVAILABLE',
      'The plan assignment service is unavailable.'
    );
  }

  if (rpcError || !rpcData) {
    console.error('[admin-plan-assignment] atomic assignment failed', {
      userId: input.userId,
      code: rpcError?.code ?? null,
    });
    return failure(
      500,
      'ASSIGNMENT_TRANSACTION_FAILED',
      'The plan assignment could not be completed.'
    );
  }

  const result = rpcData as Record<string, unknown>;
  if (result.ok !== true) {
    const code = asString(result.code) || 'ASSIGNMENT_TRANSACTION_FAILED';
    return failure(
      code === 'IDEMPOTENCY_KEY_CONFLICT' ? 409 : 500,
      code,
      code === 'IDEMPOTENCY_KEY_CONFLICT'
        ? 'That idempotency key was already used for a different assignment.'
        : 'The plan assignment could not be completed.'
    );
  }

  const assignmentRow =
    result.assignment && typeof result.assignment === 'object'
      ? (result.assignment as Record<string, unknown>)
      : null;
  if (!assignmentRow) {
    return failure(
      502,
      'INVALID_ASSIGNMENT_RESPONSE',
      'The database did not confirm the plan assignment.'
    );
  }

  const creditValues =
    result.credits && typeof result.credits === 'object'
      ? (result.credits as Record<string, unknown>)
      : {};
  const assignment = mapAssignment(assignmentRow, input, allowance, planLimits);
  return {
    ok: true,
    assignment,
    credits: {
      period: asString(creditValues.period),
      periodStart: asString(creditValues.periodStart),
      periodEnd: asString(creditValues.periodEnd),
      allowance: asNullableString(creditValues.allowance),
      consumed: asString(creditValues.consumed || '0'),
      previousAllowance: asString(creditValues.previousAllowance || '0'),
      targetAllowance: asString(creditValues.targetAllowance || '0'),
      delta: asString(creditValues.delta || '0'),
    },
  };
}

export async function clearAssignment(
  db: SupabaseClient,
  input: { userId: string; actorId: string; reason: string }
): Promise<AssignmentResult<{ cleared: boolean; effectivePlan?: string; planSource?: string }>> {
  let data: unknown = null;
  let error: { code?: string; message?: string } | null = null;
  try {
    const result = await db.rpc('admin_clear_plan_assignment_atomic', {
      p_user_id: input.userId,
      p_actor_id: input.actorId,
      p_reason: input.reason,
    });
    data = result.data;
    error = result.error;
  } catch (err) {
    console.error('[admin-plan-assignment] atomic clear RPC unavailable', {
      userId: input.userId,
      error: err instanceof Error ? err.message : String(err),
    });
    return failure(
      503,
      'ASSIGNMENT_CLEAR_TRANSACTION_UNAVAILABLE',
      'The assignment service is unavailable.'
    );
  }
  if (error || !data) {
    console.error('[admin-plan-assignment] atomic clear failed', {
      userId: input.userId,
      code: error?.code ?? null,
    });
    return failure(
      500,
      'ASSIGNMENT_CLEAR_TRANSACTION_FAILED',
      'The assignment could not be cleared.'
    );
  }

  const result = data as Record<string, unknown>;
  if (result.ok !== true) {
    return failure(
      500,
      asString(result.code) || 'ASSIGNMENT_CLEAR_TRANSACTION_FAILED',
      'The assignment could not be cleared.'
    );
  }
  return {
    ok: true,
    cleared: result.cleared === true,
    effectivePlan: asString(result.effectivePlan),
    planSource: asString(result.planSource),
  };
}

export function describeAssignment(
  assignment: {
    id: string;
    user_id?: string;
    plan_key: string | null;
    status: string | null;
    starts_at: string | null;
    expires_at: string | null;
    assigned_by?: string | null;
    reason?: string | null;
    custom_features?: string[] | null;
    custom_credit_allocation?: string | number | null;
    custom_limits?: Partial<Record<MavlyLimitResource, number>> | null;
  },
  monthlyCredits: string | null,
  planLimits: Array<{ plan_key: string; resource: string; limit_value: number | string }> = [],
  userId = ''
): AssignmentView {
  const normalized = String(assignment.plan_key ?? 'free') as PlanAssignmentPlanKey;
  const custom = {
    features: (assignment.custom_features ?? []).filter(
      (feature): feature is MavlyFeature => typeof feature === 'string'
    ),
    limits: assignment.custom_limits ?? {},
  };
  return {
    id: assignment.id,
    userId: assignment.user_id ?? userId,
    planKey: normalized,
    status: String(assignment.status ?? 'active'),
    source: 'admin_grant',
    startsAt: String(assignment.starts_at ?? ''),
    expiresAt: assignment.expires_at ?? null,
    assignedBy: assignment.assigned_by ?? '',
    reason: assignment.reason ?? '',
    monthlyCredits,
    features: featuresForPlan(normalized, custom).features,
    limits:
      normalized === 'custom'
        ? custom.limits
        : configuredLimits(normalized, planLimits),
    active: String(assignment.status ?? '') === 'active',
  };
}
