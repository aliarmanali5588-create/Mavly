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
        serviceClient
          .from('credit_transactions')
          .select(
            'id, user_id, project_id, totalum_run_id, idempotency_key, mavly_credits, description, created_at'
          )
          .eq('transaction_type', 'reservation')
          .eq('status', 'pending')
          .order('created_at', { ascending: false })
          .limit(50),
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

  return router;
}
