import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { assertServerConfig } from './server/config.ts';
import { createApiApp } from './server/app.ts';
import { getCreditEngine } from './server/credits/creditEngine.ts';
import { startGenerationReconciler } from './server/credits/generationReconciler.ts';
import { BillingService } from './server/payments/billingService.ts';
import { getSupabaseAdminClient } from './server/supabaseAdmin.ts';

/**
 * Recovers provider events that were acknowledged but never applied.
 *
 * The webhook returns 200 before the billing update runs, so a crash or a
 * failed apply must not strand a paid customer. This sweep re-applies any
 * event whose row is still open, through the same idempotent path a webhook
 * uses, on a bounded interval.
 */
function startBillingEventRetry(config: ReturnType<typeof assertServerConfig>) {
  const { client: adminClient } = getSupabaseAdminClient(config);
  if (!adminClient) {
    console.warn(
      '[mavly-server] NOTICE: billing event retry sweep is disabled; the service-role client is unavailable.'
    );
    return;
  }

  const billing = new BillingService(config);
  const sweep = async () => {
    try {
      await billing.retryPendingEvents(adminClient, 50);
    } catch (err) {
      console.error('[mavly-server] billing event retry sweep failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // Run once shortly after boot, then on a bounded interval.
  setTimeout(() => void sweep(), 5_000).unref?.();
  const timer = setInterval(() => void sweep(), 60_000);
  timer.unref?.();
}

async function startServer() {
  const config = assertServerConfig();
  const app = createApiApp(config);

  if (config.credits.enabled && config.credits.active) {
    startGenerationReconciler({
      config,
      engine: getCreditEngine(config),
      intervalMs: 60_000,
    });
  }

  startBillingEventRetry(config);

  if (!config.isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');

    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir, { index: false }));
    }

    app.get('*', (_req, res) => {
      if (fs.existsSync(indexHtmlPath)) {
        res.sendFile(indexHtmlPath);
      } else {
        res
          .status(500)
          .send('Production build missing. Run `npm run build` before starting.');
      }
    });
  }

  app.listen(config.port, '0.0.0.0', () => {
    console.log(
      `[mavly-server] Listening on http://0.0.0.0:${config.port} (${
        config.isProd ? 'production' : 'development'
      })`
    );
  });
}

startServer().catch((err) => {
  console.error('[mavly-server] Failed to start:', err);
  process.exit(1);
});
