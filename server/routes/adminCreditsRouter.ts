import { Router } from 'express';
import type { ServerConfig } from '../config.ts';
import { computeOwnershipHmac, isValidTotalumProjectId } from '../config.ts';
import { requireMavlyAdmin, sendAdminError, type AdminRequest } from '../adminAuth.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';
import { callTotalumApi } from '../totalumClient.ts';
import { getCreditEngine } from '../credits/creditEngine.ts';
import { toCreditEngineStatus } from '../credits/config.ts';
import { fetchTotalumAccount, fetchTotalumCreditCosts } from '../credits/totalumMetering.ts';
import {
  reconcileAccountBalance,
  reconcileProjectUsage,
  reconcileSpendingAnalytics,
} from '../credits/reconciliation.ts';
import { readUpstreamHealth } from '../credits/upstreamBudget.ts';
import { reconcileGenerationOperations } from '../credits/generationReconciler.ts';
import {
  getCreditEngineV2Settings,
  toCreditEngineV2Status,
} from '../credits/v2/config.ts';
import { loadAdminCostIntelligence } from '../credits/v2/repository.ts';

type PendingReservationRow = Record<string, unknown>;

/** Preview URL for a recovery row: Totalum's dev URL, scheme-normalized. */
function normalizeRecoveryPreviewUrl(remote: Record<string, unknown>): string | null {
  const value = remote.temporalDevelopmentProjectUrl;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed.replace(/^\/+/, '')}`;
  return withScheme;
}

/**
 * Lists genuinely pending reservations. The SQL helper excludes reservations
 * that already have a reservation_release ledger row (settled or released),
 * fixing the legacy read where those rows stayed `pending` forever.
 */
async function loadPendingReservations(
  serviceClient: ReturnType<typeof getSupabaseAdminClient>['client']
): Promise<{ data: PendingReservationRow[]; error: unknown }> {
  if (!serviceClient) return { data: [], error: null };
  const rpc = await serviceClient.rpc('admin_pending_reservations', {
    p_limit: 50,
  });
  if (!rpc.error && Array.isArray(rpc.data)) {
    return { data: rpc.data as PendingReservationRow[], error: null };
  }
  const fallback = await serviceClient
    .from('credit_transactions')
    .select(
      'id, user_id, project_id, totalum_run_id, idempotency_key, mavly_credits, description, created_at'
    )
    .eq('transaction_type', 'reservation')
    .eq('status', 'pending')
    .order('created_at', { ascending: false })
    .limit(50);
  return {
    data: (fallback.data ?? []) as PendingReservationRow[],
    error: fallback.error,
  };
}

/**
 * Admin-only credit monitoring. All values come from the real ledger and the
 * Totalum API. No demo rows and no secrets are returned.
 */
export function createAdminCreditsRouter(config: ServerConfig): Router {
  const router = Router();
  router.use(requireMavlyAdmin(config));

  const engine = getCreditEngine(config);

  router.get('/overview', async (req: AdminRequest, res) => {
    const adminClient = req.mavlyAdminSupabase;
    const { client: serviceClient } = getSupabaseAdminClient(config);
    if (!adminClient || !serviceClient) {
      sendAdminError(res, 503, 'CREDIT_ADMIN_UNAVAILABLE', 'Credit data is not configured.');
      return;
    }

    const sinceRaw = typeof req.query.since === 'string' ? req.query.since : '';
    const since = sinceRaw && !Number.isNaN(Date.parse(sinceRaw))
      ? sinceRaw
      : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const [summaryRes, recentRes, pendingRes, unmatchedRes, reconciliationRes, account, costs] =
      await Promise.all([
        adminClient.rpc('admin_credit_engine_summary', { p_since: since }),
        serviceClient
          .from('credit_transactions')
          .select(
            'id, user_id, project_id, totalum_project_id, totalum_run_id, transaction_type, credit_source, mavly_credits, totalum_credits, status, description, created_at'
          )
          .order('created_at', { ascending: false })
          .limit(50),
        loadPendingReservations(serviceClient),
        serviceClient
          .from('credit_usage_events')
          .select(
            'id, user_id, totalum_project_id, run_id, event_type, totalum_credits, idempotency_key, reconciliation_status, recorded_at'
          )
          .in('reconciliation_status', ['unmatched', 'pending', 'error'])
          .order('recorded_at', { ascending: false })
          .limit(50),
        serviceClient
          .from('totalum_credit_reconciliation')
          .select(
            'id, scope, totalum_project_id, period_key, totalum_credits, difference_credits, status, details, created_at'
          )
          .order('created_at', { ascending: false })
          .limit(50),
        fetchTotalumAccount(config),
        fetchTotalumCreditCosts(config),
      ]);

    const [
      generationSummaryRes,
      generationOperationsRes,
      upstreamHealth,
    ] = await Promise.all([
      adminClient.rpc('admin_generation_billing_summary'),
      serviceClient
        .from('generation_operations')
        .select(
          'id, user_id, project_id, totalum_project_id, client_operation_id, state, reserved_credits, authorized_credits, totalum_run_id, actual_totalum_credits, mavly_credits, unbilled_credits, overrun_resolved_at, failure_code, failure_message, submission_attempts, created_at, updated_at, settled_at'
        )
        .order('created_at', { ascending: false })
        .limit(50),
      readUpstreamHealth(serviceClient, config),
    ]);

    if (summaryRes.error) {
      sendAdminError(
        res,
        500,
        'CREDIT_SUMMARY_FAILED',
        'Unable to load the credit summary.'
      );
      return;
    }

    res.json({
      errors: null,
      data: {
        engine: toCreditEngineStatus(config.credits),
        creditEngineV2: toCreditEngineV2Status(
          getCreditEngineV2Settings(config)
        ),
        summary: summaryRes.data,
        totalumAccount: account
          ? {
              credits: account.credits,
              recurrentCredits: account.recurrentCredits,
              oneTimeCredits: account.oneTimeCredits,
            }
          : null,
        creditCosts: {
          available: costs.ok,
          fetchedAt: costs.fetchedAt,
          costs: costs.costs,
        },
        recentTransactions: recentRes.data ?? [],
        pendingReservations: pendingRes.data ?? [],
        unmatchedUsage: unmatchedRes.data ?? [],
        reconciliation: reconciliationRes.data ?? [],
        generationBilling: {
          available:
            !generationOperationsRes.error && !generationSummaryRes.error,
          summary: generationSummaryRes.error
            ? null
            : generationSummaryRes.data,
          operations: generationOperationsRes.data ?? [],
          upstreamHealth,
        },
      },
    });
  });

  router.get('/cost-intelligence', async (req: AdminRequest, res) => {
    const { client: serviceClient } = getSupabaseAdminClient(config);
    if (!serviceClient) {
      sendAdminError(
        res,
        503,
        'CREDIT_ADMIN_UNAVAILABLE',
        'Credit data is not configured.'
      );
      return;
    }
    const sinceRaw = typeof req.query.since === 'string' ? req.query.since : '';
    const since =
      sinceRaw && !Number.isNaN(Date.parse(sinceRaw))
        ? sinceRaw
        : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const settings = getCreditEngineV2Settings(config);
    const report = await loadAdminCostIntelligence(
      serviceClient,
      since,
      settings.version
    );
    if (!report) {
      sendAdminError(
        res,
        500,
        'COST_INTELLIGENCE_FAILED',
        'Unable to load Credit Engine V2 cost intelligence.'
      );
      return;
    }
    res.json({
      errors: null,
      data: {
        engine: toCreditEngineV2Status(settings),
        report,
      },
    });
  });

  router.post('/reconcile', async (req: AdminRequest, res) => {
    const { client } = getSupabaseAdminClient(config);
    if (!client) {
      sendAdminError(res, 503, 'CREDIT_ADMIN_UNAVAILABLE', 'Credit data is not configured.');
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const scope = typeof body.scope === 'string' ? body.scope : 'account';
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';

    if (scope === 'account') {
      const result = await reconcileAccountBalance(config, client);
      res.json({ errors: null, data: result });
      return;
    }

    if (scope === 'project') {
      if (!projectId) {
        sendAdminError(res, 400, 'PROJECT_ID_REQUIRED', 'projectId is required.');
        return;
      }
      const result = await reconcileProjectUsage(config, client, projectId);
      res.json({ errors: null, data: result });
      return;
    }

    if (scope === 'analytics') {
      const from = typeof body.from === 'string' ? body.from : undefined;
      const to = typeof body.to === 'string' ? body.to : undefined;
      const result = await reconcileSpendingAnalytics(config, client, engine, {
        from,
        to,
      });
      res.json({ errors: null, data: result });
      return;
    }

    sendAdminError(
      res,
      400,
      'INVALID_SCOPE',
      'scope must be account, project or analytics.'
    );
  });

  /**
   * Runs one bounded reconciliation pass over unresolved generation
   * operations. Suitable for an external scheduler on serverless deployments.
   */
  router.post('/generation/reconcile', async (_req: AdminRequest, res) => {
    if (!engine.active) {
      sendAdminError(
        res,
        503,
        'CREDIT_ENGINE_INACTIVE',
        'Generation reconciliation requires an active, approved credit engine.'
      );
      return;
    }
    const result = await reconcileGenerationOperations({
      config,
      engine,
      limit: 200,
    });
    res.json({ errors: null, data: result });
  });

  /**
   * Targeted recovery for a known orphaned remote project.
   *
   * Given the authoritative Totalum project id and the owner's Mavly user id,
   * this verifies the remote project exists, verifies the owner through the
   * original generation_operations record (never through name matching or
   * possession of an API key alone), and re-registers the missing
   * totalum_projects row through the atomic enforce_project_limit RPC.
   * Idempotent: an existing owned row is reported, never duplicated.
   *
   * Body: { totalumProjectId: string, ownerId: string, label?: string }
   */
  router.post('/generation/recover-project', async (req: AdminRequest, res) => {
    const adminClient = req.mavlyAdminSupabase ?? getSupabaseAdminClient(config).client;
    if (!adminClient) {
      sendAdminError(res, 503, 'CREDIT_ADMIN_UNAVAILABLE', 'Credit data is not configured.');
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const totalumProjectId =
      typeof body.totalumProjectId === 'string' ? body.totalumProjectId.trim() : '';
    const ownerId = typeof body.ownerId === 'string' ? body.ownerId.trim() : '';
    if (!totalumProjectId || !isValidTotalumProjectId(totalumProjectId)) {
      sendAdminError(res, 400, 'INVALID_TOTALUM_PROJECT_ID', 'A valid Totalum project id is required.');
      return;
    }
    if (!ownerId) {
      sendAdminError(res, 400, 'OWNER_ID_REQUIRED', 'The owner user id is required.');
      return;
    }

    // 1. Verify the remote project exists (authoritative source of truth).
    const remoteRes = await callTotalumApi<Record<string, unknown>>(
      config,
      `/projects/${encodeURIComponent(totalumProjectId)}`,
      { method: 'GET', timeoutMs: 20000 }
    );
    if (remoteRes.status === 404) {
      sendAdminError(res, 404, 'REMOTE_PROJECT_NOT_FOUND', 'Totalum has no project with this id.');
      return;
    }
    if (!remoteRes.ok || !remoteRes.data) {
      sendAdminError(res, 502, 'REMOTE_LOOKUP_FAILED', 'Totalum could not be reached; retry.');
      return;
    }

    // 2. Verify ownership through the original generation operation. An
    // operation for this user referencing this project id (requested or
    // authoritative) is the trusted link; without it we refuse to adopt.
    const opRes = await adminClient
      .from('generation_operations')
      .select('id, user_id, project_id, totalum_project_id, state, created_at')
      .eq('user_id', ownerId)
      .or(`project_id.eq.${totalumProjectId},totalum_project_id.eq.${totalumProjectId}`)
      .order('created_at', { ascending: false })
      .limit(1);
    if (opRes.error) {
      sendAdminError(res, 500, 'OPERATION_LOOKUP_FAILED', 'Could not verify the ownership trail.');
      return;
    }
    const owningOp = Array.isArray(opRes.data) ? opRes.data[0] : null;
    if (!owningOp) {
      sendAdminError(
        res,
        403,
        'OWNERSHIP_UNVERIFIED',
        'No generation operation links this user to this project. Refusing to adopt.'
      );
      return;
    }

    // 3. Idempotent registration through the atomic RPC (grandfathered with
    //    a NULL limit: the remote project already exists and credits were
    //    already reserved by the original operation). Ownership is anchored
    //    to the operation found above, never to the request body.
    const operation = owningOp as {
      id: string;
      user_id: string;
      project_id: string;
      totalum_project_id: string;
    };
    if (operation.user_id !== ownerId) {
      sendAdminError(
        res,
        403,
        'OWNERSHIP_MISMATCH',
        'The operation trail belongs to a different user.'
      );
      return;
    }
    const ownerAuth = await adminClient.auth.admin.getUserById(ownerId);
    const ownerEmail = ownerAuth.data?.user?.email ?? '';
    if (!ownerEmail) {
      sendAdminError(res, 400, 'OWNER_EMAIL_UNRESOLVED', 'Could not resolve the owner email for the row.');
      return;
    }
    const existing = await adminClient
      .from('totalum_projects')
      .select('project_id, owner_id')
      .eq('project_id', totalumProjectId)
      .limit(1)
      .maybeSingle();
    if (existing.data && existing.data.owner_id === ownerId) {
      res.json({ errors: null, data: { recovered: false, alreadyRegistered: true, ownerId, operationId: owningOp.id } });
      return;
    }
    if (existing.data && existing.data.owner_id !== ownerId) {
      sendAdminError(res, 409, 'PROJECT_ID_CONFLICT', 'This project id belongs to another owner.');
      return;
    }

    const record = {
      project_id: totalumProjectId,
      requested_project_id:
        typeof operation.project_id === 'string' &&
        operation.project_id !== totalumProjectId
          ? operation.project_id
          : null,
      owner_email: ownerEmail,
      ownership_hmac: computeOwnershipHmac(totalumProjectId, ownerId, config.hmacSecret),
      label:
        (typeof body.label === 'string' && body.label.trim()) ||
        (typeof remoteRes.data.label === 'string' && remoteRes.data.label.trim()) ||
        totalumProjectId,
      description: null,
      default_tier: 'auto',
      credit_limits: null,
      agent_status:
        (typeof remoteRes.data.agentProcessStatus === 'string' && remoteRes.data.agentProcessStatus) ||
        (typeof remoteRes.data.status === 'string' && remoteRes.data.status) ||
        'queued',
      preview_url: normalizeRecoveryPreviewUrl(remoteRes.data),
      production_url: null,
      deployment_status: 'not_deployed',
      last_build_error: null,
    };
    const enforced = await adminClient.rpc('enforce_project_limit', {
      p_user_id: ownerId,
      p_limit: null,
      p_record: record,
    });
    if (enforced.error) {
      sendAdminError(res, 500, 'RECOVERY_REGISTRATION_FAILED', enforced.error.message ?? 'RPC failed.');
      return;
    }
    const outcome = enforced.data as { ok?: boolean; already_stored?: boolean } | null;
    if (outcome?.ok !== true) {
      sendAdminError(res, 500, 'RECOVERY_REGISTRATION_FAILED', 'enforce_project_limit did not accept the recovery record.');
      return;
    }
    const verified = await adminClient
      .from('totalum_projects')
      .select('project_id, owner_id')
      .eq('project_id', totalumProjectId)
      .eq('owner_id', ownerId)
      .limit(1)
      .maybeSingle();
    res.json({
      errors: null,
      data: {
        recovered: !outcome.already_stored,
        alreadyRegistered: Boolean(outcome.already_stored),
        verified: Boolean(verified.data),
        ownerId,
        operationId: owningOp.id,
      },
    });
  });

  /** Clears the operational block on a reviewed unbilled overrun. */
  router.post(
    '/generation/:operationId/resolve-overrun',
    async (req: AdminRequest, res) => {
      const adminClient = req.mavlyAdminSupabase;
      if (!adminClient) {
        sendAdminError(
          res,
          503,
          'CREDIT_ADMIN_UNAVAILABLE',
          'Credit data is not configured.'
        );
        return;
      }
      const operationId =
        typeof req.params.operationId === 'string'
          ? req.params.operationId.trim()
          : '';
      if (!operationId) {
        sendAdminError(
          res,
          400,
          'OPERATION_ID_REQUIRED',
          'operationId is required.'
        );
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const note = typeof body.note === 'string' ? body.note : null;

      const { data, error } = await adminClient.rpc(
        'admin_resolve_generation_overrun',
        { p_operation_id: operationId, p_note: note }
      );
      if (error) {
        sendAdminError(
          res,
          500,
          'OVERRUN_RESOLUTION_FAILED',
          'The overrun could not be resolved.'
        );
        return;
      }
      const result = data as { ok?: boolean; error?: string } | null;
      if (!result || result.ok !== true) {
        sendAdminError(
          res,
          404,
          result?.error ?? 'OVERRUN_NOT_FOUND',
          'No unresolved overrun was found for that operation.'
        );
        return;
      }
      res.json({ errors: null, data: result });
    }
  );

  return router;
}
