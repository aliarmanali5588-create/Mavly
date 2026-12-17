/**
 * Mavly production deploy smoke test.
 *
 * Purpose: catch the class of failure that took production down on
 * 2026-12-17 — a Vercel API function that crashes at module load
 * (ERR_MODULE_NOT_FOUND from an extensionless ESM import) and answers
 * every request with 500 FUNCTION_INVOCATION_FAILED.
 *
 * Three layers, cheapest first:
 *
 *   1. LOCAL MODULE GRAPH  (no network, no secrets)
 *      Imports the real server entry graph (api/index.ts → server/app.ts →
 *      every router/service) with throwaway env, exactly the imports the
 *      Vercel function performs at invocation. Any extensionless or missing
 *      ESM specifier fails here, before any deploy is considered healthy.
 *
 *   2. LIVE ENDPOINT CONTRACT  (--base-url, default https://www.mavly.xyz)
 *      GET /api/health must be 200 with ok:true; protected endpoints
 *      (totalum projects, credits summary, entitlements/me, billing
 *      credits) must answer 401, never 500. A 500 from ANY /api route is
 *      the invocation-crash signature and always fails.
 *
 *   3. AUTHENTICATED HEALTH CHECK (only when secure credentials exist)
 *      When MAVLY_SMOKE_ACCESS_TOKEN (a short-lived Supabase access token
 *      for a dedicated smoke-test user) is present in the environment,
 *      layer 2 additionally calls the protected endpoints with it and
 *      requires 200 + well-formed JSON, and exercises the authenticated
 *      project list (Recent/All Websites data source). Credentials are
 *      read from the environment only — never stored in this repo.
 *
 * Exit code 0 = deploy considered healthy. Non-zero = fail the gate.
 */

const BASE_URL = (process.env.MAVLY_SMOKE_BASE_URL ?? 'https://www.mavly.xyz').replace(/\/+$/, '');
const TIMEOUT_MS = Number(process.env.MAVLY_SMOKE_TIMEOUT_MS ?? 20_000);

const PASS = 'PASS';
const FAIL = 'FAIL';
const SKIP = 'SKIP';

interface CheckResult {
  layer: string;
  name: string;
  status: typeof PASS | typeof FAIL | typeof SKIP;
  detail: string;
}

const results: CheckResult[] = [];

function record(
  layer: string,
  name: string,
  status: CheckResult['status'],
  detail: string
): void {
  results.push({ layer, name, status, detail });
  const tag = status === PASS ? '✓' : status === FAIL ? '✗' : '-';
  console.log(`${tag} [${layer}] ${name}: ${detail}`);
}

// ---------------------------------------------------------------------------
// Layer 1: local module-graph import (the exact production failure mode)
// ---------------------------------------------------------------------------

async function localModuleGraph(): Promise<void> {
  const layer = 'module-graph';
  // Throwaway env: this check never touches real credentials and must not
  // depend on them. NODE_ENV stays non-production so config falls back to
  // development defaults instead of demanding HMAC_SECRET.
  const saved = {
    NODE_ENV: process.env.NODE_ENV,
    PORT: process.env.PORT,
  };
  process.env.NODE_ENV = 'test';
  process.env.PORT = process.env.PORT ?? '3999';

  try {
    // These are the same imports the Vercel function performs when the
    // runtime loads api/index.ts. A broken specifier in ANY transitive
    // module throws ERR_MODULE_NOT_FOUND here.
    const { assertServerConfig } = await import('../server/config.ts');
    const { createApiApp } = await import('../server/app.ts');
    const config = assertServerConfig();
    const app = createApiApp(config);
    if (typeof app !== 'function') {
      record(layer, 'server graph import', FAIL, 'createApiApp did not return an app');
      return;
    }
    record(layer, 'server graph import', PASS, 'api graph loaded (config + app)');

    // The specific module that crashed production, imported directly.
    const ds = await import('../shared/designSystem.ts');
    if (typeof ds.DESIGN_SYSTEM_VERSION !== 'number') {
      record(layer, 'designSystem module', FAIL, 'unexpected export shape');
      return;
    }
    record(
      layer,
      'designSystem module',
      PASS,
      `loads, DESIGN_SYSTEM_VERSION=${ds.DESIGN_SYSTEM_VERSION}`
    );

    const de = await import('../shared/designEngine.ts');
    if (typeof de.contrastRatio !== 'function') {
      record(layer, 'designEngine module', FAIL, 'contrastRatio missing');
      return;
    }
    record(layer, 'designEngine module', PASS, 'loads, exports intact');

    // Static guard: no extensionless relative imports anywhere in the
    // server/shared graph (the exact regression that shipped the outage).
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const roots = ['server', 'shared'];
    const offenders: string[] = [];
    const extensionless =
      /from\s+['"](\.[^'"]*?)['"]/g;
    function walk(dir: string): void {
      for (const entry of readdirSync(dir)) {
        if (entry === 'node_modules' || entry.startsWith('.')) continue;
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          walk(full);
          continue;
        }
        if (!full.endsWith('.ts')) continue;
        const text = readFileSync(full, 'utf8');
        for (const m of text.matchAll(extensionless)) {
          const spec = m[1];
          if (/\.(ts|js|json|css)$/.test(spec)) continue;
          offenders.push(`${full}: '${spec}'`);
        }
      }
    }
    for (const root of roots) walk(root);
    if (offenders.length > 0) {
      record(
        layer,
        'extensionless-import scan',
        FAIL,
        `${offenders.length} extensionless relative import(s):\n    ` + offenders.join('\n    ')
      );
      return;
    }
    record(layer, 'extensionless-import scan', PASS, 'server/ and shared/ use explicit .ts specifiers');
  } catch (err) {
    const message = err instanceof Error ? `${err.message}` : String(err);
    record(layer, 'server graph import', FAIL, message);
  } finally {
    process.env.NODE_ENV = saved.NODE_ENV;
    process.env.PORT = saved.PORT;
  }
}

// ---------------------------------------------------------------------------
// Layer 2: live endpoint contract
// ---------------------------------------------------------------------------

interface HttpResult {
  status: number;
  body: string;
  contentType: string;
}

async function httpGet(path: string, bearer?: string): Promise<HttpResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      headers: {
        Accept: 'application/json',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      signal: controller.signal,
      redirect: 'manual',
    });
    const body = await res.text();
    return {
      status: res.status,
      body,
      contentType: res.headers.get('content-type') ?? '',
    };
  } finally {
    clearTimeout(timer);
  }
}

function isInvocationCrash(result: HttpResult): boolean {
  return (
    result.status === 500 &&
    (result.body.includes('FUNCTION_INVOCATION_FAILED') ||
      result.body.includes('A server error has occurred'))
  );
}

async function liveEndpoints(): Promise<void> {
  const layer = 'live-api';
  const authHeader = process.env.MAVLY_SMOKE_ACCESS_TOKEN?.trim();
  const authenticated = Boolean(authHeader);

  // 1. health: must be 200 with ok:true. This is the invocation-crash canary.
  try {
    const health = await httpGet('/api/health');
    if (health.status !== 200) {
      record(
        layer,
        'GET /api/health',
        FAIL,
        `status ${health.status}${isInvocationCrash(health) ? ' (FUNCTION_INVOCATION_FAILED signature)' : ''}: ${health.body.slice(0, 160)}`
      );
    } else {
      let ok = false;
      try {
        ok = (JSON.parse(health.body) as { ok?: boolean }).ok === true;
      } catch {
        ok = false;
      }
      record(
        layer,
        'GET /api/health',
        ok ? PASS : FAIL,
        ok ? '200 {"ok":true}' : `200 but body not ok:true: ${health.body.slice(0, 120)}`
      );
    }
  } catch (err) {
    record(layer, 'GET /api/health', FAIL, err instanceof Error ? err.message : String(err));
  }

  // 2. SPA root must serve HTML (200).
  try {
    const root = await fetch(`${BASE_URL}/`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    record(
      layer,
      'GET /',
      root.status === 200 ? PASS : FAIL,
      `status ${root.status}`
    );
  } catch (err) {
    record(layer, 'GET /', FAIL, err instanceof Error ? err.message : String(err));
  }

  // 3. protected endpoints: contract is "authenticated OR 401, never 500".
  const protectedPaths = [
    '/api/totalum/projects',
    '/api/credits/summary',
    '/api/entitlements/me',
    '/api/billing/credits',
  ];

  for (const path of protectedPaths) {
    try {
      const result = await httpGet(path, authenticated ? authHeader : undefined);
      if (isInvocationCrash(result)) {
        record(layer, `GET ${path}`, FAIL, `500 FUNCTION_INVOCATION_FAILED: ${result.body.slice(0, 120)}`);
        continue;
      }
      if (!authenticated) {
        record(
          layer,
          `GET ${path}`,
          result.status === 401 ? PASS : FAIL,
          `unauthenticated -> ${result.status} (expected 401)`
        );
        continue;
      }
      // Authenticated smoke: expect 200 + JSON with an errors/data envelope.
      let parsed: { errors?: unknown; data?: unknown } | null = null;
      try {
        parsed = JSON.parse(result.body) as { errors?: unknown; data?: unknown };
      } catch {
        parsed = null;
      }
      const shapeOk =
        parsed !== null && ('errors' in parsed || 'data' in parsed);
      record(
        layer,
        `GET ${path} (authenticated)`,
        result.status === 200 && shapeOk ? PASS : FAIL,
        `status ${result.status}, envelope ${shapeOk ? 'ok' : 'missing'}${result.status !== 200 ? `: ${result.body.slice(0, 120)}` : ''}`
      );
    } catch (err) {
      record(layer, `GET ${path}`, FAIL, err instanceof Error ? err.message : String(err));
    }
  }

  // 4. Unknown /api route must 404, not 500 (proves routing layer alive).
  try {
    const ghost = await httpGet('/api/smoke-nonexistent-' + Date.now());
    record(
      layer,
      'GET /api/<unknown>',
      ghost.status === 404 || ghost.status === 405 ? PASS : FAIL,
      `status ${ghost.status} (expected 404)`
    );
  } catch (err) {
    record(layer, 'GET /api/<unknown>', FAIL, err instanceof Error ? err.message : String(err));
  }

  if (!authenticated) {
    record(
      layer,
      'authenticated health check',
      SKIP,
      'MAVLY_SMOKE_ACCESS_TOKEN not set; protected endpoints verified at 401-contract level only'
    );
  }
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  console.log(`Mavly deploy smoke test — target ${BASE_URL}`);
  console.log(`node ${process.version}, ${new Date().toISOString()}\n`);

  await localModuleGraph();
  await liveEndpoints();

  const failed = results.filter((r) => r.status === FAIL);
  const passed = results.filter((r) => r.status === PASS);
  const skipped = results.filter((r) => r.status === SKIP);

  console.log(
    `\n${passed.length} pass, ${failed.length} fail, ${skipped.length} skip`
  );
  if (failed.length > 0) {
    console.log('\nFailed checks:');
    for (const f of failed) {
      console.log(`  ✗ [${f.layer}] ${f.name}: ${f.detail}`);
    }
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('smoke runner crashed:', err);
  process.exitCode = 1;
});