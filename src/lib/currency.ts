import { Decimal } from 'decimal.js';

/**
 * Minor-unit currency helpers built with Decimal.js.
 *
 * Financial calculations never use IEEE-754 floating-point math. Dodo Payments
 * returns amounts in the smallest currency unit (minor units). Different ISO
 * currencies use 0, 2, or 3 decimal places.
 */

const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);

const THREE_DECIMAL_CURRENCIES = new Set([
  'BHD',
  'IQD',
  'JOD',
  'KWD',
  'LYD',
  'OMR',
  'TND',
]);

export function currencyExponent(currency: string | null | undefined): number {
  const code = (currency ?? 'USD').trim().toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
  return 2;
}

export function minorToDecimal(
  minor: number,
  currency: string | null | undefined
): Decimal {
  if (!Number.isFinite(minor)) return new Decimal(0);
  const exp = currencyExponent(currency);
  return new Decimal(Math.round(minor)).div(new Decimal(10).pow(exp));
}

export function sumMinorAmounts(amounts: Array<number | null | undefined>): number {
  let acc = new Decimal(0);
  for (const amount of amounts) {
    if (typeof amount === 'number' && Number.isFinite(amount)) {
      acc = acc.plus(Math.round(amount));
    }
  }
  return Math.round(acc.toNumber());
}

export function formatMinorCurrency(
  minor: number,
  currency: string | null | undefined,
  options?: { trimWholeDecimals?: boolean }
): string {
  const code = (currency ?? 'USD').trim().toUpperCase() || 'USD';
  const exp = currencyExponent(code);
  const dec = minorToDecimal(minor, code);
  const isWhole = dec.isInteger();
  const numeric = dec.toNumber();
  const minDigits =
    options?.trimWholeDecimals && isWhole ? 0 : exp;

  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: minDigits,
      maximumFractionDigits: exp,
    }).format(numeric);
  } catch {
    return `${code} ${dec.toFixed(exp)}`;
  }
}
