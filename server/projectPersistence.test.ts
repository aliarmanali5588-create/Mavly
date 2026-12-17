import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import type { AddressInfo } from 'node:net';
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
 * Project-persistence regression tests for the workspace "Project not found"
 * dead end.
 *
 * These run the real router against a real Postgres (PGlite) loaded with
 * supabase/migrations/001 and 002, so RLS, the owner policies and the
 * ownership HMAC all behave exactly as they do in production. No production
 * database, Totalum account or Supabase project is touched.
 */

const HMAC_SECRET = 'test-project-ownership-secret-with-more-than-32-characters';
const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_EMAIL = 'owner@mavly.test';
const PROJECT_ID = 'create-a-simple-landinyrbg52';

/** A verified session: the router trusts this only after getUser() succeeds. */
const OWNER_TOKEN = `owner-token-${OWNER_ID}`;
const OTHER_TOKEN = `other-token-${OTHER_ID}`;
const TOKENS: Record<string, { id: string; email: string }> = {
  [OWNER_TOKEN]: { id: OWNER_ID, email: OWNER_EMAIL },
  [OTHER_TOKEN]: { id: OTHER_ID, email: 'other@mavly.test' },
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
    await db.exec(
      fs.readFileSync(`supabase/migrations/${file}`, 'utf8')
    );
  }

  await db.exec(
    `insert into auth.users (id, email) values
       ('${OWNER_ID}', '${OWNER_EMAIL}'),
       ('${OTHER_ID}', 'other@mavly.test')`
  );

  return db;
}

/**
 * Minimal PostgREST/GoTrue stand-in backed by the PGlite database. It honours
 * the bearer token, sets the request GUCs PostgREST sets, and applies the same
 * RLS the real database would.
 */
function makeSupabaseStub(db: PGlite) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    const user = TOKENS[token];

    // GoTrue: GET /auth/v1/user
    if (url.pathname.endsWith('/auth/v1/user')) {
      if (!user) {
        return json(401, { message: 'Invalid token' });
      }
      return json(200, {
        id: user.id,
        email: user.email,
        aud: 'authenticated',
        role: 'authenticated',
      });
    }

    // PostgREST: /rest/v1/<table>
    const tableMatch = url.pathname.match(/\/rest\/v1\/([^/]+)/);
    if (!tableMatch) return json(404, { message: 'not found' });

    const table = tableMatch[1]!;
    if (table !== 'totalum_projects') {
      return json(200, []);
    }

    // PostgREST runs each request as the role in the JWT, with the verified
    // user id in the GUC that auth.uid() reads.
    const role = user ? 'authenticated' : 'anon';
    await db.exec(`
      set role ${role};
      set request.jwt.claim.sub = '${user?.id ?? '00000000-0000-4000-8000-000000000000'}';
    `);
    try {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}'));
        const columns = Object.keys(body);
        // jsonb columns must be quoted as JSON text, not as a bare object.
        const jsonbColumns = new Set(['credit_limits']);
        const values = columns.map((c) => {
          const raw = body[c];
          const text =
            raw !== null && typeof raw === 'object'
              ? JSON.stringify(raw)
              : String(raw);
          return `'${text.replace(/'/g, "''")}'${jsonbColumns.has(c) ? '::jsonb' : ''}`;
        });
        try {
          await db.query(
            `insert into public.totalum_projects (${columns.join(',')})
             values (${values.join(',')})`
          );
        } catch (insertError) {
          // PostgREST reports a unique violation as 409 with the SQLSTATE, which
          // is how the route detects an already-stored project id.
          const message = (insertError as { message?: string }).message ?? '';
          if (message.includes('duplicate key value')) {
            return json(409, {
              code: '23505',
              message,
              details: null,
              hint: null,
            });
          }
          throw insertError;
        }
        const rows = await db.query('select * from public.totalum_projects');
        return json(201, rows.rows[rows.rows.length - 1]);
      }

      const params = url.searchParams;
      const select = params.get('select') ?? '*';
      const clauses: string[] = [];
      for (const [key, value] of params.entries()) {
        if (key.startsWith('project_id=eq.')) {
          clauses.push(`project_id = '${value.replace(/'/g, "''")}'`);
        }
        if (key.startsWith('owner_id=eq.')) {
          clauses.push(`owner_id = '${value.replace(/'/g, "''")}'::uuid`);
        }
      }
      const where = clauses.length ? `where ${clauses.join(' and ')}` : '';
      const rows = await db.query(
        `select ${select} from public.totalum_projects ${where}`
      );
      const single = params.get('single');
      if (single !== null) {
        if (rows.rows.length > 1) {
          return json(406, { message: 'multiple rows' });
        }
        return new Response(rows.rows.length ? JSON.stringify(rows.rows[0]) : '', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return json(200, rows.rows);
    } finally {
      await db.query('reset role');
    }
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function withServer(
  db: PGlite,
  totalum: (path: string, init?: RequestInit) => Promise<Response>,
  run: (base: string) => Promise<void>
): Promise<void> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === 'db.test') return makeSupabaseStub(db)(input, init);
    if (url.hostname === 'totalum.test') return totalum(url.pathname, init);
    return realFetch(input as string, init);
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
        mini: '',
        basic: '',
        growth: '',
        pro: '',
        business: '',
        enterprise: '',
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

function remoteProject(overrides: Record<string, unknown> = {}) {
  return {
    projectId: PROJECT_ID,
    label: 'create a simple landing page',
    description: '',
    agentProcessStatus: 'done',
    deployment: { status: 'success' },
    temporalDevelopmentProjectUrl:
      'https://create-a-simple-landinyrbg52-dev-preview.totalum-project.com',
    productionProjectUrl: `${PROJECT_ID}.totalum-project.com`,
    engineVersion: 'v2',
    state: 'active',
    ...overrides,
  };
}

test('a launch that persisted no row still opens instead of dead-ending', async () => {
  const db = await makeDb();
  // No totalum_projects row: the launch insert never landed.
  const totalum = async () => json(200, { errors: null, data: remoteProject() });

  await withServer(db, totalum, async (base) => {
    const res = await fetch(`${base}/api/totalum/projects/${PROJECT_ID}`, {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.data.projectId, PROJECT_ID);
    assert.equal(body.data.agentProcessStatus, 'done');

    // The row now exists, owned by the caller, with a verifying HMAC.
    const rows = await db.query(
      `select project_id, owner_id, ownership_hmac from public.totalum_projects`
    );
    assert.equal(rows.rows.length, 1);
    const stored = rows.rows[0] as {
      project_id: string;
      owner_id: string;
      ownership_hmac: string;
    };
    assert.equal(stored.project_id, PROJECT_ID);
    assert.equal(stored.owner_id, OWNER_ID);
    assert.equal(
      stored.ownership_hmac,
      computeOwnershipHmac(PROJECT_ID, OWNER_ID, HMAC_SECRET)
    );

    // A second read is served from the mapping without another backfill.
    const again = await fetch(`${base}/api/totalum/projects/${PROJECT_ID}`, {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    assert.equal(again.status, 200);
  });
});

test('an existing project row is served without being rejected', async () => {
  const db = await makeDb();
  await db.query(
    `insert into public.totalum_projects
       (project_id, requested_project_id, owner_id, owner_email, ownership_hmac, label, agent_status)
     values ('${PROJECT_ID}', null, '${OWNER_ID}', '${OWNER_EMAIL}',
             '${computeOwnershipHmac(PROJECT_ID, OWNER_ID, HMAC_SECRET)}',
             'create a simple landing page', 'done')`
  );
  const totalum = async () => json(200, { errors: null, data: remoteProject() });

  await withServer(db, totalum, async (base) => {
    const res = await fetch(`${base}/api/totalum/projects/${PROJECT_ID}`, {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.projectId, PROJECT_ID);
    const rows = await db.query('select * from public.totalum_projects');
    assert.equal(rows.rows.length, 1, 'no duplicate row was created');
  });
});

test('a project belonging to another user is still refused', async () => {
  const db = await makeDb();
  await db.query(
    `insert into public.totalum_projects
       (project_id, requested_project_id, owner_id, owner_email, ownership_hmac, label, agent_status)
     values ('${PROJECT_ID}', null, '${OTHER_ID}', 'other@mavly.test',
             '${computeOwnershipHmac(PROJECT_ID, OTHER_ID, HMAC_SECRET)}',
             'someone else project', 'done')`
  );
  // Totalum would answer for the id, but the caller does not own the row.
  const totalum = async () => json(200, { errors: null, data: remoteProject() });

  await withServer(db, totalum, async (base) => {
    const res = await fetch(`${base}/api/totalum/projects/${PROJECT_ID}`, {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.errors.errorCode, 'PROJECT_NOT_FOUND');

    // The other user's row is untouched and no row was added for the caller.
    const rows = await db.query('select owner_id from public.totalum_projects');
    assert.equal(rows.rows.length, 1);
    assert.equal((rows.rows[0] as { owner_id: string }).owner_id, OTHER_ID);
  });
});

test('an id Totalum does not know stays a 404 and writes nothing', async () => {
  const db = await makeDb();
  const totalum = async () => json(404, { errors: { errorMessage: 'no such project' } });

  await withServer(db, totalum, async (base) => {
    const res = await fetch(`${base}/api/totalum/projects/${PROJECT_ID}`, {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    assert.equal(res.status, 404);
    const rows = await db.query('select * from public.totalum_projects');
    assert.equal(rows.rows.length, 0);
  });
});

test('reconciliation never overrides a stored row that fails HMAC verification', async () => {
  const db = await makeDb();
  await db.query(
    `insert into public.totalum_projects
       (project_id, requested_project_id, owner_id, owner_email, ownership_hmac, label, agent_status)
     values ('${PROJECT_ID}', null, '${OWNER_ID}', '${OWNER_EMAIL}',
             'not-a-valid-hmac', 'tampered', 'done')`
  );
  const totalum = async () => json(200, { errors: null, data: remoteProject() });

  await withServer(db, totalum, async (base) => {
    const res = await fetch(`${base}/api/totalum/projects/${PROJECT_ID}`, {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    // The stored row exists for this owner but its HMAC does not verify, so the
    // insert conflicts and the caller is refused rather than silently repaired.
    assert.equal(res.status, 404);
  });
});

test('an unauthenticated request never reaches a project', async () => {
  const db = await makeDb();
  const totalum = async () => json(200, { errors: null, data: remoteProject() });

  await withServer(db, totalum, async (base) => {
    const res = await fetch(`${base}/api/totalum/projects/${PROJECT_ID}`);
    assert.equal(res.status, 401);
    const rows = await db.query('select * from public.totalum_projects');
    assert.equal(rows.rows.length, 0);
  });
});