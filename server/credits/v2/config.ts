import { Decimal } from 'decimal.js';

/**
 * Versioned internal configuration for the Mavly Credit Engine V2.
 *
 * V2 is an internal accounting layer only. It never changes customer pricing,
 * plan credit allowances, payment flows or the existing ledger. Activation is
 * blocked unless both `CREDIT_ENGINE_V2_ENABLED` and
 * `CREDIT_ENGINE_V2_ACTIVATION_APPROVED` are exactly "true" and every value
 * below validates.
 */
export interface CreditEngineV2Settings {
  /** Configuration version stored with every calculation/snapshot. */
  version: string;
  enabled: boolean;
  activationApproved: boolean;
  /** Computes hypothetical charges without changing customer balances. */
  shadowMode: boolean;
  /** True only when enabled, approved and the configuration is valid. */
  active: boolean;
  /** Totalum USD cost per Totalum credit (initial approved assumption). */
  totalumCostPerCreditUsd: string;
  targetMargin: string;
  minimumMarginThreshold: string;
  preferredMargin: string;
  billingStrategy: 'actual';
  settlementStrategy: 'after_completion';
  infrastructureAllocationEnabled: boolean;
  infrastructureAllocationMethod: 'weighted_usage';
  financialPrecision: 'decimal';
  rounding: 'round_up';
  /** Decimal places of a Mavly credit at settlement (0..8). */
  creditPrecision: number;
  reservationEnabled: boolean;
  productionActivationRequiresApproval: true;
  errors: string[];
}

export interface CreditEngineV2Status {
  version: string;
  enabled: boolean;
  activationApproved: boolean;
  shadowMode: boolean;
  active: boolean;
  totalumCostPerCreditUsd: string;
  targetMargin: string;
  minimumMarginThreshold: string;
  preferredMargin: string;
  billingStrategy: 'actual';
  settlementStrategy: 'after_completion';
  infrastructureAllocationEnabled: boolean;
  infrastructureAllocationMethod: 'weighted_usage';
  financialPrecision: 'decimal';
  rounding: 'round_up';
  creditPrecision: number;
  reservationEnabled: boolean;
  productionActivationRequiresApproval: true;
  errors: string[];
}

export const CREDIT_ENGINE_V2_CONFIG_VERSION = 'v2.0.0';
export const DEFAULT_TOTALUM_COST_PER_CREDIT_USD = '0.10';
export const DEFAULT_TARGET_MARGIN = '0.65';
export const DEFAULT_MINIMUM_MARGIN = '0.60';
export const DEFAULT_PREFERRED_MARGIN = '0.70';
export const DEFAULT_CREDIT_PRECISION = 4;
export const MAX_CREDIT_PRECISION = 8;

function readFlag(raw: string | undefined): boolean {
  return (raw ?? '').trim().toLowerCase() === 'true';
}

function parseDecimalString(raw: string | undefined): Decimal | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  try {
    const value = new Decimal(trimmed);
    return value.isFinite() ? value : null;
  } catch {
    return null;
  }
}

function parseMargin(
  raw: string | undefined,
  fallback: string,
  envName: string,
  errors: string[]
): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return new Decimal(fallback).toString();
  const parsed = parseDecimalString(trimmed);
  if (!parsed || parsed.lt(0) || parsed.gte(1)) {
    errors.push(
      `${envName} is invalid; it must be a decimal between 0 (inclusive) and 1 (exclusive).`
    );
    return new Decimal(fallback).toString();
  }
  return parsed.toString();
}

function parsePrecision(raw: string | undefined, errors: string[]): number {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return DEFAULT_CREDIT_PRECISION;
  if (!/^\d+$/.test(trimmed)) {
    errors.push(
      'MAVLY_CREDIT_ENGINE_V2_CREDIT_PRECISION is invalid; it must be an integer from 0 to 8.'
    );
    return DEFAULT_CREDIT_PRECISION;
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_CREDIT_PRECISION) {
    errors.push(
      'MAVLY_CREDIT_ENGINE_V2_CREDIT_PRECISION is invalid; it must be an integer from 0 to 8.'
    );
    return DEFAULT_CREDIT_PRECISION;
  }
  return parsed;
}

export function resolveCreditEngineV2Settings(
  env: NodeJS.ProcessEnv = process.env
): CreditEngineV2Settings {
  const errors: string[] = [];

  const version =
    (env.CREDIT_ENGINE_V2_CONFIG_VERSION ?? '').trim() ||
    CREDIT_ENGINE_V2_CONFIG_VERSION;
  const enabled = readFlag(env.CREDIT_ENGINE_V2_ENABLED);
  const activationApproved = readFlag(
    env.CREDIT_ENGINE_V2_ACTIVATION_APPROVED
  );
  const shadowMode = readFlag(env.CREDIT_ENGINE_V2_SHADOW);

  const rawTotalumRate =
    (env.MAVLY_CREDIT_ENGINE_V2_TOTALUM_USD_PER_CREDIT ?? '').trim() ||
    (env.TOTALUM_USD_COST_PER_CREDIT ?? '').trim() ||
    DEFAULT_TOTALUM_COST_PER_CREDIT_USD;
  const totalumRate = parseDecimalString(rawTotalumRate);
  if (!totalumRate || totalumRate.lte(0)) {
    errors.push(
      'MAVLY_CREDIT_ENGINE_V2_TOTALUM_USD_PER_CREDIT is invalid; it must be a positive decimal.'
    );
  }

  const targetMargin = parseMargin(
    env.CREDIT_ENGINE_V2_TARGET_MARGIN,
    DEFAULT_TARGET_MARGIN,
    'CREDIT_ENGINE_V2_TARGET_MARGIN',
    errors
  );
  const minimumMarginThreshold = parseMargin(
    env.CREDIT_ENGINE_V2_MIN_MARGIN,
    DEFAULT_MINIMUM_MARGIN,
    'CREDIT_ENGINE_V2_MIN_MARGIN',
    errors
  );
  const preferredMargin = parseMargin(
    env.CREDIT_ENGINE_V2_PREFERRED_MARGIN,
    DEFAULT_PREFERRED_MARGIN,
    'CREDIT_ENGINE_V2_PREFERRED_MARGIN',
    errors
  );
  const creditPrecision = parsePrecision(
    env.MAVLY_CREDIT_ENGINE_V2_CREDIT_PRECISION,
    errors
  );

  const target = new Decimal(targetMargin);
  const minimum = new Decimal(minimumMarginThreshold);
  const preferred = new Decimal(preferredMargin);
  if (minimum.gt(target)) {
    errors.push(
      'CREDIT_ENGINE_V2_MIN_MARGIN must not exceed CREDIT_ENGINE_V2_TARGET_MARGIN.'
    );
  }
  if (preferred.lt(target)) {
    errors.push(
      'CREDIT_ENGINE_V2_PREFERRED_MARGIN must not be below CREDIT_ENGINE_V2_TARGET_MARGIN.'
    );
  }

  const infrastructureAllocationEnabled =
    (env.CREDIT_ENGINE_V2_INFRASTRUCTURE_ALLOCATION ?? '').trim()
      ? readFlag(env.CREDIT_ENGINE_V2_INFRASTRUCTURE_ALLOCATION)
      : true;
  const reservationEnabled =
    (env.CREDIT_ENGINE_V2_RESERVATION_ENABLED ?? '').trim()
      ? readFlag(env.CREDIT_ENGINE_V2_RESERVATION_ENABLED)
      : true;

  if (enabled && !activationApproved) {
    errors.push(
      'CREDIT_ENGINE_V2_ACTIVATION_APPROVED is not "true"; V2 billing activation is blocked.'
    );
  }

  const active =
    enabled && activationApproved && errors.length === 0;

  return {
    version,
    enabled,
    activationApproved,
    shadowMode,
    active,
    totalumCostPerCreditUsd: (totalumRate ?? new Decimal(DEFAULT_TOTALUM_COST_PER_CREDIT_USD)).toString(),
    targetMargin,
    minimumMarginThreshold,
    preferredMargin,
    billingStrategy: 'actual',
    settlementStrategy: 'after_completion',
    infrastructureAllocationEnabled,
    infrastructureAllocationMethod: 'weighted_usage',
    financialPrecision: 'decimal',
    rounding: 'round_up',
    creditPrecision,
    reservationEnabled,
    productionActivationRequiresApproval: true,
    errors,
  };
}

export function toCreditEngineV2Status(
  settings: CreditEngineV2Settings
): CreditEngineV2Status {
  return {
    version: settings.version,
    enabled: settings.enabled,
    activationApproved: settings.activationApproved,
    shadowMode: settings.shadowMode,
    active: settings.active,
    totalumCostPerCreditUsd: settings.totalumCostPerCreditUsd,
    targetMargin: settings.targetMargin,
    minimumMarginThreshold: settings.minimumMarginThreshold,
    preferredMargin: settings.preferredMargin,
    billingStrategy: settings.billingStrategy,
    settlementStrategy: settings.settlementStrategy,
    infrastructureAllocationEnabled: settings.infrastructureAllocationEnabled,
    infrastructureAllocationMethod: settings.infrastructureAllocationMethod,
    financialPrecision: settings.financialPrecision,
    rounding: settings.rounding,
    creditPrecision: settings.creditPrecision,
    reservationEnabled: settings.reservationEnabled,
    productionActivationRequiresApproval:
      settings.productionActivationRequiresApproval,
    errors: settings.errors,
  };
}

/** The current V2 settings for a config object, with env fallback for tests. */
export function getCreditEngineV2Settings(config: {
  creditsV2?: CreditEngineV2Settings;
}): CreditEngineV2Settings {
  return config.creditsV2 ?? resolveCreditEngineV2Settings(process.env);
}
