import express, { type Express, type Request } from 'express';
import { createAccountRouter } from './routes/accountRouter.ts';
import { createBillingRouter } from './routes/billingRouter.ts';
import { createAdminActivityLogsRouter } from './routes/adminActivityLogsRouter.ts';
import { createAdminPaymentsRouter } from './routes/adminPaymentsRouter.ts';
import { createAdminRouter } from './routes/adminRouter.ts';
import {
  createAdminDeviceSecurityRouter,
  createDeviceSecurityRouter,
} from './routes/deviceSecurityRouter.ts';
import {
  createAdminPlatformAnnouncementsRouter,
  createPlatformAnnouncementsRouter,
} from './routes/platformAnnouncementsRouter.ts';
import { createTotalumRouter } from './routes/totalumRouter.ts';
import { createCreditsRouter } from './routes/creditsRouter.ts';
import { createAdminCreditsRouter } from './routes/adminCreditsRouter.ts';
import { createEntitlementsRouter } from './routes/entitlementsRouter.ts';
import { createAdminEntitlementsRouter } from './routes/adminEntitlementsRouter.ts';
import { createReferralsRouter } from './routes/referralsRouter.ts';
import { createAdminReferralsRouter } from './routes/adminReferralsRouter.ts';
import { createAdminVercelRouter } from './routes/adminVercelRouter.ts';
import { createGitHubRouter } from './routes/githubRouter.ts';
import { createGitHubWebhookRouter } from './routes/githubWebhookRouter.ts';
import { createNotificationsRouter } from './routes/notificationsRouter.ts';
import { createLifecycleCronRouter } from './routes/lifecycleCronRouter.ts';
import type { ServerConfig } from './config.ts';

/**
 * Builds the JSON API (no static assets).
 *
 * Used by `server.ts` for local development/production and by
 * `api/index.ts` when the app runs as a Vercel serverless function.
 */
export function createApiApp(config: ServerConfig): Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(
    '/api/account/avatar/upload',
    express.raw({
      type: ['image/jpeg', 'image/png', 'image/webp'],
      limit: '5mb',
    })
  );
  app.use(
    express.json({
      limit: '512kb',
      verify: (req, _res, body) => {
        const path = req.url?.split('?')[0] ?? '';
        // The Dodo webhook is signed over the exact bytes received, and the
        // Supabase auth hook is verified the same way, so both routes need the
        // unparsed body kept on the request.
        if (
          path === '/api/security/auth/before-user-created' ||
          path === '/api/billing/webhook' ||
          path === '/api/github/webhook'
        ) {
          (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(body);
        }
      },
    })
  );

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      mode: config.isProd ? 'production' : 'development',
    });
  });

  app.use('/api/github/webhook', createGitHubWebhookRouter(config));
  app.use('/api/github', createGitHubRouter(config));
  app.use('/api/totalum', createTotalumRouter(config));
  app.use('/api/credits', createCreditsRouter(config));
  app.use('/api/notifications', createNotificationsRouter(config));
  app.use('/api/internal/cron', createLifecycleCronRouter(config));
  app.use('/api/entitlements', createEntitlementsRouter(config));
  app.use('/api/referrals', createReferralsRouter(config));
  app.use('/api/account', createAccountRouter(config));
  app.use('/api/billing', createBillingRouter(config));
  app.use('/api/security', createDeviceSecurityRouter(config));
  app.use('/api/admin/security', createAdminDeviceSecurityRouter(config));
  app.use(
    '/api/platform-announcements',
    createPlatformAnnouncementsRouter(config)
  );
  // Mounted before the general admin router so /api/admin/payments/* resolves
  // to the read-only payment ledger instead of the analytics router.
  app.use('/api/admin/credits', createAdminCreditsRouter(config));
  app.use('/api/admin/entitlements', createAdminEntitlementsRouter(config));
  app.use('/api/admin/referrals', createAdminReferralsRouter(config));
  app.use('/api/admin/vercel', createAdminVercelRouter(config));
  app.use('/api/admin/payments', createAdminPaymentsRouter(config));
  app.use(
    '/api/admin/platform-announcements',
    createAdminPlatformAnnouncementsRouter(config)
  );
  app.use(
    '/api/admin/activity-logs',
    createAdminActivityLogsRouter(config)
  );
  app.use('/api/admin', createAdminRouter(config));

  app.use('/api', (_req, res) => {
    res.status(404).json({
      errors: {
        errorCode: 'NOT_FOUND',
        errorMessage: 'API endpoint not found.',
      },
      data: null,
    });
  });

  return app;
}
