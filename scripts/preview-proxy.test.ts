import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import type { AddressInfo } from 'node:net';
import { createHmac } from 'node:crypto';
import { createApiApp } from '../server/app.ts';
import {
  computeOwnershipHmac,
  type ServerConfig,
} from '../server/config.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';
import { resolveCreditEngineV2Settings } from '../server/credits/v2/config.ts';
import { resolveReferralConfig } from '../server/referrals/config.ts';
import { resolveVercelConfig } from '../server/vercel/config.ts';
import { resolveGitHubConfig } from '../server/github/config.ts';
import { resolveCloudflareConfig } from '../server/cloudflare/config.ts';

/**
 * Preview-proxy regression tests for the workspace "Invalid preview path."
 * blank-panel bug.
 *
 * The real Express app runs against a stubbed Supabase/Totalum (no production
 * network), so these exercise the actual route middleware chain, the actual
 * HMAC token signing, and the actual proxy validation code paths.
 */

const HMAC_SECRET = 'test-preview-proxy-secret-with-more-than-32-chars';
const OWNER_ID = '33333333-3333-4333-8333-333333333333';
const OWNER_EMAIL = 'preview@mavly.test';
const PROJECT_ID = 'create-a-simple-landing-preview';
const OWNER_TOKEN = `owner-token-${OWNER_ID}`;

/** The preview worker origin used across these tests. */
const PREVIEW_ORIGIN = 'https://landing-dev-preview.totalum-project.com';
const PREVIEW_URL = `${PREVIEW_ORIGIN}/`;

interface StubOptions {
  /** HTML the stubbed preview worker returns for the root path. */
  html: string;
  /** Response returned for non-root paths (default: 404 HTML page). */
  nonRootStatus?: number;
}

let stub: StubOptions = {
  html: '<!doctype html><html><head><title>Preview</title></head><body><main>Generated site root</main></body></html>',
};

async function makeDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create schema if not exists auth;
    create table if not exists auth.users (
      id uuid primary key default gen_random_uuid(),
      email text
    );

    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;

    create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
  `);

  for (const file of [
    '001_totalum_projects.sql',
    '002_totalum_projects_rls_repair.sql',
  ]) {
    await db.exec(fs.readFileSync(`supabase/migrations/${file}`, 'utf8'));
  }

  await db.exec(
    `insert into auth.users (id, email) values ('${OWNER_ID}', '${OWNER_EMAIL}')`
  );
  return db;
}

async function seedOwnedProject(db: PGlite): Promise<void> {
  const hmac = computeOwnershipHmac(PROJECT_ID, OWNER_ID, HMAC_SECRET);
  await db.exec(`
    insert into public.totalum_projects
      (project_id, owner_id, owner_email, ownership_hmac, label, description,
       default_tier, credit_limits, agent_status, preview_url, production_url,
       deployment_status, last_build_error)
    values (
      '${PROJECT_ID}', '${OWNER_ID}', '${OWNER_EMAIL}', '${hmac}',
      'Simple landing', '', 'auto',
      '{"maxActiveWebsites":1,"maxMonthlyCredits":0,"maxCreditsPerGeneration":0,"maxGenerationRetries":0,"maxMonthlyGenerationCredits":0,"maxInfrastructureCreditsPerMonth":0}'::jsonb,
      'done', '${PREVIEW_URL}', null, 'not_deployed', null
    )
  `);
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeSupabaseStub(db: PGlite) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    const user = token === OWNER_TOKEN ? { id: OWNER_ID, email: OWNER_EMAIL } : null;

    if (url.pathname.endsWith('/auth/v1/user')) {
      if (!user) return json(401, { message: 'Invalid token' });
      return json(200, {
        id: user.id,
        email: user.email,
        aud: 'authenticated',
        role: 'authenticated',
      });
    }

    const tableMatch = url.pathname.match(/\/rest\/v1\/([^/]+)/);
    if (!tableMatch) return json(404, { message: 'not found' });
    const table = tableMatch[1]!;

    await db.exec(`
      set role authenticated;
      set request.jwt.claim.sub = '${user?.id ?? '00000000-0000-4000-8000-000000000000'}';
    `);
    try {
      if (table === 'totalum_projects') {
        const rows = await db.query(
          `select * from public.totalum_projects where project_id = '${PROJECT_ID}'`
        );
        return json(200, rows.rows);
      }
      // Entitlements and any other table resolve to "free plan, no features"
      // or empty lists; the routes under test do not depend on them.
      return json(200, []);
    } finally {
      await db.query('reset role');
    }
  };
}

/** Mirrors the signed token the route itself creates (HMAC over base64url JSON). */
function signToken(payload: { pid: string; base: string; exp: number }): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = createHmac('sha256', HMAC_SECRET).update(body).digest('base64url');
  return `${body}.${signature}`;
}

async function withServer(
  db: PGlite,
  run: (base: string) => Promise<void>
): Promise<void> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    // Never let the proxy's 302 escape to the network; tests inspect the
    // redirect target instead.
    const effectiveInit: RequestInit = {
      ...(init as RequestInit | undefined),
      redirect: (init as RequestInit | undefined)?.redirect ?? 'manual',
    };
    const url = new URL(String(input));
    if (url.hostname === 'db.test') {
      const res = await makeSupabaseStub(db)(input, init);
      console.log('[stub rest]', url.pathname.slice(0, 60), '->', res.status);
      return res;
    }
    if (url.origin === PREVIEW_ORIGIN) {
      if (url.pathname === '/') {
        return new Response(stub.html, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      const status = stub.nonRootStatus ?? 404;
      return new Response('<!doctype html><html><body>Not found</body></html>', {
        status,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (url.hostname === 'totalum.test') {
      console.log('[stub totalum hit]', url.pathname);
      return json(200, { errors: null, data: {} });
    }
    console.log('[stub fetch passthrough]', String(url).slice(0, 120));
    return realFetch(input as string, effectiveInit);
  }) as typeof fetch;

  const config: ServerConfig = {
    port: 0,
    isProd: false,
    hmacSecret: HMAC_SECRET,
    totalumApiKey: 'test-totalum-key',
    totalumBaseUrl: 'https://totalum.test/api/v1/vcaas',
    supabaseUrl: 'https://db.test',
    supabaseAnonKey: 'test-anon-key',
    supabaseServiceRoleKey: '',
    supabaseAuthHookSecret: '',
    vercel: resolveVercelConfig({}),
    github: resolveGitHubConfig({}),
    cloudflare: resolveCloudflareConfig({}),
    dodo: {
      apiKey: '',
      webhookKey: '',
      environment: 'test_mode',
      baseUrl: 'https://test.dodopayments.com',
      productIds: { starter: '', pro: '', agency: '' },
      yearlyProductIds: { starter: '', pro: '', agency: '' },
      creditPackProductIds: {
        mini: '', basic: '', growth: '', pro: '', business: '', enterprise: '',
      },
      successUrl: 'http://localhost:3000/dashboard/settings/billing?payment=success',
      cancelUrl: 'http://localhost:3000/dashboard/pricing?payment=cancelled',
    },
    credits: resolveCreditEngineSettings({} as NodeJS.ProcessEnv),
    creditsV2: resolveCreditEngineV2Settings({} as NodeJS.ProcessEnv),
    referrals: resolveReferralConfig(false),
  };

  const server = createApiApp(config).listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    globalThis.fetch = realFetch;
  }
}

test('preview proxy serves the generated site at the root path "/"', async () => {
  const db = await makeDb();
  await seedOwnedProject(db);
  await withServer(db, async (base) => {
    const token = signToken({
      pid: PROJECT_ID,
      base: PREVIEW_ORIGIN,
      exp: Date.now() + 30 * 60 * 1000,
    });
    // The exact URL buildPreviewPageUrl produces for the workspace iframe.
    const params = new URLSearchParams();
    params.set('token', token);
    params.set('path', '/');
    const res = await fetch(
      `${base}/api/totalum/design-preview/${encodeURIComponent(PROJECT_ID)}?${params}`
    );
    const body = await res.text();
    assert.ok(
      res.status === 200 || res.status === 302,
      `root must proxy or redirect to the worker, got ${res.status}: ${body.slice(0, 120)}`
    );
    if (res.status === 200) {
      assert.match(body, /Generated site root/);
    }
  });
});

test('preview proxy rejects path traversal, protocol-relative and NUL paths without crashing', async () => {
  const db = await makeDb();
  await seedOwnedProject(db);
  await withServer(db, async (base) => {
    const token = signToken({
      pid: PROJECT_ID,
      base: PREVIEW_ORIGIN,
      exp: Date.now() + 30 * 60 * 1000,
    });
    for (const bad of ['/../etc/passwd', '//evil.example.com/x', '/ok\0bad', 'https://evil.example.com/']) {
      const params = new URLSearchParams();
      params.set('token', token);
      params.set('path', bad);
      const res = await fetch(
        `${base}/api/totalum/design-preview/${encodeURIComponent(PROJECT_ID)}?${params}`
      );
      // 400: rejected locally. 302: rejected by URL resolution and redirected
      // away from the preview origin. Both keep the traversal contained.
      assert.ok(
        res.status === 400 || res.status === 302,
        `path ${JSON.stringify(bad)} must be rejected, got ${res.status}`
      );
      if (res.status === 400) {
        assert.equal(await res.text(), 'Invalid preview path.');
      }
    }
  });
});

test('preview proxy accepts legitimate nested and encoded paths', async () => {
  const db = await makeDb();
  await seedOwnedProject(db);
  await withServer(db, async (base) => {
    const token = signToken({
      pid: PROJECT_ID,
      base: PREVIEW_ORIGIN,
      exp: Date.now() + 30 * 60 * 1000,
    });
    for (const good of ['/about', '/blog/post-1', '/assets/site.css']) {
      const params = new URLSearchParams();
      params.set('token', token);
      params.set('path', good);
      const res = await fetch(
        `${base}/api/totalum/design-preview/${encodeURIComponent(PROJECT_ID)}?${params}`
      );
      // The stub worker only serves "/", so a nested path is either proxied
      // (200) or redirected to the real worker URL (302). It must never be a
      // locally-rejected "Invalid preview path." 400.
      assert.notEqual(
        res.status,
        400,
        `legitimate path ${good} was rejected as invalid`
      );
      assert.ok(res.status === 200 || res.status === 302 || res.status === 404);
    }
  });
});

test('preview proxy still enforces token, project and https-origin checks', async () => {
  const db = await makeDb();
  await seedOwnedProject(db);
  await withServer(db, async (base) => {
    const good = signToken({ pid: PROJECT_ID, base: PREVIEW_ORIGIN, exp: Date.now() + 60_000 });
    const expired = signToken({ pid: PROJECT_ID, base: PREVIEW_ORIGIN, exp: Date.now() - 1 });
    const wrongProject = signToken({ pid: 'some-other-project-id', base: PREVIEW_ORIGIN, exp: Date.now() + 60_000 });
    const insecure = signToken({ pid: PROJECT_ID, base: 'http://insecure.example.com', exp: Date.now() + 60_000 });

    const cases: Array<[string, string, string]> = [
      ['garbage signature', good.replace(/\w$/, '0'), 'Invalid preview token.'],
      ['missing token', '', 'Invalid preview token.'],
      ['expired token', expired, 'Invalid preview token.'],
      ['wrong project', wrongProject, 'Invalid preview token.'],
      ['non-https origin', insecure, 'Invalid preview origin.'],
    ];
    for (const [label, token, message] of cases) {
      const params = new URLSearchParams();
      if (token) params.set('token', token);
      params.set('path', '/');
      const res = await fetch(
        `${base}/api/totalum/design-preview/${encodeURIComponent(PROJECT_ID)}?${params}`
      );
      assert.equal(res.status, 403, `${label} must be forbidden, got ${res.status}`);
      assert.equal(await res.text(), message);
    }
  });
});

test('preview-session URL built for the iframe uses path "/" and is accepted by the proxy', async () => {
  // Contract check on the builder itself: the workspace iframe URL must carry
  // path=/ (URLSearchParams encoding is safe for qs parsing), so a freshly
  // created session can never trip the proxy's path validation.
  const { buildPreviewPageUrl } = await import('../server/designSystem/previewHtml.ts');
  const url = buildPreviewPageUrl({
    projectId: PROJECT_ID,
    token: 'tok.en',
    proxyPath: '/api/totalum/design-preview',
    path: '/',
    snapshotId: 'snap-1',
  });
  assert.ok(url.startsWith(`/api/totalum/design-preview/${PROJECT_ID}?`));
  // Parse the way Express/qs would:
  const parsed = new URLSearchParams(url.split('?')[1]!);
  assert.equal(parsed.get('path'), '/');
  assert.equal(parsed.get('previewPath'), '/');
  assert.ok(parsed.get('path')!.startsWith('/'));
  assert.ok(!parsed.get('path')!.startsWith('//'));
});

test('vercel.json API rewrite does not capture :path* so ?path= query params reach Express intact', () => {
  const vercelConfig = JSON.parse(fs.readFileSync('vercel.json', 'utf8')) as {
    rewrites?: Array<{ source?: string; destination?: string }>;
  };
  const apiRewrite = vercelConfig.rewrites?.find((rule) => rule.destination === '/api');
  assert.ok(apiRewrite, 'vercel.json must define a rewrite to /api');
  assert.doesNotMatch(
    apiRewrite.source ?? '',
    /:path\*/,
    'vercel.json /api rewrite must not name its wildcard :path*, which overwrites req.query.path'
  );
});

test('preview proxy survives proxy-injected path slugs when previewPath or array path is present, while blocking traversal', async () => {
  const db = await makeDb();
  await seedOwnedProject(db);
  await withServer(db, async (base) => {
    const token = signToken({
      pid: PROJECT_ID,
      base: PREVIEW_ORIGIN,
      exp: Date.now() + 30 * 60 * 1000,
    });

    // 1. Simulated Vercel :path* overwrite where path=totalum/design-preview/<pid>
    //    alongside previewPath=/ emitted by buildPreviewPageUrl.
    const clobberedParams = new URLSearchParams();
    clobberedParams.set('token', token);
    clobberedParams.set('path', `totalum/design-preview/${PROJECT_ID}`);
    clobberedParams.set('previewPath', '/');
    const clobberedRes = await fetch(
      `${base}/api/totalum/design-preview/${encodeURIComponent(PROJECT_ID)}?${clobberedParams}`
    );
    assert.ok(
      clobberedRes.status === 200 || clobberedRes.status === 302,
      `previewPath=/ must recover from proxy path collision, got ${clobberedRes.status}`
    );

    // 2. Simulated rewrite appending path=totalum/design-preview/<pid> alongside path=/about.
    const arrayParams = new URLSearchParams();
    arrayParams.append('token', token);
    arrayParams.append('path', `totalum/design-preview/${PROJECT_ID}`);
    arrayParams.append('path', '/about');
    const arrayRes = await fetch(
      `${base}/api/totalum/design-preview/${encodeURIComponent(PROJECT_ID)}?${arrayParams}`
    );
    assert.notEqual(
      arrayRes.status,
      400,
      'array containing rewrite artifact and legitimate /about path must not return 400 Invalid preview path.'
    );

    // 3. Traversal via previewPath or duplicate conflicting path params must still return 400.
    const badPreviewPathParams = new URLSearchParams();
    badPreviewPathParams.set('token', token);
    badPreviewPathParams.set('path', '/');
    badPreviewPathParams.set('previewPath', '/../etc/passwd');
    const badPreviewPathRes = await fetch(
      `${base}/api/totalum/design-preview/${encodeURIComponent(PROJECT_ID)}?${badPreviewPathParams}`
    );
    assert.equal(badPreviewPathRes.status, 400);
    assert.equal(await badPreviewPathRes.text(), 'Invalid preview path.');

    const ambiguousParams = new URLSearchParams();
    ambiguousParams.append('token', token);
    ambiguousParams.append('path', '/');
    ambiguousParams.append('path', '/../etc/passwd');
    const ambiguousRes = await fetch(
      `${base}/api/totalum/design-preview/${encodeURIComponent(PROJECT_ID)}?${ambiguousParams}`
    );
    assert.equal(ambiguousRes.status, 400);
    assert.equal(await ambiguousRes.text(), 'Invalid preview path.');
  });
});