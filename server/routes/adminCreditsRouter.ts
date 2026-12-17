import { Router } from 'express';
import type { ServerConfig } from '../config.ts';
import { requireMavlyAdmin, sendAdminError, type AdminRequest } from '../adminAuth.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';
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
