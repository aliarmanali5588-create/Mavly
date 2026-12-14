import type { ServerConfig } from '../config.ts';
import type { CreditEngine, GenerationOperation } from './creditEngine.ts';
import { fetchAndBuildAgentSnapshot } from '../agentBridge.ts';
import { settleObservedGeneration } from './generationBilling.ts';

/**
 * Background reconciliation for generation billing.
 *
 * Every observable run is re-read from Totalum and settled from the
 * authoritative `creditsSpent`. Nothing here invents a charge:
 *
 *   * a missing `creditsSpent` keeps the operation pending,
 *   * a terminal run with `creditsSpent === 0` releases the reservation,
 *   * an operation whose usage can no longer be observed is escalated to
 *     `reconciliation_required` for admin review.
 *
 * One Totalum status call is made per project per pass, regardless of how many
 * operations reference it.
 */

export interface GenerationReconcileResult {
  scanned: number;
  observed: number;
  settled: number;
  pending: number;
  adopted: number;
  escalated: number;
  errors: number;
}

const ACTIVE_STATES = new Set([
  'reserved',
  'submitting',
  'submission_unknown',
  'submitted',
  'running',
  'usage_pending',
  'reconciliation_required',
]);

/** An unknown submission is escalated after this long without a run id. */
const UNKNOWN_SUBMISSION_ESCALATION_MS = 30 * 60 * 1000;
/** A completed run without usage is escalated after this long. */
const USAGE_PENDING_ESCALATION_MS = 24 * 60 * 60 * 1000;

function ageMs(iso: string | null, fallback: string): number {
  const value = Date.parse(iso ?? fallback);
  if (Number.isNaN(value)) return 0;
  return Date.now() - value;
}

export async function reconcileGenerationOperations(input: {
  config: ServerConfig;
  engine: CreditEngine;
  limit?: number;
}): Promise<GenerationReconcileResult> {
  const { config, engine } = input;
  const result: GenerationReconcileResult = {
    scanned: 0,
    observed: 0,
    settled: 0,
    pending: 0,
    adopted: 0,
    escalated: 0,
    errors: 0,
  };

  const operations = await engine.listPendingGenerationOperations(
    Math.min(Math.max(input.limit ?? 100, 1), 500)
  );
  if (operations.length === 0) return result;

  result.scanned = operations.length;

  const byProject = new Map<string, GenerationOperation[]>();
  for (const operation of operations) {
    if (!ACTIVE_STATES.has(operation.state)) continue;
    const list = byProject.get(operation.totalum_project_id) ?? [];
    list.push(operation);
    byProject.set(operation.totalum_project_id, list);
  }

  for (const [projectId, projectOperations] of byProject) {
    const snapshotRes = await fetchAndBuildAgentSnapshot(config, projectId);
    if (!snapshotRes.ok || !snapshotRes.snapshot) {
      result.errors += 1;
      continue;
    }
    const snapshot = snapshotRes.snapshot;
    result.observed += 1;

    for (const operation of projectOperations) {
      if (
        operation.state === 'submission_unknown' &&
        !operation.totalum_run_id &&
        snapshot.runId
      ) {
        const adopted = await engine.adoptGenerationRun(
          operation.id,
          snapshot.runId
        );
        if (adopted.ok) {
          result.adopted += 1;
          operation.totalum_run_id = snapshot.runId;
        }
      }

      if (
        operation.totalum_run_id &&
        snapshot.runId &&
        operation.totalum_run_id !== snapshot.runId
      ) {
        // The shared project has moved on to another run. The historic run is
        // no longer observable through the status endpoint.
        if (ageMs(operation.updated_at, operation.created_at) > UNKNOWN_SUBMISSION_ESCALATION_MS) {
          await engine.markGenerationReconciliationRequired(
            operation.id,
            'The Totalum project has a newer run; historic usage must be reconciled manually.'
          );
          result.escalated += 1;
        }
        continue;
      }

      if (!operation.totalum_run_id && !snapshot.runId) {
        if (
          operation.state === 'submission_unknown' &&
          ageMs(operation.updated_at, operation.created_at) >
            UNKNOWN_SUBMISSION_ESCALATION_MS
        ) {
          await engine.markGenerationReconciliationRequired(
            operation.id,
            'No Totalum run appeared after an ambiguous submission.'
          );
          result.escalated += 1;
        }
        continue;
      }

      const outcome = await settleObservedGeneration({
        engine,
        userId: operation.user_id,
        projectId: operation.project_id,
        totalumProjectId: operation.totalum_project_id,
        runId: operation.totalum_run_id ?? snapshot.runId,
        state: snapshot.state,
        creditsSpent: snapshot.creditsSpent,
      });
      if (!outcome) {
        // Escalate a completed run whose usage never arrives.
        if (
          operation
          && operation.state === 'usage_pending'
          && ageMs(operation.updated_at, operation.created_at) >
            USAGE_PENDING_ESCALATION_MS
        ) {
          await engine.markGenerationReconciliationRequired(
            operation.id,
            'Authoritative creditsSpent never arrived for a completed run.'
          );
          result.escalated += 1;
        }
        continue;
      }
      if (outcome.state === 'settled' || outcome.state === 'released') {
        result.settled += 1;
      } else {
        result.pending += 1;
      }
    }
  }

  return result;
}

let reconcilerTimer: NodeJS.Timeout | null = null;

/**
 * Starts a bounded in-process reconciler for long-running Node deployments.
 * Serverless deployments must call the admin reconcile endpoint (or schedule
 * it) instead; this never runs inside a request.
 */
export function startGenerationReconciler(input: {
  config: ServerConfig;
  engine: CreditEngine;
  intervalMs?: number;
}): void {
  if (reconcilerTimer) return;
  const interval = Math.max(input.intervalMs ?? 60_000, 15_000);

  const run = async () => {
    try {
      await reconcileGenerationOperations({
        config: input.config,
        engine: input.engine,
        limit: 100,
      });
    } catch (err) {
      console.error('[credits] generation reconciler failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  reconcilerTimer = setInterval(run, interval);
  if (typeof reconcilerTimer.unref === 'function') reconcilerTimer.unref();
}

export function stopGenerationReconciler(): void {
  if (reconcilerTimer) {
    clearInterval(reconcilerTimer);
    reconcilerTimer = null;
  }
}
