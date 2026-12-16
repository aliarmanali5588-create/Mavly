import { Decimal } from 'decimal.js';
import { toLedgerString } from './creditMath.ts';
import { MAVLY_PLANS } from '../payments/plans.ts';

/**
 * Approved Mavly plan credit allocations. Yearly subscribers receive their
 * credits monthly (never all twelve months at once), so the monthly allowance
 * is the only grant amount used by this engine.
 */
export const PLAN_MONTHLY_CREDITS = {
  starter: String(MAVLY_PLANS.starter.monthlyCredits),
  pro: String(MAVLY_PLANS.pro.monthlyCredits),
  agency: String(MAVLY_PLANS.agency.monthlyCredits),
} as const;

export type MonthlyCreditPlanId = keyof typeof PLAN_MONTHLY_CREDITS;

/** Monthly credits for a plan. Custom plans must pass an explicit amount. */
export function monthlyCreditsForPlan(planId: string): string | null {
  if (planId in PLAN_MONTHLY_CREDITS) {
    return PLAN_MONTHLY_CREDITS[planId as MonthlyCreditPlanId];
  }
  return null;
}

/** Validates an explicit custom allocation from a verified billing record. */
export function validateCustomCredits(amount: unknown): string | null {
  if (typeof amount !== 'string' && typeof amount !== 'number') return null;
  try {
    const value = new Decimal(amount);
    if (!value.isFinite() || value.lte(0)) return null;
    return toLedgerString(value);
  } catch {
    return null;
  }
}

/**
 * Idempotency keys for verified billing grants. A retried webhook reuses the
 * same key, so the ledger can never grant the same billing period twice.
 */
export function subscriptionGrantKey(input: {
  subscriptionId: string;
  periodStart: string;
}): string {
  return `sub:${input.subscriptionId}:${input.periodStart.slice(0, 10)}`;
}

export function purchaseGrantKey(input: { paymentId: string }): string {
  return `buy:${input.paymentId}`;
}
