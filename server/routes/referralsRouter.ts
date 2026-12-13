import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.ts';
import {
  getSupabaseAdminClient,
  getSupabasePublicClient,
  verifySupabaseRequestUser,
  type VerifiedSupabaseUser,
} from '../supabaseAdmin.ts';
import { ReferralService } from '../referrals/service.ts';

interface ReferralRequest extends Request {
  verifiedUser?: VerifiedSupabaseUser;
  supabaseClient?: SupabaseClient;
}

function sendError(
  res: Response,
  status: number,
  errorCode: string,
  errorMessage: string
): void {
  if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
  res.status(status).json({
    errors: { errorCode, errorMessage },
    data: null,
  });
}

/**
 * Referral API.
 *
 * Route map (mounted at /api/referrals):
 *   GET   /me        permanent id, current slug, aliases, stats, activity
 *   PATCH /link      save a new public slug
 *   GET   /activity  referral activity only
 *   POST  /click     public click tracking (sets the HttpOnly cookie)
 *   POST  /claim     claim the signed cookie for the signed-in user
 *
 * No route accepts a referrer user id from the browser. The click route maps a
 * public slug to a permanent referral id on the server, and the claim route
 * only trusts an HMAC-signed cookie.
 */
export function createReferralsRouter(config: ServerConfig): Router {
  const router = Router();
  const service = new ReferralService(config.referrals, config.hmacSecret);

  const requireUser = async (
    req: ReferralRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }
    req.verifiedUser = auth.user;
    req.supabaseClient = auth.client;
    next();
  };

  router.get('/me', requireUser, async (req: ReferralRequest, res) => {
    const user = req.verifiedUser!;
    const result = await service.getMe(req.supabaseClient!, user.id);
    if (!result.ok) {
      sendError(res, result.status, result.code, result.message);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ errors: null, data: result.data });
  });

  router.get('/activity', requireUser, async (req: ReferralRequest, res) => {
    const user = req.verifiedUser!;
    const result = await service.getActivity(req.supabaseClient!, user.id);
    if (!result.ok) {
      sendError(res, result.status, result.code, result.message);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ errors: null, data: { activity: result.data } });
  });

  router.patch('/link', requireUser, async (req: ReferralRequest, res) => {
    const user = req.verifiedUser!;
    const body =
      req.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>)
        : {};
    const result = await service.saveSlug(
      req.supabaseClient!,
      user.id,
      body.slug
    );
    if (!result.ok) {
      sendError(res, result.status, result.code, result.message);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ errors: null, data: result.data });
  });

  router.post('/click', async (req, res) => {
    // Public client only: the database function is explicitly granted to
    // `anon`, and no user identity is involved.
    const { client: adminClient } = getSupabaseAdminClient(config);
    const client = adminClient ?? getSupabasePublicClient(config);
    if (!client) {
      sendError(
        res,
        503,
        'REFERRAL_UNAVAILABLE',
        'Referral tracking is not available right now.'
      );
      return;
    }

    const body =
      req.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>)
        : {};
    const result = await service.trackClick(client, req, res, {
      slug: typeof body.slug === 'string' ? body.slug : '',
      utm:
        body.utm && typeof body.utm === 'object'
          ? (body.utm as Record<string, unknown>)
          : {},
      landingPath: typeof body.path === 'string' ? body.path : '/',
    });

    if (!result.ok) {
      sendError(res, result.status, result.code, result.message);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ errors: null, data: result.data });
  });

  router.post('/claim', requireUser, async (req: ReferralRequest, res) => {
    const user = req.verifiedUser!;
    const result = await service.claimAttribution(
      req.supabaseClient!,
      req,
      res,
      user.id
    );
    if (!result.ok) {
      sendError(res, result.status, result.code, result.message);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ errors: null, data: result.data });
  });

  return router;
}
