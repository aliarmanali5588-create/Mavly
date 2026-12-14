import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { assertServerConfig } from './server/config.ts';
import { createApiApp } from './server/app.ts';
import { getCreditEngine } from './server/credits/creditEngine.ts';
import { startGenerationReconciler } from './server/credits/generationReconciler.ts';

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
