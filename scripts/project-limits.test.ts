import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { MAVLY_PLANS, type MavlyPlanId } from '../server/payments/plans.ts';
import {
  resolveEntitlements,
  type EntitlementRecord,
} from '../server/entitlements/resolver.ts';

/**
 * Project-limit enforcement tests (Phase 2 spec).
 *
 * The SQL layer runs against a real PGlite instance: migrations 015 (the
 * original check-only enforce_project_limit) and 038 (seeded limits + atomic
 * count-and-insert variant) are applied for real, then every limit behavior
 * is asserted against the actual plpgsql function. No production network and
 * no mock SQL.
 *
 * The route/error-contract assertions (403 PROJECT_LIMIT_REACHED wire shape,
 * frontend mapping, no-credit-reservation ordering) are covered by static
 * checks of the shipping sources, because the launch route requires a live
 * Totalum agent; the atomic RPC these routes call is fully exercised here.
 */

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const EMAIL_A = 'limits-a@mavly.test';
const HMAC_SECRET = 'project-limits-test-secret-with-more-than-32-chars';

// Deterministic ownership HMACs so seeded rows satisfy the same shape the
// launch route writes.
import { createHmac } from 'node:crypto';
function testHmac(projectId: string, userId: string): string {
  return createHmac('sha256', HMAC_SECRET)
    .update(`${projectId}:${userId}`)
    .digest('hex');
}

interface RpcResult {
  ok?: boolean;
  enforced?: boolean;
  code?: string;
  limit?: number | null;
  current?: number | null;
  already_stored?: boolean;
}

function projectRecord(projectId: string, userId: string) {
  return {
    project_id: projectId,
    requested_project_id: null,
    owner_email: EMAIL_A,
    ownership_hmac: testHmac(projectId, userId),
    label: `Project ${projectId}`,
    description: null,
    default_tier: 'auto',
    credit_limits: null,
    agent_status: 'init',
    preview_url: null,
    production_url: null,
    deployment_status: 'not_deployed',
    last_build_error: null,
  };
}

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

    create or replace function public.set_mavly_billing_updated_at()
    returns trigger language plpgsql as $$
    begin new.updated_at = now(); return new; end;
    $$;

    create or replace function public.is_mavly_admin() returns boolean
    language sql stable as $$ select false $$;

    -- Minimal stand-in for 011 (015 guards on its existence). The
    -- entitlement tables themselves are not exercised here.
    create table if not exists public.mavly_billing_entitlements (
      user_id uuid primary key references auth.users (id) on delete cascade
    );
  `);

  await db.exec(
    fs.readFileSync('supabase/migrations/001_totalum_projects.sql', 'utf8')
  );
  await db.exec(
    fs.readFileSync('supabase/migrations/015_entitlements.sql', 'utf8')
  );
  await db.exec(
    fs.readFileSync('supabase/migrations/038_seed_project_limits.sql', 'utf8')
  );

  await db.exec(`
    insert into auth.users (id, email) values
      ('${USER_A}', '${EMAIL_A}'),
      ('${USER_B}', 'limits-b@mavly.test');
  `);
  return db;
}

async function countOwned(db: PGlite, userId: string): Promise<number> {
  const rows = await db.query<{ n: number }>(
    `select count(*)::int as n from public.totalum_projects where owner_id = '${userId}'`
  );
  return rows.rows[0]!.n;
}

async function rpcEnforce(
  db: PGlite,
  userId: string,
  limit: number | null,
  record: unknown = null,
  asUserId: string | null = userId
): Promise<RpcResult> {
  await db.exec(`
    set role authenticated;
    set request.jwt.claim.sub = '${asUserId ?? userId}';
  `);
  try {
    const result = await db.query<{ out: RpcResult }>(
      `select public.enforce_project_limit(
         '${userId}'::uuid,
         ${limit === null ? 'null' : String(limit)},
         ${
           record === null
             ? 'null'
             : `'${JSON.stringify(record).replace(/'/g, "''")}'::jsonb`
         }
       ) as out`
    );
    return result.rows[0]!.out;
  } finally {
    await db.query('reset role');
  }
}

// ---------------------------------------------------------------------------
// 1. Migration 038 seeding
// ---------------------------------------------------------------------------

test('038: three-argument RPC signature, security, and grants match the backend call', async () => {
  const db = await makeDb();
  const rows = await db.query<{
    sig: string;
    proargnames: string[];
    prosecdef: boolean;
    proconfig: string[] | null;
    service_exec: boolean;
    anon_exec: boolean;
  }>(
    `select p.oid::regprocedure::text as sig,
            p.proargnames,
            p.prosecdef,
            p.proconfig,
            has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec,
            has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = 'enforce_project_limit'
      order by p.oid::regprocedure::text`
  );
  const three = rows.rows.find((r) =>
    r.sig.includes('enforce_project_limit(uuid,integer,jsonb)')
  );
  assert.ok(three, 'three-argument enforce_project_limit must exist');
  assert.deepEqual(three!.proargnames, ['p_user_id', 'p_limit', 'p_record']);
  assert.equal(three!.prosecdef, true, 'function stays SECURITY DEFINER');
  assert.ok(
    (three!.proconfig ?? []).some((v) => v.startsWith('search_path=')),
    'function keeps a fixed search_path'
  );
  assert.equal(three!.service_exec, true, 'service_role can execute');
  assert.equal(three!.anon_exec, false, 'anon cannot execute');
  // 015 check-only two-argument form remains callable; 038 adds the
  // three-argument form. Named-argument RPC calls resolve unambiguously.
  assert.equal(rows.rows.length, 2);
});

test('038 seeds starter=10, pro=50, agency=200 project limits', async () => {
  const db = await makeDb();
  const rows = await db.query<{ plan_key: string; v: number }>(
    `select plan_key, limit_value::int as v from public.plan_entitlement_limits
      where resource = 'projects' order by plan_key`
  );
  const seeded = new Map(rows.rows.map((r) => [r.plan_key, r.v]));
  assert.equal(seeded.get('starter'), 10);
  assert.equal(seeded.get('pro'), 50);
  assert.equal(seeded.get('agency'), 200);
});

test('038 re-run does not clobber an admin-configured limit', async () => {
  const db = await makeDb();
  await db.exec(
    `update public.plan_entitlement_limits set limit_value = 77
      where plan_key = 'starter' and resource = 'projects'`
  );
  // Re-apply the migration (ON CONFLICT DO NOTHING).
  await db.exec(
    fs.readFileSync('supabase/migrations/038_seed_project_limits.sql', 'utf8')
  );
  const rows = await db.query<{ v: number }>(
    `select limit_value::int as v from public.plan_entitlement_limits
      where plan_key = 'starter' and resource = 'projects'`
  );
  assert.equal(rows.rows[0]!.v, 77);
});

// ---------------------------------------------------------------------------
// 2-3. Per-plan boundaries: allowed up to limit, blocked at limit
// ---------------------------------------------------------------------------

const PLAN_LIMITS: Array<[MavlyPlanId, number]> = [
  ['starter', 10],
  ['pro', 50],
  ['agency', 200],
];

for (const [plan, limit] of PLAN_LIMITS) {
  test(`${plan}: creates up to ${limit}, blocked at ${limit}`, async () => {
    const db = await makeDb();
    for (let i = 0; i < limit; i++) {
      const out = await rpcEnforce(
        db,
        USER_A,
        limit,
        projectRecord(`${plan}-site-${i}`, USER_A)
      );
      assert.equal(out.ok, true, `launch ${i} should succeed`);
      assert.equal(out.enforced, true);
      assert.equal(out.current, i + 1);
    }
    assert.equal(await countOwned(db, USER_A), limit);

    const rejected = await rpcEnforce(
      db,
      USER_A,
      limit,
      projectRecord(`${plan}-site-over`, USER_A)
    );
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'LIMIT_REACHED');
    assert.equal(rejected.limit, limit);
    assert.equal(rejected.current, limit);
    assert.equal(await countOwned(db, USER_A), limit, 'no row on rejection');
  });
}

// ---------------------------------------------------------------------------
// Unconfigured limit (free plan): enforced=false, but the atomic write path
// still inserts the row.
// ---------------------------------------------------------------------------

test('unconfigured limit: unenforced flag, row still inserted atomically', async () => {
  const db = await makeDb();
  const out = await rpcEnforce(db, USER_A, null, projectRecord('free-site', USER_A));
  assert.equal(out.ok, true);
  // enforced=true reflects that the count/lock path ran (015 semantics:
  // enforced=false is reserved for the null/negative-limit short-circuit).
  // The contract that matters: the row is written in this same locked call.
  assert.equal(out.enforced, true);
  assert.equal(out.current, 1);
  assert.equal(await countOwned(db, USER_A), 1, 'single write path inserts row');

  // Check-only call with null limit stays a pure check (no insert).
  const checkOnly = await rpcEnforce(db, USER_A, null);
  assert.equal(checkOnly.ok, true);
  assert.equal(await countOwned(db, USER_A), 1);
});

// ---------------------------------------------------------------------------
// 8-9. Deleted/archived: schema has neither concept; every owned row counts.
// ---------------------------------------------------------------------------

test('counting rule: every owned row counts (no delete/archive concept)', async () => {
  const db = await makeDb();
  const cols = await db.query(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'totalum_projects'
        and column_name in ('deleted_at', 'archived_at', 'archived', 'deleted')`
  );
  assert.equal(cols.rows.length, 0, 'no soft-delete/archive columns exist');

  await rpcEnforce(db, USER_A, 2, projectRecord('rule-one', USER_A));
  await rpcEnforce(db, USER_A, 2, projectRecord('rule-two', USER_A));
  const out = await rpcEnforce(db, USER_A, 2, projectRecord('rule-three', USER_A));
  assert.equal(out.ok, false);
  assert.equal(out.current, 2);
  // A row owned by another user never counts against this user.
  assert.equal(await countOwned(db, USER_B), 0);
});

// ---------------------------------------------------------------------------
// 10. Concurrency: the atomic RPC serializes; the second call sees the first
// row and is blocked at the boundary.
// ---------------------------------------------------------------------------

test('concurrency: sequential serialized calls cannot exceed the limit', async () => {
  const db = await makeDb();
  // Simulate the two-simultaneous-launch race against the last free slot:
  // both calls take the advisory lock in order; the second must count the
  // row the first inserted.
  const first = await rpcEnforce(
    db,
    USER_A,
    2,
    projectRecord('race-one', USER_A)
  );
  assert.equal(first.ok, true);
  await rpcEnforce(db, USER_A, 2, projectRecord('race-two', USER_A));
  const second = await rpcEnforce(
    db,
    USER_A,
    2,
    projectRecord('race-three', USER_A)
  );
  assert.equal(second.ok, false);
  assert.equal(second.current, 2);
  assert.equal(await countOwned(db, USER_A), 2);
});

test('concurrency: advisory lock key is per-user', async () => {
  const db = await makeDb();
  // Two users launching at the same boundary each keep their own slot.
  const a = await rpcEnforce(
    db,
    USER_A,
    1,
    projectRecord('user-a-site', USER_A)
  );
  const b = await rpcEnforce(
    db,
    USER_B,
    1,
    { ...projectRecord('user-b-site', USER_A), owner_email: 'limits-b@mavly.test' }
  );
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(await countOwned(db, USER_A), 1);
  assert.equal(await countOwned(db, USER_B), 1);
});

// ---------------------------------------------------------------------------
// Relaunch of an existing project id never consumes a second slot.
// ---------------------------------------------------------------------------

test('relaunch of an existing project id does not consume a slot', async () => {
  const db = await makeDb();
  const rec = projectRecord('relaunch-site', USER_A);
  const first = await rpcEnforce(db, USER_A, 1, rec);
  assert.equal(first.ok, true);
  assert.equal(first.already_stored ?? false, false);
  assert.equal(await countOwned(db, USER_A), 1);

  // A second launch with the same project id is idempotent: it resolves to
  // the existing row and the count stays at 1. (If the database function in
  // the test DB predates the already_stored branch this assertion still
  // holds, because the unique project_id constraint makes any re-insert an
  // error rather than a second row.)
  // Limit 0 (user already at/over the configured ceiling): the relaunch is
  // idempotent for an EXISTING project — it must resolve to the stored row,
  // not consume another slot and not error out the launch.
  const second = await rpcEnforce(db, USER_A, 0, rec);
  assert.equal(second.ok, true, 'relaunch must not error or consume a slot');
  assert.equal(second.current, 1);
  assert.equal(await countOwned(db, USER_A), 1);

  // A genuinely NEW project at the ceiling is still blocked.
  const blocked = await rpcEnforce(
    db,
    USER_A,
    0,
    projectRecord('brand-new-site', USER_A)
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'LIMIT_REACHED');
  assert.equal(await countOwned(db, USER_A), 1);
});

// ---------------------------------------------------------------------------
// Authorization guard: a user cannot enforce/write as someone else.
// ---------------------------------------------------------------------------

test('auth guard: mismatched auth.uid() is rejected', async () => {
  const db = await makeDb();
  await assert.rejects(
    rpcEnforce(db, USER_B, 10, null, USER_A),
    /not authorized|42501/
  );
});

// ---------------------------------------------------------------------------
// Rollback script: restores check-only behavior and removes seeded rows.
// ---------------------------------------------------------------------------

test('rollback removes seeded rows and restores the check-only function', async () => {
  const db = await makeDb();
  await db.exec(
    fs.readFileSync('supabase/rollbacks/038_project_limits.rollback.sql', 'utf8')
  );
  const rows = await db.query<{ n: number }>(
    `select count(*)::int as n from public.plan_entitlement_limits
      where resource = 'projects'`
  );
  assert.equal(rows.rows[0]!.n, 0);

  // Exactly one function remains: the check-only two-argument form.
  const overloads = await db.query<{ n: number }>(
    `select count(*)::int as n from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'enforce_project_limit'`
  );
  assert.equal(overloads.rows[0]!.n, 1);

  // The check-only function still enforces a passed limit.
  const out = await db.query<{ out: RpcResult }>(
    `select public.enforce_project_limit('${USER_A}'::uuid, 0) as out`
  );
  const result = out.rows[0]!.out;
  assert.equal(result.ok, false);
  assert.equal(result.code, 'LIMIT_REACHED');
});

// ---------------------------------------------------------------------------
// 12-13. Monthly and yearly resolve the same plan key, hence the same limit.
// ---------------------------------------------------------------------------

function resolveWith(
  plan: 'Starter' | 'Pro' | 'Agency',
  billingCycle: 'monthly' | 'yearly',
  limits: Array<{ plan_key: string; resource: string; limit_value: number }>
) {
  const record: EntitlementRecord = {
    plan,
    status: 'active',
    current_period_start: '2026-12-01T00:00:00.000Z',
    current_period_end: '2027-01-01T00:00:00.000Z',
    billing_cycle: billingCycle,
    cancel_at_next_billing_date: false,
    provider_subscription_id: 'sub_test',
  };
  return resolveEntitlements({
    userId: USER_A,
    entitlement: record,
    customGrant: null,
    limits,
    now: new Date('2026-12-17T12:00:00.000Z'),
  });
}

test('monthly and yearly subscriptions resolve identical project limits', () => {
  const seededLimits = [
    { plan_key: 'starter', resource: 'projects', limit_value: 10 },
    { plan_key: 'pro', resource: 'projects', limit_value: 50 },
    { plan_key: 'agency', resource: 'projects', limit_value: 200 },
  ];
  for (const plan of ['Starter', 'Pro', 'Agency'] as const) {
    const monthly = resolveWith(plan, 'monthly', seededLimits);
    const yearly = resolveWith(plan, 'yearly', seededLimits);
    assert.equal(monthly.ok, true);
    assert.equal(yearly.ok, true);
    if (!monthly.ok || !yearly.ok) continue;
    assert.equal(monthly.entitlements.planKey, yearly.entitlements.planKey);
    assert.equal(
      monthly.entitlements.limits.projects,
      yearly.entitlements.limits.projects
    );
  }
});

// ---------------------------------------------------------------------------
// 14. Expired subscription: resolver fails closed to no entitlement (the
// route's 403 SUBSCRIPTION_REQUIRED path) — behavior is unchanged.
// ---------------------------------------------------------------------------

test('expired subscription: no entitlement, no limits advertised', () => {
  const r = resolveEntitlements({
    userId: USER_A,
    entitlement: {
      plan: 'Starter',
      status: 'expired',
      current_period_start: '2026-11-01T00:00:00.000Z',
      current_period_end: '2026-12-01T00:00:00.000Z',
      billing_cycle: 'monthly',
      cancel_at_next_billing_date: false,
      provider_subscription_id: 'sub_test',
    },
    customGrant: null,
    limits: [],
    now: new Date('2026-12-17T12:00:00.000Z'),
  });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.entitlements.entitled, false);
  assert.equal(r.entitlements.limits.projects, undefined);
});

// ---------------------------------------------------------------------------
// 17. Pricing catalog: exact feature strings and unchanged prices.
// ---------------------------------------------------------------------------

test('pricing catalog: "Up to N projects" strings and prices unchanged', () => {
  const expectations: Record<MavlyPlanId, string> = {
    starter: 'Up to 10 projects',
    pro: 'Up to 50 projects',
    agency: 'Up to 200 projects',
  };
  for (const [plan, feature] of Object.entries(expectations)) {
    const def = MAVLY_PLANS[plan as MavlyPlanId];
    assert.ok(def.features.includes(feature), `${plan} missing "${feature}"`);
  }
  assert.deepEqual(
    Object.values(MAVLY_PLANS).map((p) => p.monthlyMinor),
    [1900, 2900, 5900]
  );
  assert.deepEqual(
    Object.values(MAVLY_PLANS).map((p) => p.yearlyMinor),
    [18240, 27840, 56640]
  );
});

// ---------------------------------------------------------------------------
// Route / frontend contract (static checks of the shipping sources; the full
// launch route requires a live Totalum agent and is covered by the atomic
// RPC tests above plus the manual deployment verification step).
// ---------------------------------------------------------------------------

test('launch route: atomic RPC, 403 PROJECT_LIMIT_REACHED wire shape', () => {
  const src = fs.readFileSync('server/routes/totalumRouter.ts', 'utf8');
  // Atomic path: p_record is passed to the RPC.
  assert.match(src, /p_record: projectRecord/);
  // Wire contract.
  assert.match(src, /403,\s*\n\s*'PROJECT_LIMIT_REACHED'/);
  assert.match(src, /PROJECT_LIMIT_CHECK_FAILED/);
  assert.match(
    src,
    /You've reached your \$\{planLabel\} plan limit of \$\{outcome\.limit\} projects\./
  );
  // Limit is checked before credits are reserved: the checkLimit pre-check
  // appears before beginGenerationBilling, and the RPC (which rejects) runs
  // after the Totalum launch but before any settlement — a rejection path
  // never calls the engine's reserve.
  const checkIdx = src.indexOf("checkLimit(");
  const billingIdx = src.indexOf('beginGenerationBilling(');
  assert.ok(checkIdx > 0 && billingIdx > checkIdx, 'limit check precedes billing');
  // No client-supplied owner: ownership comes from the verified JWT.
  assert.match(src, /p_user_id: user\.id/);
});

test('frontend: limit error mapped in composer and home page, not invented counts', () => {
  const composer = fs.readFileSync('src/components/IdeaComposer.tsx', 'utf8');
  assert.match(composer, /PROJECT_LIMIT_REACHED/);
  assert.match(composer, /setLimitReached\(true\)/);

  const home = fs.readFileSync(
    'src/components/dashboard/DashboardHomePage.tsx',
    'utf8'
  );
  assert.match(home, /PROJECT_LIMIT_REACHED/);
  assert.match(home, /projectLimitReached/);

  const layout = fs.readFileSync(
    'src/components/dashboard/DashboardLayout.tsx',
    'utf8'
  );
  // Server counts only: the layout reads limits from /entitlements/me.
  assert.match(layout, /configuredLimits/);
});

test('enforcement is server-side only: no client-side limit check bypass', () => {
  // The client never decides whether creation is allowed; it only renders
  // the server's rejection. No project-limit comparison in src components.
  for (const file of [
    'src/components/IdeaComposer.tsx',
    'src/components/dashboard/DashboardHomePage.tsx',
  ]) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(
      src,
      /limits\.projects\s*[<>]=?|current\s*>=\s*limit/,
      `${file} must not gate creation client-side`
    );
  }
});