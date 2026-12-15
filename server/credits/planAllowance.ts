import { Decimal } from 'decimal.js';
import { toLedgerString } from './creditMath.ts';
import { monthlyCreditsForPlan } from './allowances.ts';

/**
 * Deterministic plan-period credit reconciliation.
 *
 * A plan change must never grant a second full allowance. The rule is:
 *
 *   remaining plan allowance = max(0, new plan period allowance
 *                                  - eligible credits already consumed)
 *
 * Purchased credits and referral rewards are never touched: only the plan
 * allowance for the current period is recomputed.
 */

/** The UTC calendar month a period belongs to, e.g. `2026-12`. */
export function creditPeriodKey(instant: Date): string {
  return `${instant.getUTCFullYear()}-${String(instant.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Start of the UTC month containing `instant`. */
export function creditPeriodStart(instant: Date): Date {
  return new Date(
    Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), 1, 0, 0, 0, 0)
  );
}

/** Start of the UTC month after the one containing `instant`. */
export function creditPeriodEnd(instant: Date): Date {
  return new Date(
    Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth() + 1, 1, 0, 0, 0, 0)
  );
}

/**
 * The monthly allowance for an effective plan. Free has no plan allowance
 * unless an administrator configured one; Custom must be explicit.
 */
export function planPeriodAllowance(input: {
  planKey: string;
  customAllocation?: string | number | null;
  freeAllowance?: string | number | null;
}): string | null {
  if (input.planKey === 'custom') {
    if (input.customAllocation === null || input.customAllocation === undefined) {
      return null;
    }
    const value = toDecimalSafe(String(input.customAllocation));
    return value && value.gte(0) ? toLedgerString(value) : null;
  }
  if (input.planKey === 'none' || input.planKey === 'free') {
    if (input.freeAllowance === null || input.freeAllowance === undefined) {
      return null;
    }
    const value = toDecimalSafe(String(input.freeAllowance));
    return value && value.gt(0) ? toLedgerString(value) : null;
  }
  return monthlyCreditsForPlan(input.planKey);
}

export function allowanceForPlan(
  planKey: string,
  customAllocation: string | number | null,
  freeAllowance: string | number | null
): string | null {
  return planPeriodAllowance({ planKey, customAllocation, freeAllowance });
}

function toDecimalSafe(value: string): Decimal | null {
  try {
    const parsed = new Decimal(value);
    return parsed.isFinite() ? parsed : null;
  } catch {
    return null;
  }
}

export interface ReconcileInput {
  /** Allowance the new plan grants for the current period. */
  newPlanAllowance: string | null;
  /** Plan credits already consumed in the current period. */
  consumedInPeriod: string;
  /** Gross plan allowance granted in this period, before consumption. */
  currentPlanAllowance: string;
}

export type ReconcileResult =
  | {
      ok: true;
      /** Signed change to apply to the plan-allowance bucket. */
      delta: string;
      /** Plan allowance the account should hold after the change. */
      targetAllowance: string;
    }
  | { ok: false; code: string; message: string };

/**
 * The signed delta that moves the remaining plan balance to the correct
 * remaining allowance. A plan with no allowance (Free) removes only the
 * remaining plan credits rather than leaving them spendable.
 */
export function reconcilePlanAllowance(input: ReconcileInput): ReconcileResult {
  const consumed = toDecimalSafe(input.consumedInPeriod);
  const current = toDecimalSafe(input.currentPlanAllowance);
  if (!consumed || consumed.lt(0)) {
    return {
      ok: false,
      code: 'INVALID_CONSUMED_CREDITS',
      message: 'Consumed plan credits must be a non-negative number.',
    };
  }
  if (!current || current.lt(0)) {
    return {
      ok: false,
      code: 'INVALID_CURRENT_ALLOWANCE',
      message: 'The current plan allowance must be a non-negative number.',
    };
  }

  const allowance =
    input.newPlanAllowance === null ? null : toDecimalSafe(input.newPlanAllowance);
  if (input.newPlanAllowance !== null && (!allowance || allowance.lt(0))) {
    return {
      ok: false,
      code: 'INVALID_PLAN_ALLOWANCE',
      message: 'The plan allowance must be a non-negative number.',
    };
  }

  const currentRemaining = Decimal.max(current.minus(consumed), 0);
  const target = allowance
    ? Decimal.max(allowance.minus(consumed), 0)
    : new Decimal(0);

  return {
    ok: true,
    delta: toLedgerString(target.minus(currentRemaining)),
    targetAllowance: toLedgerString(target),
  };
}

/**
 * Idempotency key for a plan-period allowance grant. Stable across retries and
 * unique per assignment, plan source and period, so a repeated assignment can
 * never grant the same monthly allowance twice.
 */
export function planAllowanceKey(input: {
  userId: string;
  planSource: string;
  assignmentId: string;
  period: string;
}): string {
  return `plan:${input.userId}:${input.planSource}:${input.assignmentId}:${input.period}`;
}

/** Idempotency key for a compensating manual credit correction. */
export function creditAdjustmentKey(input: {
  userId: string;
  adjustmentId: string;
}): string {
  return `adjust:${input.userId}:${input.adjustmentId}`;
}