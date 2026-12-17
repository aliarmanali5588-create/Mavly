import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createApiApp } from '../server/app.ts';
import { resolveCloudflareConfig } from '../server/cloudflare/config.ts';
import {
  computeOwnershipHmac,
  resolveDodoConfig,
  type ServerConfig,
} from '../server/config.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';
import { resolveCreditEngineV2Settings } from '../server/credits/v2/config.ts';
import { resolveReferralConfig } from '../server/referrals/config.ts';
import { TotalumHostingRepository } from '../server/totalumHosting/totalumHostingRepository.ts';
import { TotalumHostingService } from '../server/totalumHosting/totalumHostingService.ts';

const HMAC_SECRET = 'test-totalum-hosting-hmac-secret-at-least-32-chars';
const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const PROJECT_ID = 'mavly-demo-site-01';
const SERVICE_ROLE_KEY = 'sb_secret_test_service_role_key_valid';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    port: 0,
    isProd: false,
    hmacSecret: HMAC_SECRET,
    totalumApiKey: 'tlm_sk_test_key',
    totalumBaseUrl: 'https://totalum.test/api/v1/vcaas',
    supabaseUrl: 'https://db.test',
    supabaseAnonKey: 'test-anon-key',
    supabaseServiceRoleKey: SERVICE_ROLE_KEY,
    supabaseAuthHookSecret: '',
    dodo: resolveDodoConfig(false),
    cloudflare: resolveCloudflareConfig({}),
    credits: resolveCreditEngineSettings({} as NodeJS.ProcessEnv),
    creditsV2: resolveCreditEngineV2Settings({} as NodeJS.ProcessEnv),
    referrals: resolveReferralConfig(false),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Migration 040 SQL, RLS, 1-domain-per-project & non-destructive guarantees
// ---------------------------------------------------------------------------

test('migration 040 creates Totalum hosting tables, enforces ownership & RLS, and preserves historical Vercel/GitHub tables', async () => {
  const db = new PGlite();
  await db.exec(`
    create schema if not exists auth;
    create table if not exists auth.users (
      id uuid primary key default gen_random_uuid(),
      email text,
      email_confirmed_at timestamptz default now(),
      raw_user_meta_data jsonb default '{}'::jsonb,
      raw_app_meta_data jsonb default '{}'::jsonb
    );
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create or replace function auth.jwt() returns jsonb
    language sql stable as $$
      select '{}'::jsonb
    $$;
  `);

  for (const file of [
    '001_totalum_projects.sql',
    '002_totalum_projects_rls_repair.sql',
    '003_admin_allowlist.sql',
    '019_vercel_customer_deployments.sql',
    '020_github_version_control.sql',
  ]) {
    await db.exec(fs.readFileSync(`supabase/migrations/${file}`, 'utf8'));
  }

  await db.exec(`
    insert into auth.users (id, email) values
      ('${OWNER_ID}', 'owner@mavly.test'),
      ('${OTHER_ID}', 'other@mavly.test');

    insert into public.totalum_projects (
      project_id, owner_id, owner_email, ownership_hmac, label
    ) values (
      '${PROJECT_ID}',
      '${OWNER_ID}'::uuid,
      'owner@mavly.test',
      '${computeOwnershipHmac(PROJECT_ID, OWNER_ID, HMAC_SECRET)}',
      'Demo Site'
    );

    insert into public.mavly_vercel_projects (
      mavly_project_id, mavly_owner_id, vercel_project_id, vercel_project_name
    ) values (
      '${PROJECT_ID}', '${OWNER_ID}'::uuid, 'prj_hist_1', 'hist-project'
    );

    insert into public.github_connections (
      user_id, installation_id, account_login
    ) values (
      '${OWNER_ID}'::uuid, 'inst_hist_1', 'hist-user'
    );
  `);

  const migration040 = fs.readFileSync(
    'supabase/migrations/040_totalum_hosting_migration.sql',
    'utf8'
  );
  // Apply twice to guarantee idempotency.
  await db.exec(migration040);
  await db.exec(migration040);

  // Historical Vercel & GitHub tables & rows are completely intact.
  const histVercel = await db.query('select vercel_project_id from public.mavly_vercel_projects');
  const histGithub = await db.query('select installation_id from public.github_connections');
  assert.equal(histVercel.rows.length, 1);
  assert.equal((histVercel.rows[0] as { vercel_project_id: string }).vercel_project_id, 'prj_hist_1');
  assert.equal(histGithub.rows.length, 1);
  assert.equal((histGithub.rows[0] as { installation_id: string }).installation_id, 'inst_hist_1');

  // Trigger rejects wrong owner (23514) and missing project (23503).
  await assert.rejects(
    () =>
      db.query(`
        insert into public.mavly_project_deployments (
          operation_id, mavly_project_id, mavly_owner_id, state
        ) values ('op_wrong_owner', '${PROJECT_ID}', '${OTHER_ID}'::uuid, 'queued')
      `),
    (err: unknown) => Boolean((err as { code?: string }).code === '23514')
  );

  await assert.rejects(
    () =>
      db.query(`
        insert into public.mavly_project_deployments (
          operation_id, mavly_project_id, mavly_owner_id, state
        ) values ('op_missing_proj', 'non-existent-project-01', '${OWNER_ID}'::uuid, 'queued')
      `),
    (err: unknown) => Boolean((err as { code?: string }).code === '23503')
  );

  // service_role writes deployment & domain rows.
  await db.exec('set role service_role');
  await db.query(`
    insert into public.mavly_project_deployments (
      operation_id, mavly_project_id, mavly_owner_id, state, production_url, is_current_production
    ) values (
      'op_1', '${PROJECT_ID}', '${OWNER_ID}'::uuid, 'published', 'https://demo.totalum-project.com', true
    )
  `);
  await db.query(`
    insert into public.mavly_project_domains (
      hostname, mavly_project_id, mavly_owner_id, domain_type, verification_state, is_primary
    ) values (
      'first.example.com', '${PROJECT_ID}', '${OWNER_ID}'::uuid, 'custom', 'pending_dns', true
    )
  `);

  // One active domain per project constraint rejects a second active domain.
  await assert.rejects(
    () =>
      db.query(`
        insert into public.mavly_project_domains (
          hostname, mavly_project_id, mavly_owner_id, domain_type, verification_state, is_primary
        ) values (
          'second.example.com', '${PROJECT_ID}', '${OWNER_ID}'::uuid, 'custom', 'pending_dns', false
        )
      `),
    (err: unknown) => Boolean((err as { code?: string }).code === '23505')
  );

  // Removing the first domain allows connecting a replacement domain.
  await db.query(`
    update public.mavly_project_domains
       set verification_state = 'removed', is_primary = false
     where hostname = 'first.example.com'
  `);
  await db.query(`
    insert into public.mavly_project_domains (
      hostname, mavly_project_id, mavly_owner_id, domain_type, verification_state, is_primary
    ) values (
      'second.example.com', '${PROJECT_ID}', '${OWNER_ID}'::uuid, 'custom', 'pending_dns', true
    )
  `);
  await db.exec('reset role');

  // authenticated role can SELECT own rows only and cannot INSERT directly.
  await db.exec(`
    set role authenticated;
    set request.jwt.claim.sub = '${OWNER_ID}';
  `);
  const ownRows = await db.query('select operation_id from public.mavly_project_deployments');
  assert.equal(ownRows.rows.length, 1);
  await assert.rejects(() =>
    db.query(`
      insert into public.mavly_project_deployments (
        operation_id, mavly_project_id, mavly_owner_id, state
      ) values ('op_client_hack', '${PROJECT_ID}', '${OWNER_ID}'::uuid, 'queued')
    `)
  );
  await db.exec(`
    set request.jwt.claim.sub = '${OTHER_ID}';
  `);
  const otherRows = await db.query('select operation_id from public.mavly_project_deployments');
  assert.equal(otherRows.rows.length, 0);
  await db.exec('reset role');
});

// ---------------------------------------------------------------------------
// 2. TotalumHostingService unit tests (SSL+status, 1-domain, non-fatal DB)
// ---------------------------------------------------------------------------

test('TotalumHostingService requires BOTH status === active and sslStatus === active before marking domain active', async () => {
  const cfg = makeConfig();
  const repo = new TotalumHostingRepository(null);
  let remoteDomainState = {
    hostname: 'app.customer.com',
    status: 'active',
    sslStatus: 'pending',
    dnsRecordsToAdd: [
      { type: 'CNAME', name: 'app.customer.com', value: 'edge.totalum-hosting.com' },
    ],
  };

  const service = new TotalumHostingService({
    config: cfg,
    repo,
    totalumCall: async (_cfg, endpointPath) => {
      if (endpointPath.endsWith('/domain')) {
        return {
          ok: true,
          status: 200,
          data: remoteDomainState as never,
          error: null,
          rawText: '{}',
          retryAfterSeconds: null,
        };
      }
      return {
        ok: false,
        status: 404,
        data: null,
        error: { errorCode: 'NOT_FOUND', errorMessage: 'not found' },
        rawText: '{}',
        retryAfterSeconds: null,
      };
    },
  });

  const attached = await service.attachCustomDomain({
    userId: OWNER_ID,
    mavlyProjectId: PROJECT_ID,
    hostname: 'app.customer.com',
  });
  assert.equal(attached.ok, true);
  if (attached.ok) {
    assert.equal(attached.domain.totalumStatus, 'active');
    assert.equal(attached.domain.totalumSslStatus, 'pending');
    assert.equal(attached.domain.active, false);
    assert.equal(attached.domain.verified, false);
    assert.equal(attached.domain.dnsInstructions.length, 1);
  }

  remoteDomainState = { ...remoteDomainState, sslStatus: 'active' };
  const verified = await service.refreshDomain({
    userId: OWNER_ID,
    mavlyProjectId: PROJECT_ID,
    hostname: 'app.customer.com',
  });
  assert.equal(verified.ok, true);
  if (verified.ok) {
    assert.equal(verified.domain.active, true);
    assert.equal(verified.domain.verified, true);
  }
});

test('TotalumHostingService enforces 1 domain per project with 409 ONE_DOMAIN_PER_PROJECT', async () => {
  const cfg = makeConfig();
  const repo = new TotalumHostingRepository(null);
  const service = new TotalumHostingService({
    config: cfg,
    repo,
    totalumCall: async (_cfg, endpointPath) => {
      if (endpointPath.endsWith('/domain')) {
        return {
          ok: true,
          status: 200,
          data: {
            hostname: 'existing.example.com',
            status: 'active',
            sslStatus: 'active',
          } as never,
          error: null,
          rawText: '{}',
          retryAfterSeconds: null,
        };
      }
      return {
        ok: false,
        status: 404,
        data: null,
        error: { errorCode: 'NOT_FOUND', errorMessage: 'not found' },
        rawText: '{}',
        retryAfterSeconds: null,
      };
    },
  });

  const second = await service.attachCustomDomain({
    userId: OWNER_ID,
    mavlyProjectId: PROJECT_ID,
    hostname: 'second.example.com',
  });
  assert.equal(second.ok, false);
  if (!second.ok) {
    assert.equal(second.status, 409);
    assert.equal(second.code, 'ONE_DOMAIN_PER_PROJECT');
  }
});

// ---------------------------------------------------------------------------
// 3. Full HTTP Router Tests (createApiApp)
// ---------------------------------------------------------------------------

interface HttpStubState {
  deployments: Array<Record<string, unknown>>;
  domains: Array<Record<string, unknown>>;
  totalumCalls: Array<{ path: string; method: string; body: unknown }>;
  requireDestructiveConfirm: boolean;
  simulateMissingDeploymentTable: boolean;
  remoteDomain: Record<string, unknown> | null;
  deploymentStatusPayload: Record<string, unknown>;
}

async function withHostingServer(
  cfgOverrides: Partial<ServerConfig>,
  run: (base: string, state: HttpStubState) => Promise<void>
) {
  const state: HttpStubState = {
    deployments: [],
    domains: [],
    totalumCalls: [],
    requireDestructiveConfirm: false,
    simulateMissingDeploymentTable: false,
    remoteDomain: null,
    deploymentStatusPayload: {
      status: 'success',
      deploymentId: 'dep_live_1',
      productionProjectUrl: 'https://demo-site.totalum-project.com',
      createdAt: '2026-12-17T00:00:00.000Z',
    },
  };

  let seq = 1;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    const parsedBody = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};

    if (url.hostname === 'db.test') {
      const headers = new Headers(init?.headers);
      const apiKey = headers.get('apikey') ?? '';
      const isServiceRole = apiKey === SERVICE_ROLE_KEY;

      if (url.pathname.endsWith('/auth/v1/user')) {
        return jsonResponse(200, {
          id: OWNER_ID,
          email: 'owner@mavly.test',
          aud: 'authenticated',
          role: 'authenticated',
        });
      }

      if (url.pathname.endsWith('/rest/v1/rpc/admin_plan_sync_monthly_allowance')) {
        return jsonResponse(200, { ok: true });
      }
      if (url.pathname.endsWith('/rest/v1/mavly_account_status')) {
        return jsonResponse(200, {
          account_status: 'active',
          suspension_reason: null,
          suspended_at: null,
        });
      }
      if (url.pathname.endsWith('/rest/v1/mavly_billing_entitlements')) {
        return jsonResponse(200, {
          plan: 'Pro',
          status: 'active',
          current_period_start: '2026-01-01T00:00:00.000Z',
          current_period_end: '2030-01-01T00:00:00.000Z',
          billing_cycle: 'monthly',
          cancel_at_next_billing_date: false,
          provider_subscription_id: 'sub_test',
        });
      }
      if (
        url.pathname.endsWith('/rest/v1/plan_entitlement_limits') ||
        url.pathname.endsWith('/rest/v1/admin_plan_assignments')
      ) {
        return jsonResponse(200, []);
      }
      if (
        url.pathname.endsWith('/rest/v1/custom_entitlement_grants') ||
        url.pathname.endsWith('/rest/v1/user_credit_accounts')
      ) {
        return jsonResponse(200, null);
      }

      if (url.pathname.endsWith('/rest/v1/totalum_projects')) {
        if (method === 'GET') {
          const row = {
            id: 'proj_row_1',
            project_id: PROJECT_ID,
            owner_id: OWNER_ID,
            owner_email: 'owner@mavly.test',
            ownership_hmac: computeOwnershipHmac(PROJECT_ID, OWNER_ID, HMAC_SECRET),
            label: 'Demo Site',
            description: null,
            preview_url: 'https://demo-site-dev.totalum-project.com',
            production_url: null,
            agent_status: 'done',
            deployment_status: 'not_deployed',
            last_build_error: null,
            credit_limits: null,
            created_at: '2026-12-01T00:00:00.000Z',
            updated_at: '2026-12-01T00:00:00.000Z',
          };
          const accept = headers.get('accept') ?? '';
          return jsonResponse(200, accept.includes('vnd.pgrst.object') ? row : [row]);
        }
        return jsonResponse(200, []);
      }

      if (url.pathname.endsWith('/rest/v1/mavly_project_deployments')) {
        if (state.simulateMissingDeploymentTable) {
          return jsonResponse(404, {
            code: 'PGRST205',
            message: 'Could not find the table public.mavly_project_deployments',
          });
        }
        if (!isServiceRole && method !== 'GET') {
          return jsonResponse(403, {
            code: '42501',
            message: 'permission denied for table mavly_project_deployments',
          });
        }
        if (method === 'POST') {
          const row = {
            id: `dep_db_${seq++}`,
            created_at: '2026-12-17T00:00:00.000Z',
            updated_at: '2026-12-17T00:00:00.000Z',
            ...parsedBody,
          };
          state.deployments.push(row);
          return jsonResponse(201, row);
        }
        if (method === 'GET') {
          const opEq = url.searchParams.get('operation_id');
          if (opEq?.startsWith('eq.')) {
            const targetOp = opEq.slice(3);
            const found =
              state.deployments.find((d) => d.operation_id === targetOp) ?? null;
            return jsonResponse(200, found);
          }
          return jsonResponse(200, state.deployments);
        }
        return jsonResponse(200, []);
      }

      if (url.pathname.endsWith('/rest/v1/mavly_project_domains')) {
        if (method === 'POST') {
          const row = {
            id: `dom_db_${seq++}`,
            created_at: '2026-12-17T00:00:00.000Z',
            updated_at: '2026-12-17T00:00:00.000Z',
            ...parsedBody,
          };
          state.domains.push(row);
          return jsonResponse(201, row);
        }
        if (method === 'PATCH') {
          const idEq = url.searchParams.get('id')?.slice(3);
          const found = state.domains.find((d) => d.id === idEq);
          if (found) Object.assign(found, parsedBody);
          return jsonResponse(200, found ?? null);
        }
        if (method === 'GET') {
          const hostEq = url.searchParams.get('hostname');
          if (hostEq?.startsWith('eq.')) {
            const found =
              state.domains.find(
                (d) => d.hostname === hostEq.slice(3) && d.verification_state !== 'removed'
              ) ?? null;
            return jsonResponse(200, found);
          }
          return jsonResponse(
            200,
            state.domains.filter((d) => d.verification_state !== 'removed')
          );
        }
        return jsonResponse(200, []);
      }

      return jsonResponse(200, []);
    }

    if (url.hostname === 'totalum.test') {
      state.totalumCalls.push({
        path: url.pathname,
        method,
        body: bodyText ? parsedBody : null,
      });

      if (url.pathname.endsWith('/deployments/deploy') && method === 'POST') {
        if (
          state.requireDestructiveConfirm &&
          parsedBody.confirmDestructiveMigrations !== true
        ) {
          return jsonResponse(409, {
            errors: {
              errorCode: 'DESTRUCTIVE_MIGRATION_NEEDS_CONFIRMATION',
              errorMessage: 'Confirm destructive database migration before publishing.',
              errorDetails: { tables: ['legacy_table'] },
            },
            data: null,
          });
        }
        return jsonResponse(200, {
          errors: null,
          data: {
            status: 'deploying',
            progress: { stage: 'build' },
            deploymentId: 'tlm_dep_1',
            productionProjectUrl: 'https://demo-site.totalum-project.com',
          },
        });
      }

      if (url.pathname.endsWith('/deployments/status') && method === 'GET') {
        return jsonResponse(200, {
          errors: null,
          data: state.deploymentStatusPayload,
        });
      }

      if (url.pathname.endsWith('/domain') && method === 'PUT') {
        const hostname = String(parsedBody.hostname ?? '');
        state.remoteDomain = {
          hostname,
          status: 'pending',
          sslStatus: 'pending',
          dnsRecordsToAdd: [
            { type: 'CNAME', name: hostname, value: 'cname.totalum-hosting.com' },
          ],
        };
        return jsonResponse(200, { errors: null, data: state.remoteDomain });
      }

      if (url.pathname.endsWith('/domain') && method === 'GET') {
        if (!state.remoteDomain) {
          return jsonResponse(404, {
            errors: { errorCode: 'NOT_FOUND', errorMessage: 'No domain attached' },
            data: null,
          });
        }
        return jsonResponse(200, { errors: null, data: state.remoteDomain });
      }

      if (url.pathname.endsWith('/domain') && method === 'DELETE') {
        state.remoteDomain = null;
        return jsonResponse(200, { errors: null, data: { deleted: true } });
      }

      if (url.pathname.endsWith(`/projects/${PROJECT_ID}`) && method === 'GET') {
        return jsonResponse(200, {
          errors: null,
          data: {
            projectId: PROJECT_ID,
            productionProjectUrl: 'https://demo-site.totalum-project.com',
            deployment: { status: 'success', versionId: 'v1' },
          },
        });
      }

      return jsonResponse(404, {
        errors: { errorCode: 'NOT_FOUND', errorMessage: 'Not found' },
        data: null,
      });
    }

    return realFetch(input, init);
  }) as typeof fetch;

  const server = createApiApp(makeConfig(cfgOverrides)).listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    await run(`http://127.0.0.1:${port}`, state);
  } finally {
    globalThis.fetch = realFetch;
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

test('HTTP deploy succeeds even when migration 040 tables or service_role key are absent (fixes Deployment insert failed)', async () => {
  await withHostingServer(
    { supabaseServiceRoleKey: '' },
    async (base, state) => {
      state.simulateMissingDeploymentTable = true;
      const res = await fetch(
        `${base}/api/totalum/projects/${PROJECT_ID}/deployments/deploy`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer test-token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ operationId: 'op_no_db_1' }),
        }
      );
      assert.equal(res.status, 202);
      const body = (await res.json()) as {
        errors: null;
        data: { productionProjectUrl?: string | null; warnings?: string[] };
      };
      assert.equal(body.errors, null);
      assert.equal(
        body.data.productionProjectUrl,
        'https://demo-site.totalum-project.com/'
      );
    }
  );
});

test('HTTP deploy enforces idempotency by operationId and handles confirmDestructiveMigrations', async () => {
  await withHostingServer({}, async (base, state) => {
    // 1. Destructive migration gate: 409 without confirmation -> 202 with confirmation
    state.requireDestructiveConfirm = true;
    const blocked = await fetch(
      `${base}/api/totalum/projects/${PROJECT_ID}/deployments/deploy`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ operationId: 'op_destructive_1' }),
      }
    );
    assert.equal(blocked.status, 409);
    const blockedJson = (await blocked.json()) as {
      errors: { errorCode: string };
    };
    assert.equal(
      blockedJson.errors.errorCode,
      'DESTRUCTIVE_MIGRATION_NEEDS_CONFIRMATION'
    );

    const confirmed = await fetch(
      `${base}/api/totalum/projects/${PROJECT_ID}/deployments/deploy`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          operationId: 'op_destructive_1',
          confirmDestructiveMigrations: true,
        }),
      }
    );
    assert.equal(confirmed.status, 202);
    const deployCalls = state.totalumCalls.filter((c) =>
      c.path.endsWith('/deployments/deploy')
    );
    assert.equal(deployCalls.length, 2);
    assert.deepEqual(deployCalls[1].body, { confirmDestructiveMigrations: true });

    // 2. Duplicate retry with same operationId returns 200 without calling Totalum again.
    const replay = await fetch(
      `${base}/api/totalum/projects/${PROJECT_ID}/deployments/deploy`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          operationId: 'op_destructive_1',
          confirmDestructiveMigrations: true,
        }),
      }
    );
    assert.equal(replay.status, 200);
    const replayJson = (await replay.json()) as {
      data: { duplicate: boolean };
    };
    assert.equal(replayJson.data.duplicate, true);
    assert.equal(
      state.totalumCalls.filter((c) => c.path.endsWith('/deployments/deploy')).length,
      2
    );

    // 3. Deployment status & domains preserve *.totalum-project.com URLs.
    const statusRes = await fetch(
      `${base}/api/totalum/projects/${PROJECT_ID}/deployments/status`,
      { headers: { Authorization: 'Bearer test-token' } }
    );
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as {
      data: { productionProjectUrl: string | null };
    };
    assert.equal(
      statusJson.data.productionProjectUrl,
      'https://demo-site.totalum-project.com/'
    );
  });
});

test('HTTP custom domain & Mavly subdomain lifecycle respects SSL readiness and 1-domain limit', async () => {
  await withHostingServer({}, async (base, state) => {
    // Attach custom domain
    const attach = await fetch(
      `${base}/api/totalum/projects/${PROJECT_ID}/domains/custom`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ hostname: 'shop.brand.com' }),
      }
    );
    assert.equal(attach.status, 200);
    const attachJson = (await attach.json()) as {
      data: {
        domain: {
          hostname: string;
          active: boolean;
          dnsInstructions: Array<{ type: string; value: string }>;
        };
      };
    };
    assert.equal(attachJson.data.domain.hostname, 'shop.brand.com');
    assert.equal(attachJson.data.domain.active, false);
    assert.equal(
      attachJson.data.domain.dnsInstructions[0]?.value,
      'cname.totalum-hosting.com'
    );

    // Cannot attach subdomain while custom domain is active (1 domain per project)
    const blockedSub = await fetch(
      `${base}/api/totalum/projects/${PROJECT_ID}/domains/subdomain`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer test-token' },
      }
    );
    assert.equal(blockedSub.status, 409);

    // Verify becomes active once Totalum sets status + sslStatus = active
    state.remoteDomain = {
      hostname: 'shop.brand.com',
      status: 'active',
      sslStatus: 'active',
      dnsRecordsToAdd: [],
    };
    const verified = await fetch(
      `${base}/api/totalum/projects/${PROJECT_ID}/domains/shop.brand.com/verify`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer test-token' },
      }
    );
    assert.equal(verified.status, 200);
    const verifiedJson = (await verified.json()) as {
      data: { domain: { active: boolean; verified: boolean } };
    };
    assert.equal(verifiedJson.data.domain.active, true);

    // Remove custom domain, then attach Mavly subdomain
    const removed = await fetch(
      `${base}/api/totalum/projects/${PROJECT_ID}/domains/shop.brand.com`,
      {
        method: 'DELETE',
        headers: { Authorization: 'Bearer test-token' },
      }
    );
    assert.equal(removed.status, 200);

    const sub = await fetch(
      `${base}/api/totalum/projects/${PROJECT_ID}/domains/subdomain`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer test-token' },
      }
    );
    assert.equal(sub.status, 200);
    const subJson = (await sub.json()) as {
      data: { domain: { hostname: string; domainType: string } };
    };
    assert.equal(subJson.data.domain.hostname, `${PROJECT_ID}.sites.mavly.xyz`);
    assert.equal(subJson.data.domain.domainType, 'mavly_subdomain');
  });
});

test('Decommissioned GitHub, Vercel admin, and Vercel rollback routes are removed', async () => {
  assert.equal(fs.existsSync('server/routes/adminVercelRouter.ts'), false);
  assert.equal(fs.existsSync('server/routes/githubRouter.ts'), false);
  assert.equal(fs.existsSync('server/routes/githubWebhookRouter.ts'), false);

  await withHostingServer({}, async (base) => {
    const retired = [
      { method: 'GET', path: '/api/github/status' },
      { method: 'POST', path: '/api/github/webhook' },
      {
        method: 'POST',
        path: `/api/totalum/projects/${PROJECT_ID}/deployments/dpl_1/rollback`,
      },
    ];

    for (const item of retired) {
      const res = await fetch(`${base}${item.path}`, {
        method: item.method,
        headers: {
          Authorization: 'Bearer test-token',
          'Content-Type': 'application/json',
        },
        body: item.method === 'POST' ? JSON.stringify({}) : undefined,
      });
      assert.equal(res.status, 404, `Expected 404 for ${item.method} ${item.path}`);
      const json = (await res.json()) as { errors: { errorCode: string } };
      assert.equal(json.errors.errorCode, 'NOT_FOUND');
    }

    // /api/admin/vercel/overview is refused by the admin allowlist gate and has no router mounted.
    const adminRes = await fetch(`${base}/api/admin/vercel/overview`, {
      method: 'GET',
      headers: { Authorization: 'Bearer test-token' },
    });
    assert.notEqual(adminRes.status, 200);
    assert.ok(adminRes.status === 403 || adminRes.status === 404);
  });
});
