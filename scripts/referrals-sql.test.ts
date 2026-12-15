import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

/**
 * Executes supabase/migrations/016_referrals.sql and
 * 024_referral_permanent_bucket.sql against an in-memory Postgres (PGlite)
 * with the minimum upstream schema stubbed. This proves the migrations parse,
 * the functions are created, and attribution, exactly-once reward, permanent
 * bucket and no-clawback rules behave as documented without touching
 * production.
 */

test('016 + 024 enforce identity, attribution, exactly-once permanent rewards', async () => {
  const db = new PGlite();
  const migration = fs.readFileSync(
    'supabase/migrations/016_referrals.sql',
    'utf8'
  );

const stubs = `
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  created_at timestamptz not null default now(),
  raw_app_meta_data jsonb not null default '{}'::jsonb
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
create table if not exists public.user_credit_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  subscription_credits numeric(24,8) not null default 0 check (subscription_credits >= 0),
  admin_plan_credits numeric(24,8) not null default 0 check (admin_plan_credits >= 0),
  purchased_credits numeric(24,8) not null default 0 check (purchased_credits >= 0),
  reserved_credits numeric(24,8) not null default 0 check (reserved_credits >= 0),
  currency text not null default 'CREDITS' check (currency in ('CREDITS','USD')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.credit_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id text,
  totalum_project_id text,
  totalum_run_id text,
  operation_id text,
  idempotency_key text not null unique,
  transaction_type text not null check (transaction_type in (
    'subscription_grant','recharge_purchase','reservation','actual_usage',
    'reservation_release','refund','adjustment','infrastructure_usage',
    'fixed_action_usage'
  )),
  credit_source text not null default 'none'
    check (credit_source in ('subscription','purchased','admin_plan','referral','mixed','none')),
  mavly_credits numeric(24,8) not null,
  totalum_credits numeric(24,8),
  conversion_rate numeric(24,8),
  status text not null default 'settled'
    check (status in ('pending','settled','released','reconciled','void')),
  description text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.mavly_billing_entitlements (
  mavly_user_id uuid primary key references auth.users (id) on delete cascade
);
create table if not exists public.mavly_payments (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'dodo',
  provider_payment_id text not null unique,
  user_id uuid references auth.users (id) on delete set null,
  user_email text,
  plan text,
  amount_minor bigint not null default 0,
  currency text not null default 'USD',
  status text not null default 'created',
  provider_subscription_id text,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.mavly_devices (
  id uuid primary key default gen_random_uuid(),
  exception_granted boolean not null default false
);
create table if not exists public.mavly_device_accounts (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.mavly_devices (id),
  user_id uuid not null references auth.users (id),
  status text not null default 'active'
);
create table if not exists public.mavly_signup_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id),
  risk_score integer not null default 0
);
create table if not exists public.credit_usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id text,
  totalum_project_id text,
  run_id text,
  operation_id text,
  event_type text,
  totalum_credits numeric(24,8),
  mavly_credits numeric(24,8),
  source_endpoint text,
  source_payload jsonb not null default '{}'::jsonb,
  idempotency_key text not null unique,
  reconciliation_status text not null default 'pending',
  occurred_at timestamptz,
  recorded_at timestamptz not null default now()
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
`;



  await db.exec(stubs);
  await db.exec(migration);
  const migration024 = fs.readFileSync(
    'supabase/migrations/024_referral_permanent_bucket.sql',
    'utf8'
  );
  await db.exec(migration024);
  // Re-running is safe.
  await db.exec(migration024);

  const A = '00000000-0000-0000-0000-00000000000a';
  const B = '00000000-0000-0000-0000-00000000000b';
  const C = '00000000-0000-0000-0000-00000000000c';
  const D = '00000000-0000-0000-0000-00000000000d';
  const E = '00000000-0000-0000-0000-00000000000e';
  const F = '00000000-0000-0000-0000-00000000000f';

    const one = async (sql: string, params: unknown[] = []) => {
      const res = await db.query(sql, params);
      return res.rows[0] as any;
    };
    const eq = (label: string, actual: unknown, expected: unknown) => {
      assert.deepEqual(actual, expected, label);
    };

  await db.query(
    `insert into auth.users (id, email, created_at) values
       ($1,'alice@example.com', now() - interval '100 days'),
       ($2,'friend@example.com', now()),
       ($3,'old@example.com', now() - interval '200 days'),
       ($4,'second@example.com', now()),
       ($5,'pack@example.com', now()),
       ($6,'agency@example.com', now())`,
    [A, B, C, D, E, F]
  );

  let p = await one('select public.referral_ensure_profile($1) as r', [A]);
  eq('profile row returned', p.r !== null && p.r !== undefined, true);

  let r = await one('select public.referral_set_slug($1,$2) as r', [A, 'alice']);
  eq('save slug', r.r.ok, true);
  const referralId = (await one('select referral_id from public.referral_profiles where user_id=$1', [A])).referral_id;

  r = await one('select public.referral_set_slug($1,$2) as r', [A, 'alice-design']);
  eq('save second slug', r.r.ok, true);
  let resolved = await one('select public.referral_resolve_slug($1) as r', ['alice']);
  eq('old slug still resolves', resolved.r.referralId, referralId);
  resolved = await one('select public.referral_resolve_slug($1) as r', ['alice-design']);
  eq('new slug resolves', resolved.r.referralId, referralId);

  r = await one('select public.referral_set_slug($1,$2) as r', [C, 'alice']);
  eq('other user cannot reuse alias', r.r.error, 'SLUG_TAKEN');

  const click = await one(
    `select public.referral_track_click('alice', $1, 'mac', false, false, '{}'::jsonb, '/') as r`,
    ['a'.repeat(32)]
  );
  eq('click tracked', click.r.ok, true);

  let claim = await one(
    'select public.referral_claim_attribution($1,$2,$3,$4,$5) as r',
    [B, referralId, click.r.clickId, 30, '[]']
  );
  eq('attribution claimed', claim.r.status, 'pending');

  // Self-referral
  let selfClick = await one(
    `select public.referral_track_click('alice-design', $1, 'mac', false, false, '{}'::jsonb, '/') as r`,
    ['b'.repeat(32)]
  );
  claim = await one(
    'select public.referral_claim_attribution($1,$2,$3,$4,$5) as r',
    [A, referralId, selfClick.r.clickId, 30, '[]']
  );
  eq('self referral blocked', claim.r.error, 'NOT_ELIGIBLE');

  // Retroactive: C clicked after having existed for 200 days.
  const oldClick = await one(
    `select public.referral_track_click('alice', $1, 'mac', false, false, '{}'::jsonb, '/') as r`,
    ['c'.repeat(32)]
  );
  claim = await one(
    'select public.referral_claim_attribution($1,$2,$3,$4,$5) as r',
    [C, referralId, oldClick.r.clickId, 30, '[]']
  );
  eq('retroactive attribution blocked', claim.r.error, 'NOT_ELIGIBLE');

  // Shared device blocks second account.
  const device = (await one('insert into public.mavly_devices default values returning id')).id;
  await db.query(
    'insert into public.mavly_device_accounts (device_id,user_id) values ($1,$2),($1,$3)',
    [device, A, D]
  );
  const dClick = await one(
    `select public.referral_track_click('alice', $1, 'mac', false, false, '{}'::jsonb, '/') as r`,
    ['d'.repeat(32)]
  );
  claim = await one(
    'select public.referral_claim_attribution($1,$2,$3,$4,$5) as r',
    [D, referralId, dClick.r.clickId, 30, '[]']
  );
  eq('shared device attribution blocked', claim.r.status, 'blocked');

  // Signup alone awards nothing.
  let bal = await one('select purchased_credits from public.user_credit_accounts where user_id=$1', [A]);
  eq('signup alone awards 0', Number(bal?.purchased_credits ?? 0), 0);
  eq('no reward row before payment', (await one('select count(*)::int c from public.referral_rewards')).c, 0);

  // First verified subscription payment (Pro monthly).
  await db.query(
    `insert into public.mavly_payments (provider, provider_payment_id, user_id, plan, amount_minor, status, provider_subscription_id, paid_at)
     values ('dodo','pay_1',$1,'Pro',2900,'succeeded','sub_1', now())`,
    [B]
  );
  let award = await one('select public.referral_award($1,$2,$3) as r', [B, 'pay_1', 100]);
  eq('first payment awards', award.r.awarded, true);
  eq('award is exactly 100', Number(award.r.credits), 100);
  bal = await one('select referral_credits, purchased_credits, total_available_credits from public.user_credit_accounts where user_id=$1', [A]);
  eq('balance is 100 in the separate referral bucket', Number(bal.referral_credits), 100);
  eq('purchased bucket is untouched', Number(bal.purchased_credits), 0);
  eq('total available includes referral', Number(bal.total_available_credits), 100);
  let tx = await one(`select transaction_type, credit_source, mavly_credits, expires_at, metadata from public.credit_transactions where user_id=$1`, [A]);
  eq('ledger type', tx.transaction_type, 'referral_reward');
  eq('ledger source', tx.credit_source, 'referral');
  eq('ledger amount', Number(tx.mavly_credits), 100);
  eq('referral credits never expire', tx.expires_at, null);
  eq('ledger stores source user and referral id', tx.metadata.sourceUserId, B);
  eq('ledger stores referral id', tx.metadata.referralId, referralId);

  award = await one('select public.referral_award($1,$2,$3) as r', [B, 'pay_1', 100]);
  eq('duplicate webhook is idempotent', award.r.awarded, false);
  eq('still one reward row', (await one('select count(*)::int c from public.referral_rewards')).c, 1);
  eq('still one ledger reward row', (await one(`select count(*)::int c from public.credit_transactions where transaction_type='referral_reward'`)).c, 1);

  // Renewal and a later plan purchase never award again.
  await db.query(
    `insert into public.mavly_payments (provider, provider_payment_id, user_id, plan, amount_minor, status, provider_subscription_id, paid_at)
     values ('dodo','pay_2',$1,'Pro',2900,'succeeded','sub_1', now() + interval '30 days'),
            ('dodo','pay_3',$1,'Agency',5900,'succeeded','sub_1', now() + interval '60 days')`,
    [B]
  );
  award = await one('select public.referral_award($1,$2,$3) as r', [B, 'pay_2', 100]);
  eq('renewal is not awarded', award.r.awarded, false);
  award = await one('select public.referral_award($1,$2,$3) as r', [B, 'pay_3', 100]);
  eq('upgrade is not awarded', award.r.awarded, false);

  // A wrong credit amount is rejected by the database function.
  let rejected = false;
  try {
    await one('select public.referral_award($1,$2,$3) as r', [B, 'pay_1', 20]);
  } catch {
    rejected = true;
  }
  eq('award must be exactly 100', rejected, true);

  // Refunds and disputes never claw back a permanent referral bonus.
  let reverse = await one(`select public.referral_reverse_reward($1,'refund') as r`, [B]);
  eq('automatic reversal is disabled', reverse.r.reversed, false);
  let restore = await one(`select public.referral_restore_reward($1,'dispute_won') as r`, [B]);
  eq('restore is a no-op', restore.r.restored, false);
  bal = await one('select referral_credits, total_available_credits from public.user_credit_accounts where user_id=$1', [A]);
  eq('referral bonus remains after refund path', Number(bal.referral_credits), 100);
  eq('no reversal ledger row exists', Number((await one(`select count(*)::int c from public.credit_transactions where transaction_type in ('referral_reversal','referral_restore')`)).c), 0);

  // Monthly subscription reset does not touch the referral bucket.
  await db.query(
    'update public.user_credit_accounts set subscription_credits = 0, admin_plan_credits = 0 where user_id=$1',
    [A]
  );
  bal = await one('select referral_credits from public.user_credit_accounts where user_id=$1', [A]);
  eq('referral bonus survives subscription reset', Number(bal.referral_credits), 100);

  // A referred user who only buys a credit pack gets no reward.
  const eClick = await one(
    `select public.referral_track_click('alice-design', $1, 'mac', false, false, '{}'::jsonb, '/') as r`,
    ['e'.repeat(32)]
  );
  let eClaim = await one(
    'select public.referral_claim_attribution($1,$2,$3,$4,$5) as r',
    [E, referralId, eClick.r.clickId, 30, '[]']
  );
  eq('pack buyer attributed pending', eClaim.r.status, 'pending');
  await db.query(
    `insert into public.mavly_payments (provider, provider_payment_id, user_id, plan, amount_minor, status, provider_subscription_id, paid_at)
     values ('dodo','pack_1',$1,null,900,'succeeded',null, now()),
            ('dodo','pack_2',$1,null,2500,'succeeded',null, now())`,
    [E]
  );
  award = await one('select public.referral_award($1,$2,$3) as r', [E, 'pack_1', 100]);
  eq('credit pack never qualifies', award.r.reason, 'NOT_A_SUBSCRIPTION_PAYMENT');
  award = await one('select public.referral_award($1,$2,$3) as r', [E, 'pack_2', 100]);
  eq('larger credit pack never qualifies', award.r.reason, 'NOT_A_SUBSCRIPTION_PAYMENT');
  bal = await one('select referral_credits from public.user_credit_accounts where user_id=$1', [A]);
  eq('referrer still has 100 after credit packs', Number(bal.referral_credits), 100);

  // Yearly Agency purchase by another referred user also awards exactly 100.
  const fClick = await one(
    `select public.referral_track_click('alice-design', $1, 'mac', false, false, '{}'::jsonb, '/') as r`,
    ['f'.repeat(32)]
  );
  const fClaim = await one(
    'select public.referral_claim_attribution($1,$2,$3,$4,$5) as r',
    [F, referralId, fClick.r.clickId, 30, '[]']
  );
  eq('yearly agency buyer attributed pending', fClaim.r.status, 'pending');
  await db.query(
    `insert into public.mavly_payments (provider, provider_payment_id, user_id, plan, amount_minor, status, provider_subscription_id, paid_at)
     values ('dodo','pay_yearly',$1,'Agency',56640,'succeeded','sub_yearly', now())`,
    [F]
  );
  award = await one('select public.referral_award($1,$2,$3) as r', [F, 'pay_yearly', 100]);
  eq('yearly Agency purchase awards', award.r.awarded, true);
  eq('Agency yearly still awards only 100', Number(award.r.credits), 100);
  bal = await one('select referral_credits, purchased_credits from public.user_credit_accounts where user_id=$1', [A]);
  eq('referrer has 200 total referral credits', Number(bal.referral_credits), 200);
  eq('no referral credits leaked into purchased', Number(bal.purchased_credits), 0);

  // Settlement can consume referral credits after the other buckets, and the
  // ledger records the referral source without mixing buckets.
  await db.query(
    `select public.credit_engine_settle(
      $1, 'usage:referral-settle', null::text, 'actual_usage', 'generation',
      'evt:referral-settle', 10, 10, 1,
      'proj_referral', 'totalum_referral', 'run_referral', 'op_referral',
      '/generation', 'referral test usage', '{}'::jsonb
    )`,
    [A]
  );
  bal = await one(
    'select referral_credits, total_available_credits from public.user_credit_accounts where user_id=$1',
    [A]
  );
  eq('referral bucket pays for usage after other buckets', Number(bal.referral_credits), 190);
  eq('available balance reflects the debit', Number(bal.total_available_credits), 190);
  tx = await one(
    `select credit_source, mavly_credits, metadata from public.credit_transactions where idempotency_key='usage:referral-settle'`
  );
  eq('settlement ledger source is referral', tx.credit_source, 'referral');
  eq('settlement amount', Number(tx.mavly_credits), -10);
  eq('settlement metadata records referral usage', Number(tx.metadata.referralUsed), 10);

  // Dashboard read model.
  const me = await one('select public.referral_me($1) as r', [A]);
  eq('me slug', me.r.slug, 'alice-design');
  eq('me aliases include retired slug', me.r.aliases.includes('alice'), true);
  eq('me stats pending', Number(me.r.stats.pending), 1);
  eq('me stats completed', Number(me.r.stats.qualified), 2);
  eq('me stats credits earned', Number(me.r.stats.creditsEarned), 200);
  eq('me completed activity is masked', me.r.activity.some((item: any) => item.email === 'f***@example.com'), true);
  eq('me reward history has two entries', me.r.rewards.length, 2);
  eq('every reward history entry is 100', me.r.rewards.every((item: any) => Number(item.credits) === 100), true);

  // Blocked attempt must not award.
  await db.query(
    `insert into public.mavly_payments (provider, provider_payment_id, user_id, plan, amount_minor, status, provider_subscription_id, paid_at)
     values ('dodo','pay_d',$1,'Starter',1900,'succeeded','sub_d', now())`,
    [D]
  );
  award = await one('select public.referral_award($1,$2,$3) as r', [D, 'pay_d', 100]);
  eq('blocked attribution cannot award', award.r.reason, 'ATTRIBUTION_BLOCKED');

  // CRUD permissions: only trusted roles may execute award fulfillment.
  const privileges = await one(`
    select
      has_function_privilege('service_role', 'public.referral_award(uuid,text,numeric)', 'EXECUTE') as service_can_award,
      has_function_privilege('authenticated', 'public.referral_award(uuid,text,numeric)', 'EXECUTE') as user_cannot_award,
      has_function_privilege('anon', 'public.referral_award(uuid,text,numeric)', 'EXECUTE') as anon_cannot_award
  `);
  eq('award privilege', privileges, {
    service_can_award: true,
    user_cannot_award: false,
    anon_cannot_award: false,
  });

  // Slug format and reserved names are rejected in SQL too.
  eq('sql rejects reserved', (await one('select public.referral_set_slug($1,$2) as r', [A, 'admin'])).r.error, 'RESERVED_SLUG');
  eq('sql rejects double hyphen', (await one('select public.referral_set_slug($1,$2) as r', [A, 'a--b'])).r.error, 'INVALID_SLUG');

  await db.close();
});
