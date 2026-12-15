import { Router, type Request, type Response } from 'express';
import type { ServerConfig } from '../config.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';
import { runSubscriptionLifecycleSweep } from '../notifications/subscriptionLifecycle.ts';

/**
 * Server-side lifecycle endpoint for a platform cron (for example Vercel Cron)
 * or an external scheduler. It is never browser-only and requires CRON_SECRET
 * when that environment value is configured.
 */
export function createLifecycleCronRouter(_config: ServerConfig): Router {
  const router = Router();

  router.all('/lifecycle', async (req: Request, res: Response) => {
    const secret = process.env.CRON_SECRET?.trim() ?? '';
    if (secret) {
      const header = req.headers.authorization ?? '';
      if (header !== `Bearer ${secret}`) {
        res.status(401).json({
          errors: { errorCode: 'CRON_UNAUTHORIZED', errorMessage: 'Unauthorized.' },
          data: null,
        });
        return;
      }
    }

    const { client: admin } = getSupabaseAdminClient(_config);
    if (!admin) {
      res.status(503).json({
        errors: {
          errorCode: 'LIFECYCLE_UNAVAILABLE',
          errorMessage: 'Service-role storage is not configured.',
        },
        data: null,
      });
      return;
    }

    try {
      const result = await runSubscriptionLifecycleSweep(admin, { limit: 100 });
      res.setHeader('Cache-Control', 'no-store');
      res.status(result.ok ? 200 : 207).json({ errors: null, data: result });
    } catch (err) {
      res.status(500).json({
        errors: {
          errorCode: 'LIFECYCLE_SWEEP_FAILED',
          errorMessage: err instanceof Error ? err.message : String(err),
        },
        data: null,
      });
    }
  });

  return router;
}
