import type { ServerConfig } from '../config.ts';
import { computeOwnershipHmac } from '../config.ts';
import type { CreditEngine, GenerationOperation } from './creditEngine.ts';
import { fetchAndBuildAgentSnapshot } from '../agentBridge.ts';
import { settleObservedGeneration } from './generationBilling.ts';
import { callTotalumApi } from '../totalumClient.ts';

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
 * Registration repair: an operation in an uncertain launch state whose
 * remote project actually exists in Totalum but whose `totalum_projects`
 * row is missing is re-registered through the atomic
 * `enforce_project_limit` RPC. Ownership is never guessed: the operation's
 * own `user_id` (written from the verified JWT at operation begin) and the
 * authoritative remote project id are the only sources used, and the row is
 * written under the same per-user advisory lock as a live launch.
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
  /** Uncertain-state operations whose project row was missing and re-registered. */
  registered: number;
  /** Registration repairs that failed and will be retried on the next pass. */
  registrationErrors: number;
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

/**
 * States where a remote project may have been created but the Mavly row may
 * still be missing. `running`/`usage_pending`/`reconciliation_required` are
 * excluded: they only happen after registration succeeded.
 */
const UNCERTAIN_LAUNCH_STATES = new Set([
  'submitting',
  'submission_unknown',
  'submitted',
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

function normalizeTotalumUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed.replace(/^\/+/, '')}`;
}

/**
 * Repairs one uncertain launch operation whose remote project exists in
 * Totalum but whose `totalum_projects` row is missing.
 *
 * Never invents ownership: owner_id comes from the operation record itself
 * (verified JWT at operation begin), the authoritative project id comes from
 * the remote project read, and the row is inserted through the same atomic
 * enforce_project_limit RPC the launch route uses (grandfathered with a NULL
 * limit because the remote project was already created and billing was
 * already reserved). Returns true when a row exists afterwards.
 */
async function repairMissingProjectRow(input: {
  config: ServerConfig;
  engine: CreditEngine;
  operation: GenerationOperation;
  remoteProject: Record<string, unknown> | null;
}): Promise<boolean> {
  const { config, engine, operation, remoteProject } = input;
  const admin = engine.serviceClient();
  if (!admin) return false;

  // Prefer the id the operation recorded; fall back to the requested slug so
  // an operation whose authoritative-id write failed can still be located.
  const candidates = [
    operation.totalum_project_id,
    operation.project_id,
  ].filter((value, index, arr) => Boolean(value) && arr.indexOf(value) === index);

  for (const candidate of candidates) {
    const existing = await admin
      .from('totalum_projects')
      .select('project_id')
      .eq('owner_id', operation.user_id)
      .eq('project_id', candidate)
      .limit(1)
      .maybeSingle();
    if (existing.data) return true;
    if (existing.error) {
      console.error('[credits:reconcile] ownership lookup failed', {
        operationId: operation.id,
        projectId: candidate,
        errorCode: existing.error.code ?? 'LOOKUP_FAILED',
        retryability: 'retryable',
      });
      return false;
    }
  }

  const projectId = operation.totalum_project_id || operation.project_id;
  if (!projectId) return false;

  // Resolve the owner email for the row (display only; ownership is owner_id).
  let ownerEmail = '';
  const ownerRes = await admin.auth.admin.getUserById(operation.user_id);
  if (ownerRes.data?.user?.email) ownerEmail = ownerRes.data.user.email;

  const record = {
    project_id: projectId,
    requested_project_id:
      operation.project_id && operation.project_id !== projectId
        ? operation.project_id
        : null,
    owner_email: ownerEmail,
    ownership_hmac: computeOwnershipHmac(projectId, operation.user_id, config.hmacSecret),
    label:
      (typeof remoteProject?.label === 'string' && remoteProject.label.trim()) ||
      projectId,
    description: null,
    default_tier: 'auto',
    credit_limits: null,
    agent_status:
      (typeof remoteProject?.agentProcessStatus === 'string' &&
        remoteProject.agentProcessStatus) ||
      (typeof remoteProject?.status === 'string' && remoteProject.status) ||
      'queued',
    preview_url: normalizeTotalumUrl(remoteProject?.temporalDevelopmentProjectUrl),
    production_url: null,
    deployment_status: 'not_deployed',
    last_build_error: null,
  };

  const enforced = await admin.rpc('enforce_project_limit', {
    p_user_id: operation.user_id,
    p_limit: null,
    p_record: record,
  });
  if (enforced.error) {
    console.error('[credits:reconcile] registration repair RPC failed', {
      operationId: operation.id,
      userId: operation.user_id,
      projectId,
      rpc: 'enforce_project_limit',
      failureStage: 'project_registration_repair',
      errorCode: enforced.error.code ?? 'PROJECT_REGISTRATION_REPAIR_FAILED',
      retryability: 'retryable',
    });
    return false;
  }
  const outcome = enforced.data as { ok?: boolean } | null;
  if (outcome?.ok !== true) {
    console.error('[credits:reconcile] registration repair rejected', {
      operationId: operation.id,
      userId: operation.user_id,
      projectId,
      outcome: outcome ?? null,
    });
    return false;
  }
  console.warn('[credits:reconcile] re-registered missing project row', {
    operationId: operation.id,
    userId: operation.user_id,
    projectId,
    previousState: operation.state,
    billingReservation: operation.reservation_key,
  });
  return true;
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
    registered: 0,
    registrationErrors: 0,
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
    let remoteProject: Record<string, unknown> | null = null;
    if (snapshotRes.ok && snapshotRes.snapshot) {
      result.observed += 1;
    } else {
      // A failed status read must not block registration repair: the project
      // existence check below is a separate, direct read.
      result.errors += 1;
    }
    const snapshot = snapshotRes.snapshot;

    // Registration repair for uncertain launches: if the remote project
    // exists but the Mavly row is missing, re-register it before any
    // settlement logic runs, so a workspace retry after this pass resolves.
    for (const operation of projectOperations) {
      if (!UNCERTAIN_LAUNCH_STATES.has(operation.state)) continue;
      const admin = engine.serviceClient();
      if (!admin) break;
      const rowCheck = await admin
        .from('totalum_projects')
        .select('project_id')
        .eq('owner_id', operation.user_id)
        .eq('project_id', operation.totalum_project_id)
        .limit(1)
        .maybeSingle();
      if (rowCheck.data) continue;
      if (rowCheck.error) {
        result.registrationErrors += 1;
        continue;
      }
      // Row is missing. Confirm the remote project actually exists before
      // writing anything — never register from a guess or a shared API key.
      // A missing row for a project id that is also the operation's requested
      // slug must be checked under BOTH candidate ids: when the authoritative
      // id write failed, operation.totalum_project_id holds the requested
      // slug while the real remote project may carry a Totalum suffix, so a
      // 404 on the slug alone is not proof the remote project does not exist.
      const remoteIds = [
        operation.totalum_project_id,
        operation.project_id,
      ].filter((value, index, arr) => Boolean(value) && arr.indexOf(value) === index);

      let confirmedRemoteId: string | null = null;
      let confirmedRemote: Record<string, unknown> | null = null;
      let allCandidates404 = remoteIds.length > 0;
      for (const candidateId of remoteIds) {
        const remoteCheck = await callTotalumApi<Record<string, unknown>>(
          config,
          `/projects/${encodeURIComponent(candidateId)}`,
          { method: 'GET', timeoutMs: 20000 }
        );
        if (remoteCheck.ok && remoteCheck.data) {
          confirmedRemoteId = candidateId;
          confirmedRemote = remoteCheck.data;
          allCandidates404 = false;
          break;
        }
        if (remoteCheck.status !== 404) {
          // An ambiguous transport/server failure: retry on the next pass.
          allCandidates404 = false;
          result.registrationErrors += 1;
          confirmedRemoteId = null;
          break;
        }
      }
      if (allCandidates404) {
        // No candidate id resolves remotely. Leave the operation for the
        // bounded expiry path in the launch route; do not release here.
        continue;
      }
      if (!confirmedRemoteId || !confirmedRemote) {
        continue;
      }
      // The confirmed remote id is authoritative: record it on the operation
      // (best-effort, logged inside) so later passes and lookups use it.
      if (confirmedRemoteId !== operation.totalum_project_id) {
        await engine.setGenerationOperationProject(
          operation.id,
          confirmedRemoteId,
          { stage: 'reconciler_authoritative_id' }
        );
        operation.totalum_project_id = confirmedRemoteId;
      }
      remoteProject = confirmedRemote;
      const repaired = await repairMissingProjectRow({
        config,
        engine,
        operation,
        remoteProject: confirmedRemote,
      });
      if (repaired) result.registered += 1;
      else result.registrationErrors += 1;
    }

    if (!snapshot) continue;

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

const eligibleStates: ReadonlySet<string> = new Set([
  'submitting',
  'submission_unknown',
  'submitted',
  'running',
  'completed',
  'usage_pending',
]);
// Excluded on purpose: pre-submission states (never-claimed claims and held
// reservations). No remote project may exist for them, so a missing row there
// is not an orphan and must never be registered by the repair planner.

/**
 * Returns the totalum_projects rows that must be inserted to repair orphaned
 * launches: operations in eligible states whose (authoritative) project id has
 * no registered row. Pure: the caller performs the insert through its own
 * channel (service role), which keeps RLS and the write path explicit.
 */
export function computeOrphanRepairs(input: {
  operations: Array<{
    user_id: string;
    project_id: string;
    totalum_project_id: string;
    state: string;
    created_at: string;
  }>;
  existingProjectIds: ReadonlySet<string>;
  ownerEmailByUserId?: Map<string, string>;
  hmacFor: (projectId: string, ownerId: string) => string;
}): Array<{
  project_id: string;
  requested_project_id: string | null;
  owner_id: string;
  owner_email: string;
  ownership_hmac: string;
  label: string;
  description: null;
  default_tier: string;
  credit_limits: null;
  agent_status: string;
  preview_url: null;
  production_url: null;
  deployment_status: string;
  last_build_error: null;
}> {
  // Newest operation wins per project id (matches the migration's
  // distinct-on ordering).
  const byProject = new Map<
    string,
    (typeof input.operations)[number]
  >();
  for (const op of input.operations) {
    if (!eligibleStates.has(op.state)) continue;
    const authoritative = op.totalum_project_id?.trim() || op.project_id?.trim();
    if (!authoritative) continue;
    if (input.existingProjectIds.has(authoritative)) continue;
    const existing = byProject.get(authoritative);
    if (!existing || op.created_at > existing.created_at) {
      byProject.set(authoritative, { ...op, project_id: authoritative });
    }
  }

  const repairs: Array<{
    project_id: string;
    requested_project_id: string | null;
    owner_id: string;
    owner_email: string;
    ownership_hmac: string;
    label: string;
    description: null;
    default_tier: string;
    credit_limits: null;
    agent_status: string;
    preview_url: null;
    production_url: null;
    deployment_status: string;
    last_build_error: null;
  }> = [];
  for (const [projectId, op] of byProject) {
    repairs.push({
      project_id: projectId,
      requested_project_id:
        op.project_id && op.project_id !== projectId ? op.project_id : null,
      owner_id: op.user_id,
      owner_email: input.ownerEmailByUserId?.get(op.user_id) ?? '',
      ownership_hmac: input.hmacFor(projectId, op.user_id),
      label: projectId,
      description: null,
      default_tier: 'auto',
      credit_limits: null,
      agent_status: 'queued',
      preview_url: null,
      production_url: null,
      deployment_status: 'not_deployed',
      last_build_error: null,
    });
  }
  return repairs;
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
