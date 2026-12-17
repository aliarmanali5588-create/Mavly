import { Decimal } from 'decimal.js';

/** Shared decimal helpers for internal V2 accounting modules. */
export function asDecimal(value: unknown): Decimal | null {
  if (value === null || value === undefined) return null;
  try {
    const parsed = value instanceof Decimal ? value : new Decimal(value as Decimal.Value);
    return parsed.isFinite() ? parsed : null;
  } catch {
    return null;
  }
}

export type DecimalInput = Decimal | string | number;

export function financialError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  return error;
}

export function toUsdString(value: DecimalInput): string {
  const parsed = asDecimal(value);
  if (!parsed) throw financialError('INVALID_USD_AMOUNT', 'USD amount is invalid.');
  return parsed.toFixed(8, Decimal.ROUND_HALF_UP);
}
