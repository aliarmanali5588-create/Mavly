import { Router, type Response } from 'express';
import type { ServerConfig } from '../config.ts';
import {
  requireMavlyAdmin,
  sendAdminError,
  type AdminRequest,
} from '../adminAuth.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';

/**
 * Admin-only referral read models.
 *
 * Nothing here can create, edit or delete a reward. The referral ledger is
 * append-only and every mutation happens inside verified webhook handling or
 * the signed-cookie claim path.
 */

import { ReferralService } from '../referrals/service.ts';

const VALID_STATUSES = new Set([
  'pending',
  'qualified',
  'reversed',
  'blocked',
  'ineligible',
]);

function readPositiveInteger(value: unknown, fallback: number, max: number): number {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : NaN;
  if (!Number.isFinite(numeric) || numeric < 0) return fallback;
  return Math.min(max, Math.floor(numeric));
}

export function createAdminReferralsRouter(config: ServerConfig): Router {
  const router = Router();
  router.use(requireMavlyAdmin(config));

  router.get('/', async (req: AdminRequest, res: Response) => {
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(
        res,
        503,
        'DATABASE_NOT_CONFIGURED',
        'Referral administration is unavailable.'
      );
      return;
    }

    const rawStatus =
      typeof req.query.status === 'string' ? req.query.status.trim() : '';
    if (rawStatus && !VALID_STATUSES.has(rawStatus)) {
      sendAdminError(
        res,
        400,
        'INVALID_STATUS',
        'Choose a valid referral status.'
      );
      return;
    }

    const limit = readPositiveInteger(req.query.limit, 50, 200);
    const offset = readPositiveInteger(req.query.offset, 0, 1_000_000);

    const { data, error } = await admin.rpc('referral_admin_activity', {
      p_limit: limit,
      p_offset: offset,
      p_status: rawStatus || null,
    });

    if (error) {
      console.error('[admin-referrals] activity read failed', {
        message: error.message,
        code: error.code,
      });
      sendAdminError(
        res,
        500,
        'REFERRAL_READ_FAILED',
        'Referral activity could not be loaded.'
      );
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({ errors: null, data: data ?? { rows: [], total: 0 } });
  });

  router.get('/events', async (req: AdminRequest, res: Response) => {
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(
        res,
        503,
        'DATABASE_NOT_CONFIGURED',
        'Referral administration is unavailable.'
      );
      return;
    }

    const limit = readPositiveInteger(req.query.limit, 50, 200);
    const { data, error } = await admin
      .from('referral_events')
      .select(
        'id, event_type, severity, referral_id, referrer_user_id, referred_user_id, details, created_at'
      )
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      console.error('[admin-referrals] event read failed', {
        message: error.message,
        code: error.code,
      });
      sendAdminError(
        res,
        500,
        'REFERRAL_READ_FAILED',
        'Referral events could not be loaded.'
      );
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({ errors: null, data: { events: data ?? [] } });
  });

  router.post('/reconcile', async (req: AdminRequest, res: Response) => {
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(
        res,
        503,
        'DATABASE_NOT_CONFIGURED',
        'Referral administration is unavailable.'
      );
      return;
    }

    const body =
      req.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>)
        : {};
    const limit = readPositiveInteger(
      body.limit ?? req.query.limit,
      100,
      500
    );
    const service = new ReferralService(config.referrals, config.hmacSecret);
    const result = await service.reconcilePending(admin, limit);

    res.setHeader('Cache-Control', 'no-store');
    res.json({ errors: null, data: result });
  });

  return router;
}
