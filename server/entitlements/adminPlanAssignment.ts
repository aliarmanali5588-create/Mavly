import type { SupabaseClient } from '@supabase/supabase-js';
import { Decimal } from 'decimal.js';
import {
  LIMIT_RESOURCES,
  PLAN_FEATURES,
  isLimitResource,
  isMavlyFeature,
  isMavlyPlanKey,
  type MavlyFeature,
  type MavlyLimitResource,
  type MavlyPlanKey,
} from './catalog.ts';
import {
  activeAdminGrant,
  type AdminPlanAssignmentRecord,
  type PlanSource,
} from './resolver.ts';
import {
  creditPeriodKey,
  creditPeriodEnd,
  creditPeriodStart,
  planAllowanceKey,
  planPeriodAllowance,
  reconcilePlanAllowance,
} from '../credits/planAllowance.ts';
import { monthlyCreditsForPlan } from '../credits/allowances.ts';

/**
 * Administrator plan assignment.
 *
 * One assignment is one row in `admin_plan_assignments` plus one immutable
 * history row plus, when the plan carries an allowance, exactly one
 * plan-period ledger row. Nothing here writes a Dodo subscription, a payment
 * id or a paid status: an admin grant is its own source of truth.
 */

export type PlanAssignmentPlanKey = MavlyPlanKey | 'free';

export interface AssignmentRequest {
  userId: string;
  actorId: string;
  planKey: PlanAssignmentPlanKey;
  /** 7 | 30 | 90 days, or null for an explicit permanent grant. */
  durationDays: number | null;
  reason: string;
  idempotencyKey: string;
  custom?: {
    features: unknown;
    creditAllocation: unknown;
    limits: unknown;
  } | null;
  now?: Date;
}

export interface AssignmentView {
  id: string;
  userId: string;
  planKey: PlanAssignmentPlanKey;
  status: string;
  source: PlanSource;
  startsAt: string;
  expiresAt: string | null;
  assignedBy: string;
  reason: string;
  monthlyCredits: string | null;
  features: MavlyFeature[];
  limits: Partial<Record<MavlyLimitResource, number>>;
  active: boolean;
}

export type AssignmentResult<T> =
  | ({ ok: true } & T)
  | { ok: false; code: string; message: string; status: number };

export function failure(
  status: number,
  code: string,
  message: string
): { ok: false; code: string; message: string; status: number } {
  return { ok: false, status, code, message };
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value
  );
}

export function normalizePlanKey(value: unknown): PlanAssignmentPlanKey | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'free' || normalized === 'none') return 'free';
  return isMavlyPlanKey(normalized) ? normalized : null;
}

export function normalizeDurationDays(value: unknown): number | null | undefined {
  if (value === null || value === undefined || value === '') return null;
  const numeric = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(numeric)) return undefined;
  const days = Math.floor(numeric);
  if (days !== 7 && days !== 30 && days !== 90) return undefined;
  return days;
}

/** The UTC end of the credit period an assignment starting now belongs to. */
export function assignmentPeriod(now: Date): {
  key: string;
  start: string;
  end: string;
} {
  return {
    key: creditPeriodKey(now),
    start: creditPeriodStart(now).toISOString(),
    end: creditPeriodEnd(now).toISOString(),
  };
}

/**
 * Reads the plan allowance currently on the account for one period from the
 * ledger, plus how much of it has been consumed.
 *
 * Returns null when the period has no plan grant yet, which the caller treats
 * as "nothing granted, nothing consumed".
 */
export async function readPeriodPlanAllowance(
  client: SupabaseClient,
  input: { userId: string; period: string }
): Promise<{ granted: string; consumed: string } | null> {
  const periodStart = new Date(`${input.period}-01T00:00:00.000Z`);
  if (Number.isNaN(periodStart.getTime())) {
    throw new Error('The plan allowance period is invalid.');
  }
  const start = periodStart.toISOString();
  const end = creditPeriodEnd(periodStart).toISOString();
  const { data, error } = await client
    .from('credit_transactions')
    .select('mavly_credits, transaction_type, credit_source')
    .eq('user_id', input.userId)
    .in('transaction_type', [
      'subscription_grant',
      'admin_plan_grant',
      'admin_plan_adjustment',
    ])
    .gte('created_at', start)
    .lt('created_at', end);

  if (error) {
    throw new Error(`plan allowance read failed: ${error.message}`);
  }

  const rows = (data ?? []) as Array<{
    mavly_credits: number | string;
    transaction_type: string;
    credit_source: string;
  }>;

  let granted = new Decimal(0);
  for (const row of rows) {
    try {
      const value = new Decimal(row.mavly_credits ?? 0);
      if (!value.isFinite()) throw new Error('invalid ledger amount');
      granted = granted.plus(value);
    } catch {
      throw new Error('A plan allowance ledger amount is invalid.');
    }
  }

  const { data: usageRows, error: usageError } = await client
    .from('credit_transactions')
    .select('mavly_credits, credit_source, metadata')
    .eq('user_id', input.userId)
    .in('transaction_type', [
      'actual_usage',
      'fixed_action_usage',
      'infrastructure_usage',
    ])
    .gte('created_at', start)
    .lt('created_at', end)
    .eq('status', 'settled');

  if (usageError) {
    throw new Error(`plan usage read failed: ${usageError.message}`);
  }
  let consumed = new Decimal(0);
  for (const row of (usageRows ?? []) as Array<{
    mavly_credits: number | string;
    credit_source: string;
    metadata: Record<string, unknown> | null;
  }>) {
    const metadata = row.metadata ?? {};
    const hasBreakdown =
      Object.prototype.hasOwnProperty.call(metadata, 'subscriptionUsed') ||
      Object.prototype.hasOwnProperty.call(metadata, 'adminPlanUsed');
    let planUsed: Decimal;
    if (hasBreakdown) {
      try {
        planUsed = new Decimal(
          String(metadata.subscriptionUsed ?? 0)
        ).plus(String(metadata.adminPlanUsed ?? 0));
        if (!planUsed.isFinite() || planUsed.lt(0)) {
          throw new Error('invalid usage breakdown');
        }
      } catch {
        throw new Error('A plan usage breakdown is invalid.');
      }
    } else if (
      row.credit_source === 'subscription' ||
      row.credit_source === 'admin_plan'
    ) {
      try {
        planUsed = new Decimal(row.mavly_credits ?? 0).abs();
      } catch {
        throw new Error('A plan usage amount is invalid.');
      }
    } else if (row.credit_source === 'mixed') {
      throw new Error(
        'A mixed credit usage row has no source breakdown; reconciliation is unsafe.'
      );
    } else {
      continue;
    }
    consumed = consumed.plus(planUsed);
  }

  if (rows.length === 0 && consumed.isZero()) return null;
  return {
    granted: granted.toFixed(),
    consumed: consumed.toFixed(),
  };
}

/** Validates a Custom configuration against the official catalog. */
export function validateCustomConfig(input: {
  features: unknown;
  creditAllocation: unknown;
  limits: unknown;
}):
  | {
      ok: true;
      features: MavlyFeature[];
      creditAllocation: string | null;
      limits: Partial<Record<MavlyLimitResource, number>>;
    }
  | { ok: false; code: string; message: string } {
  if (!Array.isArray(input.features)) {
    return {
      ok: false,
      code: 'INVALID_FEATURES',
      message: 'Custom plans require an explicit feature list.',
    };
  }
  if (
    input.limits !== null &&
    input.limits !== undefined &&
    (typeof input.limits !== 'object' || Array.isArray(input.limits))
  ) {
    return {
      ok: false,
      code: 'INVALID_CUSTOM_LIMITS',
      message: 'Custom limits must be a resource-to-value object.',
    };
  }

  const rawFeatures = input.features;
  const features: MavlyFeature[] = [];
  for (const value of rawFeatures) {
    if (!isMavlyFeature(value)) {
      return {
        ok: false,
        code: 'INVALID_FEATURE',
        message: `Unknown feature: ${String(value)}`,
      };
    }
    if (!features.includes(value)) features.push(value);
  }

  let creditAllocation: string | null = null;
  if (input.creditAllocation === null || input.creditAllocation === undefined) {
    return {
      ok: false,
      code: 'CUSTOM_CREDIT_ALLOCATION_REQUIRED',
      message: 'Custom plans require an explicitly configured credit allowance.',
    };
  }
  if (input.creditAllocation !== null && input.creditAllocation !== undefined) {
    if (
      typeof input.creditAllocation === 'string' &&
      !input.creditAllocation.trim()
    ) {
      return {
        ok: false,
        code: 'INVALID_CREDIT_ALLOCATION',
        message: 'The credit allocation must be a non-negative number.',
      };
    }
    const numeric = Number(String(input.creditAllocation).trim());
    if (!Number.isFinite(numeric) || numeric < 0) {
      return {
        ok: false,
        code: 'INVALID_CREDIT_ALLOCATION',
        message: 'The credit allocation must be a non-negative number.',
      };
    }
    creditAllocation = String(Math.floor(numeric));
  }

  const limits: Partial<Record<MavlyLimitResource, number>> = {};
  const rawLimits =
    input.limits && typeof input.limits === 'object'
      ? (input.limits as Record<string, unknown>)
      : {};
  for (const [resource, raw] of Object.entries(rawLimits)) {
    if (!isLimitResource(resource)) {
      return {
        ok: false,
        code: 'INVALID_LIMIT_RESOURCE',
        message: `Unknown limit resource: ${resource}`,
      };
    }
    const numeric = Number(String(raw).trim());
    if (!Number.isFinite(numeric) || numeric < 0) {
      return {
        ok: false,
        code: 'INVALID_LIMIT_VALUE',
        message: `${resource} must be a non-negative number.`,
      };
    }
    limits[resource] = Math.floor(numeric);
  }

  return { ok: true, features, creditAllocation, limits };
}

/**
 * The features and limits an assignment grants, taken from the official
 * catalog. Free removes every paid override; Custom grants only what was
 * explicitly approved.
 */
export function featuresForPlan(
  planKey: PlanAssignmentPlanKey,
  custom?: { features: MavlyFeature[]; limits: Partial<Record<MavlyLimitResource, number>> } | null
): { features: MavlyFeature[]; limits: Partial<Record<MavlyLimitResource, number>> } {
  if (planKey === 'free') return { features: [], limits: {} };
  if (planKey === 'custom') {
    return {
      features: custom?.features ?? [],
      limits: custom?.limits ?? {},
    };
  }
  return { features: [...PLAN_FEATURES[planKey]], limits: {} };
}

/** The monthly allowance an assignment grants, or null for none. */
export function allowanceForPlan(
  planKey: PlanAssignmentPlanKey,
  customCreditAllocation?: string | null,
  freeAllowance?: string | number | null
): string | null {
  if (planKey === 'free') {
    return planPeriodAllowance({
      planKey: 'free',
      freeAllowance: freeAllowance ?? null,
    });
  }
  if (planKey === 'custom') {
    return planPeriodAllowance({
      planKey: 'custom',
      customAllocation: customCreditAllocation ?? null,
    });
  }
  return monthlyCreditsForPlan(planKey);
}

/** All configured plan limits, keyed by plan, for the resolver. */
export async function readPlanLimits(
  client: SupabaseClient
): Promise<Array<{ plan_key: string; resource: string; limit_value: number | string }>> {
  const { data, error } = await client
    .from('plan_entitlement_limits')
    .select('plan_key, resource, limit_value');
  if (error) {
    throw new Error(`plan limits read failed: ${error.message}`);
  }
  return (data ?? []) as Array<{
    plan_key: string;
    resource: string;
    limit_value: number | string;
  }>;
}

/** The active assignment for a user, or null. */
export async function readActiveAssignment(
  client: SupabaseClient,
  userId: string,
  now: Date
): Promise<AdminPlanAssignmentRecord | null> {
  const { data, error } = await client
    .from('admin_plan_assignments')
    .select(
      'id, user_id, plan_key, status, starts_at, expires_at, custom_features, custom_credit_allocation, custom_limits, assigned_by, reason'
    )
    .eq('user_id', userId)
    .eq('status', 'active')
    .order('created_at', { ascending: false })
    .limit(5);

  if (error) {
    throw new Error(`assignment read failed: ${error.message}`);
  }

  for (const row of (data ?? []) as AdminPlanAssignmentRecord[]) {
    if (activeAdminGrant(row, now)) return row;
  }
  return null;
}

export interface AssignmentHistoryView {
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

export async function readAssignmentHistory(
  client: SupabaseClient,
  userId: string
): Promise<AssignmentHistoryView[]> {
  const { data, error } = await client
    .from('admin_plan_assignment_history')
    .select(
      'id, assignment_id, previous_plan, new_plan, previous_source, new_source, previous_allowance, new_allowance, reason, actor_id, created_at'
    )
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) {
    throw new Error(`assignment history read failed: ${error.message}`);
  }

  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    id: String(row.id ?? ''),
    assignmentId: String(row.assignment_id ?? ''),
    previousPlan: row.previous_plan === null ? null : String(row.previous_plan),
    newPlan: String(row.new_plan ?? ''),
    previousSource:
      row.previous_source === null ? null : String(row.previous_source),
    newSource: String(row.new_source ?? ''),
    previousAllowance:
      row.previous_allowance === null || row.previous_allowance === undefined
        ? null
        : String(row.previous_allowance),
    newAllowance:
      row.new_allowance === null || row.new_allowance === undefined
        ? null
        : String(row.new_allowance),
    reason: String(row.reason ?? ''),
    actorId: String(row.actor_id ?? ''),
    createdAt: String(row.created_at ?? ''),
  }));
}

export { isUuid, LIMIT_RESOURCES, creditPeriodKey, planAllowanceKey, reconcilePlanAllowance };