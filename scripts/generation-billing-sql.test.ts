import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

/**
 * Executes the production ledger migrations (013, 017 and 018) against an
 * in-memory Postgres, in the same order production applies them. This proves
 * that the operation state machine, the upstream budget, the admin-plan
 * credit split and the atomic settlement functions parse and behave as
 * documented, without touching a real database.
 *
 * The ledger itself is the real 013 implementation, so the settlement test
 * exercises the same reserve → settle → release path production uses.
 */

const bootstrap = `
create schema if not exists auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  created_at timestamptz not null default now()
);
create or replace function auth.uid()
returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
create or replace function public.is_mavly_admin()
returns boolean language sql stable as $$ select false $$;
create or replace function public.set_mavly_billing_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;
create table public.totalum_projects (
  id uuid primary key default gen_random_uuid(),
  project_id text unique not null,
  owner_id uuid references auth.users (id)
);
-- Stubs required by 017_admin_plan_assignments.sql so the test can apply the
-- real migration chain (013 -> 017 -> 018) in production order.
create table public.plan_entitlement_limits (
  plan_key text not null,
  resource text not null,
  limit_value numeric not null,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (plan_key, resource)
);
create table public.mavly_billing_entitlements (
  mavly_user_id uuid primary key references auth.users (id),
  plan text,
  status text,
  current_period_start timestamptz,
  current_period_end timestamptz,
  billing_cycle text,
  cancel_at_next_billing_date boolean,
  provider_subscription_id text
);
create table public.custom_entitlement_grants (
  user_id uuid primary key references auth.users (id),
  status text,
  features text[],
  credit_allocation numeric,
  limits jsonb
);
create table public.entitlement_audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users (id),
  target_user_id uuid references auth.users (id),
  action text not null,
  reason text not null,
  previous_value jsonb,
  new_value jsonb,
  created_at timestamptz not null default now()
);
`;

test('018_generation_billing.sql enforces one submission, budget and settlement', async () => {
  const db = new PGlite();
  await db.exec(bootstrap);
  await db.exec(
    fs.readFileSync('supabase/migrations/013_credit_engine.sql', 'utf8')
  );
  await db.exec(
    fs.readFileSync('supabase/migrations/017_admin_plan_assignments.sql', 'utf8')
  );
  await db.exec(
    fs.readFileSync('supabase/migrations/018_generation_billing.sql', 'utf8')
  );

  const one = async (sql: string, params: unknown[] = []) => {
    const res = await db.query(sql, params);
    return res.rows[0] as any;
  };
  const eq = (label: string, actual: unknown, expected: unknown) => {
    assert.deepEqual(actual, expected, label);
  };

  const user = (
    await one(`insert into auth.users (email) values ('billing@example.test') returning id`)
  ).id as string;
  const balance = async () =>
    one(
      `select subscription_credits, admin_plan_credits, purchased_credits,
              reserved_credits, total_available_credits
         from public.user_credit_accounts where user_id = $1`,
      [user]
    );

  // Seed 100 subscription credits through the real grant function.
  const grant = await one(
    `select public.credit_engine_grant(
       $1, 'subscription', 100, 'seed:grant', 'seed', '{}'::jsonb
     ) as result`,
    [user]
  );
  eq('grant ok', grant.result.ok, true);
  eq('seed balance', Number((await balance()).subscription_credits), 100);

  // --- idempotent operation creation -----------------------------------
  const begin = async (op: string) =>
    one(
      `select public.generation_operation_begin(
         $1, 'proj-a', 'proj-a', $2, 10, 2, 50
       ) as result`,
      [user, op]
    );
  const first = (await begin('op-1')).result;
  eq('begin ok', first.ok, true);
  eq('begin not duplicate', first.duplicate, false);
  eq('begin state', first.operation.state, 'created');
  const firstId = first.operation.id as string;

  const second = (await begin('op-1')).result;
  eq('begin duplicate', second.duplicate, true);
  eq('begin same id', second.operation.id, firstId);

  // --- upstream budget --------------------------------------------------
  const unknown = await one(
    `select public.generation_upstream_reserve($1, 12, 20) as result`,
    [firstId]
  );
  eq('upstream unknown fails closed', unknown.result.error, 'UPSTREAM_STATE_UNKNOWN');

  await one(
    `select public.totalum_upstream_record(100, 80, 20, 5, null)`
  );
  const reservedUpstream = await one(
    `select public.generation_upstream_reserve($1, 12, 20) as result`,
    [firstId]
  );
  eq('upstream reserved', reservedUpstream.result.ok, true);
  eq('upstream usable after hold', Number(reservedUpstream.result.usable), 83);

  const duplicateUpstream = await one(
    `select public.generation_upstream_reserve($1, 12, 20) as result`,
    [firstId]
  );
  eq('upstream duplicate', duplicateUpstream.result.duplicate, true);

  // --- exactly one submission claim ------------------------------------
  const claim = await one(
    `select public.generation_claim_submission($1) as result`,
    [firstId]
  );
  eq('first claim wins', claim.result.claimed, true);
  const secondClaim = await one(
    `select public.generation_claim_submission($1) as result`,
    [firstId]
  );
  eq('second claim loses', secondClaim.result.claimed, false);

  await one(
    `select public.generation_operation_set_reservation(
       $1, 'reserve:gen:' || $2 || ':proj-a:op-1', 10
     )`,
    [firstId, user]
  );
  const reservationKey = `reserve:gen:${user}:proj-a:op-1`;
  const reservedLedger = await one(
    `select public.credit_engine_reserve(
       $1, 10, $2, 'op-1', 'proj-a', 'proj-a', 'Generation reservation', '{}'::jsonb
     ) as result`,
    [user, reservationKey]
  );
  eq('mavly reservation ok', reservedLedger.result.ok, true);
  let current = await balance();
  eq('reserved credits', Number(current.reserved_credits), 10);
  eq('available credits', Number(current.total_available_credits), 90);

  // --- settlement charges authoritative usage exactly once --------------
  const settle = await one(
    `select public.credit_engine_settle_generation(
       $1, $2, 'run-1', 12, 24, 2, 'generation', '{}'::jsonb, 50
     ) as result`,
    [firstId, user]
  );
  eq('settle ok', settle.result.ok, true);
  eq('settle charged', Number(settle.result.charged), 24);
  eq('settle unbilled', Number(settle.result.unbilled), 0);
  eq('settle state', settle.result.state, 'settled');

  current = await balance();
  eq('charged from balance', Number(current.subscription_credits), 76);
  eq('reservation released on settle', Number(current.reserved_credits), 0);

  const operation = await one(
    `select state, mavly_credits, actual_totalum_credits, unbilled_credits
       from public.generation_operations where id = $1`,
    [firstId]
  );
  eq('operation settled', operation.state, 'settled');
  eq('operation recorded mavly charge', Number(operation.mavly_credits), 24);
  eq('operation recorded totalum usage', Number(operation.actual_totalum_credits), 12);

  const upstreamStatus = await one(
    `select status from public.totalum_upstream_reservations where operation_id = $1`,
    [firstId]
  );
  eq('upstream budget consumed', upstreamStatus.status, 'consumed');

  const duplicateSettle = await one(
    `select public.credit_engine_settle_generation(
       $1, $2, 'run-1', 12, 24, 2, 'generation', '{}'::jsonb, 50
     ) as result`,
    [firstId, user]
  );
  eq('duplicate settle is a no-op', duplicateSettle.result.duplicate, true);
  eq('duplicate settle charges nothing', Number(duplicateSettle.result.charged), 0);
  eq('balance unchanged', Number((await balance()).subscription_credits), 76);

  // --- missing usage never settles as zero ------------------------------
  const pendingBegin = (await begin('op-2')).result.operation;
  await one(`select public.generation_mark_submitted($1, 'run-2', 'submitted')`, [
    pendingBegin.id,
  ]);
  await one(
    `select public.generation_operation_set_reservation($1, $2, 10)`,
    [pendingBegin.id, `reserve:gen:${user}:proj-a:op-2`]
  );
  await one(
    `select public.credit_engine_reserve(
       $1, 10, $2, 'op-2', 'proj-a', 'proj-a', 'Generation reservation', '{}'::jsonb
     )`,
    [user, `reserve:gen:${user}:proj-a:op-2`]
  );
  const pending = await one(
    `select public.credit_engine_settle_generation(
       $1, $2, 'run-2', null, null, 2, 'pending', '{}'::jsonb, 50
     ) as result`,
    [pendingBegin.id, user]
  );
  eq('missing usage leaves pending', pending.result.pending, true);
  eq('missing usage state', pending.result.state, 'usage_pending');
  eq(
    'reservation retained while pending',
    Number((await balance()).reserved_credits),
    10
  );

  // --- verified zero usage releases -------------------------------------
  const zeroBegin = (await begin('op-3')).result.operation;
  await one(`select public.generation_mark_submitted($1, 'run-3', 'submitted')`, [
    zeroBegin.id,
  ]);
  await one(
    `select public.generation_operation_set_reservation($1, $2, 10)`,
    [zeroBegin.id, `reserve:gen:${user}:proj-a:op-3`]
  );
  await one(
    `select public.credit_engine_reserve(
       $1, 10, $2, 'op-3', 'proj-a', 'proj-a', 'Generation reservation', '{}'::jsonb
     )`,
    [user, `reserve:gen:${user}:proj-a:op-3`]
  );
  const reservedBeforeZero = Number((await balance()).reserved_credits);
  const zero = await one(
    `select public.credit_engine_settle_generation(
       $1, $2, 'run-3', 0, 0, 2, 'zero', '{}'::jsonb, 50
     ) as result`,
    [zeroBegin.id, user]
  );
  eq('zero usage state', zero.result.state, 'released');
  eq('zero usage charged nothing', Number(zero.result.charged), 0);
  eq(
    'zero usage released this reservation',
    Number((await balance()).reserved_credits),
    reservedBeforeZero - 10
  );

  // --- authorized-credit overrun is flagged, never charged --------------
  const overrunBegin = (await begin('op-4')).result.operation;
  await one(`select public.generation_mark_submitted($1, 'run-4', 'submitted')`, [
    overrunBegin.id,
  ]);
  await one(
    `select public.generation_operation_set_reservation($1, $2, 10)`,
    [overrunBegin.id, `reserve:gen:${user}:proj-a:op-4`]
  );
  await one(
    `select public.credit_engine_reserve(
       $1, 10, $2, 'op-4', 'proj-a', 'proj-a', 'Generation reservation', '{}'::jsonb
     )`,
    [user, `reserve:gen:${user}:proj-a:op-4`]
  );
  const beforeOverrun = Number((await balance()).subscription_credits);
  const overrun = await one(
    `select public.credit_engine_settle_generation(
       $1, $2, 'run-4', 15, 30, 2, 'overrun', '{}'::jsonb, 10
     ) as result`,
    [overrunBegin.id, user]
  );
  eq('overrun charges the authorized ceiling', Number(overrun.result.charged), 10);
  eq('overrun records the remainder as unbilled', Number(overrun.result.unbilled), 20);
  eq(
    'overrun never overdraws the customer',
    Number((await balance()).subscription_credits),
    beforeOverrun - 10
  );

  const overrunRow = await one(
    `select state, unbilled_credits, failure_code
       from public.generation_operations where id = $1`,
    [overrunBegin.id]
  );
  eq('overrun state', overrunRow.state, 'settled');
  eq('overrun unbilled credits', Number(overrunRow.unbilled_credits), 20);
  eq('overrun failure code', overrunRow.failure_code, 'UNBILLED_OVERRUN');

  const overrunPending = await one(
    `select public.generation_overrun_pending($1) as result`,
    [user]
  );
  eq('overrun blocks further generation', overrunPending.result.pending, true);
  eq('overrun pending credits', Number(overrunPending.result.credits), 20);
  eq(
    'overrun pending count',
    Number(overrunPending.result.count),
    1
  );

  // Admin review clears the operational block (no ledger row is created).
  await db.exec(`create or replace function public.is_mavly_admin()
    returns boolean language sql stable as $$ select true $$;`);
  const resolved = await one(
    `select public.admin_resolve_generation_overrun($1, 'reviewed') as result`,
    [overrunBegin.id]
  );
  eq('admin resolves overrun', resolved.result.ok, true);
  const afterResolve = await one(
    `select public.generation_overrun_pending($1) as result`,
    [user]
  );
  eq('block cleared after review', afterResolve.result.pending, false);
  eq(
    'review does not create a charge',
    Number((await balance()).subscription_credits),
    beforeOverrun - 10
  );

  // --- one Totalum run belongs to one operation -------------------------
  const conflicting = (await begin('op-5')).result.operation;
  let uniqueViolation = false;
  try {
    await db.query(
      `select public.generation_mark_submitted($1, 'run-1', 'submitted')`,
      [conflicting.id]
    );
  } catch {
    uniqueViolation = true;
  }
  eq('a Totalum run cannot be attached to two operations', uniqueViolation, true);

  // --- bounded pending queue -------------------------------------------
  const pendingList = await one(
    `select public.generation_operations_pending(50) as result`
  );
  assert.ok(Array.isArray(pendingList.result));
  assert.ok(
    pendingList.result.some((row: any) => row.id === pendingBegin.id),
    'usage_pending operations appear in the reconciler queue'
  );
  assert.ok(
    !pendingList.result.some((row: any) => row.id === firstId),
    'settled operations do not appear in the reconciler queue'
  );

  // --- settlement drains subscription -> admin plan -> purchased --------
  // Resolve the earlier usage_pending run with an authoritative zero so its
  // reservation cannot reduce this operation's available balance.
  const cleared = await one(
    `select public.credit_engine_settle_generation(
       $1, $2, 'run-2', 0, 0, 2, 'zero-late', '{}'::jsonb, 50
     ) as result`,
    [pendingBegin.id, user]
  );
  eq('pending run settles on authoritative zero', cleared.result.state, 'released');

  // 017 defines the authoritative split. Seed the buckets directly so the
  // settlement path is what is under test, then settle one real operation.
  await db.query(
    `update public.user_credit_accounts
        set subscription_credits = 0,
            admin_plan_credits = 5,
            purchased_credits = 10
      where user_id = $1`,
    [user]
  );
  const splitBegin = (await begin('op-6')).result.operation;
  await one(`select public.generation_mark_submitted($1, 'run-6', 'submitted')`, [
    splitBegin.id,
  ]);
  await one(
    `select public.generation_operation_set_reservation($1, $2, 4)`,
    [splitBegin.id, `reserve:gen:${user}:proj-a:op-6`]
  );
  await one(
    `select public.credit_engine_reserve(
       $1, 4, $2, 'op-6', 'proj-a', 'proj-a', 'Generation reservation', '{}'::jsonb
     )`,
    [user, `reserve:gen:${user}:proj-a:op-6`]
  );
  const splitSettle = await one(
    `select public.credit_engine_settle_generation(
       $1, $2, 'run-6', 4, 8, 2, 'split', '{}'::jsonb, 50
     ) as result`,
    [splitBegin.id, user]
  );
  eq('split settlement charges', Number(splitSettle.result.charged), 8);
  const splitBalance = await balance();
  eq('admin plan bucket drained', Number(splitBalance.admin_plan_credits), 0);
  eq('purchased bucket drained', Number(splitBalance.purchased_credits), 7);

  await db.close();
});
