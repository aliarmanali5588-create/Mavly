import type { SupabaseClient } from '@supabase/supabase-js';
import { Decimal } from 'decimal.js';
import type { ServerConfig } from '../config.ts';
import { fetchTotalumAccount } from './totalumMetering.ts';
import { readTotalumCredits, toLedgerString, toDecimal } from './creditMath.ts';

/**
 * Shared Totalum upstream account preflight and budget tracker.
 *
 * Mavly does not own the Totalum account, so a balance observation is a
 * protective gate and monitoring signal only. It is never used to calculate a
 * customer charge. Customer billing always comes from the authoritative
 * per-run `creditsSpent`.
 *
 * A process-local cache exists only to avoid hammering GET /account. It is
 * bounded by `TOTALUM_ACCOUNT_CACHE_TTL_MS` and is never used when the live
 * request fails: generation fails closed instead of trusting stale capacity.
 */

export interface UpstreamObservation {
  ok: boolean;
  availableCredits: string | null;
  recurrentCredits: string | null;
  oneTimeCredits: string | null;
  observedAt: string | null;
  cached: boolean;
  error: string | null;
}

export type UpstreamPreflightResult =
  | {
      ok: true;
      skipped: boolean;
      availableCredits: string | null;
      minAvailableCredits: string | null;
    }
  | {
      ok: false;
      code: string;
      message: string;
      details?: Record<string, unknown>;
    };

export type UpstreamReservationResult =
  | {
      ok: true;
      duplicate: boolean;
      reservedCredits: string;
      usableCredits: string | null;
    }
  | {
      ok: false;
      code: string;
      message: string;
      details?: Record<string, unknown>;
    };

let accountCache:
  | {
      key: string;
      fetchedAt: number;
      observation: UpstreamObservation;
    }
  | null = null;

function cacheKey(config: ServerConfig): string {
  // The key never contains the secret itself, only its presence and target.
  return `${config.totalumBaseUrl}::${config.totalumApiKey ? 'keyed' : 'unkeyed'}`;
}

function readDecimalString(value: unknown): string | null {
  const parsed = readTotalumCredits(value);
  return parsed ? parsed.toString() : null;
}

/** Reads GET /account with a bounded, short-lived in-process cache. */
export async function readUpstreamAccount(
  config: ServerConfig,
  options: { force?: boolean } = {}
): Promise<UpstreamObservation> {
  const ttl = Math.max(0, config.credits.upstreamAccountCacheTtlMs);
  const now = Date.now();
  const key = cacheKey(config);

  if (
    !options.force &&
    ttl > 0 &&
    accountCache &&
    accountCache.key === key &&
    now - accountCache.fetchedAt < ttl
  ) {
    return { ...accountCache.observation, cached: true };
  }

  const snapshot = await fetchTotalumAccount(config);
  if (!snapshot) {
    // Do not serve a stale balance when the live API is unavailable: the
    // caller must fail closed.
    return {
      ok: false,
      availableCredits: null,
      recurrentCredits: null,
      oneTimeCredits: null,
      observedAt: null,
      cached: false,
      error: 'TOTALUM_ACCOUNT_UNAVAILABLE',
    };
  }

  const observation: UpstreamObservation = {
    ok: true,
    availableCredits: snapshot.credits,
    recurrentCredits: snapshot.recurrentCredits,
    oneTimeCredits: snapshot.oneTimeCredits,
    observedAt: new Date().toISOString(),
    cached: false,
    error: null,
  };
  accountCache = { key, fetchedAt: now, observation };
  return observation;
}

/** Persists the latest observation for cross-instance preflight and admin. */
export async function recordUpstreamObservation(
  admin: SupabaseClient | null,
  config: ServerConfig,
  observation: UpstreamObservation
): Promise<void> {
  if (!admin) return;
  const { error } = await admin.rpc('totalum_upstream_record', {
    p_available: observation.availableCredits,
    p_recurrent: observation.recurrentCredits,
    p_one_time: observation.oneTimeCredits,
    p_safety_buffer: config.credits.upstreamSafetyBuffer,
    p_error: observation.error,
  });
  if (error) {
    console.error('[credits] upstream observation record failed', {
      message: error.message,
    });
  }
}

/**
 * Refreshes the shared account and checks the configured operating floor.
 * The per-run budget reservation is a separate atomic database step.
 */
export async function preflightUpstreamAccount(input: {
  config: ServerConfig;
  admin: SupabaseClient | null;
  force?: boolean;
}): Promise<UpstreamPreflightResult> {
  const { config, admin } = input;
  const settings = config.credits;

  if (!settings.upstreamPreflight) {
    // Explicit operator opt-out. Wrong for production paid generation, but it
    // is a configuration decision, never a silent default.
    return {
      ok: true,
      skipped: true,
      availableCredits: null,
      minAvailableCredits: null,
    };
  }

  if (!settings.upstreamConfigured) {
    const message =
      settings.upstreamErrors.join(' ') ||
      'The Totalum upstream preflight is not configured.';
    return {
      ok: false,
      code: 'TOTALUM_PREFLIGHT_CONFIG_ERROR',
      message,
    };
  }

  const observation = await readUpstreamAccount(config, {
    force: input.force === true,
  });
  await recordUpstreamObservation(admin, config, observation);

  if (!observation.ok || observation.availableCredits === null) {
    return {
      ok: false,
      code: 'TOTALUM_UPSTREAM_UNAVAILABLE',
      message:
        'Generation is temporarily unavailable because the upstream capacity could not be verified.',
      details: { providerError: observation.error },
    };
  }

  const available = toDecimal(observation.availableCredits);
  const floor = toDecimal(settings.upstreamMinAvailableCredits ?? '0');
  if (available.lt(floor)) {
    return {
      ok: false,
      code: 'TOTALUM_UPSTREAM_INSUFFICIENT',
      message:
        'Generation is temporarily unavailable because upstream capacity is below the safe operating threshold.',
      details: {
        availableCredits: toLedgerString(available),
        minAvailableCredits: toLedgerString(floor),
      },
    };
  }

  return {
    ok: true,
    skipped: false,
    availableCredits: toLedgerString(available),
    minAvailableCredits: toLedgerString(floor),
  };
}

/** Acquires Mavly's protective upstream budget for one operation. */
export async function acquireUpstreamReservation(input: {
  config: ServerConfig;
  admin: SupabaseClient | null;
  operationId: string;
  reservedCredits?: string;
  minAvailableCredits?: string | null;
}): Promise<UpstreamReservationResult> {
  const { config, admin } = input;
  const settings = config.credits;

  if (!settings.upstreamPreflight) {
    return {
      ok: true,
      duplicate: false,
      reservedCredits: '0.00000000',
      usableCredits: null,
    };
  }
  if (!admin) {
    return {
      ok: false,
      code: 'CREDIT_ENGINE_UNAVAILABLE',
      message: 'The credit database is not configured.',
    };
  }

  const reserved = input.reservedCredits ?? settings.upstreamReservationCredits;
  const floor =
    input.minAvailableCredits !== undefined
      ? input.minAvailableCredits
      : settings.upstreamMinAvailableCredits;

  const { data, error } = await admin.rpc('generation_upstream_reserve', {
    p_operation_id: input.operationId,
    p_reservation_credits: reserved,
    p_min_available: floor,
  });
  if (error || !data) {
    return {
      ok: false,
      code: 'UPSTREAM_RESERVATION_FAILED',
      message: 'The upstream capacity could not be reserved.',
    };
  }

  const result = data as {
    ok?: boolean;
    duplicate?: boolean;
    error?: string;
    reserved?: number | string;
    available?: number | string;
    held?: number | string;
    usable?: number | string;
    floor?: number | string;
    required?: number | string;
    lastError?: string;
  };

  if (result.ok !== true) {
    const code = result.error ?? 'UPSTREAM_RESERVATION_REJECTED';
    const messages: Record<string, string> = {
      UPSTREAM_STATE_UNKNOWN:
        'Generation is temporarily unavailable because the upstream balance has not been verified.',
      UPSTREAM_INSUFFICIENT:
        'Generation is temporarily unavailable because shared upstream capacity is too low.',
      UPSTREAM_BELOW_FLOOR:
        'Generation is temporarily unavailable because the upstream safety floor would be breached.',
      OPERATION_NOT_FOUND: 'The generation operation was not found.',
    };
    return {
      ok: false,
      code,
      message:
        messages[code] ??
        'The upstream capacity could not be reserved.',
      details: {
        available: result.available,
        held: result.held,
        usable: result.usable,
        floor: result.floor,
        required: result.required,
        lastError: result.lastError,
      },
    };
  }

  return {
    ok: true,
    duplicate: Boolean(result.duplicate),
    reservedCredits:
      result.reserved === undefined
        ? toLedgerString(reserved)
        : toLedgerString(result.reserved),
    usableCredits:
      result.usable === undefined ? null : toLedgerString(result.usable),
  };
}

export async function releaseUpstreamReservation(
  admin: SupabaseClient | null,
  operationId: string,
  status: 'released' | 'consumed' | 'expired' = 'released',
  runId: string | null = null
): Promise<void> {
  if (!admin) return;
  const { error } = await admin.rpc('generation_upstream_set_status', {
    p_operation_id: operationId,
    p_status: status,
    p_totalum_run_id: runId,
  });
  if (error) {
    console.error('[credits] upstream release failed', {
      operationId,
      status,
      message: error.message,
    });
  }
}

export interface UpstreamHealth {
  availableCredits: string | null;
  recurrentCredits: string | null;
  oneTimeCredits: string | null;
  safetyBuffer: string | null;
  observedAt: string | null;
  lastError: string | null;
  heldCredits: string;
  usableCredits: string | null;
  configured: boolean;
}

/** Admin-only read of the persisted upstream state. */
export async function readUpstreamHealth(
  admin: SupabaseClient | null,
  config: ServerConfig
): Promise<UpstreamHealth | null> {
  if (!admin) return null;
  const [stateRes, reservationsRes] = await Promise.all([
    admin
      .from('totalum_upstream_state')
      .select(
        'available_credits, recurrent_credits, one_time_credits, safety_buffer, observed_at, last_error'
      )
      .eq('provider', 'totalum')
      .maybeSingle(),
    admin
      .from('totalum_upstream_reservations')
      .select('reserved_credits')
      .eq('status', 'held'),
  ]);

  if (stateRes.error || reservationsRes.error) return null;

  const held = ((reservationsRes.data ?? []) as Array<{
    reserved_credits: number | string;
  }>).reduce((sum, row) => sum.plus(toDecimal(row.reserved_credits)), toDecimal(0));

  const state = stateRes.data as
    | {
        available_credits: number | string | null;
        recurrent_credits: number | string | null;
        one_time_credits: number | string | null;
        safety_buffer: number | string | null;
        observed_at: string | null;
        last_error: string | null;
      }
    | null;

  const available =
    state?.available_credits === null || state?.available_credits === undefined
      ? null
      : toDecimal(state.available_credits);
  const buffer =
    state?.safety_buffer === null || state?.safety_buffer === undefined
      ? toDecimal(0)
      : toDecimal(state.safety_buffer);
  const usable = available ? available.minus(held).minus(buffer) : null;

  return {
    availableCredits: available ? toLedgerString(available) : null,
    recurrentCredits: readDecimalString(state?.recurrent_credits),
    oneTimeCredits: readDecimalString(state?.one_time_credits),
    safetyBuffer: toLedgerString(buffer),
    observedAt: state?.observed_at ?? null,
    lastError: state?.last_error ?? null,
    heldCredits: toLedgerString(held),
    usableCredits: usable ? toLedgerString(Decimal.max(usable, 0)) : null,
    configured: config.credits.upstreamConfigured,
  };
}

export function resetUpstreamCache(): void {
  accountCache = null;
}
