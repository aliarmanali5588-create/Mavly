import { Router, type Request, type Response } from 'express';
import type { ServerConfig } from '../config.ts';
import {
  verifySupabaseRequestUser,
  type VerifiedSupabaseUser,
} from '../supabaseAdmin.ts';
import { loadUserEntitlements } from '../entitlements/entitlementsService.ts';
import { PLAN_FEATURES } from '../entitlements/catalog.ts';

interface EntitlementRequest extends Request {
  verifiedUser?: VerifiedSupabaseUser;
}

function sendError(
  res: Response,
  status: number,
  code: string,
  message: string
): void {
  res.status(status).json({
    errors: { errorCode: code, errorMessage: message },
    data: null,
  });
}

/** Small per-process rate limit for this authenticated read endpoint. */
const hits = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 60_000;
const MAX_HITS = 60;

function rateLimited(userId: string): boolean {
  const now = Date.now();
  const entry = hits.get(userId);
  if (!entry || entry.resetAt <= now) {
    hits.set(userId, { count: 1, resetAt: now + WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > MAX_HITS;
}

/**
 * GET /api/entitlements/me
 *
 * The effective, server-verified plan and feature access for the signed-in
 * user. The browser uses this only to show or disable controls; every
 * protected operation still checks the same records on the server.
 */
export function createEntitlementsRouter(config: ServerConfig): Router {
  const router = Router();

  router.get('/me', async (req: EntitlementRequest, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }
    if (rateLimited(auth.user.id)) {
      sendError(
        res,
        429,
        'RATE_LIMITED',
        'Too many entitlement checks. Please wait a minute.'
      );
      return;
    }

    const resolved = await loadUserEntitlements(auth.client, auth.user.id);
    if (!resolved.ok) {
      sendError(res, 503, resolved.code, resolved.message);
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        entitlements: resolved.entitlements,
        planCatalog: Object.fromEntries(
          Object.entries(PLAN_FEATURES).map(([planKey, features]) => [
            planKey,
            features,
          ])
        ),
      },
    });
  });

  return router;
}
