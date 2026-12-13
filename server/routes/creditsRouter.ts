import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.ts';
import {
  verifySupabaseRequestUser,
  type VerifiedSupabaseUser,
} from '../supabaseAdmin.ts';
import { getCreditEngine } from '../credits/creditEngine.ts';
import { toCreditEngineStatus } from '../credits/config.ts';

interface CreditRequest extends Request {
  verifiedUser?: VerifiedSupabaseUser;
  supabaseClient?: SupabaseClient;
}

function sendError(
  res: Response,
  status: number,
  errorCode: string,
  errorMessage: string
): void {
  res.status(status).json({
    errors: { errorCode, errorMessage },
    data: null,
  });
}

/**
 * User-facing credit balance and history.
 *
 * Reads run with the verified user's own id against the service-role client
 * with an explicit user_id filter. RLS also restricts the user-scoped client.
 */
export function createCreditsRouter(config: ServerConfig): Router {
  const router = Router();
  const engine = getCreditEngine(config);

  const requireUser = async (
    req: CreditRequest,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const auth = await verifySupabaseRequestUser(req, config);
      if (!auth.ok) {
        sendError(res, auth.status, auth.code, auth.message);
        return;
      }
      req.verifiedUser = auth.user;
      req.supabaseClient = auth.client;
      next();
    } catch (err) {
      console.error('[credits] authentication check failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        500,
        'AUTH_CHECK_FAILED',
        'Authentication could not be verified.'
      );
    }
  };

  router.get('/status', (_req, res) => {
    res.json({
      errors: null,
      data: {
        engine: toCreditEngineStatus(config.credits),
      },
    });
  });

  router.get('/summary', requireUser, async (req: CreditRequest, res) => {
    const user = req.verifiedUser!;
    // Prefer the caller's own RLS-scoped client so a deployment without a
    // service-role key can still read balances. Writes are unaffected: the
    // scoped engine reports active=false and holds no admin client.
    const scoped = engine.forClient(req.supabaseClient ?? null);
    const result = await scoped.readSummary(user.id);
    if (!result.ok) {
      console.error('[credits] summary read failed:', {
        userId: user.id,
        code: result.code,
        message: result.message,
      });
      sendError(
        res,
        result.code === 'CREDIT_ENGINE_UNAVAILABLE' ? 503 : 500,
        result.code,
        result.message
      );
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ errors: null, data: result.summary });
  });

  router.get('/transactions', requireUser, async (req: CreditRequest, res) => {
    const user = req.verifiedUser!;
    const limitRaw = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(limitRaw) ? limitRaw : 50;
    const scoped = engine.forClient(req.supabaseClient ?? null);
    const result = await scoped.listTransactions(user.id, limit);
    if (!result.ok) {
      console.error('[credits] transaction history read failed:', {
        userId: user.id,
        code: result.code,
        message: result.message,
      });
      sendError(
        res,
        result.code === 'CREDIT_ENGINE_UNAVAILABLE' ? 503 : 500,
        result.code,
        result.message
      );
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ errors: null, data: { transactions: result.transactions } });
  });

  return router;
}
