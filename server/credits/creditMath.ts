import { Decimal } from 'decimal.js';

/**
 * Pure decimal helpers for the credit engine. All financial values use
 * decimal.js; JavaScript floating point is never used for a balance.
 *
 * Rounding rule: convert Totalum credits to Mavly credits with ROUND_HALF_UP
 * at the ledger scale (8 decimal places) only when the final ledger amount is
 * written. Intermediate arithmetic keeps full precision.
 */
export const LEDGER_SCALE = 8;
export const LEDGER_ROUNDING = Decimal.ROUND_HALF_UP;

Decimal.set({ precision: 40, rounding: LEDGER_ROUNDING });

export type DecimalLike = Decimal | string | number;

export function toDecimal(value: DecimalLike): Decimal {
  return value instanceof Decimal ? value : new Decimal(value);
}

export function isValidAmount(value: unknown): boolean {
  if (value instanceof Decimal) return value.isFinite();
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return false;
    return new Decimal(trimmed).isFinite();
  }
  return false;
}

/** Stable string for NUMERIC columns: fixed 8 decimals, no exponent. */
export function toLedgerString(value: DecimalLike): string {
  return toDecimal(value).toFixed(LEDGER_SCALE);
}

/**
 * Converts an authoritative Totalum credit amount into Mavly credits using the
 * approved conversion rate. The result is rounded once, at ledger scale.
 */
export function convertTotalumToMavly(
  totalumCredits: DecimalLike,
  conversionRate: DecimalLike
): Decimal {
  const rate = toDecimal(conversionRate);
  if (rate.lte(0) || !rate.isFinite()) {
    throw new Error('INVALID_CONVERSION_RATE');
  }
  const raw = toDecimal(totalumCredits).mul(rate);
  if (raw.lt(0)) throw new Error('INVALID_CREDIT_AMOUNT');
  return raw.toDecimalPlaces(LEDGER_SCALE, LEDGER_ROUNDING);
}

export interface ChargeSplit {
  subscriptionUsed: Decimal;
  purchasedUsed: Decimal;
  totalCharged: Decimal;
  unbilled: Decimal;
}

/**
 * Splits a charge: subscription credits first, purchased credits second.
 * Never allows a negative balance. When the requested amount exceeds the
 * available balance, the excess is reported as unbilled (never silently
 * dropped, never charged into debt).
 */
export function splitCharge(options: {
  subscriptionCredits: DecimalLike;
  purchasedCredits: DecimalLike;
  amount: DecimalLike;
}): ChargeSplit {
  const subscription = toDecimal(options.subscriptionCredits);
  const purchased = toDecimal(options.purchasedCredits);
  const requested = toDecimal(options.amount);

  if (subscription.lt(0) || purchased.lt(0)) {
    throw new Error('NEGATIVE_BALANCE');
  }
  if (requested.lt(0)) {
    throw new Error('INVALID_CREDIT_AMOUNT');
  }

  const available = subscription.plus(purchased);
  const totalCharged = Decimal.min(requested, available);
  const subscriptionUsed = Decimal.min(subscription, totalCharged);
  const purchasedUsed = totalCharged.minus(subscriptionUsed);

  return {
    subscriptionUsed: subscriptionUsed.toDecimalPlaces(
      LEDGER_SCALE,
      LEDGER_ROUNDING
    ),
    purchasedUsed: purchasedUsed.toDecimalPlaces(
      LEDGER_SCALE,
      LEDGER_ROUNDING
    ),
    totalCharged: totalCharged.toDecimalPlaces(LEDGER_SCALE, LEDGER_ROUNDING),
    unbilled: requested.minus(totalCharged).toDecimalPlaces(
      LEDGER_SCALE,
      LEDGER_ROUNDING
    ),
  };
}

/** Available = subscription + purchased − reserved. Never below zero. */
export function availableCredits(options: {
  subscriptionCredits: DecimalLike;
  purchasedCredits: DecimalLike;
  reservedCredits: DecimalLike;
}): Decimal {
  const available = toDecimal(options.subscriptionCredits)
    .plus(toDecimal(options.purchasedCredits))
    .minus(toDecimal(options.reservedCredits));
  if (available.lt(0)) throw new Error('RESERVED_EXCEEDS_BALANCE');
  return available;
}

/** Parses a Totalum credits value (number or numeric string) safely. */
export function readTotalumCredits(value: unknown): Decimal | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return new Decimal(value);
  }
  if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim())) {
    return new Decimal(value.trim());
  }
  return null;
}
