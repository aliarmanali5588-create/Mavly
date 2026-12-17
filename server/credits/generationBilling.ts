import type { ServerConfig } from '../config.ts';
import type {
  CreditEngine,
  GenerationOperation,
} from './creditEngine.ts';
import {
  acquireUpstreamReservation,
  preflightUpstreamAccount,
  releaseUpstreamReservation,
} from './upstreamBudget.ts';
import { isTerminalAgentState } from '../agentBridge.ts';
import { getCreditEngineV2Settings } from './v2/config.ts';
import {
  prepareGenerationV2,
  recordFailedGenerationV2,
  recordPreflightTaskCost,
} from './v2/settlementService.ts';

/**
 * Orchestrates the paid-generation lifecycle around the immutable credit
 * ledger. It adds no second ledger and no second generation engine:
 *
 *   begin  → persistent operation, upstream preflight, Mavly reservation,
 *            upstream budget, single submission claim
 *   submit → call Totalum once, then record the run or the ambiguity
 *   settle → charge only the authoritative `creditsSpent`, release only when
 *            authoritative usage is zero
 *
 * Every step is idempotent by the client operation id or by the Totalum run id,
 * so an HTTP retry, a page refresh, an SSE reconnect or a server restart can
 * never submit twice or charge twice.
 */

export type BeginGenerationResult =
  | {
      ok: true;
      metered: boolean;
      /** True when this operation was already submitted; do not call Totalum. */
      replay: boolean;
      /** True only for the single request that won the submission claim. */
      shouldSubmit: boolean;
      operation: GenerationOperation | null;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      details?: Record<string, unknown>;
    };

export interface BeginGenerationInput {
  config: ServerConfig;
  engine: CreditEngine;
  userId: string;
  projectId: string;
  totalumProjectId: string;
  operationId: string;
  /** Optional task prompt used only for V2 preflight classification. */
  taskPrompt?: string | null;
  /** True when this is the first launch for a new project. */
  isNewProject?: boolean;
  /** Skip the short-lived /account cache and re-read the live balance. */
  forcePreflight?: boolean;
}

const REPLAY_STATES = new Set([
  'submitted',
  'running',
  'completed',
  'usage_pending',
  'settled',
  'released',
  'failed',
]);

function getOperationId(operation: GenerationOperation | null): string | null {
  return operation ? operation.id : null;
}

/**
 * Prepares one paid generation. Never calls Totalum. When `replay` is true the
 * caller must return the existing operation instead of submitting again.
 */
export async function beginGenerationBilling(
  input: BeginGenerationInput
): Promise<BeginGenerationResult> {
  const { config, engine } = input;
  const settings = config.credits;

  if (!settings.enabled) {
    if (settings.allowUnmeteredGeneration) {
      // Explicit, non-default development escape hatch.
      return {
        ok: true,
        metered: false,
        replay: false,
        shouldSubmit: true,
        operation: null,
      };
    }
    return {
      ok: false,
      status: 503,
      code: 'GENERATION_BILLING_UNAVAILABLE',
      message:
        'Generation is temporarily unavailable because billing is not configured. No run was started.',
    };
  }

  if (!engine.active) {
    return {
      ok: false,
      status: 503,
      code: 'CREDIT_ENGINE_CONFIG_ERROR',
      message:
        engine.configError ??
        'The credit engine is not configured correctly. No run was started.',
    };
  }

  let overrun;
  try {
    overrun = await engine.readOverrunStatus(input.userId);
  } catch (err) {
    console.error('[credits] overrun check failed:', {
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      ok: false,
      status: 503,
      code: 'GENERATION_BILLING_UNAVAILABLE',
      message:
        'Generation is temporarily unavailable because billing state could not be verified.',
    };
  }
  if (overrun.pending) {
    return {
      ok: false,
      status: 409,
      code: 'GENERATION_BILLING_REVIEW_REQUIRED',
      message:
        'Generation is paused while a previous unbilled overrun is reviewed. No run was started.',
      details: { count: overrun.count, unbilledCredits: overrun.credits },
    };
  }

  // Credit Engine V2 preflight: classify the task and use a conservative
  // budget estimate (historical category max or the configured reservation).
  let reservationCredits = settings.reservationCredits;
  let v2Prepared = false;
  const v2Settings = getCreditEngineV2Settings(config);
  if (v2Settings.enabled || v2Settings.shadowMode) {
    try {
      const prep = await prepareGenerationV2({
        config,
        admin: engine.serviceClient(),
        userId: input.userId,
        projectId: input.projectId,
        totalumProjectId: input.totalumProjectId,
        operationId: input.operationId,
        prompt: input.taskPrompt ?? null,
        isNewProject: input.isNewProject === true,
        fallbackReservationCredits: settings.reservationCredits,
      });
      if (prep) {
        reservationCredits = prep.estimatedCredits;
        v2Prepared = v2Settings.enabled;
      }
    } catch (err) {
      console.error('[credits:v2] preflight analysis failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const begin = await engine.beginGenerationOperation({
    userId: input.userId,
    projectId: input.projectId,
    totalumProjectId: input.totalumProjectId,
    operationId: input.operationId,
    reservedCredits: reservationCredits,
    authorizedCredits: settings.generationMaxAuthorizedCredits,
  });
  if (!begin.ok) {
    return {
      ok: false,
      status: 503,
      code: begin.code,
      message: begin.message,
      details:
        begin.details && typeof begin.details === 'object'
          ? (begin.details as Record<string, unknown>)
          : undefined,
    };
  }

  const existing = begin.operation;
  if (begin.duplicate) {
    if (existing.totalum_run_id && REPLAY_STATES.has(existing.state)) {
      return {
        ok: true,
        metered: true,
        replay: true,
        shouldSubmit: false,
        operation: existing,
      };
    }
    if (existing.state === 'submitting' || existing.state === 'submission_unknown') {
      // Another request may be inside Totalum right now. Never submit twice.
      return {
        ok: true,
        metered: true,
        replay: false,
        shouldSubmit: false,
        operation: existing,
      };
    }
    if (
      existing.state === 'settled' ||
      existing.state === 'released' ||
      existing.state === 'failed' ||
      existing.state === 'completed'
    ) {
      // Terminal without a run: the operation id is spent. Never resubmit an
      // operation whose outcome is already recorded.
      return {
        ok: true,
        metered: true,
        replay: true,
        shouldSubmit: false,
        operation: existing,
      };
    }
  }

  // 1. Upstream capacity must be verified before any customer credit is held.
  const preflight = await preflightUpstreamAccount({
    config,
    admin: engine.serviceClient(),
    force: input.forcePreflight === true,
  });
  if (!preflight.ok) {
    return {
      ok: false,
      status: preflight.code === 'TOTALUM_UPSTREAM_INSUFFICIENT' ? 503 : 503,
      code: preflight.code,
      message: preflight.message,
      details: preflight.details,
    };
  }

  if (v2Prepared && existing) {
    try {
      await recordPreflightTaskCost({
        config,
        admin: engine.serviceClient(),
        operationId: existing.id,
        clientOperationId: input.operationId,
        userId: input.userId,
        projectId: input.projectId,
        totalumProjectId: input.totalumProjectId,
        fallbackReservationCredits: settings.reservationCredits,
        prompt: input.taskPrompt ?? null,
        isNewProject: input.isNewProject === true,
      });
    } catch (err) {
      console.error('[credits:v2] preflight record failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 2. Hold the customer's Mavly credits (idempotent by operation id).
  const reserved = await engine.reserveGeneration({
    userId: input.userId,
    projectId: input.projectId,
    totalumProjectId: input.totalumProjectId,
    operationId: input.operationId,
    amount: reservationCredits,
  });
  if (!reserved.ok) {
    return {
      ok: false,
      status: reserved.code === 'INSUFFICIENT_CREDITS' ? 402 : 503,
      code: reserved.code,
      message: reserved.message,
      details: reserved.details as Record<string, unknown> | undefined,
    };
  }

  const operationId = getOperationId(existing);
  if (!operationId) {
    return {
      ok: false,
      status: 503,
      code: 'GENERATION_OPERATION_INVALID',
      message: 'The generation operation could not be recorded.',
    };
  }

  const withReservation = await engine.setGenerationReservation({
    operationId,
    reservationKey: reserved.reservationKey,
    reservedCredits: reserved.reserved,
  });
  if (!withReservation.ok) {
    await engine.releaseReservation(
      input.userId,
      reserved.reservationKey,
      'Generation could not be prepared'
    );
    return {
      ok: false,
      status: 503,
      code: withReservation.code,
      message: withReservation.message,
    };
  }

  // 3. Hold Mavly's protective upstream budget (serialized in PostgreSQL).
  const upstream = await acquireUpstreamReservation({
    config,
    admin: engine.serviceClient(),
    operationId,
  });
  if (!upstream.ok) {
    await engine.releaseReservation(
      input.userId,
      reserved.reservationKey,
      'Upstream capacity was not available'
    );
    return {
      ok: false,
      status: 503,
      code: upstream.code,
      message: upstream.message,
      details: upstream.details,
    };
  }

  // 4. Exactly one request may submit. A concurrent duplicate loses the claim.
  const claim = await engine.claimGenerationSubmission(operationId);
  if (!claim.ok) {
    return {
      ok: false,
      status: 503,
      code: claim.code,
      message: claim.message,
    };
  }

  if (!claim.claimed) {
    const op = claim.operation;
    return {
      ok: true,
      metered: true,
      replay: Boolean(op.totalum_run_id),
      // The claim is the only permission to call Totalum.
      shouldSubmit: false,
      operation: op,
    };
  }

  return {
    ok: true,
    metered: true,
    replay: false,
    shouldSubmit: true,
    operation: claim.operation,
  };
}

/** Records a successful Totalum submission (and any corrected project id). */
export async function completeGenerationSubmission(input: {
  engine: CreditEngine;
  operation: GenerationOperation;
  runId: string | null;
  totalumProjectId?: string;
}): Promise<GenerationOperation | null> {
  const { engine, operation } = input;
  let current = operation;

  if (
    input.totalumProjectId &&
    input.totalumProjectId !== operation.totalum_project_id
  ) {
    const updated = await engine.setGenerationOperationProject(
      operation.id,
      input.totalumProjectId
    );
    if (updated) current = updated;
  }

  if (!input.runId) {
    // Totalum accepted the request but did not return a run id. Usage may
    // still exist, so the reservation is kept until reconciliation observes it.
    const pending = await engine.markGenerationUsagePending({
      operationId: current.id,
      runId: null,
      reason: 'Totalum accepted the request without a runId',
    });
    return pending.ok ? pending.operation : current;
  }

  const marked = await engine.markGenerationSubmitted({
    operationId: current.id,
    runId: input.runId,
    state: 'submitted',
  });
  if (!marked.ok) return current;

  await engine.registerPendingGeneration({
    userId: current.user_id,
    projectId: current.project_id,
    totalumProjectId: current.totalum_project_id,
    runId: input.runId,
    operationId: current.client_operation_id,
    reservationKey: current.reservation_key ?? '',
  });

  return marked.operation;
}

/**
 * Handles a failed submission. A definitive pre-execution rejection releases
 * both reservations; an ambiguous transport failure keeps them and marks the
 * operation `submission_unknown` for reconciliation.
 */
export async function failGenerationSubmission(input: {
  engine: CreditEngine;
  operation: GenerationOperation;
  reason: string;
  definitive: boolean;
  config?: ServerConfig;
}): Promise<void> {
  const { engine, operation } = input;
  if (input.config) {
    try {
      await recordFailedGenerationV2({
        config: input.config,
        admin: engine.serviceClient(),
        operationId: operation.id,
        userId: operation.user_id,
        projectId: operation.project_id,
        totalumProjectId: operation.totalum_project_id,
        clientOperationId: operation.client_operation_id,
        reason: input.reason,
        definitive: input.definitive,
      });
    } catch (err) {
      console.error('[credits:v2] failure record skipped', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (input.definitive) {
    await engine.releaseGenerationOperation({
      operationId: operation.id,
      userId: operation.user_id,
      reason: input.reason,
      state: 'failed',
    });
    await releaseUpstreamReservation(engine.serviceClient(), operation.id);
    return;
  }

  await engine.markGenerationSubmissionUnknown(operation.id, input.reason);
}

/**
 * Settles one observed run from authoritative Totalum data. Returns true when
 * the observation produced a settlement, a release or a pending marker.
 */
export async function settleObservedGeneration(input: {
  engine: CreditEngine;
  userId: string;
  projectId: string;
  totalumProjectId: string;
  runId: string | null;
  state: string;
  creditsSpent: number | null;
  force?: boolean;
}): Promise<{
  handled: boolean;
  charged?: string;
  pending?: boolean;
  unbilled?: string;
  state?: string;
} | null> {
  const { engine } = input;
  if (!engine.active) return null;

  const operation = input.runId
    ? await engine.getGenerationOperationForRun({
        userId: input.userId,
        totalumProjectId: input.totalumProjectId,
        runId: input.runId,
      })
    : null;

  if (!operation) {
    // Legacy path: a run recorded before the operation table existed, or a run
    // the engine observed while billing was off. Only authoritative usage that
    // has an existing pending event can be settled.
    if (
      input.runId &&
      input.creditsSpent !== null &&
      isTerminalAgentState(input.state)
    ) {
      const legacy = await engine.settleGeneration({
        userId: input.userId,
        projectId: input.projectId,
        totalumProjectId: input.totalumProjectId,
        runId: input.runId,
        totalumCredits: input.creditsSpent,
      });
      if (!legacy.ok) return null;
      return {
        handled: true,
        charged: legacy.charged,
        pending: legacy.pending,
        unbilled: legacy.unbilled,
      };
    }
    return null;
  }

  if (operation.state === 'settled' || operation.state === 'released') {
    return {
      handled: true,
      charged: '0.00000000',
      pending: false,
      unbilled: operation.unbilled_credits,
      state: operation.state,
    };
  }

  // A paused or cancelled job is a safe state, not a failure or a running run.
  // Never let a late remote snapshot silently resume it.
  if (operation.state === 'cancelled') {
    return { handled: true, pending: true, state: 'cancelled' };
  }
  if (
    !isTerminalAgentState(input.state) &&
    (operation.state === 'paused_insufficient_credits' ||
      operation.state === 'resume_pending' ||
      operation.state === 'checkpointing')
  ) {
    return { handled: true, pending: true, state: operation.state };
  }

  if (!isTerminalAgentState(input.state)) {
    await engine.markGenerationRunning(operation.id, input.runId);
    return { handled: true, pending: true, state: 'running' };
  }

  if (input.creditsSpent === null) {
    await engine.markGenerationUsagePending({
      operationId: operation.id,
      runId: input.runId,
      reason: 'Terminal run has not reported creditsSpent yet',
    });
    return { handled: true, pending: true, state: 'usage_pending' };
  }

  const settled = await engine.settleGenerationOperation({
    operationId: operation.id,
    userId: input.userId,
    runId: input.runId,
    totalumCredits: input.creditsSpent,
    taskState: input.state,
  });
  if (!settled.ok) {
    console.error('[credits] generation settlement failed:', {
      operationId: operation.id,
      code: settled.code,
      message: settled.message,
    });
    return null;
  }
  return {
    handled: true,
    charged: settled.charged,
    pending: settled.pending,
    unbilled: settled.unbilled,
    state: settled.state,
  };
}
