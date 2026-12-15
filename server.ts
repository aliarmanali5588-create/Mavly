import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { assertServerConfig } from './server/config.ts';
import { createApiApp } from './server/app.ts';
import { getCreditEngine } from './server/credits/creditEngine.ts';
import { startGenerationReconciler } from './server/credits/generationReconciler.ts';
import { BillingService } from './server/payments/billingService.ts';
import { runSubscriptionLifecycleSweep } from './server/notifications/subscriptionLifecycle.ts';
import { getSupabaseAdminClient } from './server/supabaseAdmin.ts';

/**
 * Recovers provider events that were acknowledged but never applied, and
 * re-checks charged purchases the provider reports as paid.
 *
 * A webhook is applied before it is acknowledged now, so a crash or a failed
 * apply returns 5xx and the provider redelivers. This sweep is the safety net:
 * it re-applies any event whose row is still open through the same idempotent
 * path a webhook uses, and periodically reconciles open checkouts against the
 * provider so a purchase stranded by an earlier outage is credited.
 */
function startSubscriptionLifecycle(config: ReturnType<typeof assertServerConfig>) {
  const { client: adminClient } = getSupabaseAdminClient(config);
  if (!adminClient) {
    console.warn(
      '[mavly-server] NOTICE: subscription lifecycle sweep is disabled; the service-role client is unavailable.'
    );
    return;
  }

  const sweep = async () => {
    try {
      const result = await runSubscriptionLifecycleSweep(adminClient, { limit: 100 });
      if (result.remindersCreated > 0 || result.allocatedCycles > 0 || result.expiredEntitlements > 0) {
        console.log('[mavly-server] subscription lifecycle sweep', result);
      }
    } catch (err) {
      console.error('[mavly-server] subscription lifecycle sweep failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  setTimeout(() => void sweep(), 15_000).unref?.();
  const timer = setInterval(() => void sweep(), 15 * 60_000);
  timer.unref?.();
}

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

  // Recovery of charged-but-unfulfilled purchases. The webhook now applies
  // before it acknowledges, but this closes any gap left by an earlier outage
  // or a lost delivery. It is idempotent, so a repeated run grants nothing
  // twice. It talks to the provider, so it is slower and much less frequent
  // than the event sweep.
  const recover = async () => {
    try {
      await billing.recoverUnfulfilledPurchases(adminClient, 25);
    } catch (err) {
      console.error('[mavly-server] billing recovery sweep failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };
  setTimeout(() => void recover(), 30_000).unref?.();
  const recoveryTimer = setInterval(() => void recover(), 300_000);
  recoveryTimer.unref?.();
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
  startSubscriptionLifecycle(config);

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
