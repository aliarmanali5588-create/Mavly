import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

/**
 * Root-cause regression for the billing outage, proven against a real database.
 *
 * The production schema came from 006_admin_payments.sql, so
 * `public.mavly_payment_provider_events` never had `event_timestamp` or
 * `processing_error`: 011_dodo_billing.sql declared the table with
 * `create table if not exists`, which was always skipped. The webhook RPCs
 * therefore failed on every delivery and no purchase was ever fulfilled.
 *
 * This test builds the 006 table exactly, runs the real 011 function bodies
 * against it (they fail), then applies 022_billing_fulfillment_repair.sql and
 * verifies the whole fulfillment contract against the repaired schema.
 */

const CREATE_006_SCHEMA = `
create schema if not exists auth;
create table auth.users (
  id uuid primary key,
  email text,
  created_at timestamptz not null default now()
);

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

-- 006_admin_payments.sql, exactly as it shipped.
create table public.mavly_payment_provider_events (
    id uuid primary key default gen_random_uuid(),
    provider text not null,
    provider_event_id text not null,
    event_type text not null,
    payload jsonb,
    processing_status text not null default 'received'
        check (processing_status in ('received', 'processed', 'ignored', 'failed')),
    received_at timestamptz not null default now(),
    processed_at timestamptz,
    unique (provider, provider_event_id)
);

-- 004_mavly_billing.sql shape plus the columns 011 adds by ALTER.
create table public.mavly_payments (
    id uuid primary key default gen_random_uuid(),
    provider text not null default 'razorpay',
    provider_payment_id text not null unique,
    provider_order_id text,
    user_id uuid,
    user_email text,
    plan text check (plan in ('Starter', 'Pro', 'Agency', 'Custom')),
    amount_minor bigint not null default 0 check (amount_minor >= 0),
    currency text not null check (currency in ('USD', 'INR')),
    status text not null default 'created'
        check (status in (
            'created', 'authorized', 'captured', 'succeeded', 'paid',
            'pending', 'failed', 'cancelled', 'canceled', 'refunded',
            'partially_refunded'
        )),
    refund_amount_minor bigint not null default 0,
    refund_status text,
    refunded_at timestamptz,
    description text,
    paid_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    provider_subscription_id text,
    checkout_session_id text,
    charge_type text
);

create table public.mavly_subscriptions (
    id uuid primary key default gen_random_uuid(),
    provider text not null default 'razorpay',
    provider_subscription_id text not null unique,
    user_id uuid,
    plan text check (plan in ('Starter', 'Pro', 'Agency', 'Custom')),
    status text not null default 'active'
        check (status in (
            'active', 'trialing', 'past_due', 'cancelled', 'canceled',
            'expired', 'paused', 'unpaid'
        )),
    currency text check (currency is null or currency in ('USD', 'INR')),
    amount_minor bigint check (amount_minor is null or amount_minor >= 0),
    current_period_start timestamptz,
    current_period_end timestamptz,
    canceled_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    provider_customer_id text,
    billing_cycle text,
    cancel_at_next_billing_date boolean not null default false,
    provider_product_id text,
    paid_period_start timestamptz
);

-- 012_credit_packs.sql shape.
create table public.mavly_credit_pack_purchases (
    id uuid primary key default gen_random_uuid(),
    provider text not null default 'dodo',
    provider_session_id text not null unique,
    mavly_user_id uuid not null,
    mavly_user_email text not null,
    pack_id text not null,
    pack_name text not null,
    credits integer not null check (credits > 0),
    amount_minor bigint not null check (amount_minor >= 0),
    currency text not null check (currency in ('USD', 'INR')),
    status text not null default 'created',
    provider_payment_id text,
    granted_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table public.mavly_payment_refunds (
    id uuid primary key default gen_random_uuid(),
    payment_id uuid not null references public.mavly_payments (id) on delete cascade,
    provider text not null,
    provider_refund_id text not null,
    amount_minor bigint not null check (amount_minor > 0),
    currency text not null check (currency in ('USD', 'INR')),
    status text not null default 'pending'
        check (status in ('requested', 'pending', 'processed', 'succeeded', 'failed', 'cancelled')),
    reason text,
    provider_created_at timestamptz,
    processed_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (provider, provider_refund_id)
);

create table public.mavly_billing_entitlements (
    mavly_user_id uuid primary key,
    plan text not null default 'Free',
    status text not null default 'none',
    provider text,
    provider_subscription_id text,
    provider_customer_id text,
    billing_cycle text,
    current_period_start timestamptz,
    current_period_end timestamptz,
    cancel_at_next_billing_date boolean not null default false,
    updated_at timestamptz not null default now()
);
`;

/** The real 011 function bodies, so the failure is the shipped one. */
function dodoEventFunctions(): string {
  const migration = fs.readFileSync(
    'supabase/migrations/011_dodo_billing.sql',
    'utf8'
  );
  const names = ['record_provider_event', 'finish_provider_event'];
  const parts: string[] = [];
  for (const name of names) {
    const start = migration.indexOf(
      `create or replace function public.${name}(`
    );
    assert.ok(start >= 0, `${name} must exist in 011`);
    const end = migration.indexOf('\n$$;', start);
    assert.ok(end > start, `${name} body must be terminated`);
    parts.push(migration.slice(start, end + 4));
  }
  return parts.join('\n\n');
}

async function makeDatabase(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(CREATE_006_SCHEMA);
  await db.exec(dodoEventFunctions());
  return db;
}

test('011 webhook RPCs fail on the 006 table shape (the production outage)', async () => {
  const db = await makeDatabase();
  try {
    let message = '';
    try {
      await db.query(
        `select public.record_provider_event(
           'dodo', 'evt_before_repair', 'subscription.active',
           '2026-01-01T00:00:00Z'::timestamptz, '{"data":{}}'::jsonb
         )`
      );
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    assert.match(
      message,
      /event_timestamp/,
      'the shipped RPC must fail on the missing event_timestamp column'
    );
    const { rows } = await db.query<{ count: number }>(
      'select count(*)::int as count from public.mavly_payment_provider_events'
    );
    assert.equal(rows[0].count, 0, 'no event could even be recorded');
  } finally {
    await db.close();
  }
});

test('022 repairs the ledger so verified events are recorded, closed and retryable', async () => {
  const db = await makeDatabase();
  try {
    await db.exec(
      fs.readFileSync('supabase/migrations/022_billing_fulfillment_repair.sql', 'utf8')
    );

    // The columns 011 assumed now exist.
    const columns = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_name = 'mavly_payment_provider_events'`
    );
    const names = columns.rows.map((row) => row.column_name);
    for (const required of ['event_timestamp', 'processing_error', 'received_at']) {
      assert.ok(names.includes(required), `${required} must exist after 022`);
    }

    // processed_at is the recoverable state: nullable, no misleading default.
    const processedAt = await db.query<{
      is_nullable: string;
      column_default: string | null;
    }>(
      `select is_nullable, column_default from information_schema.columns
        where table_name = 'mavly_payment_provider_events'
          and column_name = 'processed_at'`
    );
    assert.equal(processedAt.rows[0].is_nullable, 'YES');
    assert.equal(processedAt.rows[0].column_default, null);

    const inserted = await db.query<{ record_provider_event: boolean }>(
      `select public.record_provider_event(
         'dodo', 'evt_1', 'subscription.active',
         '2026-01-01T00:00:00Z'::timestamptz, '{"data":{"subscription_id":"sub_1"}}'::jsonb
       )`
    );
    assert.equal(inserted.rows[0].record_provider_event, true);

    const duplicate = await db.query<{ record_provider_event: boolean }>(
      `select public.record_provider_event(
         'dodo', 'evt_1', 'subscription.active',
         '2026-01-01T00:00:00Z'::timestamptz, '{"data":{}}'::jsonb
       )`
    );
    assert.equal(
      duplicate.rows[0].record_provider_event,
      false,
      'a redelivery must not insert a second row'
    );

    const open = await db.query<{ processed_at: string | null }>(
      `select processed_at from public.mavly_payment_provider_events
        where provider_event_id = 'evt_1'`
    );
    assert.equal(open.rows[0].processed_at, null, 'received is not applied');

    await db.exec(
      `select public.finish_provider_event('dodo', 'evt_1', 'grant failed: test')`
    );
    const failed = await db.query<{
      processed_at: string | null;
      processing_error: string | null;
    }>(
      `select processed_at, processing_error from public.mavly_payment_provider_events
        where provider_event_id = 'evt_1'`
    );
    assert.equal(
      failed.rows[0].processed_at,
      null,
      'a failed apply must stay open for the retry sweep'
    );
    assert.match(String(failed.rows[0].processing_error), /grant failed/);

    await db.exec(`select public.finish_provider_event('dodo', 'evt_1', null)`);
    const processed = await db.query<{ processed_at: string | null }>(
      `select processed_at from public.mavly_payment_provider_events
        where provider_event_id = 'evt_1'`
    );
    assert.ok(processed.rows[0].processed_at, 'a successful apply closes the event');
  } finally {
    await db.close();
  }
});

test('022 makes payment status monotonic and subscription writes out-of-order safe', async () => {
  const db = await makeDatabase();
  try {
    await db.exec(
      fs.readFileSync('supabase/migrations/022_billing_fulfillment_repair.sql', 'utf8')
    );

    const recordPayment = (status: string) =>
      db.query(
        `select public.record_provider_payment(
           'dodo', 'pay_1', null, 'buyer@example.test', null, 2500, 'USD',
           $1, 'growth pack', null, null, 'cs_1', null
         )`,
        [status]
      );

    await recordPayment('pending');
    await recordPayment('succeeded');
    await recordPayment('pending');

    const payment = await db.query<{ status: string }>(
      `select status from public.mavly_payments where provider_payment_id = 'pay_1'`
    );
    assert.equal(
      payment.rows[0].status,
      'succeeded',
      'a later pending event must not un-succeed a paid payment'
    );

    const upsert = (
      status: string,
      eventAt: string,
      plan: string,
      cycle: string
    ) =>
      db.query(
        `select public.upsert_provider_subscription(
           'dodo', 'sub_1', null, $1, $2, 'USD', 2900,
           '2026-01-01T00:00:00Z'::timestamptz, '2026-02-01T00:00:00Z'::timestamptz,
           null, 'cus_1', $3, 'pdt_pro_monthly', false, $4::timestamptz
         )`,
        [plan, status, cycle, eventAt]
      );

    await upsert('active', '2026-02-01T00:00:00Z', 'Pro', 'monthly');
    await upsert('cancelled', '2026-01-15T00:00:00Z', 'Starter', 'yearly');

    const subscription = await db.query<{
      status: string;
      plan: string;
      billing_cycle: string;
      last_provider_event_at: string;
    }>(
      `select status, plan, billing_cycle, last_provider_event_at
         from public.mavly_subscriptions where provider_subscription_id = 'sub_1'`
    );
    assert.equal(
      subscription.rows[0].status,
      'active',
      'a delayed older event must not cancel a newer active subscription'
    );
    assert.equal(subscription.rows[0].plan, 'Pro');
    assert.equal(subscription.rows[0].billing_cycle, 'monthly');
  } finally {
    await db.close();
  }
});

test('023 records provider refunds once and updates the payment refund state', async () => {
  const db = await makeDatabase();
  try {
    await db.exec(
      fs.readFileSync('supabase/migrations/022_billing_fulfillment_repair.sql', 'utf8')
    );
    const migration = fs.readFileSync(
      'supabase/migrations/023_provider_refunds.sql',
      'utf8'
    );
    await db.exec(migration);
    await db.exec(migration);

    await db.query(
      `select public.record_provider_payment(
         'dodo', 'pay_refund_sql', null, 'buyer@example.test', null, 2500,
         'USD', 'succeeded', 'growth pack', '2026-01-02T00:00:00Z'::timestamptz,
         null, 'cs_refund_sql', null
       )`
    );

    const recordRefund = (status: string, amount = 2500) =>
      db.query<{ result: Record<string, unknown> }>(
        `select public.record_provider_refund(
           'dodo', 'rfnd_1', 'pay_refund_sql', $2, 'USD', $1,
           'customer request', '2026-01-03T00:00:00Z'::timestamptz,
           '2026-01-03T00:00:00Z'::timestamptz
         ) as result`,
        [status, amount]
      );

    const partial = await recordRefund('succeeded', 1000);
    assert.equal(partial.rows[0].result.ok, true);
    assert.equal(partial.rows[0].result.fullRefund, false);

    let payment = await db.query<{
      status: string;
      refund_amount_minor: number;
      refund_status: string;
    }>(
      `select status, refund_amount_minor, refund_status
         from public.mavly_payments where provider_payment_id = 'pay_refund_sql'`
    );
    assert.equal(payment.rows[0].status, 'partially_refunded');
    assert.equal(Number(payment.rows[0].refund_amount_minor), 1000);
    assert.equal(payment.rows[0].refund_status, 'processed');

    // A delayed pending delivery must not regress a terminal succeeded refund.
    await recordRefund('pending', 1000);
    const refund = await db.query<{ status: string }>(
      `select status from public.mavly_payment_refunds
        where provider_refund_id = 'rfnd_1'`
    );
    assert.equal(refund.rows[0].status, 'succeeded');

    // A second refund completes the payment without double-counting the first.
    await db.query(
      `select public.record_provider_refund(
         'dodo', 'rfnd_2', 'pay_refund_sql', 1500, 'USD', 'succeeded',
         null, '2026-01-04T00:00:00Z'::timestamptz,
         '2026-01-04T00:00:00Z'::timestamptz
       )`
    );
    payment = await db.query(
      `select status, refund_amount_minor, refund_status
         from public.mavly_payments where provider_payment_id = 'pay_refund_sql'`
    );
    assert.equal(payment.rows[0].status, 'refunded');
    assert.equal(Number(payment.rows[0].refund_amount_minor), 2500);

    let missingMessage = '';
    try {
      await db.query(
        `select public.record_provider_refund(
           'dodo', 'rfnd_3', 'pay_missing', 500, 'USD', 'succeeded',
           null, null, null
         )`
      );
    } catch (error) {
      missingMessage = error instanceof Error ? error.message : String(error);
    }
    assert.match(missingMessage, /not recorded yet/);
  } finally {
    await db.close();
  }
});

test('022 is idempotent and safe to re-run', async () => {
  const db = await makeDatabase();
  try {
    const migration = fs.readFileSync(
      'supabase/migrations/022_billing_fulfillment_repair.sql',
      'utf8'
    );
    await db.exec(migration);
    await db.exec(migration);
    await db.exec(migration);

    const constraints = await db.query<{ count: number }>(
      `select count(*)::int as count from pg_constraint
        where conname = 'mavly_subscriptions_billing_cycle_check'`
    );
    assert.equal(
      constraints.rows[0].count,
      1,
      'the billing cycle constraint must exist exactly once'
    );
  } finally {
    await db.close();
  }
});
