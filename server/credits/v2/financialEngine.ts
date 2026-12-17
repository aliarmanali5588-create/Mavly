import { Decimal } from 'decimal.js';

/**
 * Centralized Credit Engine V2 financial formulas.
 *
 *   C = total actual task cost in USD
 *   R = actual realized revenue per Mavly credit in USD
 *   M = target gross margin
 *   RequiredCredits = C / (R * (1 - M))
 *
 * All arithmetic uses decimal.js. Credits are rounded UP at the configured
 * precision so a rounding step can never take margin below the target. Missing
 * or invalid inputs fail closed; there is no fallback to zero or a guessed
 * conversion rate.
 */

export const USD_SCALE = 8;
export const COST_ROUNDING = Decimal.ROUND_HALF_UP;

export class FinancialInputError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'FinancialInputError';
    this.code = code;
  }
}

export type DecimalInput = Decimal | string | number;

export function asDecimal(value: DecimalInput | null | undefined): Decimal | null {
  if (value === null || value === undefined) return null;
  try {
    const parsed = value instanceof Decimal ? value : new Decimal(value);
    return parsed.isFinite() ? parsed : null;
  } catch {
    return null;
  }
}

function requireDecimal(
  value: DecimalInput | null | undefined,
  code: string,
  field: string
): Decimal {
  const parsed = asDecimal(value);
  if (!parsed) {
    throw new FinancialInputError(code, `${field} is missing or invalid.`);
  }
  return parsed;
}

export function toUsdString(value: DecimalInput): string {
  const parsed = asDecimal(value);
  if (!parsed) {
    throw new FinancialInputError('INVALID_USD_AMOUNT', 'USD amount is invalid.');
  }
  return parsed.toFixed(USD_SCALE, COST_ROUNDING);
}

export interface MarginConfig {
  targetMargin: DecimalInput;
  minimumMarginThreshold: DecimalInput;
  preferredMargin: DecimalInput;
}

export function validateMarginConfig(config: MarginConfig): {
  target: Decimal;
  minimum: Decimal;
  preferred: Decimal;
} {
  const target = requireDecimal(
    config.targetMargin,
    'MISSING_TARGET_MARGIN',
    'targetMargin'
  );
  const minimum = requireDecimal(
    config.minimumMarginThreshold,
    'MISSING_MINIMUM_MARGIN',
    'minimumMarginThreshold'
  );
  const preferred = requireDecimal(
    config.preferredMargin,
    'MISSING_PREFERRED_MARGIN',
    'preferredMargin'
  );
  for (const [name, value] of [
    ['targetMargin', target],
    ['minimumMarginThreshold', minimum],
    ['preferredMargin', preferred],
  ] as const) {
    if (value.lt(0) || value.gte(1)) {
      throw new FinancialInputError(
        'INVALID_MARGIN_CONFIG',
        `${name} must be between 0 (inclusive) and 1 (exclusive).`
      );
    }
  }
  if (minimum.gt(target)) {
    throw new FinancialInputError(
      'INVALID_MARGIN_CONFIG',
      'minimumMarginThreshold must not exceed targetMargin.'
    );
  }
  if (preferred.lt(target)) {
    throw new FinancialInputError(
      'INVALID_MARGIN_CONFIG',
      'preferredMargin must not be below targetMargin.'
    );
  }
  return { target, minimum, preferred };
}

/**
 * Required Mavly credits = C / (R * (1 - M)), rounded UP at `precision`.
 * A zero actual cost is valid and yields zero credits. Missing/invalid inputs
 * throw rather than returning zero.
 */
export function calculateRequiredCredits(input: {
  actualCostUsd: DecimalInput;
  revenuePerCreditUsd: DecimalInput | null | undefined;
  targetMargin: DecimalInput;
  precision: number;
}): Decimal {
  const cost = requireDecimal(
    input.actualCostUsd,
    'MISSING_ACTUAL_COST',
    'actualCostUsd'
  );
  if (cost.lt(0)) {
    throw new FinancialInputError(
      'INVALID_ACTUAL_COST',
      'actualCostUsd must not be negative.'
    );
  }
  const margin = requireDecimal(
    input.targetMargin,
    'MISSING_TARGET_MARGIN',
    'targetMargin'
  );
  if (margin.lt(0) || margin.gte(1)) {
    throw new FinancialInputError(
      'INVALID_TARGET_MARGIN',
      'targetMargin must be between 0 (inclusive) and 1 (exclusive).'
    );
  }
  const revenuePerCredit = requireDecimal(
    input.revenuePerCreditUsd,
    'UNRESOLVED_REVENUE_ATTRIBUTION',
    'revenuePerCreditUsd'
  );
  if (revenuePerCredit.lte(0)) {
    throw new FinancialInputError(
      'INVALID_REVENUE_PER_CREDIT',
      'revenuePerCreditUsd must be positive for paid credits.'
    );
  }
  if (
    !Number.isInteger(input.precision) ||
    input.precision < 0 ||
    input.precision > 8
  ) {
    throw new FinancialInputError(
      'INVALID_CREDIT_PRECISION',
      'precision must be an integer from 0 to 8.'
    );
  }

  const divisor = revenuePerCredit.mul(new Decimal(1).minus(margin));
  if (divisor.lte(0)) {
    throw new FinancialInputError(
      'INVALID_MARGIN_CONFIG',
      'The margin formula divisor must be positive.'
    );
  }
  if (cost.eq(0)) return new Decimal(0);
  return cost.dividedBy(divisor).toDecimalPlaces(input.precision, Decimal.ROUND_UP);
}

/** Round any Mavly credit amount UP at the configured precision. */
export function roundCreditsUp(
  value: DecimalInput,
  precision: number
): Decimal {
  const parsed = requireDecimal(value, 'INVALID_CREDIT_AMOUNT', 'value');
  if (!Number.isInteger(precision) || precision < 0 || precision > 8) {
    throw new FinancialInputError(
      'INVALID_CREDIT_PRECISION',
      'precision must be an integer from 0 to 8.'
    );
  }
  if (parsed.lt(0)) {
    throw new FinancialInputError(
      'INVALID_CREDIT_AMOUNT',
      'A credit amount must not be negative.'
    );
  }
  return parsed.toDecimalPlaces(precision, Decimal.ROUND_UP);
}

export type MarginStatus =
  | 'above_preferred'
  | 'at_or_above_target'
  | 'below_target'
  | 'below_minimum'
  | 'unresolved';

export interface MarginEvaluation {
  revenueUsd: Decimal;
  costUsd: Decimal;
  grossProfitUsd: Decimal;
  actualMargin: Decimal | null;
  status: MarginStatus;
  withinTarget: boolean;
  withinMinimum: boolean;
  meetsPreferred: boolean;
}

/**
 * Evaluates realized margin. Revenue must be positive and cost non-negative.
 * When revenue is zero/unavailable the margin is unresolved, never reported as
 * compliant.
 */
export function evaluateActualMargin(input: {
  revenueUsd: DecimalInput | null | undefined;
  costUsd: DecimalInput;
  config: MarginConfig;
}): MarginEvaluation {
  const { target, minimum, preferred } = validateMarginConfig(input.config);
  const cost = requireDecimal(input.costUsd, 'MISSING_ACTUAL_COST', 'costUsd');
  if (cost.lt(0)) {
    throw new FinancialInputError(
      'INVALID_ACTUAL_COST',
      'costUsd must not be negative.'
    );
  }
  const revenue = asDecimal(input.revenueUsd);
  if (!revenue || revenue.lte(0)) {
    return {
      revenueUsd: revenue ?? new Decimal(0),
      costUsd: cost,
      grossProfitUsd: (revenue ?? new Decimal(0)).minus(cost),
      actualMargin: null,
      status: 'unresolved',
      withinTarget: false,
      withinMinimum: false,
      meetsPreferred: false,
    };
  }
  const profit = revenue.minus(cost);
  const margin = profit.dividedBy(revenue);
  let status: MarginStatus;
  if (margin.lt(minimum)) status = 'below_minimum';
  else if (margin.lt(target)) status = 'below_target';
  else if (margin.gte(preferred)) status = 'above_preferred';
  else status = 'at_or_above_target';
  return {
    revenueUsd: revenue,
    costUsd: cost,
    grossProfitUsd: profit,
    actualMargin: margin,
    status,
    withinTarget: margin.gte(target),
    withinMinimum: margin.gte(minimum),
    meetsPreferred: margin.gte(preferred),
  };
}

/**
 * Projects margin for a preflight estimate. `estimatedRevenueUsd` must come
 * from verified revenue attribution or an explicit estimate source; it is
 * never invented by this function.
 */
export function projectMargin(input: {
  estimatedRevenueUsd: DecimalInput | null | undefined;
  estimatedCostUsd: DecimalInput | null | undefined;
  config: MarginConfig;
}): MarginEvaluation {
  const { target, minimum, preferred } = validateMarginConfig(input.config);
  const revenue = asDecimal(input.estimatedRevenueUsd);
  const cost = asDecimal(input.estimatedCostUsd);
  if (!revenue || !cost) {
    return {
      revenueUsd: revenue ?? new Decimal(0),
      costUsd: cost ?? new Decimal(0),
      grossProfitUsd: new Decimal(0),
      actualMargin: null,
      status: 'unresolved',
      withinTarget: false,
      withinMinimum: false,
      meetsPreferred: false,
    };
  }
  const evaluation = evaluateActualMargin({
    revenueUsd: revenue,
    costUsd: cost,
    config: { targetMargin: target, minimumMarginThreshold: minimum, preferredMargin: preferred },
  });
  return evaluation;
}

/** Revenue attributed to a charge = charged credits × effective R. */
export function attributedRevenueUsd(
  chargedCredits: DecimalInput,
  revenuePerCreditUsd: DecimalInput
): Decimal {
  const credits = requireDecimal(
    chargedCredits,
    'INVALID_CREDIT_AMOUNT',
    'chargedCredits'
  );
  const rate = requireDecimal(
    revenuePerCreditUsd,
    'UNRESOLVED_REVENUE_ATTRIBUTION',
    'revenuePerCreditUsd'
  );
  if (credits.lt(0) || rate.lte(0)) {
    throw new FinancialInputError(
      'INVALID_REVENUE_ATTRIBUTION',
      'Charged credits and revenue per credit must be non-negative/positive.'
    );
  }
  return credits.mul(rate);
}
