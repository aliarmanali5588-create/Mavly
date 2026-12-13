import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

test('017_admin_plan_assignments.sql reconciles admin credits atomically', async () => {
  const db = new PGlite();
  const migration = fs.readFileSync(
    'supabase/migrations/017_admin_plan_assignments.sql',
    'utf8'
  );
  await db.exec(`
    create schema if not exists auth;
    create table auth.users (
      id uuid primary key,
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
    create table public.plan_entitlement_limits (
      plan_key text not null,
      resource text not null,
      limit_value numeric not null,
      updated_by uuid,
      updated_at timestamptz not null default now(),
      primary key (plan_key, resource)
    );
    create table public.user_credit_accounts (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null unique references auth.users(id),
      subscription_credits numeric(24,8) not null default 0,
      purchased_credits numeric(24,8) not null default 0,
      reserved_credits numeric(24,8) not null default 0,
      total_available_credits numeric(24,8) generated always as
        (subscription_credits + purchased_credits - reserved_credits) stored,
      currency text not null default 'CREDITS',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create table public.credit_transactions (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id),
      project_id text,
      totalum_project_id text,
      totalum_run_id text,
      operation_id text,
      idempotency_key text not null unique,
      transaction_type text not null,
      credit_source text not null default 'none',
      mavly_credits numeric(24,8) not null,
      totalum_credits numeric(24,8),
      conversion_rate numeric(24,8),
      status text not null default 'settled',
      description text,
      metadata jsonb not null default '{}'::jsonb,
      credit_period_start date,
      created_at timestamptz not null default now()
    );
    create table public.credit_usage_events (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id),
      project_id text,
      totalum_project_id text,
      run_id text,
      operation_id text,
      event_type text not null,
      totalum_credits numeric(24,8),
      mavly_credits numeric(24,8),
      source_endpoint text,
      source_payload jsonb not null default '{}'::jsonb,
      idempotency_key text not null unique,
      reconciliation_status text not null default 'pending',
      occurred_at timestamptz,
      recorded_at timestamptz not null default now()
    );
    create table public.mavly_billing_entitlements (
      mavly_user_id uuid primary key references auth.users(id),
      plan text,
      status text,
      current_period_start timestamptz,
      current_period_end timestamptz,
      billing_cycle text,
      cancel_at_next_billing_date boolean,
      provider_subscription_id text
    );
    create table public.custom_entitlement_grants (
      user_id uuid primary key references auth.users(id),
      status text,
      features text[],
      credit_allocation numeric,
      limits jsonb
    );
    create table public.entitlement_audit_log (
      id uuid primary key default gen_random_uuid(),
      actor_id uuid references auth.users(id),
      target_user_id uuid references auth.users(id),
      action text not null,
      reason text not null,
      previous_value jsonb,
      new_value jsonb,
      created_at timestamptz not null default now()
    );
    create or replace function public.credit_engine_ensure_account(p_user_id uuid)
    returns public.user_credit_accounts
    language plpgsql security definer set search_path = '' as $$
    declare v_row public.user_credit_accounts;
    begin
      insert into public.user_credit_accounts (user_id) values (p_user_id)
      on conflict (user_id) do nothing;
      select * into v_row from public.user_credit_accounts where user_id = p_user_id;
      return v_row;
    end;
    $$;
    create or replace function public.credit_engine_adjust(
      p_user_id uuid, p_source text, p_delta numeric, p_idempotency_key text,
      p_description text, p_metadata jsonb default '{}'::jsonb
    ) returns jsonb language plpgsql as $$
    begin
      if exists (select 1 from public.credit_transactions where idempotency_key=p_idempotency_key) then
        return jsonb_build_object('ok',true,'duplicate',true,'applied',0);
      end if;
      insert into public.credit_transactions(
        user_id,idempotency_key,transaction_type,credit_source,mavly_credits,status,description,metadata
      ) values (
        p_user_id,p_idempotency_key,'adjustment',p_source,p_delta,'settled',p_description,p_metadata
      );
      if p_source='subscription' then
        update public.user_credit_accounts
          set subscription_credits=subscription_credits+p_delta where user_id=p_user_id;
      else
        update public.user_credit_accounts
          set purchased_credits=purchased_credits+p_delta where user_id=p_user_id;
      end if;
      return jsonb_build_object('ok',true,'duplicate',false,'applied',p_delta);
    end;
    $$;
  `);
  await db.exec(migration);
  await db.exec(migration);

  const userId = '00000000-0000-0000-0000-000000000001';
  const adminId = '00000000-0000-0000-0000-000000000002';
  const paidUserId = '00000000-0000-0000-0000-000000000003';
  await db.query(
    `insert into auth.users(id,email) values
      ($1,'user@example.com'),($2,'admin@example.com'),($3,'paid@example.com')`,
    [userId, adminId, paidUserId]
  );
  await db.query(
    `insert into public.user_credit_accounts(user_id,purchased_credits) values ($1,40)`,
    [userId]
  );

  const assign = async (plan: string, key: string) => {
    const result = await db.query(
      `select public.admin_assign_plan_atomic(
        $1,$2,$3,30,'support test',$4,'{}'::text[],null,'{}'::jsonb,$5
      ) as result`,
      [
        userId,
        adminId,
        plan,
        key,
        plan === 'starter' ? 100 : 150,
      ]
    );
    const row = result.rows[0] as {
      result: { ok: boolean; credits: { delta: number } };
    };
    return row.result;
  };

  const starter = await assign('starter', 'starter-first');
  assert.equal(starter.ok, true);
  let account = await db.query(
    `select subscription_credits, admin_plan_credits, purchased_credits,
            total_available_credits
       from public.user_credit_accounts where user_id=$1`,
    [userId]
  );
  assert.deepEqual(account.rows[0] as Record<string, unknown>, {
    subscription_credits: '0.00000000',
    admin_plan_credits: '100.00000000',
    purchased_credits: '40.00000000',
    total_available_credits: '140.00000000',
  });

  await db.query(
    `select public.credit_engine_settle(
      $1,'usage:first',null,'actual_usage','generation',null,
      30,30,1,'project','totalum-project','run-1','operation',
      '/generation','test usage','{}'::jsonb
    )`,
    [userId]
  );
  account = await db.query(
    `select admin_plan_credits, purchased_credits
       from public.user_credit_accounts where user_id=$1`,
    [userId]
  );
  assert.deepEqual(account.rows[0] as Record<string, unknown>, {
    admin_plan_credits: '70.00000000',
    purchased_credits: '40.00000000',
  });
  await Promise.all([
    assign('pro', 'concurrent-pro'),
    assign('starter', 'concurrent-starter'),
  ]);
  const activeAssignments = await db.query(
    `select plan_key from public.admin_plan_assignments
      where user_id=$1 and status='active'`,
    [userId]
  );
  assert.equal(activeAssignments.rows.length, 1);
  account = await db.query(
    `select admin_plan_credits, purchased_credits
       from public.user_credit_accounts where user_id=$1`,
    [userId]
  );
  assert.equal(
    (account.rows[0] as Record<string, string>).admin_plan_credits,
    (activeAssignments.rows[0] as { plan_key: string }).plan_key === 'pro'
      ? '120.00000000'
      : '70.00000000'
  );
  assert.equal(
    (account.rows[0] as Record<string, string>).purchased_credits,
    '40.00000000'
  );

  const upgrade = await assign('pro', 'pro-upgrade');
  assert.equal(upgrade.ok, true);
  assert.equal(upgrade.credits.delta, 50);
  const downgrade = await assign('starter', 'starter-downgrade');
  assert.equal(downgrade.ok, true);
  assert.equal(downgrade.credits.delta, -50);
  account = await db.query(
    `select admin_plan_credits, purchased_credits
       from public.user_credit_accounts where user_id=$1`,
    [userId]
  );
  assert.deepEqual(account.rows[0] as Record<string, unknown>, {
    admin_plan_credits: '70.00000000',
    purchased_credits: '40.00000000',
  });
  const duplicate = await assign('starter', 'starter-downgrade');
  assert.equal(duplicate.ok, true);
  account = await db.query(
    `select admin_plan_credits, purchased_credits
       from public.user_credit_accounts where user_id=$1`,
    [userId]
  );
  assert.deepEqual(account.rows[0] as Record<string, unknown>, {
    admin_plan_credits: '70.00000000',
    purchased_credits: '40.00000000',
  });

  const usage = await db.query(
    `select credit_source, metadata->>'adminPlanUsed' as admin_plan_used
       from public.credit_transactions where idempotency_key='usage:first'`
  );
  assert.deepEqual(usage.rows[0] as Record<string, unknown>, {
    credit_source: 'admin_plan',
    admin_plan_used: '30.00000000',
  });

  const priorPeriod = await db.query(
    `select (date_trunc('month', now() at time zone 'UTC') - interval '1 month')::date as period`
  );
  await db.query(
    `update public.credit_transactions
        set credit_period_start=$1::date,
            created_at=$1::date::timestamptz + interval '5 days'
      where user_id=$2`,
    [(priorPeriod.rows[0] as { period: string }).period, userId]
  );
  await db.query(
    `update public.user_credit_accounts
        set admin_plan_period_start=$1
      where user_id=$2`,
    [(priorPeriod.rows[0] as { period: string }).period, userId]
  );
  const synced = await db.query(
    `select public.admin_plan_sync_monthly_allowance($1) as result`,
    [userId]
  );
  assert.equal(
    (synced.rows[0] as { result: { ok: boolean } }).result.ok,
    true
  );
  account = await db.query(
    `select admin_plan_credits, purchased_credits
       from public.user_credit_accounts where user_id=$1`,
    [userId]
  );
  assert.deepEqual(account.rows[0] as Record<string, unknown>, {
    admin_plan_credits: '100.00000000',
    purchased_credits: '40.00000000',
  });
  const expiryRows = await db.query(
    `select credit_period_start
       from public.credit_transactions
      where idempotency_key like '%:expiry'`
  );
  assert.equal(
    (expiryRows.rows[0] as { credit_period_start: Date }).credit_period_start
      .toISOString()
      .slice(0, 10),
    (priorPeriod.rows[0] as { period: Date }).period.toISOString().slice(0, 10)
  );
  await db.query(
    `select public.admin_plan_sync_monthly_allowance($1)`,
    [userId]
  );
  account = await db.query(
    `select admin_plan_credits, purchased_credits
       from public.user_credit_accounts where user_id=$1`,
    [userId]
  );
  assert.deepEqual(account.rows[0] as Record<string, unknown>, {
    admin_plan_credits: '100.00000000',
    purchased_credits: '40.00000000',
  });
  const paidRows = await db.query(
    `select count(*)::int as count
       from public.mavly_billing_entitlements where mavly_user_id=$1`,
    [userId]
  );
  assert.equal((paidRows.rows[0] as { count: number }).count, 0);

  const creditAdjustment = await db.query(
    `select public.admin_credit_adjustment_atomic(
      $1,$2,12,'purchased','referral_reward','referral reconciliation',
      'ref-event-123','adjustment-1'
    ) as result`,
    [userId, adminId]
  );
  assert.equal(
    (creditAdjustment.rows[0] as { result: { ok: boolean } }).result.ok,
    true
  );
  const duplicateAdjustment = await db.query(
    `select public.admin_credit_adjustment_atomic(
      $1,$2,12,'purchased','referral_reward','referral reconciliation',
      'ref-event-123','adjustment-1'
    ) as result`,
    [userId, adminId]
  );
  assert.equal(
    (duplicateAdjustment.rows[0] as { result: { duplicate: boolean } }).result
      .duplicate,
    true
  );
  const adjustmentRows = await db.query(
    `select count(*)::int as count
       from public.credit_transactions
      where idempotency_key like 'admin-adjust:%:adjustment-1'`
  );
  assert.equal(
    (adjustmentRows.rows[0] as { count: number }).count,
    1
  );
  await db.query(
    `insert into public.mavly_billing_entitlements(
       mavly_user_id, plan, status, current_period_end, provider_subscription_id
     ) values ($1,'Pro','active',now()+interval '30 days','verified-subscription')`,
    [paidUserId]
  );
  await db.query(
    `select public.credit_engine_grant(
      $1,'subscription',150,'paid-period-grant','Verified Dodo monthly allowance',
      jsonb_build_object('provider','dodo','subscriptionId','verified-subscription')
    )`,
    [paidUserId]
  );
  const paidAssignment = await db.query(
    `select public.admin_assign_plan_atomic(
      $1,$2,'starter',30,'support test','paid-user-admin-override',
      '{}'::text[],null,'{}'::jsonb,100
    ) as result`,
    [paidUserId, adminId]
  );
  assert.equal(
    (paidAssignment.rows[0] as { result: { ok: boolean } }).result.ok,
    true
  );
  const verifiedBilling = await db.query(
    `select plan,status,provider_subscription_id
       from public.mavly_billing_entitlements where mavly_user_id=$1`,
    [paidUserId]
  );
  assert.deepEqual(verifiedBilling.rows[0] as Record<string, unknown>, {
    plan: 'Pro',
    status: 'active',
    provider_subscription_id: 'verified-subscription',
  });
  let paidCredits = await db.query(
    `select subscription_credits, admin_plan_credits
       from public.user_credit_accounts where user_id=$1`,
    [paidUserId]
  );
  assert.deepEqual(paidCredits.rows[0] as Record<string, unknown>, {
    subscription_credits: '100.00000000',
    admin_plan_credits: '0.00000000',
  });
  const clearedPaidAssignment = await db.query(
    `select public.admin_clear_plan_assignment_atomic(
      $1,$2,'restore verified subscription allowance'
    ) as result`,
    [paidUserId, adminId]
  );
  assert.equal(
    (clearedPaidAssignment.rows[0] as { result: { ok: boolean } }).result.ok,
    true
  );
  paidCredits = await db.query(
    `select subscription_credits, admin_plan_credits
       from public.user_credit_accounts where user_id=$1`,
    [paidUserId]
  );
  assert.deepEqual(paidCredits.rows[0] as Record<string, unknown>, {
    subscription_credits: '100.00000000',
    admin_plan_credits: '50.00000000',
  });
  const paidCreditRows = await db.query(
    `select count(*)::int as count
       from public.credit_transactions
      where user_id=$1 and transaction_type='subscription_grant'`,
    [paidUserId]
  );
  assert.equal((paidCreditRows.rows[0] as { count: number }).count, 1);
  const permissions = await db.query(`
    select
      has_function_privilege('service_role', 'public.credit_engine_account(uuid)', 'EXECUTE') as service_can_read,
      has_function_privilege('authenticated', 'public.credit_engine_account(uuid)', 'EXECUTE') as user_cannot_read_arbitrary,
      has_function_privilege('authenticated', 'public.credit_engine_account_own()', 'EXECUTE') as user_can_read_own,
      has_function_privilege('anon', 'public.credit_engine_account_own()', 'EXECUTE') as anonymous_cannot_read
  `);
  assert.deepEqual(permissions.rows[0] as Record<string, unknown>, {
    service_can_read: true,
    user_cannot_read_arbitrary: false,
    user_can_read_own: true,
    anonymous_cannot_read: false,
  });
  await db.exec(`set request.jwt.claim.sub = '${userId}'`);
  const ownAccount = await db.query(
    `select public.credit_engine_account_own() as account`
  );
  assert.equal(
    Number(
      (ownAccount.rows[0] as {
        account: { adminPlanCredits: string | number };
      }).account.adminPlanCredits
    ),
    100
  );
  await db.close();
});
