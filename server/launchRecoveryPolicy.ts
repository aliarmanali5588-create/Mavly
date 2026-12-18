import type { GenerationOperation } from './credits/creditEngine.ts';

/**
 * Pure launch-reliability policy helpers.
 *
 * These functions decide when a launch operation can be replayed, when it is
 * stale enough to close, and whether an RPC error means the database function
 * is missing from PostgREST's schema cache. They contain no database or
 * network calls, so the launch route and tests share one source of truth.
 */

/**
 * States where an operation may still produce the user's project. A new
 * request for the same project must replay this operation instead of starting
 * a second Totalum project or a second credit reservation.
 */
export const ACTIVE_LAUNCH_OPERATION_STATES: ReadonlySet<string> = new Set([
  'created',
  'reserved',
  'submitting',
  'submission_unknown',
  'submitted',
  'running',
  'usage_pending',
  'reconciliation_required',
]);

/** A claim with no visible run is considered abandoned after this window. */
export const LAUNCH_STALE_OPERATION_MS = 3 * 60 * 1000;

export function isActiveLaunchOperation(state: string | null | undefined): boolean {
  return typeof state === 'string' && ACTIVE_LAUNCH_OPERATION_STATES.has(state);
}

/**
 * True when an unsubmitted/uncertain launch claim has been idle past the
 * bounded recovery window. Only states that can still be closed safely are
 * eligible; `usage_pending` and terminal states are never auto-released here.
 */
export function isStaleLaunchOperation(
  operation: Pick<
    GenerationOperation,
    'state' | 'updated_at' | 'submitted_at' | 'created_at'
  > | null | undefined,
  now: number = Date.now()
): boolean {
  if (!operation) return false;
  if (
    operation.state !== 'created' &&
    operation.state !== 'reserved' &&
    operation.state !== 'submitting' &&
    operation.state !== 'submission_unknown' &&
    operation.state !== 'submitted'
  ) {
    return false;
  }
  const stamp =
    operation.updated_at || operation.submitted_at || operation.created_at;
  const parsed = Date.parse(stamp);
  if (!Number.isFinite(parsed)) return false;
  return now - parsed > LAUNCH_STALE_OPERATION_MS;
}

/**
 * Detects a PostgREST / PostgreSQL "function not found" error for a named RPC.
 * This is the exact class of error the old launch path exposed as a raw 500.
 */
export function isMissingRpcFunctionError(
  error: { code?: string | null; message?: string | null } | null | undefined,
  functionName: string
): boolean {
  if (!error) return false;
  const code = error.code ?? '';
  const message = error.message ?? '';
  if (!message.includes(functionName)) return false;
  if (code === 'PGRST202' || code === '42883') return true;
  const normalized = message.toLowerCase();
  return (
    normalized.includes('could not find the function') ||
    normalized.includes('schema cache') ||
    normalized.includes('does not exist')
  );
}
