import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';

/**
 * Verified-usage billing tests: migration 039 applied after the production
 * ledger migrations (013 -> 017 -> 018 -> 039) in PGlite.
 *
 * Rule: Mavly charge = verified Totalum credits * multiplier.
 * The reservation is a temporary hold and never caps the final charge.
 * Insufficient balance never produces a negative wallet.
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
  owner_id uuid references auth.users (id),
  preview_url text
);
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
  plan text, status text, current_period_start timestamptz,
  current_period_end timestamptz, billing_cycle text,
  cancel_at_next_billing_date boolean, provider_subscription_id text
);
create table public.custom_entitlement_grants (
  user_id uuid primary key references auth.users (id),
  status text, features text[], credit_allocation numeric, limits jsonb
);
create table public.entitlement_audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users (id),
  target_user_id uuid references auth.users (id),
  action text not null, reason text not null,
  previous_value jsonb, new_value jsonb,
  created_at timestamptz not null default now()
);
`;

async function makeDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(bootstrap);
  for (const file of [
    '013_credit_engine.sql',
    '017_admin_plan_assignments.sql',
    '018_generation_billing.sql',
    '039_verified_usage_settlement.sql',
  ]) {
    await db.exec(fs.readFileSync(`supabase/migrations/${file}`, 'utf8'));
  }
  return db;
}

test('multiplier config: TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER is validated and authoritative', () => {
  const valid = resolveCreditEngineSettings({
    CREDIT_ENGINE_ENABLED: 'true',
    MAVLY_CREDIT_CONVERSION_APPROVED: 'true',
    TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER: '2',
    MAVLY_CREDIT_CONVERSION_RATE: '1',
  } as NodeJS.ProcessEnv);
  assert.equal(valid.active, true);
  assert.equal(valid.totalumToMavlyMultiplier, '2');
  assert.equal(valid.conversionRate, '2');

  const invalid = resolveCreditEngineSettings({
    CREDIT_ENGINE_ENABLED: 'true',
    MAVLY_CREDIT_CONVERSION_APPROVED: 'true',
    TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER: '0',
    MAVLY_CREDIT_CONVERSION_RATE: '1',
  } as NodeJS.ProcessEnv);
  assert.equal(invalid.active, false);
  assert.equal(invalid.totalumToMavlyMultiplier, null);
  assert.ok(invalid.errors.some((e) => e.includes('TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER')));
});

test('039: verified usage x 2, no reservation cap, idempotent, no negative balance', async () => {
  const db = await makeDb();
  const one = async (sql: string, params: unknown[] = []) => {
    const res = await db.query(sql, params);
    return res.rows[0] as any;
  };
  const eq = (label: string, actual: unknown, expected: unknown) => {
    assert.deepEqual(actual, expected, label);
  };

  const user = (
    await one(`insert into auth.users (email) values ('verified@example.test') returning id`)
  ).id as string;
  const balance = async () =>
    one(
      `select subscription_credits, purchased_credits, reserved_credits,
              total_available_credits
         from public.user_credit_accounts where user_id = $1`,
      [user]
    );

  await one(
    `select public.credit_engine_grant(
       $1, 'subscription', 1000, 'seed:grant', 'seed', '{}'::jsonb
     ) as result`,
    [user]
  );

  let opCounter = 0;
  const settleOp = async (input: {
    totalumCredits: number | string;
    mavlyCredits: number | string;
    reserve?: number;
    authorizedCap?: number | null;
  }) => {
    opCounter += 1;
    const opKey = `op-${opCounter}`;
    const runId = `run-${opCounter}`;
    const begin = (
      await one(
        `select public.generation_operation_begin(
           $1, 'proj-a', 'proj-a', $2, $3, 2, 50
         ) as result`,
        [user, opKey, input.reserve ?? 10]
      )
    ).result;
    const id = begin.operation.id as string;
    const reserve = input.reserve ?? 10;
    const reservationKey = `reserve:gen:${user}:proj-a:${opKey}`;
    await one(
      `select public.generation_operation_set_reservation($1, $2, $3)`,
      [id, reservationKey, reserve]
    );
    await one(
      `select public.credit_engine_reserve(
         $1, $3, $2, $4, 'proj-a', 'proj-a', 'Generation reservation', '{}'::jsonb
       ) as result`,
      [user, reservationKey, reserve, opKey]
    );
    await one(`select public.generation_mark_submitted($1, $2, 'submitted')`, [
      id,
      runId,
    ]);
    const settled = (
      await one(
        `select public.credit_engine_settle_generation(
           $1, $2, $3, $4, $5, 2, 'generation', '{}'::jsonb, $6
         ) as result`,
        [
          id,
          user,
          runId,
          String(input.totalumCredits),
          String(input.mavlyCredits),
          input.authorizedCap ?? null,
        ]
      )
    ).result;
    return { id, runId, settled };
  };

  // 1 -> 2
  const oneCredit = await settleOp({ totalumCredits: 1, mavlyCredits: 2 });
  eq('1 Totalum = 2 Mavly', Number(oneCredit.settled.charged), 2);
  eq('state settled', oneCredit.settled.state, 'settled');
  eq('wallet 998', Number((await balance()).subscription_credits), 998);

  // 5 -> 10
  const five = await settleOp({ totalumCredits: 5, mavlyCredits: 10 });
  eq('5 Totalum = 10 Mavly', Number(five.settled.charged), 10);
  eq('wallet 988', Number((await balance()).subscription_credits), 988);

  // 25 -> 50, with a tiny reservation and an explicit cap: the cap and the
  // reservation must NOT reduce the full verified charge.
  const twentyFive = await settleOp({
    totalumCredits: 25,
    mavlyCredits: 50,
    reserve: 5,
    authorizedCap: 5,
  });
  eq('25 Totalum = 50 Mavly', Number(twentyFive.settled.charged), 50);
  eq('no unbilled when balance covers charge', Number(twentyFive.settled.unbilled), 0);
  eq('wallet 938', Number((await balance()).subscription_credits), 938);
  const opRow = await one(
    `select calculated_mavly_credits, mavly_credits, actual_totalum_credits,
            usage_multiplier, outstanding_credits, verification_status,
            usage_verified_at, totalum_usage_source
       from public.generation_operations where id = $1`,
    [twentyFive.id]
  );
  eq('full calculated charge recorded', Number(opRow.calculated_mavly_credits), 50);
  eq('charged recorded', Number(opRow.mavly_credits), 50);
  eq('verified usage recorded', Number(opRow.actual_totalum_credits), 25);
  eq('multiplier recorded', Number(opRow.usage_multiplier), 2);
  eq('outstanding zero', Number(opRow.outstanding_credits), 0);
  eq('verification status verified', opRow.verification_status, 'verified');
  assert.ok(opRow.usage_verified_at);
  eq('usage source recorded', opRow.totalum_usage_source, '/projects/:projectId/agent/status');

  const verification = await one(
    `select totalum_credits, multiplier, calculated_mavly_credits,
            charged_credits, outstanding_credits
       from public.generation_usage_verifications where operation_id = $1`,
    [twentyFive.id]
  );
  eq('verification table totalum', Number(verification.totalum_credits), 25);
  eq('verification table multiplier', Number(verification.multiplier), 2);
  eq('verification table calculated', Number(verification.calculated_mavly_credits), 50);
  eq('verification table charged', Number(verification.charged_credits), 50);

  // Decimal usage: 1.23456789 * 2 = 2.46913578 exactly.
  const decimal = await settleOp({
    totalumCredits: '1.23456789',
    mavlyCredits: '2.46913578',
  });
  eq('decimal exact charge', Number(decimal.settled.charged), 2.46913578);

  // Duplicate settlement is a no-op.
  const before = Number((await balance()).subscription_credits);
  const duplicate = (
    await one(
      `select public.credit_engine_settle_generation(
         $1, $2, $3, 25, 50, 2, 'generation', '{}'::jsonb, null
       ) as result`,
      [twentyFive.id, user, twentyFive.runId]
    )
  ).result;
  eq('duplicate flagged', duplicate.duplicate, true);
  eq('duplicate charges zero', Number(duplicate.charged), 0);
  eq('wallet unchanged on duplicate', Number((await balance()).subscription_credits), before);

  // Insufficient balance: charge no more than available, record the full
  // verified charge and the outstanding remainder, flag reconciliation.
  const poorUser = (
    await one(`insert into auth.users (email) values ('poor@example.test') returning id`)
  ).id as string;
  await one(
    `select public.credit_engine_grant(
       $1, 'subscription', 12, 'seed:poor', 'seed', '{}'::jsonb
     ) as result`,
    [poorUser]
  );
  const poorBegin = (
    await one(
      `select public.generation_operation_begin(
         $1, 'proj-b', 'proj-b', 'poor-op', 5, 2, 50
       ) as result`,
      [poorUser]
    )
  ).result;
  const poorId = poorBegin.operation.id as string;
  const poorReserveKey = `reserve:gen:${poorUser}:proj-b:poor-op`;
  await one(
    `select public.generation_operation_set_reservation($1, $2, 5)`,
    [poorId, poorReserveKey]
  );
  await one(
    `select public.credit_engine_reserve(
       $1, 5, $2, 'poor-op', 'proj-b', 'proj-b', 'Generation reservation', '{}'::jsonb
     ) as result`,
    [poorUser, poorReserveKey]
  );
  await one(`select public.generation_mark_submitted($1, 'poor-run', 'submitted')`, [poorId]);
  const poorSettle = (
    await one(
      `select public.credit_engine_settle_generation(
         $1, $2, 'poor-run', 20, 40, 2, 'generation', '{}'::jsonb, null
       ) as result`,
      [poorId, poorUser]
    )
  ).result;
  eq('charged only available balance', Number(poorSettle.charged), 12);
  eq('outstanding remainder recorded', Number(poorSettle.outstanding), 28);
  eq('state requires reconciliation', poorSettle.state, 'reconciliation_required');
  const poorBalance = await one(
    `select subscription_credits, purchased_credits
       from public.user_credit_accounts where user_id = $1`,
    [poorUser]
  );
  eq('wallet never negative (subscription)', Number(poorBalance.subscription_credits), 0);
  eq('wallet never negative (purchased)', Number(poorBalance.purchased_credits), 0);
  const poorOp = await one(
    `select calculated_mavly_credits, mavly_credits, outstanding_credits,
            unbilled_credits, actual_totalum_credits, verification_status
       from public.generation_operations where id = $1`,
    [poorId]
  );
  eq('full charge retained', Number(poorOp.calculated_mavly_credits), 40);
  eq('charged amount retained', Number(poorOp.mavly_credits), 12);
  eq('outstanding retained', Number(poorOp.outstanding_credits), 28);
  eq('unbilled retained (block)', Number(poorOp.unbilled_credits), 28);
  eq('full Totalum usage retained', Number(poorOp.actual_totalum_credits), 20);
  const poorVerification = await one(
    `select calculated_mavly_credits, charged_credits, outstanding_credits
       from public.generation_usage_verifications where operation_id = $1`,
    [poorId]
  );
  eq('verification full calculated', Number(poorVerification.calculated_mavly_credits), 40);
  eq('verification charged', Number(poorVerification.charged_credits), 12);
  eq('verification outstanding', Number(poorVerification.outstanding_credits), 28);
  const overrun = (
    await one(`select public.generation_overrun_pending($1) as result`, [poorUser])
  ).result;
  eq('outstanding blocks further generations', overrun.pending, true);
  eq('outstanding credits reported', Number(overrun.credits), 28);

  // Missing usage never settles as zero.
  const pendingOp = (
    await one(
      `select public.generation_operation_begin(
         $1, 'proj-c', 'proj-c', 'pending-op', 10, 2, 50
       ) as result`,
      [user]
    )
  ).result.operation;
  const pending = (
    await one(
      `select public.credit_engine_settle_generation(
         $1, $2, 'pending-run', null, null, 2, 'pending', '{}'::jsonb, null
       ) as result`,
      [pendingOp.id, user]
    )
  ).result;
  eq('missing usage pending', pending.pending, true);
  eq('missing usage state', pending.state, 'usage_pending');
});
