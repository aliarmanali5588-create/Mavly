import Decimal from 'decimal.js';

/**
 * Server-side credit engine settings. All values come from the environment and
 * are validated once at startup. Nothing here is sent to the browser.
 *
 * Safety gates:
 *   * CREDIT_ENGINE_ENABLED must be exactly "true" to allow deductions.
 *   * MAVLY_CREDIT_CONVERSION_RATE must be a positive decimal and
 *     MAVLY_CREDIT_CONVERSION_APPROVED must be exactly "true". Without both,
 *     the engine reports a configuration error and refuses to deduct.
 */
export interface CreditEngineSettings {
  /** Master switch. Production stays in safe mode until this is true. */
  enabled: boolean;
  /** Explicit sign-off for the conversion rate. */
  conversionApproved: boolean;
  /** Normalized decimal string, or null when missing/invalid. */
  conversionRate: string | null;
  /** Minimum credits reserved before a generation run. */
  reservationCredits: string;
  /** Infrastructure charges stay off until separately approved. */
  infrastructureBilling: boolean;
  /** True only when enabled, approved and the conversion rate is valid. */
  active: boolean;
  /** Human-readable configuration errors, safe for server logs. */
  errors: string[];
}

export interface CreditEngineStatus {
  enabled: boolean;
  active: boolean;
  conversionRate: string | null;
  reservationCredits: string;
  infrastructureBilling: boolean;
  errors: string[];
}

export const DEFAULT_GENERATION_RESERVATION_CREDITS = '10';

function readFlag(raw: string | undefined): boolean {
  return (raw ?? '').trim().toLowerCase() === 'true';
}

/** Parses a positive decimal from an environment value. */
export function parsePositiveDecimal(raw: unknown): Decimal | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  try {
    const value = new Decimal(trimmed);
    if (!value.isFinite() || value.lte(0)) return null;
    return value;
  } catch {
    return null;
  }
}

export function resolveCreditEngineSettings(
  env: NodeJS.ProcessEnv = process.env
): CreditEngineSettings {
  const errors: string[] = [];

  const enabled = readFlag(env.CREDIT_ENGINE_ENABLED);
  const conversionApproved = readFlag(env.MAVLY_CREDIT_CONVERSION_APPROVED);
  const rate = parsePositiveDecimal(env.MAVLY_CREDIT_CONVERSION_RATE);
  const reservation =
    parsePositiveDecimal(env.MAVLY_GENERATION_RESERVATION_CREDITS) ??
    new Decimal(DEFAULT_GENERATION_RESERVATION_CREDITS);

  if (enabled && !rate) {
    errors.push(
      'MAVLY_CREDIT_CONVERSION_RATE is missing or invalid; billing deductions are disabled.'
    );
  }
  if (enabled && !conversionApproved) {
    errors.push(
      'MAVLY_CREDIT_CONVERSION_APPROVED is not "true"; billing deductions are disabled.'
    );
  }

  return {
    enabled,
    conversionApproved,
    conversionRate: rate ? rate.toString() : null,
    reservationCredits: reservation.toString(),
    infrastructureBilling: readFlag(env.CREDIT_ENGINE_INFRASTRUCTURE_BILLING),
    active: enabled && conversionApproved && Boolean(rate) && errors.length === 0,
    errors,
  };
}

export function toCreditEngineStatus(
  settings: CreditEngineSettings
): CreditEngineStatus {
  return {
    enabled: settings.enabled,
    active: settings.active,
    conversionRate: settings.conversionRate,
    reservationCredits: settings.reservationCredits,
    infrastructureBilling: settings.infrastructureBilling,
    errors: settings.errors,
  };
}
