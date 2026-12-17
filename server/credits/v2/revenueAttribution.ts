import { Decimal } from 'decimal.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAVLY_PLANS, type MavlyPlanId } from '../../payments/plans.ts';
import { asDecimal, financialError, toUsdString, type DecimalInput } from './allocationHelpers.ts';

/**
 * Revenue attribution for the Credit Engine V2.
 *
 * Sources of truth are existing verified billing records:
 *   - mavly_billing_entitlements + mavly_subscriptions + mavly_payments for
 *     monthly/yearly subscriptions,
 *   - mavly_credit_pack_purchases + matching payments for credit packs,
 *   - credit_transactions grant rows for promotional/free/admin credits.
 *
 * Paid lots use actual net realized revenue divided by allocated credits.
 * Free and promotional credits are marked non-paid and never treated as
 * revenue. If a lot cannot be verified, it is left unresolved instead of
 * inventing a revenue value. This module never mutates payments or plans.
 */

export type RevenueSourceType =
  | 'subscription_monthly'
  | 'subscription_yearly'
  | 'credit_pack'
  | 'promotional'
  | 'free'
  | 'admin_plan'
  | 'referral';

export interface RevenueLot {
  lotKey: string;
  userId: string | null;
  sourceType: RevenueSourceType;
  sourceId: string;
  isPaid: boolean;
  verified: boolean;
  grossRevenueUsd: string;
  netRevenueUsd: string;
  refundUsd: string;
  taxUsd: string;
  credits: string;
  effectiveRevenuePerCreditUsd: string | null;
  currency: string;
  periodStart: string | null;
  periodEnd: string | null;
  configVersion: string | null;
  metadata: Record<string, unknown>;
}

export function subscriptionCreditsForCycle(
  planId: MavlyPlanId,
  billingCycle: 'monthly' | 'yearly'
): Decimal {
  const plan = MAVLY_PLANS[planId];
  if (!plan) {
    throw financialError('UNKNOWN_PLAN', `Unknown plan: ${planId}`);
  }
  const monthly = new Decimal(plan.monthlyCredits);
  return billingCycle === 'yearly' ? monthly.mul(12) : monthly;
}

export function planIdFromRecordName(
  planName: string | null | undefined
): MavlyPlanId | null {
  const normalized = (planName ?? '').trim().toLowerCase();
  if (normalized === 'starter' || normalized === 'pro' || normalized === 'agency') {
    return normalized;
  }
  return null;
}

/**
 * Builds a subscription revenue lot from a verified billing record.
 * All amounts are major currency units in USD.
 */
export function buildSubscriptionLot(input: {
  userId: string;
  planId: MavlyPlanId;
  billingCycle: 'monthly' | 'yearly';
  sourceId: string;
  grossRevenueUsd: DecimalInput;
  refundUsd?: DecimalInput;
  taxUsd?: DecimalInput;
  currency?: string;
  periodStart?: string | null;
  periodEnd?: string | null;
  configVersion?: string | null;
  metadata?: Record<string, unknown>;
}): RevenueLot {
  const currency = (input.currency ?? 'USD').toUpperCase();
  const gross = asDecimal(input.grossRevenueUsd);
  const refund = asDecimal(input.refundUsd ?? 0);
  const tax = asDecimal(input.taxUsd ?? 0);
  if (!gross || gross.lt(0) || !refund || refund.lt(0) || !tax || tax.lt(0)) {
    throw financialError(
      'INVALID_REVENUE_RECORD',
      'Subscription revenue, refunds and taxes must be non-negative decimals.'
    );
  }
  const credits = subscriptionCreditsForCycle(input.planId, input.billingCycle);
  const verified = currency === 'USD' && gross.gt(0) && credits.gt(0);
  const net = gross.minus(refund).minus(tax);
  const effective = verified && net.gt(0) ? net.dividedBy(credits) : null;
  return {
    lotKey: `lot:subscription:${input.sourceId}:${input.billingCycle}`,
    userId: input.userId,
    sourceType:
      input.billingCycle === 'yearly'
        ? 'subscription_yearly'
        : 'subscription_monthly',
    sourceId: input.sourceId,
    isPaid: true,
    verified: Boolean(verified && effective),
    grossRevenueUsd: toUsdString(gross),
    netRevenueUsd: toUsdString(net.lt(0) ? 0 : net),
    refundUsd: toUsdString(refund),
    taxUsd: toUsdString(tax),
    credits: credits.toString(),
    effectiveRevenuePerCreditUsd: effective ? effective.toFixed(12) : null,
    currency,
    periodStart: input.periodStart ?? null,
    periodEnd: input.periodEnd ?? null,
    configVersion: input.configVersion ?? null,
    metadata: input.metadata ?? {},
  };
}

export function buildCreditPackLot(input: {
  userId: string;
  sourceId: string;
  packId: string;
  credits: DecimalInput;
  grossRevenueUsd: DecimalInput;
  refundUsd?: DecimalInput;
  taxUsd?: DecimalInput;
  currency?: string;
  configVersion?: string | null;
  purchasedAt?: string | null;
  metadata?: Record<string, unknown>;
}): RevenueLot {
  const currency = (input.currency ?? 'USD').toUpperCase();
  const credits = asDecimal(input.credits);
  const gross = asDecimal(input.grossRevenueUsd);
  const refund = asDecimal(input.refundUsd ?? 0);
  const tax = asDecimal(input.taxUsd ?? 0);
  if (
    !credits ||
    credits.lte(0) ||
    !gross ||
    gross.lt(0) ||
    !refund ||
    refund.lt(0) ||
    !tax ||
    tax.lt(0)
  ) {
    throw financialError(
      'INVALID_REVENUE_RECORD',
      'Credit pack revenue and credits must be valid positive amounts.'
    );
  }
  const verified = currency === 'USD' && gross.gt(0);
  const net = gross.minus(refund).minus(tax);
  const effective = verified && net.gt(0) ? net.dividedBy(credits) : null;
  return {
    lotKey: `lot:pack:${input.sourceId}`,
    userId: input.userId,
    sourceType: 'credit_pack',
    sourceId: input.sourceId,
    isPaid: true,
    verified: Boolean(verified && effective),
    grossRevenueUsd: toUsdString(gross),
    netRevenueUsd: toUsdString(net.lt(0) ? 0 : net),
    refundUsd: toUsdString(refund),
    taxUsd: toUsdString(tax),
    credits: credits.toString(),
    effectiveRevenuePerCreditUsd: effective ? effective.toFixed(12) : null,
    currency,
    periodStart: input.purchasedAt ?? null,
    periodEnd: null,
    configVersion: input.configVersion ?? null,
    metadata: { packId: input.packId, ...(input.metadata ?? {}) },
  };
}

/** Free, promotional, referral and admin-plan credits carry no paid revenue. */
export function buildNonPaidLot(input: {
  userId: string | null;
  sourceType: 'promotional' | 'free' | 'admin_plan' | 'referral';
  sourceId: string;
  credits: DecimalInput;
  configVersion?: string | null;
  metadata?: Record<string, unknown>;
}): RevenueLot {
  const credits = asDecimal(input.credits);
  if (!credits || credits.lt(0)) {
    throw financialError('INVALID_REVENUE_RECORD', 'Credits must be non-negative.');
  }
  return {
    lotKey: `lot:${input.sourceType}:${input.sourceId}`,
    userId: input.userId,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    isPaid: false,
    verified: true,
    grossRevenueUsd: toUsdString(0),
    netRevenueUsd: toUsdString(0),
    refundUsd: toUsdString(0),
    taxUsd: toUsdString(0),
    credits: credits.toString(),
    effectiveRevenuePerCreditUsd: null,
    currency: 'CREDITS',
    periodStart: null,
    periodEnd: null,
    configVersion: input.configVersion ?? null,
    metadata: input.metadata ?? {},
  };
}

export type WeightedRevenueResult =
  | {
      ok: true;
      revenuePerCreditUsd: string;
      totalNetRevenueUsd: string;
      totalCredits: string;
      paidLotCount: number;
      lotKeys: string[];
    }
  | { ok: false; code: string; message: string };

/**
 * Weighted effective revenue per credit across verified paid lots:
 * sum(net realized revenue) / sum(allocated credits). Free/promotional lots
 * contribute credits but zero revenue, so they lower the effective paid-credit
 * rate only through the paid lots' own denominators. If no verified paid lot
 * exists, the result is unresolved and settlement must fail closed.
 */
export function weightedRevenuePerCredit(
  lots: RevenueLot[],
  options: { asOf?: Date } = {}
): WeightedRevenueResult {
  const asOf = options.asOf ?? new Date();
  const paid = lots.filter((lot) => {
    if (!lot.isPaid || !lot.verified || !lot.effectiveRevenuePerCreditUsd) return false;
    const net = asDecimal(lot.netRevenueUsd);
    const credits = asDecimal(lot.credits);
    if (!net || net.lte(0) || !credits || credits.lte(0)) return false;
    if (
      (lot.sourceType === 'subscription_monthly' ||
        lot.sourceType === 'subscription_yearly') &&
      lot.periodStart &&
      lot.periodEnd
    ) {
      const start = Date.parse(lot.periodStart);
      const end = Date.parse(lot.periodEnd);
      if (Number.isFinite(start) && Number.isFinite(end)) {
        return asOf.getTime() >= start && asOf.getTime() < end;
      }
    }
    return true;
  });

  if (paid.length === 0) {
    return {
      ok: false,
      code: 'UNRESOLVED_REVENUE_ATTRIBUTION',
      message:
        'No verified paid revenue lot is available for this customer. Financial settlement is blocked until revenue attribution is established.',
    };
  }

  let netTotal = new Decimal(0);
  let creditTotal = new Decimal(0);
  for (const lot of paid) {
    netTotal = netTotal.plus(lot.netRevenueUsd);
    creditTotal = creditTotal.plus(lot.credits);
  }
  if (creditTotal.lte(0) || netTotal.lte(0)) {
    return {
      ok: false,
      code: 'UNRESOLVED_REVENUE_ATTRIBUTION',
      message: 'Paid revenue lots produced no positive credits or revenue.',
    };
  }
  const rate = netTotal.dividedBy(creditTotal);
  return {
    ok: true,
    revenuePerCreditUsd: rate.toFixed(12),
    totalNetRevenueUsd: toUsdString(netTotal),
    totalCredits: creditTotal.toString(),
    paidLotCount: paid.length,
    lotKeys: paid.map((lot) => lot.lotKey),
  };
}

function toMinorUsd(minor: unknown): Decimal | null {
  if (typeof minor === 'number' && Number.isFinite(minor) && minor >= 0) {
    return new Decimal(minor).dividedBy(100);
  }
  if (typeof minor === 'string' && /^\d+$/.test(minor.trim())) {
    return new Decimal(minor.trim()).dividedBy(100);
  }
  return null;
}

interface EntitlementRow {
  plan: string | null;
  status: string | null;
  billing_cycle: string | null;
  provider_subscription_id: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
}

interface SubscriptionRow {
  provider_subscription_id: string | null;
  plan: string | null;
  status: string | null;
  currency: string | null;
  amount_minor: number | string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  billing_cycle: string | null;
}

interface PaymentRow {
  provider_payment_id: string;
  provider_subscription_id: string | null;
  plan: string | null;
  amount_minor: number | string | null;
  currency: string | null;
  status: string | null;
  refund_amount_minor: number | string | null;
  paid_at: string | null;
}

interface PackRow {
  id: string;
  pack_id: string;
  credits: number | string;
  amount_minor: number | string;
  currency: string;
  status: string;
  provider_payment_id: string | null;
  granted_at: string | null;
  created_at: string | null;
}

/**
 * Loads revenue lots for one user from existing verified billing tables.
 * Read-only. Never modifies payments, subscriptions or plan catalog.
 */
export async function loadUserRevenueLots(
  admin: SupabaseClient | null,
  userId: string,
  configVersion: string | null = null
): Promise<{ lots: RevenueLot[]; unresolvedReasons: string[] }> {
  if (!admin) {
    return { lots: [], unresolvedReasons: ['credit_database_unavailable'] };
  }
  const unresolvedReasons: string[] = [];
  const lots: RevenueLot[] = [];

  const [entitlementRes, subsRes, paymentsRes, packsRes] = await Promise.all([
    admin
      .from('mavly_billing_entitlements')
      .select(
        'plan, status, billing_cycle, provider_subscription_id, current_period_start, current_period_end'
      )
      .eq('mavly_user_id', userId)
      .maybeSingle(),
    admin
      .from('mavly_subscriptions')
      .select(
        'provider_subscription_id, plan, status, currency, amount_minor, current_period_start, current_period_end, billing_cycle'
      )
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(12),
    admin
      .from('mavly_payments')
      .select(
        'provider_payment_id, provider_subscription_id, plan, amount_minor, currency, status, refund_amount_minor, paid_at'
      )
      .eq('user_id', userId)
      .order('paid_at', { ascending: false })
      .limit(50),
    admin
      .from('mavly_credit_pack_purchases')
      .select(
        'id, pack_id, credits, amount_minor, currency, status, provider_payment_id, granted_at, created_at'
      )
      .eq('mavly_user_id', userId)
      .eq('status', 'completed')
      .order('created_at', { ascending: false })
      .limit(50),
  ]);

  if (entitlementRes.error) unresolvedReasons.push(`entitlement_read:${entitlementRes.error.message}`);
  if (subsRes.error) unresolvedReasons.push(`subscription_read:${subsRes.error.message}`);
  if (paymentsRes.error) unresolvedReasons.push(`payment_read:${paymentsRes.error.message}`);
  if (packsRes.error) unresolvedReasons.push(`pack_read:${packsRes.error.message}`);

  const entitlement = (entitlementRes.data ?? null) as EntitlementRow | null;
  const subscriptions = (subsRes.data ?? []) as SubscriptionRow[];
  const payments = (paymentsRes.data ?? []) as PaymentRow[];
  const packs = (packsRes.data ?? []) as PackRow[];

  const refundsByPayment = new Map<string, Decimal>();
  const refundsBySubscription = new Map<string, Decimal>();
  for (const payment of payments) {
    const refund = toMinorUsd(payment.refund_amount_minor) ?? new Decimal(0);
    if (payment.provider_payment_id) {
      refundsByPayment.set(payment.provider_payment_id, refund);
    }
    if (payment.provider_subscription_id && refund.gt(0)) {
      refundsBySubscription.set(
        payment.provider_subscription_id,
        (refundsBySubscription.get(payment.provider_subscription_id) ?? new Decimal(0)).plus(refund)
      );
    }
  }

  // Active/paid subscription lot.
  const entitlementPlan = planIdFromRecordName(entitlement?.plan);
  if (entitlementPlan) {
    const cycle =
      entitlement?.billing_cycle === 'yearly'
        ? 'yearly'
        : entitlement?.billing_cycle === 'monthly'
          ? 'monthly'
          : null;
    const matchingSub =
      subscriptions.find(
        (sub) =>
          (sub.provider_subscription_id &&
            sub.provider_subscription_id === entitlement?.provider_subscription_id) ||
          (planIdFromRecordName(sub.plan) === entitlementPlan &&
            (cycle === null || sub.billing_cycle === cycle))
      ) ?? null;
    const subCycle =
      cycle ??
      (matchingSub?.billing_cycle === 'yearly' ? 'yearly' : 'monthly');
    if (matchingSub) {
      const amount = toMinorUsd(matchingSub.amount_minor);
      const currency = (matchingSub.currency ?? 'USD').toUpperCase();
      const refund =
        refundsBySubscription.get(matchingSub.provider_subscription_id ?? '') ??
        new Decimal(0);
      if (amount && amount.gt(0)) {
        try {
          lots.push(
            buildSubscriptionLot({
              userId,
              planId: entitlementPlan,
              billingCycle: subCycle,
              sourceId:
                matchingSub.provider_subscription_id ??
                `${entitlementPlan}:${entitlement?.current_period_start ?? 'current'}`,
              grossRevenueUsd: amount,
              refundUsd: refund,
              currency,
              periodStart: matchingSub.current_period_start ?? entitlement?.current_period_start ?? null,
              periodEnd: matchingSub.current_period_end ?? entitlement?.current_period_end ?? null,
              configVersion,
              metadata: { source: 'mavly_subscriptions' },
            })
          );
        } catch (err) {
          unresolvedReasons.push(
            `subscription_lot_invalid:${err instanceof Error ? err.message : String(err)}`
          );
        }
      } else {
        unresolvedReasons.push('subscription_amount_missing');
      }
    } else {
      // Fall back to the newest verified payment for the current plan.
      const paidPayment = payments.find(
        (payment) =>
          planIdFromRecordName(payment.plan) === entitlementPlan &&
          ['captured', 'succeeded', 'paid', 'partially_refunded'].includes(
            (payment.status ?? '').toLowerCase()
          )
      );
      const amount = paidPayment ? toMinorUsd(paidPayment.amount_minor) : null;
      if (paidPayment && amount && amount.gt(0)) {
        try {
          lots.push(
            buildSubscriptionLot({
              userId,
              planId: entitlementPlan,
              billingCycle: subCycle,
              sourceId: paidPayment.provider_payment_id,
              grossRevenueUsd: amount,
              refundUsd: toMinorUsd(paidPayment.refund_amount_minor) ?? new Decimal(0),
              currency: (paidPayment.currency ?? 'USD').toUpperCase(),
              periodStart: entitlement?.current_period_start ?? null,
              periodEnd: entitlement?.current_period_end ?? null,
              configVersion,
              metadata: { source: 'mavly_payments' },
            })
          );
        } catch (err) {
          unresolvedReasons.push(
            `subscription_lot_invalid:${err instanceof Error ? err.message : String(err)}`
          );
        }
      } else {
        unresolvedReasons.push('subscription_billing_record_missing');
      }
    }
  }

  // Purchased credit pack lots.
  for (const pack of packs) {
    const credits = asDecimal(pack.credits);
    const amount = toMinorUsd(pack.amount_minor);
    if (!credits || credits.lte(0) || !amount || amount.lte(0)) {
      unresolvedReasons.push(`pack_invalid:${pack.id}`);
      continue;
    }
    const refund =
      (pack.provider_payment_id
        ? refundsByPayment.get(pack.provider_payment_id)
        : undefined) ?? new Decimal(0);
    try {
      lots.push(
        buildCreditPackLot({
          userId,
          sourceId: pack.id,
          packId: pack.pack_id,
          credits,
          grossRevenueUsd: amount,
          refundUsd: refund,
          currency: pack.currency,
          configVersion,
          purchasedAt: pack.granted_at ?? pack.created_at ?? null,
          metadata: { source: 'mavly_credit_pack_purchases' },
        })
      );
    } catch (err) {
      unresolvedReasons.push(
        `pack_lot_invalid:${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // Non-paid lots (referral/admin/free) are recorded separately and never
  // treated as paid revenue. Query failures are non-fatal for paid attribution.
  const nonPaidRes = await admin
    .from('credit_transactions')
    .select('id, transaction_type, credit_source, mavly_credits, metadata, created_at')
    .eq('user_id', userId)
    .in('transaction_type', [
      'referral_reward',
      'referral_restore',
      'admin_plan_grant',
      'admin_plan_adjustment',
    ])
    .gt('mavly_credits', 0)
    .order('created_at', { ascending: false })
    .limit(50);
  if (!nonPaidRes.error) {
    for (const row of (nonPaidRes.data ?? []) as Array<{
      id: string;
      transaction_type: string;
      credit_source: string | null;
      mavly_credits: number | string;
      metadata: Record<string, unknown> | null;
      created_at: string;
    }>) {
      const credits = asDecimal(row.mavly_credits);
      if (!credits || credits.lte(0)) continue;
      const sourceType =
        row.transaction_type.startsWith('referral')
          ? 'referral'
          : row.transaction_type.startsWith('admin_plan')
            ? 'admin_plan'
            : 'promotional';
      lots.push(
        buildNonPaidLot({
          userId,
          sourceType,
          sourceId: row.id,
          credits,
          configVersion,
          metadata: {
            transactionType: row.transaction_type,
            creditSource: row.credit_source,
            createdAt: row.created_at,
          },
        })
      );
    }
  }

  return { lots, unresolvedReasons };
}
