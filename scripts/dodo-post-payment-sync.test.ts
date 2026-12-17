import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveDodoConfig, type ServerConfig } from '../server/config.ts';
import { DodoClient } from '../server/payments/dodoClient.ts';
import { BillingService, type BillingCreditEngine } from '../server/payments/billingService.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';
import { resolveCreditEngineV2Settings } from '../server/credits/v2/config.ts';
import { resolveVercelConfig } from '../server/vercel/config.ts';
import { resolveGitHubConfig } from '../server/github/config.ts';
import { resolveCloudflareConfig } from '../server/cloudflare/config.ts';
import { resolveReferralConfig } from '../server/referrals/config.ts';

type Row = Record<string, unknown>;

const USER_ID = '33333333-3333-4333-8333-333333333333';
const USER_EMAIL = 'upgrade-sync@example.test';

const SQL_PRELUDE = `
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key,
  email text,
  created_at timestamptz not null default now()
);
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
create or replace function public.is_mavly_admin() returns boolean language sql stable as $$ select false; $$;

create table if not exists public.mavly_payment_provider_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'dodo',
  provider_event_id text not null,
  event_type text not null,
  event_timestamp timestamptz,
  payload jsonb,
  processing_status text not null default 'received',
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  processing_error text,
  unique (provider, provider_event_id)
);

create table if not exists public.mavly_payments (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'dodo',
  provider_payment_id text not null unique,
  provider_order_id text,
  user_id uuid,
  user_email text,
  plan text check (plan in ('Starter', 'Pro', 'Agency', 'Custom')),
  amount_minor bigint not null default 0 check (amount_minor >= 0),
  currency text not null check (currency in ('USD', 'INR')),
  status text not null default 'created',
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

create table if not exists public.mavly_subscriptions (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'dodo',
  provider_subscription_id text not null unique,
  user_id uuid,
  plan text check (plan in ('Starter', 'Pro', 'Agency', 'Custom')),
  status text not null default 'active',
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
  paid_period_start timestamptz,
  subscription_started_at timestamptz,
  next_credit_allocation_at timestamptz
);

create table if not exists public.mavly_billing_entitlements (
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
  subscription_started_at timestamptz,
  next_credit_allocation_at timestamptz,
  last_provider_event_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.mavly_dodo_customers (
  mavly_user_id uuid primary key,
  provider_customer_id text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.mavly_checkout_sessions (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'dodo',
  provider_session_id text not null unique,
  mavly_user_id uuid not null references auth.users (id) on delete cascade,
  mavly_user_email text not null,
  plan text not null check (plan in ('Starter', 'Pro', 'Agency', 'Custom')),
  billing_cycle text not null check (billing_cycle in ('monthly', 'yearly')),
  amount_minor bigint not null check (amount_minor >= 0),
  currency text not null check (currency in ('USD', 'INR')),
  status text not null default 'created',
  provider_subscription_id text,
  provider_customer_id text,
  provider_payment_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.mavly_credit_pack_purchases (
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

create table if not exists public.credit_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  transaction_type text not null,
  credit_source text not null,
  mavly_credits numeric(20, 8) not null,
  status text not null default 'settled',
  idempotency_key text unique,
  description text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

insert into auth.users (id, email) values ('${USER_ID}', '${USER_EMAIL}')
on conflict (id) do nothing;
`;

function extractSqlRange(path: string, startMarker: string, endMarker: string): string {
  const raw = fs.readFileSync(path, 'utf8');
  const start = raw.indexOf(startMarker);
  assert.ok(start >= 0, `marker not found in ${path}: ${startMarker}`);
  const end = raw.indexOf(endMarker, start);
  assert.ok(end > start, `end marker not found in ${path}: ${endMarker}`);
  return raw.slice(start, end);
}

test('SQL 031 regression: 011 + 025 causes 42725 overload error on apply_billing_entitlement and 031 fixes Starter -> Pro sync cleanly', async () => {
  const db = new PGlite();
  try {
    await db.exec(SQL_PRELUDE);
    // Apply 011's 10-arg apply_billing_entitlement, then 025's 11-arg overload without drop
    const fn011 = extractSqlRange(
      'supabase/migrations/011_dodo_billing.sql',
      'create or replace function public.apply_billing_entitlement(',
      '-- Records a verified payment against the ledger'
    );
    const fn025 = extractSqlRange(
      'supabase/migrations/025_credit_exhaustion_lifecycle.sql',
      'create or replace function public.apply_billing_entitlement(',
      '-- A cancelled subscription keeps paid access'
    );
    await db.exec(fn011);
    await db.exec(fn025);

    // Calling with 10 named params BEFORE 031 reproduces SQLSTATE 42725 ambiguity!
    await assert.rejects(
      async () => {
        await db.query(
          `select public.apply_billing_entitlement(
            p_user_id => $1::uuid,
            p_plan => 'Pro',
            p_status => 'active',
            p_provider => 'dodo',
            p_subscription_id => 'sub_dec16',
            p_customer_id => 'cus_dec16',
            p_billing_cycle => 'monthly',
            p_period_start => '2026-12-16T10:42:00Z'::timestamptz,
            p_period_end => '2027-01-16T10:42:00Z'::timestamptz,
            p_cancel_at_next_billing_date => false
          )`,
          [USER_ID]
        );
      },
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        const code = (err as { code?: string })?.code;
        return code === '42725' || msg.includes('not unique') || msg.includes('ambiguous');
      },
      'before 031, calling apply_billing_entitlement without p_event_at must fail with SQLSTATE 42725'
    );

    // Apply 031 repair migration (idempotent re-run included)
    const m031 = fs.readFileSync(
      'supabase/migrations/031_billing_entitlement_sync_repair.sql',
      'utf8'
    );
    await db.exec(m031);
    await db.exec(m031);

    // Seed Starter first
    await db.query(
      `select public.apply_billing_entitlement(
        p_user_id => $1::uuid,
        p_plan => 'Starter',
        p_status => 'active',
        p_provider => 'dodo',
        p_subscription_id => 'sub_dec16',
        p_customer_id => 'cus_dec16',
        p_billing_cycle => 'monthly',
        p_period_start => '2026-12-01T10:00:00Z'::timestamptz,
        p_period_end => '2027-01-01T10:00:00Z'::timestamptz,
        p_cancel_at_next_billing_date => false,
        p_event_at => '2026-12-01T10:00:00Z'::timestamptz
      )`,
      [USER_ID]
    );

    // 10-arg call now succeeds cleanly AND promotes Starter -> Pro
    await db.query(
      `select public.apply_billing_entitlement(
        p_user_id => $1::uuid,
        p_plan => 'Pro',
        p_status => 'active',
        p_provider => 'dodo',
        p_subscription_id => 'sub_dec16',
        p_customer_id => 'cus_dec16',
        p_billing_cycle => 'monthly',
        p_period_start => '2026-12-16T10:42:00Z'::timestamptz,
        p_period_end => '2027-01-16T10:42:00Z'::timestamptz,
        p_cancel_at_next_billing_date => false
      )`,
      [USER_ID]
    );

    // Out-of-order older Starter event must NOT overwrite newer Pro row once p_event_at is newer
    await db.query(
      `select public.apply_billing_entitlement(
        p_user_id => $1::uuid,
        p_plan => 'Pro',
        p_status => 'active',
        p_provider => 'dodo',
        p_subscription_id => 'sub_dec16',
        p_customer_id => 'cus_dec16',
        p_billing_cycle => 'monthly',
        p_period_start => '2026-12-16T10:42:00Z'::timestamptz,
        p_period_end => '2027-01-16T10:42:00Z'::timestamptz,
        p_cancel_at_next_billing_date => false,
        p_event_at => '2026-12-16T10:45:00Z'::timestamptz
      )`,
      [USER_ID]
    );
    await db.query(
      `select public.apply_billing_entitlement(
        p_user_id => $1::uuid,
        p_plan => 'Starter',
        p_status => 'active',
        p_provider => 'dodo',
        p_subscription_id => 'sub_dec16',
        p_customer_id => 'cus_dec16',
        p_billing_cycle => 'monthly',
        p_period_start => '2026-12-01T10:00:00Z'::timestamptz,
        p_period_end => '2027-01-01T10:00:00Z'::timestamptz,
        p_cancel_at_next_billing_date => false,
        p_event_at => '2026-12-10T10:00:00Z'::timestamptz
      )`,
      [USER_ID]
    );

    const { rows } = await db.query<{ plan: string; status: string }>(
      `select plan, status from public.mavly_billing_entitlements where mavly_user_id = $1`,
      [USER_ID]
    );
    assert.equal(rows[0].plan, 'Pro');
    assert.equal(rows[0].status, 'active');
  } finally {
    await db.close();
  }
});

function makeConfig(): ServerConfig {
  process.env.DODO_PAYMENTS_API_KEY = 'dodo_test_mock_key';
  process.env.DODO_PAYMENTS_WEBHOOK_KEY = 'whsec_dGVzdC1zdGFuZGFyZC13ZWJob29rLXNlY3JldA==';
  process.env.DODO_PAYMENTS_ENVIRONMENT = 'test_mode';
  process.env.DODO_STARTER_PRODUCT_ID = 'pdt_starter_monthly';
  process.env.DODO_PRO_PRODUCT_ID = 'pdt_pro_monthly';
  process.env.DODO_AGENCY_PRODUCT_ID = 'pdt_agency_monthly';
  process.env.DODO_STARTER_YEARLY_PRODUCT_ID = 'pdt_starter_yearly';
  process.env.DODO_PRO_YEARLY_PRODUCT_ID = 'pdt_pro_yearly';
  process.env.DODO_AGENCY_YEARLY_PRODUCT_ID = 'pdt_agency_yearly';

  return {
    port: 0,
    isProd: false,
    hmacSecret: 'test-hmac-secret-that-is-long-enough-32',
    totalumApiKey: '',
    totalumBaseUrl: '',
    supabaseUrl: 'https://stub.supabase.co',
    supabaseAnonKey: 'stub-anon-key',
    supabaseServiceRoleKey: '',
    supabaseAuthHookSecret: '',
    dodo: resolveDodoConfig(false),
    vercel: resolveVercelConfig({}),
    github: resolveGitHubConfig({}),
    cloudflare: resolveCloudflareConfig({}),
    credits: resolveCreditEngineSettings({
      CREDIT_ENGINE_ENABLED: 'true',
      CREDIT_CONVERSION_APPROVED: 'true',
      MAVLY_CREDITS_PER_TOTALUM_CREDIT: '1',
      GENERATION_UPSTREAM_FLOOR_TOTALUM_CREDITS: '1',
    } as unknown as NodeJS.ProcessEnv),
    creditsV2: resolveCreditEngineV2Settings({} as NodeJS.ProcessEnv),
    referrals: resolveReferralConfig(false),
  };
}

function makeInMemoryDb() {
  const tables: Record<string, Row[]> = {
    mavly_payment_provider_events: [],
    mavly_subscriptions: [],
    mavly_billing_entitlements: [],
    mavly_payments: [],
    mavly_dodo_customers: [],
    mavly_checkout_sessions: [],
    mavly_credit_pack_purchases: [],
    mavly_payment_refunds: [],
    credit_transactions: [],
  };

  function makeQuery(table: string, mode: 'select' | 'update', patch?: Row) {
    const filters: Array<(row: Row) => boolean> = [];
    let limitN: number | null = null;
    let orderCol: string | null = null;
    let orderAsc = true;

    const exec = (): Row[] => {
      const rows = tables[table] ?? [];
      let selected = rows.filter((row) => filters.every((fn) => fn(row)));
      if (orderCol) {
        const col = orderCol;
        selected = [...selected].sort((a, b) => {
          const av = String(a[col] ?? '');
          const bv = String(b[col] ?? '');
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (limitN !== null) selected = selected.slice(0, limitN);
      if (mode === 'update' && patch) {
        for (const r of selected) Object.assign(r, patch, { updated_at: new Date().toISOString() });
      }
      return selected;
    };

    const builder: Record<string, unknown> = {
      eq(col: string, val: unknown) {
        filters.push((row) => row[col] === val);
        return builder;
      },
      is(col: string, val: unknown) {
        filters.push((row) => (val === null ? row[col] == null : row[col] === val));
        return builder;
      },
      in(col: string, vals: unknown[]) {
        filters.push((row) => vals.includes(row[col]));
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      limit(n: number) {
        limitN = n;
        return builder;
      },
      maybeSingle: async () => ({ data: exec()[0] ?? null, error: null }),
      then(resolve: (val: { data: Row[]; error: null }) => void) {
        resolve({ data: exec(), error: null });
      },
    };
    return builder;
  }

  const client = {
    from(table: string) {
      return {
        select: () => makeQuery(table, 'select'),
        update: (patch: Row) => makeQuery(table, 'update', patch),
      };
    },
    async rpc(fn: string, params: Record<string, unknown> = {}) {
      if (fn === 'record_provider_event') {
        const dup = tables.mavly_payment_provider_events.find(
          (r) => r.provider === params.p_provider && r.provider_event_id === params.p_event_id
        );
        if (dup) return { data: false, error: null };
        tables.mavly_payment_provider_events.push({
          provider: params.p_provider,
          provider_event_id: params.p_event_id,
          event_type: params.p_event_type,
          payload: params.p_payload,
          processed_at: null,
          processing_error: null,
          received_at: new Date().toISOString(),
        });
        return { data: true, error: null };
      }
      if (fn === 'finish_provider_event') {
        const row = tables.mavly_payment_provider_events.find(
          (r) => r.provider === params.p_provider && r.provider_event_id === params.p_event_id
        );
        if (row) {
          row.processing_error = params.p_error ?? null;
          row.processed_at = params.p_error ? null : new Date().toISOString();
        }
        return { data: null, error: null };
      }
      if (fn === 'record_checkout_session_v2') {
        tables.mavly_checkout_sessions.push({
          id: `cks_row_${tables.mavly_checkout_sessions.length + 1}`,
          provider: params.p_provider,
          provider_session_id: params.p_session_id,
          mavly_user_id: params.p_user_id,
          mavly_user_email: params.p_user_email,
          plan: params.p_plan,
          billing_cycle: params.p_billing_cycle,
          amount_minor: params.p_amount_minor,
          currency: params.p_currency,
          status:
            params.p_checkout_kind === 'plan_change' ? 'requires_payment_action' : 'created',
          attempt_id: params.p_attempt_id ?? null,
          checkout_kind: params.p_checkout_kind ?? 'subscription',
          product_id: params.p_product_id ?? null,
          checkout_url: params.p_checkout_url ?? null,
          target_subscription_id: params.p_target_subscription_id ?? null,
          provider_subscription_id: null,
          provider_payment_id: null,
          created_at: new Date().toISOString(),
        });
        return { data: null, error: null };
      }
      if (fn === 'upsert_provider_subscription') {
        const existing = tables.mavly_subscriptions.find(
          (r) => r.provider_subscription_id === params.p_subscription_id
        );
        const incomingAt = params.p_event_at ? Date.parse(String(params.p_event_at)) : null;
        const storedAt = existing?.last_provider_event_at
          ? Date.parse(String(existing.last_provider_event_at))
          : null;
        if (existing && incomingAt && storedAt && incomingAt < storedAt) {
          return { data: existing, error: null };
        }
        const row: Row = {
          provider: params.p_provider,
          provider_subscription_id: params.p_subscription_id,
          user_id: existing?.user_id ?? params.p_user_id,
          plan: params.p_plan ?? existing?.plan,
          status: params.p_status ?? existing?.status,
          currency: params.p_currency ?? existing?.currency,
          amount_minor: params.p_amount_minor ?? existing?.amount_minor,
          current_period_start: params.p_period_start ?? existing?.current_period_start,
          current_period_end: params.p_period_end ?? existing?.current_period_end,
          provider_customer_id: params.p_customer_id ?? existing?.provider_customer_id,
          billing_cycle: params.p_billing_cycle ?? existing?.billing_cycle,
          provider_product_id: params.p_product_id ?? existing?.provider_product_id,
          cancel_at_next_billing_date: params.p_cancel_at_next_billing_date ?? false,
          last_provider_event_at:
            incomingAt && storedAt
              ? new Date(Math.max(incomingAt, storedAt)).toISOString()
              : params.p_event_at ?? existing?.last_provider_event_at ?? null,
          created_at: existing?.created_at ?? new Date().toISOString(),
        };
        if (existing) Object.assign(existing, row);
        else tables.mavly_subscriptions.push(row);
        return { data: row, error: null };
      }
      if (fn === 'apply_billing_entitlement') {
        // Guard: verify caller always explicitly passes p_event_at or relies cleanly on unique signature
        assert.ok(
          'p_event_at' in params,
          'BillingService should explicitly pass p_event_at to apply_billing_entitlement'
        );
        const existing = tables.mavly_billing_entitlements.find(
          (r) => r.mavly_user_id === params.p_user_id
        );
        const incomingAt = params.p_event_at ? Date.parse(String(params.p_event_at)) : null;
        const storedAt = existing?.last_provider_event_at
          ? Date.parse(String(existing.last_provider_event_at))
          : null;
        if (existing && incomingAt && storedAt && incomingAt < storedAt) {
          return { data: existing, error: null };
        }
        const row: Row = {
          mavly_user_id: params.p_user_id,
          plan: params.p_plan ?? existing?.plan ?? 'Free',
          status: params.p_status ?? existing?.status ?? 'none',
          provider: params.p_provider ?? existing?.provider,
          provider_subscription_id: params.p_subscription_id ?? existing?.provider_subscription_id,
          provider_customer_id: params.p_customer_id ?? existing?.provider_customer_id,
          billing_cycle: params.p_billing_cycle ?? existing?.billing_cycle,
          current_period_start: params.p_period_start ?? existing?.current_period_start,
          current_period_end: params.p_period_end ?? existing?.current_period_end,
          cancel_at_next_billing_date: params.p_cancel_at_next_billing_date ?? false,
          last_provider_event_at:
            incomingAt && storedAt
              ? new Date(Math.max(incomingAt, storedAt)).toISOString()
              : params.p_event_at ?? existing?.last_provider_event_at ?? null,
        };
        if (existing) Object.assign(existing, row);
        else tables.mavly_billing_entitlements.push(row);
        return { data: row, error: null };
      }
      if (fn === 'link_dodo_customer') {
        const existing = tables.mavly_dodo_customers.find(
          (r) => r.mavly_user_id === params.p_user_id
        );
        if (!existing) {
          tables.mavly_dodo_customers.push({
            mavly_user_id: params.p_user_id,
            provider_customer_id: params.p_customer_id,
          });
        }
        return { data: null, error: null };
      }
      if (fn === 'record_provider_payment') {
        const existing = tables.mavly_payments.find(
          (r) => r.provider_payment_id === params.p_provider_payment_id
        );
        if (!existing) {
          tables.mavly_payments.push({
            id: `pay_row_${tables.mavly_payments.length + 1}`,
            provider: params.p_provider,
            provider_payment_id: params.p_provider_payment_id,
            user_id: params.p_user_id,
            plan: params.p_plan,
            amount_minor: params.p_amount_minor,
            currency: params.p_currency,
            status: params.p_status,
            provider_subscription_id: params.p_subscription_id,
            paid_at: params.p_paid_at,
          });
        } else {
          Object.assign(existing, {
            plan: params.p_plan ?? existing.plan,
            status:
              existing.status === 'succeeded' ? 'succeeded' : params.p_status ?? existing.status,
          });
        }
        return { data: !existing, error: null };
      }
      if (fn === 'update_provider_payment_details') {
        return { data: null, error: null };
      }
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;

  return { tables, client };
}

function makeBucketWallet(db: ReturnType<typeof makeInMemoryDb>, initial = { sub: 0, bought: 1580, referral: 25 }) {
  const wallet = { ...initial };
  const seenKeys = new Set<string>();

  const engine: BillingCreditEngine = {
    async grantSubscriptionCredits(input) {
      if (seenKeys.has(input.idempotencyKey)) return { ok: true, granted: false };
      seenKeys.add(input.idempotencyKey);
      const amt = Number(input.amount);
      wallet.sub += amt;
      db.tables.credit_transactions.push({
        id: `tx_${db.tables.credit_transactions.length + 1}`,
        user_id: input.userId,
        transaction_type: 'subscription_grant',
        credit_source: 'subscription',
        mavly_credits: amt.toFixed(8),
        idempotency_key: input.idempotencyKey,
        description: input.description,
        metadata: input.metadata ?? {},
        created_at: new Date().toISOString(),
      });
      return { ok: true, granted: true };
    },
    async grantPurchasedCredits(input) {
      if (seenKeys.has(input.idempotencyKey)) return { ok: true, granted: false };
      seenKeys.add(input.idempotencyKey);
      const amt = Number(input.amount);
      wallet.bought += amt;
      db.tables.credit_transactions.push({
        id: `tx_${db.tables.credit_transactions.length + 1}`,
        user_id: input.userId,
        transaction_type: 'recharge_purchase',
        credit_source: 'purchased',
        mavly_credits: amt.toFixed(8),
        idempotency_key: input.idempotencyKey,
        description: input.description,
        metadata: input.metadata ?? {},
        created_at: new Date().toISOString(),
      });
      return { ok: true, granted: true };
    },
  };

  return { wallet, engine };
}

test('End-to-end payment-link Starter -> Pro upgrade: payment.succeeded first, ?status=active spoofing blocked, failed charge safe, 150 Pro credits once, 1580 bought + 25 referral preserved', async () => {
  const db = makeInMemoryDb();
  const { wallet, engine } = makeBucketWallet(db, { sub: 0, bought: 1580, referral: 25 });
  const nowMs = Date.now();
  const isoDay = (d: number) => new Date(nowMs + d * 86400 * 1000).toISOString();

  const dodoState = {
    sub: {
      subscription_id: 'sub_dec16',
      status: 'active',
      product_id: 'pdt_starter_monthly',
      recurring_pre_tax_amount: 1900,
      currency: 'USD',
      previous_billing_date: isoDay(-10),
      next_billing_date: isoDay(20),
      customer: { customer_id: 'cus_dec16', email: USER_EMAIL },
      metadata: { mavly_user_id: USER_ID, mavly_plan: 'starter' },
    },
    payments: {
      pay_upi_pending: {
        payment_id: 'pay_upi_pending',
        status: 'processing',
        total_amount: 9579,
        currency: 'INR',
        subscription_id: 'sub_dec16',
        payment_method_type: 'upi',
        created_at: isoDay(0),
        customer: { customer_id: 'cus_dec16', email: USER_EMAIL },
        metadata: { mavly_user_id: USER_ID },
      },
      pay_upi_failed: {
        payment_id: 'pay_upi_failed',
        status: 'failed',
        total_amount: 9579,
        currency: 'INR',
        subscription_id: 'sub_dec16',
        payment_method_type: 'upi',
        created_at: isoDay(0),
        customer: { customer_id: 'cus_dec16', email: USER_EMAIL },
        metadata: { mavly_user_id: USER_ID },
      },
      pay_upi_succeeded: {
        payment_id: 'pay_upi_succeeded',
        status: 'succeeded',
        total_amount: 9579,
        currency: 'INR',
        subscription_id: 'sub_dec16',
        payment_method_type: 'upi',
        created_at: isoDay(0),
        customer: { customer_id: 'cus_dec16', email: USER_EMAIL },
        metadata: { mavly_user_id: USER_ID },
      },
    } as Record<string, Row>,
  };

  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    res.setHeader('Content-Type', 'application/json');
    if (url.startsWith('/subscriptions/sub_dec16')) {
      res.end(JSON.stringify(dodoState.sub));
      return;
    }
    if (url.startsWith('/subscriptions?')) {
      res.end(JSON.stringify({ items: [dodoState.sub] }));
      return;
    }
    if (url.startsWith('/payments?')) {
      res.end(JSON.stringify({ items: [dodoState.payments.pay_upi_succeeded] }));
      return;
    }
    if (url.startsWith('/payments/')) {
      const id = url.replace('/payments/', '').split('?')[0];
      res.end(JSON.stringify(dodoState.payments[id] ?? dodoState.payments.pay_upi_pending));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };

  try {
    const config = makeConfig();
    const dodoClient = new DodoClient(config.dodo, { baseUrl: `http://127.0.0.1:${addr.port}` });
    const billing = new BillingService(config, {
      dodoClient,
      creditEngine: engine,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    });

    // Activate initial Starter subscription cleanly (+100 sub credits) and then consume all 100
    // so the baseline matches the Dec 16 incident state (Sub 0, Bought 1580, Referral 25).
    await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'subscription.active',
        timestamp: isoDay(-10),
        data: dodoState.sub,
      },
      'evt_starter_baseline'
    );
    assert.equal(wallet.sub, 100);
    wallet.sub = 0;

    // Open payment-link plan_change attempt (stored with payment_id as provider_session_id!)
    await db.client.rpc('record_checkout_session_v2', {
      p_provider: 'dodo',
      p_session_id: 'pay_upi_pending',
      p_user_id: USER_ID,
      p_user_email: USER_EMAIL,
      p_plan: 'Pro',
      p_billing_cycle: 'monthly',
      p_amount_minor: 2900,
      p_currency: 'USD',
      p_attempt_id: 'att_dec16_1',
      p_checkout_kind: 'plan_change',
      p_product_id: 'pdt_pro_monthly',
      p_target_subscription_id: 'sub_dec16',
    });

    // Return-URL ?status=active spoofing / premature payment.processing must NOT upgrade or grant credits
    await billing.handleVerifiedEvent(
      db.client,
      { type: 'payment.processing', timestamp: isoDay(0), data: dodoState.payments.pay_upi_pending },
      'evt_upi_processing'
    );
    const spoofCheck = await billing.verifyCheckoutAttemptStatus(db.client, USER_ID, {
      paymentId: 'pay_upi_pending',
      subscriptionId: 'sub_dec16',
    });
    assert.equal(spoofCheck.status, 'processing');
    assert.equal((await billing.readEntitlement(db.client, USER_ID)).plan, 'Starter');
    assert.equal(wallet.sub, 0);
    assert.equal(wallet.bought, 1580);
    assert.equal(wallet.referral, 25);

    // Failed upgrade payment keeps Starter and preserves all buckets
    await db.client.rpc('record_checkout_session_v2', {
      p_provider: 'dodo',
      p_session_id: 'pay_upi_failed',
      p_user_id: USER_ID,
      p_user_email: USER_EMAIL,
      p_plan: 'Pro',
      p_billing_cycle: 'monthly',
      p_amount_minor: 2900,
      p_currency: 'USD',
      p_attempt_id: 'att_dec16_failed',
      p_checkout_kind: 'plan_change',
      p_product_id: 'pdt_pro_monthly',
      p_target_subscription_id: 'sub_dec16',
    });
    await billing.handleVerifiedEvent(
      db.client,
      { type: 'payment.failed', timestamp: isoDay(0), data: dodoState.payments.pay_upi_failed },
      'evt_upi_failed'
    );
    const failedVerify = await billing.verifyCheckoutAttemptStatus(db.client, USER_ID, {
      attemptId: 'att_dec16_failed',
    });
    assert.equal(failedVerify.status, 'failed');
    assert.equal((await billing.readEntitlement(db.client, USER_ID)).plan, 'Starter');
    assert.equal(wallet.sub, 0);
    assert.equal(wallet.bought, 1580);

    // Real upgrade attempt succeeds: Dodo switches sub_dec16 to Pro BEFORE payment.succeeded webhook arrives!
    await db.client.rpc('record_checkout_session_v2', {
      p_provider: 'dodo',
      p_session_id: 'pay_upi_succeeded',
      p_user_id: USER_ID,
      p_user_email: USER_EMAIL,
      p_plan: 'Pro',
      p_billing_cycle: 'monthly',
      p_amount_minor: 2900,
      p_currency: 'USD',
      p_attempt_id: 'att_dec16_ok',
      p_checkout_kind: 'plan_change',
      p_product_id: 'pdt_pro_monthly',
      p_target_subscription_id: 'sub_dec16',
    });
    dodoState.sub = {
      ...dodoState.sub,
      product_id: 'pdt_pro_monthly',
      recurring_pre_tax_amount: 2900,
      previous_billing_date: isoDay(0),
      next_billing_date: isoDay(30),
    };

    // Scenario: payment.succeeded webhook arrives FIRST (without subscription.plan_changed yet!)
    const payOutcome = await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'payment.succeeded',
        timestamp: new Date(nowMs + 1000).toISOString(),
        data: dodoState.payments.pay_upi_succeeded,
      },
      'evt_upi_pay_ok'
    );
    assert.equal(payOutcome, 'applied');
    assert.equal((await billing.readEntitlement(db.client, USER_ID)).plan, 'Pro');
    assert.equal(wallet.sub, 150, 'Pro allocates 150 monthly credits immediately upon confirmed upgrade');
    assert.equal(wallet.bought, 1580, 'Existing 1580 purchased credits stay untouched');
    assert.equal(wallet.referral, 25, 'Permanent referral credits stay untouched');

    // Scenario: subscription.plan_changed + subscription.active + duplicate payment.succeeded arrive afterward
    await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'subscription.plan_changed',
        timestamp: new Date(nowMs + 2000).toISOString(),
        data: dodoState.sub,
      },
      'evt_upi_plan_changed'
    );
    await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'subscription.active',
        timestamp: new Date(nowMs + 3000).toISOString(),
        data: dodoState.sub,
      },
      'evt_upi_sub_active'
    );
    const dupPay = await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'payment.succeeded',
        timestamp: new Date(nowMs + 1000).toISOString(),
        data: dodoState.payments.pay_upi_succeeded,
      },
      'evt_upi_pay_ok'
    );
    assert.equal(dupPay, 'duplicate');

    // Out-of-order stale Starter webhook must NOT downgrade Pro back to Starter
    await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'subscription.updated',
        timestamp: isoDay(-5),
        data: {
          ...dodoState.sub,
          product_id: 'pdt_starter_monthly',
          previous_billing_date: isoDay(-10),
          next_billing_date: isoDay(20),
        },
      },
      'evt_stale_starter'
    );

    assert.equal((await billing.readEntitlement(db.client, USER_ID)).plan, 'Pro');
    assert.equal(db.tables.mavly_subscriptions[0].plan, 'Pro');
    assert.equal(wallet.sub, 150, 'Duplicates and out-of-order events must NEVER double-grant Pro credits');
    assert.equal(wallet.bought, 1580);
    assert.equal(wallet.referral, 25);

    const verified = await billing.verifyCheckoutAttemptStatus(db.client, USER_ID, {
      paymentId: 'pay_upi_succeeded',
    });
    assert.equal(verified.status, 'succeeded');
    assert.equal(verified.targetPlan, 'Pro');

    // Recovery check: recoverUnfulfilledPurchases / reconcileUserBilling safely handles open plan_change rows too
    await db.client.rpc('record_checkout_session_v2', {
      p_provider: 'dodo',
      p_session_id: 'pay_upi_succeeded', // skipped cleanly if already closed, so test a fresh recovery id:
      p_user_id: USER_ID,
      p_user_email: USER_EMAIL,
      p_plan: 'Pro',
      p_billing_cycle: 'monthly',
      p_amount_minor: 2900,
      p_currency: 'USD',
      p_attempt_id: 'att_recover_1',
      p_checkout_kind: 'plan_change',
      p_product_id: 'pdt_pro_monthly',
      p_target_subscription_id: 'sub_dec16',
    });
    // Ensure a separate open plan_change session with pay_upi_succeeded is recovered cleanly
    db.tables.mavly_checkout_sessions.push({
      id: 'cks_open_pc_recovery',
      provider: 'dodo',
      provider_session_id: 'pc_att_recover_2',
      mavly_user_id: USER_ID,
      mavly_user_email: USER_EMAIL,
      plan: 'Pro',
      billing_cycle: 'monthly',
      amount_minor: 2900,
      currency: 'USD',
      status: 'requires_payment_action',
      attempt_id: 'att_recover_2',
      checkout_kind: 'plan_change',
      product_id: 'pdt_pro_monthly',
      target_subscription_id: 'sub_dec16',
      provider_subscription_id: null,
      provider_payment_id: null,
      created_at: new Date().toISOString(),
    });
    const syncRes = await billing.reconcileUserBilling(db.client, USER_ID);
    assert.equal(syncRes.errors.length, 0);
    assert.equal(wallet.sub, 150);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
