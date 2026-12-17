import { Decimal } from 'decimal.js';

/**
 * Server-side credit engine settings. All values come from the environment and
 * are validated once at startup. Nothing here is sent to the browser.
 *
 * Safety gates:
 *   * CREDIT_ENGINE_ENABLED must be exactly "true" to allow deductions.
 *   * MAVLY_CREDIT_CONVERSION_RATE must be a positive decimal and
 *     MAVLY_CREDIT_CONVERSION_APPROVED must be exactly "true". Without both,
 *     the engine reports a configuration error and refuses to deduct.
 *   * Generation additionally requires an approved Totalum upstream preflight
 *     floor unless the operator explicitly enables unmetered generation.
 */
export interface CreditEngineSettings {
  /** Master switch. Production stays in safe mode until this is true. */
  enabled: boolean;
  /** Explicit sign-off for the conversion rate. */
  conversionApproved: boolean;
  /** Normalized decimal string, or null when missing/invalid. */
  conversionRate: string | null;
  /**
   * Authoritative Totalum->Mavly multiplier from
   * TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER. Server-side only; never sent to the
   * browser. When set it overrides MAVLY_CREDIT_CONVERSION_RATE.
   */
  totalumToMavlyMultiplier: string | null;
  /** Minimum credits reserved before a generation run. */
  reservationCredits: string;
  /**
   * Optional hard ceiling on the Mavly credits one generation may be charged.
   * Null means "bounded only by the customer's available balance", which is
   * the default: no artificial under-billing and never a negative balance.
   */
  generationMaxAuthorizedCredits: string | null;
  /** Infrastructure charges stay off until separately approved. */
  infrastructureBilling: boolean;
  /** Check the shared Totalum account before a generation is submitted. */
  upstreamPreflight: boolean;
  /** Reject a run when the usable upstream balance would fall below this. */
  upstreamMinAvailableCredits: string | null;
  /** Keep this many upstream credits as an operating buffer. */
  upstreamSafetyBuffer: string;
  /** Protective Mavly-side upstream budget held per run (Totalum credits). */
  upstreamReservationCredits: string;
  /** Short cache TTL for GET /account. */
  upstreamAccountCacheTtlMs: number;
  /** True when every required upstream value is present and valid. */
  upstreamConfigured: boolean;
  /**
   * Development/testing escape hatch. When false (the default), a
   * disabled/unapproved billing configuration blocks generation instead of
   * running an unmetered paid operation.
   */
  allowUnmeteredGeneration: boolean;
  /** True only when enabled, approved and the conversion rate is valid. */
  active: boolean;
  /** Human-readable configuration errors, safe for server logs. */
  errors: string[];
  /** Upstream preflight configuration errors, safe for server logs. */
  upstreamErrors: string[];
}

export interface CreditEngineStatus {
  enabled: boolean;
  active: boolean;
  conversionRate: string | null;
  reservationCredits: string;
  generationMaxAuthorizedCredits: string | null;
  infrastructureBilling: boolean;
  allowUnmeteredGeneration: boolean;
  upstream: {
    enabled: boolean;
    configured: boolean;
    minAvailableCredits: string | null;
    safetyBuffer: string;
    reservationCredits: string;
    cacheTtlMs: number;
    errors: string[];
  };
  errors: string[];
}

export const DEFAULT_GENERATION_RESERVATION_CREDITS = '10';
export const DEFAULT_UPSTREAM_ACCOUNT_CACHE_TTL_MS = 60_000;
const MAX_UPSTREAM_ACCOUNT_CACHE_TTL_MS = 300_000;

function readFlag(raw: string | undefined): boolean {
  return (raw ?? '').trim().toLowerCase() === 'true';
}

/** True unless explicitly disabled. Used for safety checks that default on. */
function readFlagDefaultTrue(raw: string | undefined): boolean {
  const value = (raw ?? '').trim().toLowerCase();
  if (!value) return true;
  return value === 'true';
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

/** Parses a non-negative decimal (zero allowed) from an environment value. */
export function parseNonNegativeDecimal(raw: unknown): Decimal | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  try {
    const value = new Decimal(trimmed);
    if (!value.isFinite() || value.lt(0)) return null;
    return value;
  } catch {
    return null;
  }
}

function readCacheTtl(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_UPSTREAM_ACCOUNT_CACHE_TTL_MS;
  }
  return Math.min(Math.round(parsed), MAX_UPSTREAM_ACCOUNT_CACHE_TTL_MS);
}

export function resolveCreditEngineSettings(
  env: NodeJS.ProcessEnv = process.env
): CreditEngineSettings {
  const errors: string[] = [];
  const upstreamErrors: string[] = [];

  const enabled = readFlag(env.CREDIT_ENGINE_ENABLED);
  const conversionApproved = readFlag(env.MAVLY_CREDIT_CONVERSION_APPROVED);
  const rawMultiplier = (env.TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER ?? '').trim();
  const multiplier = rawMultiplier ? parsePositiveDecimal(rawMultiplier) : null;
  if (rawMultiplier && !multiplier) {
    errors.push(
      'TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER is invalid; it must be a positive decimal.'
    );
  }
  // The explicit multiplier is authoritative when configured. The legacy
  // MAVLY_CREDIT_CONVERSION_RATE remains for staged rollout/backward
  // compatibility; there is no hardcoded fallback.
  const rate = multiplier ?? parsePositiveDecimal(env.MAVLY_CREDIT_CONVERSION_RATE);
  const reservation =
    parsePositiveDecimal(env.MAVLY_GENERATION_RESERVATION_CREDITS) ??
    new Decimal(DEFAULT_GENERATION_RESERVATION_CREDITS);

  // An explicit malformed ceiling is a configuration error, not "unlimited".
  const rawMaxAuthorized = (env.MAVLY_GENERATION_MAX_AUTHORIZED_CREDITS ?? '').trim();
  const maxAuthorized = rawMaxAuthorized
    ? parsePositiveDecimal(rawMaxAuthorized)
    : null;
  if (rawMaxAuthorized && !maxAuthorized) {
    errors.push(
      'MAVLY_GENERATION_MAX_AUTHORIZED_CREDITS is invalid; it must be a positive decimal when set.'
    );
  }

  const upstreamPreflight = readFlagDefaultTrue(env.TOTALUM_PREFLIGHT_ENABLED);
  const minAvailable = parseNonNegativeDecimal(
    env.TOTALUM_MIN_AVAILABLE_CREDITS
  );
  const safetyBuffer =
    parseNonNegativeDecimal(env.TOTALUM_UPSTREAM_SAFETY_BUFFER) ??
    new Decimal(0);

  // The upstream budget is held in Totalum credits, not Mavly credits. Derive
  // it from the Mavly reservation only when an approved rate exists; otherwise
  // hold nothing rather than inventing a conversion.
  const derivedUpstreamReservation =
    rate && enabled ? reservation.dividedBy(rate).ceil() : new Decimal(0);
  const upstreamReservation =
    parseNonNegativeDecimal(env.TOTALUM_UPSTREAM_RESERVATION_CREDITS) ??
    derivedUpstreamReservation;
  const cacheTtlMs = readCacheTtl(env.TOTALUM_ACCOUNT_CACHE_TTL_MS);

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
  if (upstreamPreflight && !minAvailable) {
    upstreamErrors.push(
      'TOTALUM_MIN_AVAILABLE_CREDITS is missing or invalid; generation is blocked until the upstream floor is configured.'
    );
  }

  return {
    enabled,
    conversionApproved,
    conversionRate: rate ? rate.toString() : null,
    totalumToMavlyMultiplier: multiplier ? multiplier.toString() : null,
    reservationCredits: reservation.toString(),
    generationMaxAuthorizedCredits: maxAuthorized
      ? maxAuthorized.toString()
      : null,
    infrastructureBilling: readFlag(env.CREDIT_ENGINE_INFRASTRUCTURE_BILLING),
    upstreamPreflight,
    upstreamMinAvailableCredits: minAvailable ? minAvailable.toString() : null,
    upstreamSafetyBuffer: safetyBuffer.toString(),
    upstreamReservationCredits: upstreamReservation.toString(),
    upstreamAccountCacheTtlMs: cacheTtlMs,
    upstreamConfigured: upstreamPreflight
      ? Boolean(minAvailable) && upstreamErrors.length === 0
      : true,
    allowUnmeteredGeneration: readFlag(
      env.MAVLY_GENERATION_UNMETERED_ALLOWED
    ),
    active: enabled && conversionApproved && Boolean(rate) && errors.length === 0,
    errors,
    upstreamErrors,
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
    generationMaxAuthorizedCredits: settings.generationMaxAuthorizedCredits,
    infrastructureBilling: settings.infrastructureBilling,
    allowUnmeteredGeneration: settings.allowUnmeteredGeneration,
    upstream: {
      enabled: settings.upstreamPreflight,
      configured: settings.upstreamConfigured,
      minAvailableCredits: settings.upstreamMinAvailableCredits,
      safetyBuffer: settings.upstreamSafetyBuffer,
      reservationCredits: settings.upstreamReservationCredits,
      cacheTtlMs: settings.upstreamAccountCacheTtlMs,
      errors: settings.upstreamErrors,
    },
    errors: settings.errors,
  };
}
