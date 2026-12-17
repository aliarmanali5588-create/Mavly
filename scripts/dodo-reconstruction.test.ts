import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { productIdForCycle, resolveDodoConfig, type ServerConfig } from '../server/config.ts';
import { DodoClient } from '../server/payments/dodoClient.ts';
import { BillingService, type BillingCreditEngine } from '../server/payments/billingService.ts';
import { CreditEngine } from '../server/credits/creditEngine.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';
import { resolveCreditEngineV2Settings } from '../server/credits/v2/config.ts';
import { resolveVercelConfig } from '../server/vercel/config.ts';
import { resolveGitHubConfig } from '../server/github/config.ts';
import { resolveCloudflareConfig } from '../server/cloudflare/config.ts';
import { resolveReferralConfig } from '../server/referrals/config.ts';

type Row = Record<string, unknown>;

const USER_ID = '22222222-2222-4222-8222-222222222222';
const USER_EMAIL = 'reconstruction@example.test';

const BASE_SQL_SCHEMA = `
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

create table if not exists public.credit_accounts (
  user_id uuid primary key,
  subscription_credits numeric(20, 8) not null default 0,
  admin_plan_credits numeric(20, 8) not null default 0,
  purchased_credits numeric(20, 8) not null default 0,
  referral_credits numeric(20, 8) not null default 0,
  reserved_credits numeric(20, 8) not null default 0,
  total_available_credits numeric(20, 8) not null default 0,
  currency text not null default 'CREDITS'
);

create table if not exists public.credit_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  transaction_type text not null,
  credit_source text not null,
  mavly_credits numeric(20, 8) not null,
  status text not null default 'settled',
  idempotency_key text,
  description text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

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
  paid_period_start timestamptz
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

create table if not exists public.mavly_payment_refunds (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.mavly_payments (id) on delete cascade,
  provider text not null,
  provider_refund_id text not null,
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null check (currency in ('USD', 'INR')),
  status text not null default 'pending',
  reason text,
  provider_created_at timestamptz,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_refund_id)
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
  updated_at timestamptz not null default now()
);

insert into auth.users (id, email) values ('${USER_ID}', '${USER_EMAIL}')
on conflict (id) do nothing;
`;

function makeMockConfig(): ServerConfig {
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

interface InMemoryDb {
  tables: Record<string, Row[]>;
  client: SupabaseClient;
}

function makeInMemoryDb(): InMemoryDb {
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
    credit_accounts: [],
    credit_generation_operations: [],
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
      if (mode === 'update') {
        for (const row of selected) Object.assign(row, patch ?? {});
        return selected;
      }
      return limitN === null ? selected : selected.slice(0, limitN);
    };

    const query: Record<string, unknown> = {
      select: () => query,
      eq: (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return query;
      },
      is: (col: string, val: unknown) => {
        filters.push((r) => (val === null ? r[col] == null : r[col] === val));
        return query;
      },
      in: (col: string, vals: unknown[]) => {
        filters.push((r) => vals.includes(r[col]));
        return query;
      },
      gte: (col: string, val: string) => {
        filters.push((r) => String(r[col] ?? '') >= val);
        return query;
      },
      lt: (col: string, val: string) => {
        filters.push((r) => String(r[col] ?? '') < val);
        return query;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return query;
      },
      limit: (n: number) => {
        limitN = n;
        return query;
      },
      maybeSingle: async () => ({
        data: exec()[0] ?? null,
        error: null,
        count: exec().length,
      }),
      then: (
        resolve: (value: { data: Row[]; error: null; count: number }) => void,
        reject: (err: unknown) => void
      ) => {
        try {
          const rows = exec();
          resolve({ data: rows, error: null, count: rows.length });
        } catch (err) {
          reject(err);
        }
      },
    };
    return query;
  }

  const client = {
    from: (table: string) => ({
      select: () => makeQuery(table, 'select'),
      update: (patch: Row) => makeQuery(table, 'update', patch),
    }),
    rpc: async (fn: string, args: Row) => {
      if (fn === 'record_provider_event') {
        const exists = tables.mavly_payment_provider_events.some(
          (r) => r.provider === args.p_provider && r.provider_event_id === args.p_event_id
        );
        if (exists) return { data: false, error: null };
        tables.mavly_payment_provider_events.push({
          provider: args.p_provider,
          provider_event_id: args.p_event_id,
          event_type: args.p_event_type,
          event_timestamp: args.p_event_timestamp,
          payload: args.p_payload,
          processed_at: null,
          processing_error: null,
        });
        return { data: true, error: null };
      }

      if (fn === 'finish_provider_event') {
        const row = tables.mavly_payment_provider_events.find(
          (r) => r.provider === args.p_provider && r.provider_event_id === args.p_event_id
        );
        if (row) {
          row.processing_error = args.p_error ?? null;
          row.processed_at = args.p_error ? null : new Date().toISOString();
        }
        return { data: null, error: null };
      }

      if (fn === 'link_dodo_customer') {
        const existing = tables.mavly_dodo_customers.find(
          (r) => r.mavly_user_id === args.p_user_id
        );
        if (existing) existing.provider_customer_id = args.p_customer_id;
        else {
          tables.mavly_dodo_customers.push({
            mavly_user_id: args.p_user_id,
            provider_customer_id: args.p_customer_id,
          });
        }
        return { data: null, error: null };
      }

      if (fn === 'upsert_provider_subscription') {
        const existing = tables.mavly_subscriptions.find(
          (r) => r.provider_subscription_id === args.p_subscription_id
        );
        const nextRow: Row = {
          provider: args.p_provider,
          provider_subscription_id: args.p_subscription_id,
          user_id: args.p_user_id,
          plan: args.p_plan,
          status: args.p_status ?? existing?.status ?? 'active',
          currency: args.p_currency,
          amount_minor: args.p_amount_minor,
          current_period_start: args.p_period_start,
          current_period_end: args.p_period_end,
          provider_customer_id: args.p_customer_id,
          billing_cycle: args.p_billing_cycle,
          provider_product_id: args.p_product_id,
          cancel_at_next_billing_date: args.p_cancel_at_next_billing_date ?? false,
          last_provider_event_at: args.p_event_at,
        };
        if (existing) {
          const prevTs = existing.last_provider_event_at
            ? Date.parse(String(existing.last_provider_event_at))
            : -Infinity;
          const nextTs = args.p_event_at ? Date.parse(String(args.p_event_at)) : Infinity;
          if (nextTs >= prevTs) Object.assign(existing, nextRow);
        } else {
          tables.mavly_subscriptions.push({ id: `subrow_${tables.mavly_subscriptions.length + 1}`, ...nextRow });
        }
        return { data: null, error: null };
      }

      if (fn === 'apply_billing_entitlement') {
        const existing = tables.mavly_billing_entitlements.find(
          (r) => r.mavly_user_id === args.p_user_id
        );
        const nextEnt: Row = {
          mavly_user_id: args.p_user_id,
          plan: args.p_plan,
          status: args.p_status,
          provider: args.p_provider,
          provider_subscription_id: args.p_subscription_id,
          provider_customer_id: args.p_customer_id,
          billing_cycle: args.p_billing_cycle,
          current_period_start: args.p_period_start,
          current_period_end: args.p_period_end,
          cancel_at_next_billing_date: args.p_cancel_at_next_billing_date ?? false,
          next_credit_allocation_at:
            args.p_billing_cycle === 'yearly' && args.p_period_start
              ? new Date(Date.parse(String(args.p_period_start)) + 30 * 86400_000).toISOString()
              : args.p_period_end,
        };
        if (existing) Object.assign(existing, nextEnt);
        else tables.mavly_billing_entitlements.push(nextEnt);
        return { data: null, error: null };
      }

      if (fn === 'record_provider_payment') {
        const providerPaymentId = args.p_provider_payment_id ?? args.p_payment_id;
        const existing = tables.mavly_payments.find(
          (r) => r.provider_payment_id === providerPaymentId
        );
        const row: Row = {
          id: existing?.id ?? `payrow_${tables.mavly_payments.length + 1}`,
          provider: args.p_provider,
          provider_payment_id: providerPaymentId,
          provider_order_id: args.p_order_id,
          user_id: args.p_user_id,
          user_email: args.p_user_email,
          plan: args.p_plan,
          amount_minor: args.p_amount_minor,
          currency: args.p_currency,
          status: args.p_status,
          description: args.p_description,
          paid_at: args.p_paid_at,
          provider_subscription_id: args.p_subscription_id,
          checkout_session_id: args.p_checkout_session_id,
          charge_type: args.p_charge_type,
          created_at: existing?.created_at ?? new Date().toISOString(),
        };
        if (existing) {
          if (existing.status === 'succeeded' && args.p_status === 'pending') {
            return { data: existing.id, error: null };
          }
          Object.assign(existing, row);
        } else {
          tables.mavly_payments.push(row);
        }
        return { data: row.id, error: null };
      }

      if (fn === 'update_provider_payment_details') {
        const providerPaymentId = args.p_provider_payment_id ?? args.p_payment_id;
        const existing = tables.mavly_payments.find(
          (r) => r.provider_payment_id === providerPaymentId
        );
        if (existing) {
          if (args.p_tax_minor != null) existing.tax_minor = args.p_tax_minor;
          if (args.p_subtotal_minor != null) existing.subtotal_minor = args.p_subtotal_minor;
          if (args.p_settlement_currency != null) existing.settlement_currency = args.p_settlement_currency;
          if (args.p_payment_method_type != null) existing.payment_method_type = args.p_payment_method_type;
          if (args.p_provider_metadata != null) existing.provider_metadata = args.p_provider_metadata;
        }
        return { data: null, error: null };
      }

      if (fn === 'record_checkout_session_v2') {
        tables.mavly_checkout_sessions.push({
          id: `csrow_${tables.mavly_checkout_sessions.length + 1}`,
          provider: args.p_provider,
          provider_session_id: args.p_session_id,
          mavly_user_id: args.p_user_id,
          mavly_user_email: args.p_user_email,
          plan: args.p_plan,
          billing_cycle: args.p_billing_cycle,
          amount_minor: args.p_amount_minor,
          currency: args.p_currency,
          status: 'created',
          attempt_id: args.p_attempt_id,
          checkout_kind: args.p_checkout_kind,
          product_id: args.p_product_id,
          checkout_url: args.p_checkout_url,
          target_subscription_id: args.p_target_subscription_id,
          expires_at: args.p_expires_at,
          created_at: new Date().toISOString(),
        });
        return { data: null, error: null };
      }

      if (fn === 'update_checkout_session_status') {
        const row = tables.mavly_checkout_sessions.find(
          (r) =>
            (args.p_session_id && r.provider_session_id === args.p_session_id) ||
            (args.p_attempt_id && r.attempt_id === args.p_attempt_id)
        );
        if (row) {
          if (row.status !== 'completed') row.status = args.p_status;
          if (args.p_provider_status) row.provider_status = args.p_provider_status;
          if (args.p_payment_id) row.provider_payment_id = args.p_payment_id;
          if (args.p_subscription_id) row.provider_subscription_id = args.p_subscription_id;
          if (args.p_customer_id) row.provider_customer_id = args.p_customer_id;
        }
        return { data: null, error: null };
      }

      if (fn === 'credit_engine_account') {
        const acc = tables.credit_accounts.find((a) => a.user_id === args.p_user_id);
        return {
          data: {
            subscriptionCredits: String(acc?.subscription_credits ?? '0'),
            adminPlanCredits: String(acc?.admin_plan_credits ?? '0'),
            purchasedCredits: String(acc?.purchased_credits ?? '0'),
            referralCredits: String(acc?.referral_credits ?? '0'),
            reservedCredits: String(acc?.reserved_credits ?? '0'),
            totalAvailableCredits: String(acc?.total_available_credits ?? '0'),
            currency: String(acc?.currency ?? 'CREDITS'),
          },
          error: null,
        };
      }

      return { data: null, error: null };
    },
  };

  return { tables, client: client as unknown as SupabaseClient };
}

function makeCreditEngineAdapter(db: InMemoryDb): BillingCreditEngine {
  const seenKeys = new Set<string>();
  const ensureAcc = () => {
    let acc = db.tables.credit_accounts.find((a) => a.user_id === USER_ID);
    if (!acc) {
      acc = {
        user_id: USER_ID,
        subscription_credits: '0.00000000',
        admin_plan_credits: '0.00000000',
        purchased_credits: '0.00000000',
        referral_credits: '0.00000000',
        reserved_credits: '0.00000000',
        total_available_credits: '0.00000000',
        currency: 'CREDITS',
      };
      db.tables.credit_accounts.push(acc);
    }
    return acc;
  };

  return {
    async grantSubscriptionCredits(input) {
      if (seenKeys.has(input.idempotencyKey)) {
        return { ok: true, granted: false };
      }
      seenKeys.add(input.idempotencyKey);
      const acc = ensureAcc();
      const currentPurchased = Number(acc.purchased_credits);
      const nextSub = Number(input.amount);
      acc.subscription_credits = nextSub.toFixed(8);
      acc.total_available_credits = (nextSub + currentPurchased).toFixed(8);

      db.tables.credit_transactions.push({
        id: `tx_${db.tables.credit_transactions.length + 1}`,
        user_id: input.userId,
        transaction_type: 'subscription_grant',
        credit_source: 'subscription',
        mavly_credits: nextSub.toFixed(8),
        status: 'settled',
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
      const acc = ensureAcc();
      const added = Number(input.amount);
      acc.purchased_credits = (Number(acc.purchased_credits) + added).toFixed(8);
      acc.total_available_credits = (
        Number(acc.subscription_credits) + Number(acc.purchased_credits)
      ).toFixed(8);
      db.tables.credit_transactions.push({
        id: `tx_${db.tables.credit_transactions.length + 1}`,
        user_id: input.userId,
        transaction_type: 'recharge_purchase',
        credit_source: 'purchased',
        mavly_credits: added.toFixed(8),
        status: 'settled',
        idempotency_key: input.idempotencyKey,
        description: input.description,
        metadata: input.metadata ?? {},
        created_at: new Date().toISOString(),
      });
      return { ok: true, granted: true };
    },

    async adjust(input) {
      if (seenKeys.has(input.idempotencyKey)) return { ok: true, applied: '0.00000000' };
      seenKeys.add(input.idempotencyKey);
      const acc = ensureAcc();
      const delta = Number(input.delta);
      if (input.source === 'subscription') {
        acc.subscription_credits = (Number(acc.subscription_credits) + delta).toFixed(8);
      } else {
        acc.purchased_credits = (Number(acc.purchased_credits) + delta).toFixed(8);
      }
      acc.total_available_credits = (
        Number(acc.subscription_credits) + Number(acc.purchased_credits)
      ).toFixed(8);
      db.tables.credit_transactions.push({
        id: `tx_${db.tables.credit_transactions.length + 1}`,
        user_id: input.userId,
        transaction_type: 'adjustment',
        credit_source: input.source,
        mavly_credits: delta.toFixed(8),
        status: 'settled',
        idempotency_key: input.idempotencyKey,
        description: input.description,
        metadata: input.metadata ?? {},
        created_at: new Date().toISOString(),
      });
      return { ok: true, applied: delta.toFixed(8) };
    },
  };
}

test('SQL 027 migration: idempotent re-run + session/payment RPC contracts + INR GST tracking', async () => {
  const db = new PGlite();
  try {
    await db.exec(BASE_SQL_SCHEMA);
    await db.exec(fs.readFileSync('supabase/migrations/022_billing_fulfillment_repair.sql', 'utf8'));
    const m027 = fs.readFileSync('supabase/migrations/027_dodo_billing_reconstruction.sql', 'utf8');
    await db.exec(m027);
    await db.exec(m027);

    await db.query(
      `select public.record_checkout_session_v2(
        'dodo', 'cks_sql_1', $1, $2, 'Pro', 'monthly', 2900, 'USD',
        'att_sql_1', 'subscription', 'pdt_pro_monthly', 'https://test.checkout.dodopayments.com/cks_sql_1',
        null, null
      )`,
      [USER_ID, USER_EMAIL]
    );

    await db.query(
      `select public.update_checkout_session_status(
        'cks_sql_1', 'completed', 'succeeded', 'pay_sql_1', 'sub_sql_1', 'cus_sql_1', null
      )`
    );
    // Attempt to regress a completed session back to expired/pending must be ignored
    await db.query(
      `select public.update_checkout_session_status(
        'cks_sql_1', 'expired', 'pending', null, null, null, 'stale'
      )`
    );

    const sessionRow = await db.query<{
      status: string;
      attempt_id: string;
      checkout_kind: string;
      provider_payment_id: string;
    }>(
      `select status, attempt_id, checkout_kind, provider_payment_id
       from public.mavly_checkout_sessions where provider_session_id = 'cks_sql_1'`
    );
    assert.equal(sessionRow.rows[0].status, 'completed');
    assert.equal(sessionRow.rows[0].attempt_id, 'att_sql_1');
    assert.equal(sessionRow.rows[0].checkout_kind, 'subscription');
    assert.equal(sessionRow.rows[0].provider_payment_id, 'pay_sql_1');

    await db.query(
      `select public.record_provider_payment(
        'dodo', 'pay_inr_gst_1', $1, $2, 'Pro', 199500, 'INR', 'succeeded',
        'Pro Plan INR + GST', '2026-04-01T10:00:00Z'::timestamptz, 'sub_sql_1', 'cks_sql_1', 'subscription_creation'
      )`,
      [USER_ID, USER_EMAIL]
    );
    await db.query(
      `select public.update_provider_payment_details(
        'pay_inr_gst_1', 30432, 169068, 'INR', 'upi_collect', '{"tax_rate":"18% GST"}'::jsonb
      )`
    );

    const payRow = await db.query<{
      currency: string;
      amount_minor: number;
      tax_minor: number;
      subtotal_minor: number;
      settlement_currency: string;
      payment_method_type: string;
    }>(
      `select currency, amount_minor, tax_minor, subtotal_minor, settlement_currency, payment_method_type
       from public.mavly_payments where provider_payment_id = 'pay_inr_gst_1'`
    );
    assert.equal(payRow.rows[0].currency, 'INR');
    assert.equal(Number(payRow.rows[0].amount_minor), 199500);
    assert.equal(Number(payRow.rows[0].tax_minor), 30432);
    assert.equal(Number(payRow.rows[0].subtotal_minor), 169068);
    assert.equal(payRow.rows[0].settlement_currency, 'INR');
    assert.equal(payRow.rows[0].payment_method_type, 'upi_collect');
  } finally {
    await db.close();
  }
});

test('End-to-end Dodo reconstruction: HTTP contract, incomplete checkout, Starter->Pro upgrade diff, failed change, INR GST, yearly isolation, idempotency', async () => {
  const nowMs = Date.now();
  const isoAtOffsetDays = (days: number) =>
    new Date(nowMs + days * 24 * 60 * 60 * 1000).toISOString();

  const capturedRequests: Array<{ method: string; path: string; body: Row; headers: http.IncomingHttpHeaders }> = [];
  const dodoState: {
    sessions: Record<string, Row>;
    payments: Record<string, Row>;
    subscriptions: Record<string, Row>;
    nextChangePlanResponse: () => Row;
  } = {
    sessions: {
      cks_unpaid_1: {
        session_id: 'cks_unpaid_1',
        payment_id: null,
        payment_status: null,
      },
      cks_starter_1: {
        session_id: 'cks_starter_1',
        payment_id: 'pay_starter_1',
        payment_status: 'succeeded',
      },
    },
    payments: {
      pay_starter_1: {
        payment_id: 'pay_starter_1',
        status: 'succeeded',
        total_amount: 1900,
        currency: 'USD',
        tax: 0,
        subscription_id: 'sub_1',
        customer: { customer_id: 'cus_1', email: USER_EMAIL },
        created_at: isoAtOffsetDays(-2),
        metadata: { mavly_user_id: USER_ID, mavly_plan: 'starter' },
      },
      pay_upgrade_link_pending: {
        payment_id: 'pay_upgrade_link_pending',
        status: 'processing',
        total_amount: 1000,
        currency: 'USD',
        tax: 0,
        subscription_id: 'sub_1',
        customer: { customer_id: 'cus_1', email: USER_EMAIL },
        created_at: isoAtOffsetDays(0),
      },
      pay_upgrade_failed: {
        payment_id: 'pay_upgrade_failed',
        status: 'failed',
        total_amount: 1000,
        currency: 'USD',
        tax: 0,
        subscription_id: 'sub_1',
        customer: { customer_id: 'cus_1', email: USER_EMAIL },
        created_at: isoAtOffsetDays(0),
      },
      pay_upgrade_inr_succeeded: {
        payment_id: 'pay_upgrade_inr_succeeded',
        status: 'succeeded',
        total_amount: 199500,
        currency: 'INR',
        tax: 30432,
        settlement_amount: 2300,
        settlement_currency: 'USD',
        payment_method_type: 'card',
        subscription_id: 'sub_1',
        customer: { customer_id: 'cus_1', email: USER_EMAIL },
        created_at: isoAtOffsetDays(0),
      },
    },
    subscriptions: {
      sub_1: {
        subscription_id: 'sub_1',
        status: 'active',
        product_id: 'pdt_starter_monthly',
        recurring_pre_tax_amount: 1900,
        currency: 'USD',
        previous_billing_date: isoAtOffsetDays(-2),
        next_billing_date: isoAtOffsetDays(28),
        created_at: isoAtOffsetDays(-2),
        customer: { customer_id: 'cus_1', email: USER_EMAIL },
        metadata: { mavly_user_id: USER_ID, mavly_plan: 'starter' },
      },
    },
    nextChangePlanResponse: () => ({
      payment_id: 'pay_upgrade_link_pending',
      payment_link: 'https://test.checkout.dodopayments.com/pay_upgrade_link_pending',
      expires_on: isoAtOffsetDays(1),
      subscription: dodoState.subscriptions.sub_1,
    }),
  };

  let sessionCounter = 0;
  const mockDodoServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const body = rawBody ? (JSON.parse(rawBody) as Row) : {};
    const path = (req.url ?? '/').split('?')[0];
    capturedRequests.push({ method: req.method ?? 'GET', path, body, headers: req.headers });

    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'POST' && path === '/checkouts') {
      sessionCounter += 1;
      res.end(
        JSON.stringify({
          session_id: `cks_new_${sessionCounter}`,
          checkout_url: `https://test.checkout.dodopayments.com/cks_new_${sessionCounter}`,
        })
      );
      return;
    }

    if (req.method === 'GET' && path.startsWith('/products/')) {
      const id = path.slice('/products/'.length);
      res.end(
        JSON.stringify({
          product_id: id,
          is_recurring: true,
          price_detail: { price: id.includes('pro') ? 2900 : 1900, currency: 'USD', type: 'subscription' },
        })
      );
      return;
    }

    if (req.method === 'GET' && path.startsWith('/checkouts/')) {
      const id = path.slice('/checkouts/'.length);
      res.end(JSON.stringify(dodoState.sessions[id] ?? { session_id: id, payment_id: null }));
      return;
    }

    if (req.method === 'GET' && path.startsWith('/payments/')) {
      const id = path.slice('/payments/'.length);
      res.end(JSON.stringify(dodoState.payments[id] ?? { payment_id: id, status: 'pending' }));
      return;
    }

    if (req.method === 'GET' && path.startsWith('/subscriptions/')) {
      const id = path.slice('/subscriptions/'.length);
      res.end(JSON.stringify(dodoState.subscriptions[id] ?? {}));
      return;
    }

    if (req.method === 'POST' && path === '/subscriptions/sub_1/change-plan/preview') {
      res.end(
        JSON.stringify({
          immediate_charge: {
            summary: {
              currency: 'USD',
              total_amount: 1000,
              tax: 0,
              settlement_amount: 1000,
              settlement_currency: 'USD',
            },
          },
        })
      );
      return;
    }

    if (req.method === 'POST' && path === '/subscriptions/sub_1/change-plan') {
      res.end(JSON.stringify(dodoState.nextChangePlanResponse()));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise<void>((resolve) => mockDodoServer.listen(0, '127.0.0.1', resolve));
  const addr = mockDodoServer.address() as { port: number };
  const mockDodoUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const config = makeMockConfig();
    const dodoClient = new DodoClient(config.dodo, { baseUrl: mockDodoUrl });
    const db = makeInMemoryDb();
    const creditAdapter = makeCreditEngineAdapter(db);
    const billing = new BillingService(config, {
      dodoClient,
      creditEngine: creditAdapter,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    });

    // Strict Yearly vs Monthly separation check (Scenario H)
    assert.equal(productIdForCycle(config.dodo, 'pro', 'monthly'), 'pdt_pro_monthly');
    assert.equal(productIdForCycle(config.dodo, 'pro', 'yearly'), 'pdt_pro_yearly');
    assert.equal(
      productIdForCycle({ ...config.dodo, yearlyProductIds: { starter: '', pro: '', agency: '' } }, 'pro', 'yearly'),
      '',
      'must never silently fall back to monthly product ID for yearly billing'
    );

    // Scenario A: Checkout creation enforces confirm: false, no cancel_url, unique session per attempt
    const ck1 = await dodoClient.createSubscriptionCheckout({
      productId: 'pdt_starter_monthly',
      customerEmail: USER_EMAIL,
      metadata: { mavly_attempt_id: 'att_1' },
      idempotencyKey: 'idem_1',
      returnUrl: 'https://mavly.app/?payment=return&attemptId=att_1',
    });
    const ck2 = await dodoClient.createSubscriptionCheckout({
      productId: 'pdt_starter_monthly',
      customerId: 'cus_1',
      customerEmail: USER_EMAIL,
      metadata: { mavly_attempt_id: 'att_2' },
      idempotencyKey: 'idem_2',
      returnUrl: 'https://mavly.app/?payment=return&attemptId=att_2',
    });
    assert.notEqual(ck1.session_id, ck2.session_id);
    const checkoutReq1 = capturedRequests.find((r) => r.path === '/checkouts');
    assert.equal(checkoutReq1?.body.confirm, false, 'checkout must enforce confirm: false');
    assert.equal(checkoutReq1?.body.cancel_url, undefined, 'deprecated cancel_url must not be sent');

    // Scenario A2: Returning without paying (payment_id: null) stays pending and Free
    await db.client.rpc('record_checkout_session_v2', {
      p_provider: 'dodo',
      p_session_id: 'cks_unpaid_1',
      p_user_id: USER_ID,
      p_user_email: USER_EMAIL,
      p_plan: 'Starter',
      p_billing_cycle: 'monthly',
      p_amount_minor: 1900,
      p_currency: 'USD',
      p_attempt_id: 'att_unpaid_1',
      p_checkout_kind: 'subscription',
      p_product_id: 'pdt_starter_monthly',
      p_checkout_url: 'https://test.checkout.dodopayments.com/cks_unpaid_1',
    });
    const unpaidCheck = await billing.verifyCheckoutAttemptStatus(db.client, USER_ID, {
      attemptId: 'att_unpaid_1',
    });
    assert.equal(unpaidCheck.status, 'pending');
    assert.equal((await billing.readEntitlement(db.client, USER_ID)).plan, 'Free');

    // Scenario B: Activate Starter -> +100 credits
    await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'subscription.active',
        timestamp: isoAtOffsetDays(-2),
        data: dodoState.subscriptions.sub_1,
      },
      'evt_starter_active'
    );
    assert.equal((await billing.readEntitlement(db.client, USER_ID)).plan, 'Starter');
    assert.equal(db.tables.credit_accounts[0].subscription_credits, '100.00000000');

    // Preview & Change-Plan HTTP contracts
    const preview = await dodoClient.previewChangePlan({
      subscriptionId: 'sub_1',
      productId: 'pdt_pro_monthly',
      prorationBillingMode: 'prorated_immediately',
    });
    assert.equal(preview.immediate_charge.summary.total_amount, 1000);

    const changeResp = await dodoClient.changePlan({
      subscriptionId: 'sub_1',
      productId: 'pdt_pro_monthly',
      prorationBillingMode: 'prorated_immediately',
      collectViaPaymentLink: true,
      cancelOlderPaymentLink: true,
      effectiveAt: 'immediately',
      returnUrl: 'https://mavly.app/?payment=return&attemptId=att_upgrade_1',
      idempotencyKey: 'idem_upg_1',
    });
    assert.ok(changeResp.payment_link, 'payment link returned for upgrade');
    const cpReq = capturedRequests.find((r) => r.path === '/subscriptions/sub_1/change-plan');
    assert.equal(cpReq?.body.on_payment_failure, 'prevent_change');
    assert.equal(cpReq?.body.collect_via_payment_link, true);

    // Pending plan change does NOT switch Starter to Pro before payment settles
    await db.client.rpc('record_checkout_session_v2', {
      p_provider: 'dodo',
      p_session_id: 'pay_upgrade_link_pending',
      p_user_id: USER_ID,
      p_user_email: USER_EMAIL,
      p_plan: 'Pro',
      p_billing_cycle: 'monthly',
      p_amount_minor: 1000,
      p_currency: 'USD',
      p_attempt_id: 'att_upgrade_pending',
      p_checkout_kind: 'plan_change',
      p_product_id: 'pdt_pro_monthly',
      p_checkout_url: changeResp.payment_link,
      p_target_subscription_id: 'sub_1',
    });
    const pendingUpgradeCheck = await billing.verifyCheckoutAttemptStatus(db.client, USER_ID, {
      attemptId: 'att_upgrade_pending',
    });
    assert.equal(pendingUpgradeCheck.status, 'processing');
    assert.equal((await billing.readEntitlement(db.client, USER_ID)).plan, 'Starter');

    // Scenario D: Failed upgrade payment leaves user on Starter with 100 credits
    await db.client.rpc('record_checkout_session_v2', {
      p_provider: 'dodo',
      p_session_id: 'pay_upgrade_failed',
      p_user_id: USER_ID,
      p_user_email: USER_EMAIL,
      p_plan: 'Pro',
      p_billing_cycle: 'monthly',
      p_amount_minor: 1000,
      p_currency: 'USD',
      p_attempt_id: 'att_upgrade_failed',
      p_checkout_kind: 'plan_change',
      p_product_id: 'pdt_pro_monthly',
      p_target_subscription_id: 'sub_1',
    });
    const failedCheck = await billing.verifyCheckoutAttemptStatus(db.client, USER_ID, {
      attemptId: 'att_upgrade_failed',
    });
    assert.equal(failedCheck.status, 'failed');
    assert.equal((await billing.readEntitlement(db.client, USER_ID)).plan, 'Starter');
    assert.equal(db.tables.credit_accounts[0].subscription_credits, '100.00000000');

    // Scenario C + G: Successful upgrade payment in INR + GST -> Pro plan + differential +50 credits (total 150, NEVER 250)
    await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'payment.succeeded',
        timestamp: isoAtOffsetDays(0),
        data: dodoState.payments.pay_upgrade_inr_succeeded,
      },
      'evt_pay_inr_gst'
    );
    dodoState.subscriptions.sub_1 = {
      ...dodoState.subscriptions.sub_1,
      product_id: 'pdt_pro_monthly',
      recurring_pre_tax_amount: 2900,
      previous_billing_date: isoAtOffsetDays(0),
      next_billing_date: isoAtOffsetDays(28),
    };
    await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'subscription.plan_changed',
        timestamp: new Date(nowMs + 1000).toISOString(),
        data: dodoState.subscriptions.sub_1,
      },
      'evt_pro_plan_changed'
    );
    // Out-of-order/duplicate redelivery must not add more credits
    await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'subscription.active',
        timestamp: new Date(nowMs + 2000).toISOString(),
        data: dodoState.subscriptions.sub_1,
      },
      'evt_pro_active_dup'
    );

    assert.equal((await billing.readEntitlement(db.client, USER_ID)).plan, 'Pro');
    const proUpgradeGrants = db.tables.credit_transactions.filter(
      (t) => t.transaction_type === 'subscription_grant' && t.description === 'Pro Plan Upgrade — Subscription Allocation'
    );
    assert.equal(
      proUpgradeGrants.length,
      1,
      'mid-cycle Starter->Pro upgrade must issue exactly ONE Pro upgrade grant (never double-granted)'
    );
    assert.equal(proUpgradeGrants[0].mavly_credits, '150.00000000');

    // Scenario I: CreditEngine.readSummary returns accurate non-zero periodAllocatedCredits (100 Starter + 150 Pro = 250, never 0 and never double-granted 400)
    const engine = new CreditEngine({
      settings: config.credits,
      admin: db.client,
      db: db.client,
      active: true,
      configError: null,
    });
    const summaryRes = await engine.readSummary(USER_ID);
    assert.equal(summaryRes.ok, true);
    if (summaryRes.ok) {
      assert.equal(summaryRes.summary.planName, 'Pro');
      assert.equal(summaryRes.summary.periodAllocatedCredits, '250.00000000');
    }

    // Verify INR GST tax details saved on mavly_payments
    const inrPay = db.tables.mavly_payments.find(
      (p) => p.provider_payment_id === 'pay_upgrade_inr_succeeded'
    );
    assert.equal(inrPay?.currency, 'INR');
    assert.equal(inrPay?.tax_minor, 30432);
    assert.equal(inrPay?.subtotal_minor, 199500 - 30432);

    // Scenario E: Pro -> Agency upgrade in same cycle issues Agency allocation (260) once
    dodoState.subscriptions.sub_1 = {
      ...dodoState.subscriptions.sub_1,
      product_id: 'pdt_agency_monthly',
      recurring_pre_tax_amount: 5900,
      previous_billing_date: new Date(nowMs + 3000).toISOString(),
      next_billing_date: isoAtOffsetDays(28),
    };
    await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'subscription.plan_changed',
        timestamp: new Date(nowMs + 4000).toISOString(),
        data: dodoState.subscriptions.sub_1,
      },
      'evt_agency_upgrade'
    );
    assert.equal((await billing.readEntitlement(db.client, USER_ID)).plan, 'Agency');
    assert.equal(db.tables.credit_accounts[0].subscription_credits, '260.00000000');

    // Scenario F: Downgrade Agency -> Starter grants 0 extra credits (no clawback)
    dodoState.subscriptions.sub_1 = {
      ...dodoState.subscriptions.sub_1,
      product_id: 'pdt_starter_monthly',
      recurring_pre_tax_amount: 1900,
      previous_billing_date: new Date(nowMs + 5000).toISOString(),
      next_billing_date: isoAtOffsetDays(28),
    };
    await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'subscription.plan_changed',
        timestamp: new Date(nowMs + 6000).toISOString(),
        data: dodoState.subscriptions.sub_1,
      },
      'evt_starter_downgrade'
    );
    assert.equal((await billing.readEntitlement(db.client, USER_ID)).plan, 'Starter');
    assert.equal(db.tables.credit_accounts[0].subscription_credits, '260.00000000');

    // Genuine renewal (> 28 days later) grants Starter monthly allowance (100) cleanly
    dodoState.subscriptions.sub_1 = {
      ...dodoState.subscriptions.sub_1,
      product_id: 'pdt_starter_monthly',
      recurring_pre_tax_amount: 1900,
      previous_billing_date: isoAtOffsetDays(28),
      next_billing_date: isoAtOffsetDays(58),
    };
    await billing.handleVerifiedEvent(
      db.client,
      {
        type: 'subscription.renewed',
        timestamp: isoAtOffsetDays(28),
        data: dodoState.subscriptions.sub_1,
      },
      'evt_starter_renewal'
    );
    assert.equal(db.tables.credit_accounts[0].subscription_credits, '100.00000000');
  } finally {
    await new Promise<void>((resolve) => mockDodoServer.close(() => resolve()));
  }
});
