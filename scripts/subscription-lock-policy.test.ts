/**
 * One-active-subscription policy — end-to-end regression suite.
 *
 * 27 numbered scenarios cover:
 *   * active subscribers are locked out of every subscription purchase /
 *     upgrade / downgrade / cycle switch / legacy change-plan route;
 *   * scheduled cancellation does not unlock plans early, expiry does;
 *   * concurrent checkouts cannot create two active subscriptions;
 *   * rejected requests never create sessions, entitlements or credits;
 *   * all six credit packs remain purchasable while a plan is active;
 *   * verified initial/renewal/credit-pack webhooks work, duplicates and
 *     failed/unverified payments never double-grant;
 *   * frontend locking UI/modal copy and frozen legal pages remain intact.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { createBillingRouter } from '../server/routes/billingRouter.ts';
import { BillingService, type BillingCreditEngine } from '../server/payments/billingService.ts';
import { resolveDodoConfig, type ServerConfig } from '../server/config.ts';
import { resolveVercelConfig } from '../server/vercel/config.ts';
import { resolveGitHubConfig } from '../server/github/config.ts';
import { resolveCloudflareConfig } from '../server/cloudflare/config.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';
import { resolveReferralConfig } from '../server/referrals/config.ts';
import {
  MAVLY_CREDIT_PACKS,
  MAVLY_CREDIT_PACK_IDS,
} from '../server/payments/creditPacks.ts';
import { MAVLY_PLANS } from '../server/payments/plans.ts';
import {
  ACTIVE_SUBSCRIPTION_LOCKED_CODE,
  ACTIVE_SUBSCRIPTION_LOCKED_MESSAGE,
  hasBlockingSubscriptionState,
  rowBlocksSubscriptionPurchase,
  resetSubscriptionCheckoutLocksForTests,
} from '../server/payments/subscriptionLock.ts';
import { verifyDodoWebhookSignature } from '../server/payments/dodoWebhooks.ts';

type Row = Record<string, unknown>;

const USER_ID = '11111111-1111-4111-8111-111111111111';
const USER_EMAIL = 'lock-policy@example.test';
const ACCESS_TOKEN = 'test-access-token';
const LOCK_CODE = ACTIVE_SUBSCRIPTION_LOCKED_CODE;
const LOCK_MESSAGE = ACTIVE_SUBSCRIPTION_LOCKED_MESSAGE;

interface StubState {
  subscriptions: Row[];
  entitlements: Row[];
  customers: Row[];
  checkoutSessions: Row[];
  creditPackSessions: Row[];
  payments: Row[];
  dodoRequests: Array<{ method: string; path: string; body: Row }>;
  checkoutDelayMs: number;
  checkoutCounter: number;
}

function makeState(): StubState {
  return {
    subscriptions: [],
    entitlements: [],
    customers: [],
    checkoutSessions: [],
    creditPackSessions: [],
    payments: [],
    dodoRequests: [],
    checkoutDelayMs: 0,
    checkoutCounter: 0,
  };
}

function seedSubscription(
  state: StubState,
  opts: {
    plan: 'Starter' | 'Pro' | 'Agency';
    cycle?: 'monthly' | 'yearly';
    status?: string;
    periodEnd?: string;
    cancelAtNext?: boolean;
    entitlementOnly?: boolean;
  }
) {
  const cycle = opts.cycle ?? 'monthly';
  const status = opts.status ?? 'active';
  const periodEnd = opts.periodEnd ?? new Date(Date.now() + 20 * 24 * 3600_000).toISOString();
  const key = opts.plan.toLowerCase();
  if (!opts.entitlementOnly) {
    state.subscriptions.push({
      provider_subscription_id: `sub_${key}_1`,
      user_id: USER_ID,
      plan: opts.plan,
      status,
      billing_cycle: cycle,
      provider_product_id: `pdt_${key}_${cycle}`,
      current_period_end: periodEnd,
      cancel_at_next_billing_date: opts.cancelAtNext === true,
    });
  }
  state.entitlements.push({
    mavly_user_id: USER_ID,
    plan: opts.plan,
    status,
    provider: 'dodo',
    provider_subscription_id: opts.entitlementOnly ? null : `sub_${key}_1`,
    billing_cycle: cycle,
    current_period_end: periodEnd,
    cancel_at_next_billing_date: opts.cancelAtNext === true,
  });
}

function makeSupabaseStub(state: StubState) {
  return http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    res.setHeader('Content-Type', 'application/json');

    if (path === '/auth/v1/user') {
      res.end(
        JSON.stringify({
          id: USER_ID,
          email: USER_EMAIL,
          aud: 'authenticated',
          role: 'authenticated',
        })
      );
      return;
    }

    if (req.method === 'GET' && path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length);
      const accept = String(req.headers.accept ?? '');
      const wantsObject = accept.includes('vnd.pgrst.object+json');
      const rows =
        table === 'mavly_subscriptions'
          ? state.subscriptions
          : table === 'mavly_billing_entitlements'
            ? state.entitlements
            : table === 'mavly_dodo_customers'
              ? state.customers
              : table === 'mavly_checkout_sessions'
                ? state.checkoutSessions
                : table === 'mavly_payments'
                  ? state.payments
                  : [];
      res.end(JSON.stringify(wantsObject ? (rows[0] ?? null) : rows));
      return;
    }

    if (req.method === 'POST' && path.startsWith('/rest/v1/rpc/')) {
      const fn = path.slice('/rest/v1/rpc/'.length);
      const body = raw ? (JSON.parse(raw) as Row) : {};
      if (fn === 'record_checkout_session_v2') {
        state.checkoutSessions.push({
          id: `cs_${state.checkoutSessions.length + 1}`,
          provider_subscription_id: body.p_target_subscription_id ?? null,
          mavly_user_id: body.p_user_id ?? null,
          plan: body.p_plan ?? null,
          billing_cycle: body.p_billing_cycle ?? null,
          checkout_kind: body.p_checkout_kind ?? null,
          product_id: body.p_product_id ?? null,
          amount_minor: body.p_amount_minor ?? null,
          status: 'pending',
        });
      } else if (fn === 'record_credit_pack_purchase_v2') {
        state.creditPackSessions.push({
          provider_session_id: body.p_session_id ?? null,
          mavly_user_id: body.p_user_id ?? null,
          pack_id: body.p_pack_id ?? null,
          credits: body.p_credits ?? null,
          amount_minor: body.p_amount_minor ?? null,
          product_id: body.p_product_id ?? null,
        });
      }
      res.end(JSON.stringify({ data: null, error: null }));
      return;
    }

    if (req.method === 'PATCH' && path.startsWith('/rest/v1/')) {
      res.end(JSON.stringify([]));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ message: 'not found' }));
  });
}

function makeDodoStub(state: StubState) {
  return http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? (JSON.parse(raw) as Row) : {};
    const path = (req.url ?? '/').split('?')[0];
    state.dodoRequests.push({ method: req.method ?? 'GET', path, body });
    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'GET' && path.startsWith('/products/')) {
      const id = path.slice('/products/'.length);
      const price = id.includes('agency')
        ? 5900
        : id.includes('pro')
          ? 2900
          : id.includes('starter')
            ? 1900
            : 500;
      res.end(
        JSON.stringify({
          product_id: id,
          is_recurring: !id.includes('credit') && !id.includes('pack'),
          price_detail: { price, currency: 'USD', type: 'subscription' },
        })
      );
      return;
    }

    if (req.method === 'POST' && path === '/checkouts') {
      if (state.checkoutDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, state.checkoutDelayMs));
      }
      state.checkoutCounter += 1;
      const id = `cks_${state.checkoutCounter}`;
      res.end(
        JSON.stringify({
          session_id: id,
          checkout_url: `https://test.checkout.dodopayments.com/${id}`,
        })
      );
      return;
    }

    if (req.method === 'POST' && path.endsWith('/change-plan/preview')) {
      res.end(
        JSON.stringify({
          immediate_charge: {
            summary: {
              currency: 'USD',
              total_amount: 0,
              tax: 0,
              settlement_amount: 0,
              settlement_currency: 'USD',
            },
          },
        })
      );
      return;
    }

    if (req.method === 'POST' && path.endsWith('/change-plan')) {
      res.end(JSON.stringify({ subscription_id: 'sub_should_not_change', status: 'active' }));
      return;
    }

    if (req.method === 'GET' && path.startsWith('/subscriptions/')) {
      const id = path.slice('/subscriptions/'.length);
      const existing = state.subscriptions.find(
        (r) => r.provider_subscription_id === id
      );
      res.end(
        JSON.stringify(
          existing
            ? {
                subscription_id: id,
                status: existing.status,
                product_id: existing.provider_product_id,
                currency: 'USD',
                recurring_pre_tax_amount: 1900,
                previous_billing_date: new Date(Date.now() - 2 * 24 * 3600_000).toISOString(),
                next_billing_date: existing.current_period_end,
                created_at: new Date(Date.now() - 2 * 24 * 3600_000).toISOString(),
                customer: { customer_id: 'cus_1', email: USER_EMAIL },
                metadata: { mavly_user_id: USER_ID },
              }
            : {}
        )
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ message: 'not found' }));
  });
}

function makeConfig(supabaseUrl: string, dodoUrl: string): ServerConfig {
  const baseDodo = resolveDodoConfig(false);
  return {
    port: 0,
    isProd: false,
    hmacSecret: 'test-hmac-secret-minimum-32-characters-long',
    totalumApiKey: '',
    totalumBaseUrl: 'https://example.invalid',
    supabaseUrl,
    supabaseAnonKey: 'anon-key',
    supabaseServiceRoleKey: 'service-role-key',
    supabaseAuthHookSecret: '',
    dodo: {
      ...baseDodo,
      apiKey: 'dodo_test_key',
      webhookKey: 'whsec_dGVzdC1zdGFuZGFyZC13ZWJob29rLXNlY3JldA==',
      environment: 'test_mode',
      baseUrl: dodoUrl,
      productIds: {
        starter: 'pdt_starter_monthly',
        pro: 'pdt_pro_monthly',
        agency: 'pdt_agency_monthly',
      },
      yearlyProductIds: {
        starter: 'pdt_starter_yearly',
        pro: 'pdt_pro_yearly',
        agency: 'pdt_agency_yearly',
      },
      creditPackProductIds: {
        mini: 'pdt_credit_mini',
        basic: 'pdt_credit_basic',
        growth: 'pdt_credit_growth',
        pro: 'pdt_credit_pro',
        business: 'pdt_credit_business',
        enterprise: 'pdt_credit_enterprise',
      },
      successUrl: 'http://localhost:5173/dashboard/settings/billing',
      cancelUrl: 'http://localhost:5173/dashboard/pricing',
    },
    credits: resolveCreditEngineSettings({}),
    referrals: { ...resolveReferralConfig(false), rewardsEnabled: false },
    vercel: resolveVercelConfig({}),
    github: resolveGitHubConfig({}),
    cloudflare: resolveCloudflareConfig({}),
  } as ServerConfig;
}

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

async function withServer<T>(
  state: StubState,
  fn: (
    baseUrl: string,
    context: { supabase: http.Server; dodo: http.Server }
  ) => Promise<T>
): Promise<T> {
  resetSubscriptionCheckoutLocksForTests();
  const supabase = makeSupabaseStub(state);
  const dodo = makeDodoStub(state);
  const supabaseUrl = await listen(supabase);
  const dodoUrl = await listen(dodo);

  const app = express();
  app.use(express.json());
  app.use('/api/billing', createBillingRouter(makeConfig(supabaseUrl, dodoUrl)));
  const appServer = http.createServer(app);
  const baseUrl = await listen(appServer);

  try {
    return await fn(baseUrl, { supabase, dodo });
  } finally {
    await new Promise<void>((r) => appServer.close(() => r()));
    await new Promise<void>((r) => supabase.close(() => r()));
    await new Promise<void>((r) => dodo.close(() => r()));
    resetSubscriptionCheckoutLocksForTests();
  }
}

async function postJson(
  baseUrl: string,
  path: string,
  payload: Row
): Promise<{ status: number; body: Row }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ACCESS_TOKEN}`,
    },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: (await res.json()) as Row };
}

function assertLocked(res: { status: number; body: Row }) {
  assert.equal(res.status, 409);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, LOCK_CODE);
  assert.equal(res.body.message, LOCK_MESSAGE);
  const errors = res.body.errors as Row;
  assert.equal(errors.errorCode, LOCK_CODE);
  assert.equal(errors.errorMessage, LOCK_MESSAGE);
  assert.equal(res.body.data, null);
}

/* -------------------------------------------------------------------------- */
/* In-memory DB + credit wallet for verified webhook scenarios                */
/* -------------------------------------------------------------------------- */

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

function makeWebhookDb() {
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

  const matches = (row: Row, filters: Array<[string, unknown]>, nulls: string[]) =>
    filters.every(([column, value]) => row[column] === value) &&
    nulls.every((column) => row[column] === null || row[column] === undefined);

  const makeQuery = (tableName: string) => {
    const filters: Array<[string, unknown]> = [];
    const nulls: string[] = [];
    let limitCount: number | null = null;
    let updatePatch: Row | null = null;
    let orderDesc = false;

    const run = (): Row[] => {
      let rows = [...(tables[tableName] ?? [])].filter((r) => matches(r, filters, nulls));
      if (orderDesc) rows = rows.reverse();
      if (updatePatch) {
        for (const r of rows) Object.assign(r, updatePatch);
      }
      if (limitCount !== null) rows = rows.slice(0, limitCount);
      return rows;
    };

    const q = {
      select: () => q,
      eq: (col: string, val: unknown) => {
        filters.push([col, val]);
        return q;
      },
      is: (col: string, val: unknown) => {
        if (val === null) nulls.push(col);
        return q;
      },
      order: (_col: string, opts?: { ascending?: boolean }) => {
        orderDesc = opts?.ascending === false;
        return q;
      },
      limit: (n: number) => {
        limitCount = n;
        return q;
      },
      update: (patch: Row) => {
        updatePatch = patch;
        return q;
      },
      maybeSingle: async () => {
        const rows = run();
        return { data: rows[0] ?? null, error: null };
      },
      then: (resolve: (v: { data: Row[]; error: null }) => void) =>
        resolve({ data: run(), error: null }),
    };
    return q;
  };

  const client = {
    from: (name: string) => makeQuery(name),
    rpc: async (fn: string, args: Row) => {
      if (fn === 'record_provider_event') {
        const exists = tables.mavly_payment_provider_events.some(
          (r) => r.provider_event_id === args.p_event_id
        );
        if (exists) return { data: false, error: null };
        tables.mavly_payment_provider_events.push({
          provider: args.p_provider,
          provider_event_id: args.p_event_id,
          event_type: args.p_event_type,
          payload: args.p_payload,
          processed_at: null,
        });
        return { data: true, error: null };
      }
      if (fn === 'finish_provider_event') {
        const row = tables.mavly_payment_provider_events.find(
          (r) => r.provider_event_id === args.p_event_id
        );
        if (row && args.p_error === null) row.processed_at = new Date().toISOString();
        return { data: null, error: null };
      }
      if (fn === 'upsert_provider_subscription') {
        const existing = tables.mavly_subscriptions.find(
          (r) => r.provider_subscription_id === args.p_subscription_id
        );
        const nextRow: Row = {
          provider_subscription_id: args.p_subscription_id,
          user_id: args.p_user_id,
          plan: args.p_plan,
          status: args.p_status,
          currency: args.p_currency,
          amount_minor: args.p_amount_minor,
          current_period_start: args.p_period_start,
          current_period_end: args.p_period_end,
          billing_cycle: args.p_billing_cycle,
          provider_product_id: args.p_product_id,
          last_provider_event_at: args.p_event_at,
        };
        if (existing) Object.assign(existing, nextRow);
        else tables.mavly_subscriptions.push(nextRow);
        return { data: nextRow, error: null };
      }
      if (fn === 'apply_billing_entitlement') {
        const existing = tables.mavly_billing_entitlements.find(
          (r) => r.mavly_user_id === args.p_user_id
        );
        const nextRow: Row = {
          mavly_user_id: args.p_user_id,
          plan: args.p_plan,
          status: args.p_status,
          provider: args.p_provider,
          provider_subscription_id: args.p_subscription_id,
          provider_customer_id: args.p_customer_id,
          billing_cycle: args.p_billing_cycle,
          current_period_start: args.p_period_start,
          current_period_end: args.p_period_end,
          cancel_at_next_billing_date: args.p_cancel_at_next_billing_date,
        };
        if (existing) Object.assign(existing, nextRow);
        else tables.mavly_billing_entitlements.push(nextRow);
        return { data: nextRow, error: null };
      }
      if (fn === 'record_provider_payment') {
        const existing = tables.mavly_payments.find(
          (r) => r.provider_payment_id === args.p_provider_payment_id
        );
        const nextRow: Row = {
          provider_payment_id: args.p_provider_payment_id,
          user_id: args.p_user_id,
          plan: args.p_plan,
          amount_minor: args.p_amount_minor,
          currency: args.p_currency,
          status: args.p_status,
          provider_subscription_id: args.p_subscription_id,
        };
        if (existing) Object.assign(existing, nextRow);
        else tables.mavly_payments.push(nextRow);
        return { data: nextRow, error: null };
      }
      if (fn === 'complete_credit_pack_purchase') {
        const row = tables.mavly_credit_pack_purchases.find(
          (r) => r.provider_session_id === args.p_session_id
        );
        if (row) {
          row.status = 'completed';
          row.provider_payment_id = args.p_payment_id;
          row.granted_at = new Date().toISOString();
        }
        return { data: null, error: null };
      }
      if (
        fn === 'link_dodo_customer' ||
        fn === 'grant_pack_credits' ||
        fn === 'update_provider_payment_details'
      ) {
        return { data: null, error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${fn}` } };
    },
  };

  return { client: client as never, tables };
}

function makeWallet() {
  let subscriptionBalance = 0;
  let purchasedBalance = 0;
  const seenKeys = new Set<string>();
  const grants: Array<{
    key: string;
    source: 'subscription' | 'purchased';
    amount: string;
  }> = [];

  const engine: BillingCreditEngine = {
    grantSubscriptionCredits: async (input) => {
      if (seenKeys.has(input.idempotencyKey)) return { ok: true, granted: false };
      seenKeys.add(input.idempotencyKey);
      subscriptionBalance += Number(input.amount);
      grants.push({
        key: input.idempotencyKey,
        source: 'subscription',
        amount: input.amount,
      });
      return { ok: true, granted: true };
    },
    grantPurchasedCredits: async (input) => {
      if (seenKeys.has(input.idempotencyKey)) return { ok: true, granted: false };
      seenKeys.add(input.idempotencyKey);
      purchasedBalance += Number(input.amount);
      grants.push({
        key: input.idempotencyKey,
        source: 'purchased',
        amount: input.amount,
      });
      return { ok: true, granted: true };
    },
  };

  return {
    engine,
    grants,
    getSubscriptionBalance: () => subscriptionBalance,
    getPurchasedBalance: () => purchasedBalance,
  };
}

function makeWebhookService() {
  const db = makeWebhookDb();
  const wallet = makeWallet();
  const service = new BillingService(makeConfig('', 'https://example.invalid'), {
    logger: silentLogger,
    creditEngine: wallet.engine,
  });
  return { db, wallet, service };
}

function subscriptionActiveEvent(
  overrides: {
    type?: string;
    subscriptionId?: string;
    productId?: string;
    periodStart?: string;
    periodEnd?: string;
    status?: string;
    totalAmount?: number;
  } = {}
) {
  return {
    type: overrides.type ?? 'subscription.active',
    timestamp: overrides.periodStart ?? '2026-12-01T10:00:00.000Z',
    data: {
      subscription_id: overrides.subscriptionId ?? 'sub_policy_1',
      status: overrides.status ?? 'active',
      product_id: overrides.productId ?? 'pdt_pro_monthly',
      customer_id: 'cus_policy_1',
      previous_billing_date: overrides.periodStart ?? '2026-12-01T10:00:00.000Z',
      next_billing_date: overrides.periodEnd ?? '2027-01-01T10:00:00.000Z',
      metadata: { mavly_user_id: USER_ID, mavly_plan: 'pro' },
    },
  };
}

/* ========================================================================== */
/* 27 scenarios                                                                */
/* ========================================================================== */

test('1. Fresh user can start a paid checkout and client price/credit fields are ignored', async () => {
  const state = makeState();
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'starter',
      cycle: 'monthly',
      amountMinor: 1,
      amount: 0,
      credits: 999999,
      status: 'active',
      productId: 'pdt_tampered',
    });
    assert.equal(res.status, 200);
    const data = res.body.data as Row;
    assert.equal(data.plan, 'starter');
    assert.equal(data.amountMinor, MAVLY_PLANS.starter.monthlyMinor);
    assert.equal(data.currency, 'USD');
    assert.equal(state.dodoRequests.filter((r) => r.path === '/checkouts').length, 1);
    const checkoutCall = state.dodoRequests.find((r) => r.path === '/checkouts');
    const cart = checkoutCall?.body.product_cart as Row[];
    assert.equal(cart?.[0]?.product_id, 'pdt_starter_monthly');
    assert.equal(checkoutCall?.body.amount, undefined);
    assert.equal(checkoutCall?.body.amount_minor, undefined);
    assert.equal(state.subscriptions.length, 0, 'checkout alone never activates a subscription');
  });
});

test('2. Fresh user can start yearly Pro checkout with the configured yearly product', async () => {
  const state = makeState();
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'pro',
      cycle: 'yearly',
    });
    assert.equal(res.status, 200);
    const data = res.body.data as Row;
    assert.equal(data.billingCycle, 'yearly');
    assert.equal(data.amountMinor, MAVLY_PLANS.pro.yearlyMinor);
    const checkoutCall = state.dodoRequests.find((r) => r.path === '/checkouts');
    const cart = checkoutCall?.body.product_cart as Row[];
    assert.equal(cart?.[0]?.product_id, 'pdt_pro_yearly');
  });
});

test('3. Active Starter cannot checkout Pro (exact 409, no provider call/session/entitlement/credits)', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Starter' });
  const beforeSubs = JSON.stringify(state.subscriptions);
  const beforeEnts = JSON.stringify(state.entitlements);
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.checkoutSessions.length, 0);
    assert.equal(JSON.stringify(state.subscriptions), beforeSubs);
    assert.equal(JSON.stringify(state.entitlements), beforeEnts);
  });
});

test('4. Active Starter cannot checkout Agency', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Starter' });
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'agency',
      cycle: 'monthly',
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.checkoutSessions.length, 0);
  });
});

test('5. Active Starter cannot switch billing cycle (monthly -> yearly)', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Starter', cycle: 'monthly' });
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'starter',
      cycle: 'yearly',
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
  });
});

test('6. Active Starter cannot open a duplicate same-plan checkout', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Starter' });
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'starter',
      cycle: 'monthly',
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.subscriptions.length, 1);
  });
});

test('7. Active Pro cannot downgrade to Starter (no $0 immediate switch)', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Pro' });
  await withServer(state, async (baseUrl) => {
    const [checkoutRes, changeRes] = await Promise.all([
      postJson(baseUrl, '/api/billing/checkout', { plan: 'starter', cycle: 'monthly' }),
      postJson(baseUrl, '/api/billing/change-plan', { plan: 'starter', cycle: 'monthly' }),
    ]);
    assertLocked(checkoutRes);
    assertLocked(changeRes);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.subscriptions[0].plan, 'Pro');
    assert.equal(state.entitlements[0].plan, 'Pro');
  });
});

test('8. Active Agency cannot downgrade to Pro', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Agency' });
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.subscriptions[0].plan, 'Agency');
  });
});

test('9. /change-plan rejects active subscribers with lock and never records sessions', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Pro' });
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'agency',
      cycle: 'yearly',
      preview: {
        previewedAt: new Date().toISOString(),
        totalAmountMinor: 0,
        currency: 'USD',
        prorationBillingMode: 'prorated_immediately_keep_cycle',
      },
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.checkoutSessions.length, 0);
    assert.equal(state.entitlements[0].plan, 'Pro');
  });
});

test('10. /change-plan/preview rejects active subscribers with lock before Dodo', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Starter' });
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.checkoutSessions.length, 0);
  });
});

test('11. Trialing subscription also locks all other plans', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Starter', status: 'trialing' });
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'agency',
      cycle: 'monthly',
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
  });
});

test('12. Entitlement-only active plan (missing subscription row) still locks', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Pro', entitlementOnly: true });
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'agency',
      cycle: 'monthly',
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.subscriptions.length, 0);
  });
});

test('13. Scheduled cancellation (cancel_at_next_billing_date) does NOT unlock plans', async () => {
  const state = makeState();
  seedSubscription(state, {
    plan: 'Starter',
    status: 'active',
    cancelAtNext: true,
  });
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
  });
});

test('14. Cancelled status with unexpired paid period still locks', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Pro', status: 'cancelled' });
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'agency',
      cycle: 'monthly',
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.subscriptions.length, 1);
  });
});

test('15. After current_period_end expires a new plan can be purchased', async () => {
  const state = makeState();
  const pastEnd = new Date(Date.now() - 24 * 3600_000).toISOString();
  seedSubscription(state, {
    plan: 'Starter',
    status: 'active',
    periodEnd: pastEnd,
  });
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assert.equal(res.status, 200);
    assert.equal((res.body.data as Row).plan, 'pro');
    assert.equal(state.dodoRequests.filter((r) => r.path === '/checkouts').length, 1);
  });
});

test('16. Cancelled + past period end also allows selecting a new plan', async () => {
  const state = makeState();
  const pastEnd = new Date(Date.now() - 24 * 3600_000).toISOString();
  seedSubscription(state, {
    plan: 'Starter',
    status: 'cancelled',
    periodEnd: pastEnd,
    cancelAtNext: true,
  });
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'agency',
      cycle: 'monthly',
    });
    assert.equal(res.status, 200);
    assert.equal((res.body.data as Row).plan, 'agency');
  });
});

test('17. Concurrent checkouts allow only one request and never create two active subscriptions', async () => {
  const state = makeState();
  state.checkoutDelayMs = 200;
  await withServer(state, async (baseUrl) => {
    const [first, second] = await Promise.all([
      postJson(baseUrl, '/api/billing/checkout', {
        plan: 'pro',
        cycle: 'monthly',
        attemptId: 'race_a',
      }),
      postJson(baseUrl, '/api/billing/checkout', {
        plan: 'agency',
        cycle: 'monthly',
        attemptId: 'race_b',
      }),
    ]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);
    const rejected = first.status === 409 ? first : second;
    assertLocked(rejected);
    assert.equal(
      state.dodoRequests.filter((r) => r.path === '/checkouts').length,
      1,
      'only one provider checkout session may be created'
    );
    assert.equal(state.checkoutSessions.length, 1);
  });
});

test('18. Rejected subscription requests never mutate existing entitlement or create credits', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Pro', status: 'active' });
  const beforeEntitlement = JSON.stringify(state.entitlements[0]);
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/checkout', {
      plan: 'agency',
      cycle: 'yearly',
    });
    assertLocked(res);
    assert.equal(JSON.stringify(state.entitlements[0]), beforeEntitlement);
    assert.equal(state.checkoutSessions.length, 0);
    assert.equal(state.creditPackSessions.length, 0);
    assert.equal(state.dodoRequests.length, 0);
  });
});

test('19. All six credit packs remain purchasable while a subscription is active', async () => {
  const state = makeState();
  seedSubscription(state, { plan: 'Starter' });
  await withServer(state, async (baseUrl) => {
    for (const packId of MAVLY_CREDIT_PACK_IDS) {
      const res = await postJson(baseUrl, '/api/billing/credit-packs/checkout', {
        packId,
        attemptId: `pack_${packId}`,
      });
      assert.equal(res.status, 200, `credit pack ${packId} should be purchasable`);
      const data = res.body.data as Row;
      assert.equal(data.packId, packId);
      assert.equal(data.priceMinor, MAVLY_CREDIT_PACKS[packId].priceMinor);
      assert.equal(data.credits, MAVLY_CREDIT_PACKS[packId].credits);
    }
    assert.equal(state.creditPackSessions.length, MAVLY_CREDIT_PACK_IDS.length);
    assert.equal(
      state.dodoRequests.filter((r) => r.path === '/checkouts').length,
      MAVLY_CREDIT_PACK_IDS.length
    );
    assert.equal(state.subscriptions.length, 1);
  });
});

test('20. Credit pack catalog prices/credits and plan catalog prices/credits are unchanged', () => {
  const expectedPacks: Record<string, { priceMinor: number; credits: number }> = {
    mini: { priceMinor: 500, credits: 20 },
    basic: { priceMinor: 1000, credits: 40 },
    growth: { priceMinor: 2500, credits: 100 },
    pro: { priceMinor: 5000, credits: 200 },
    business: { priceMinor: 9500, credits: 400 },
    enterprise: { priceMinor: 18500, credits: 800 },
  };
  for (const id of MAVLY_CREDIT_PACK_IDS) {
    assert.equal(MAVLY_CREDIT_PACKS[id].priceMinor, expectedPacks[id].priceMinor);
    assert.equal(MAVLY_CREDIT_PACKS[id].credits, expectedPacks[id].credits);
  }
  assert.equal(MAVLY_PLANS.starter.monthlyMinor, 1900);
  assert.equal(MAVLY_PLANS.starter.yearlyMinor, 18240);
  assert.equal(MAVLY_PLANS.starter.monthlyCredits, 100);
  assert.equal(MAVLY_PLANS.pro.monthlyMinor, 2900);
  assert.equal(MAVLY_PLANS.pro.yearlyMinor, 27840);
  assert.equal(MAVLY_PLANS.pro.monthlyCredits, 150);
  assert.equal(MAVLY_PLANS.agency.monthlyMinor, 5900);
  assert.equal(MAVLY_PLANS.agency.yearlyMinor, 56640);
  assert.equal(MAVLY_PLANS.agency.monthlyCredits, 260);
});

test('21. Legitimate verified initial payment grants the plan and allowance once', async () => {
  const { db, wallet, service } = makeWebhookService();
  const outcome = await service.handleVerifiedEvent(
    db.client,
    subscriptionActiveEvent({ productId: 'pdt_pro_monthly' }),
    'evt_initial_1'
  );
  assert.equal(outcome, 'applied');
  assert.equal(db.tables.mavly_subscriptions[0].plan, 'Pro');
  assert.equal(db.tables.mavly_billing_entitlements[0].plan, 'Pro');
  assert.equal(wallet.getSubscriptionBalance(), 150);
  assert.equal(wallet.grants.length, 1);
});

test('22. Renewal grants the next period allowance without duplicating the current period', async () => {
  const { db, wallet, service } = makeWebhookService();
  await service.handleVerifiedEvent(
    db.client,
    subscriptionActiveEvent(),
    'evt_renew_init'
  );
  const renewal = await service.handleVerifiedEvent(
    db.client,
    subscriptionActiveEvent({
      type: 'subscription.renewed',
      periodStart: '2027-01-01T10:00:00.000Z',
      periodEnd: '2027-02-01T10:00:00.000Z',
    }),
    'evt_renew_1'
  );
  assert.equal(renewal, 'applied');
  assert.equal(wallet.getSubscriptionBalance(), 300);
  assert.equal(wallet.grants.length, 2);
  assert.deepEqual(
    wallet.grants.map((g) => g.key),
    ['sub:sub_policy_1:2026-12-01', 'sub:sub_policy_1:2027-01-01']
  );
});

test('23. Duplicate verified webhook delivery never duplicates credits', async () => {
  const { db, wallet, service } = makeWebhookService();
  const event = subscriptionActiveEvent({ productId: 'pdt_agency_monthly' });
  const first = await service.handleVerifiedEvent(db.client, event, 'evt_dup_1');
  const second = await service.handleVerifiedEvent(db.client, event, 'evt_dup_1');
  assert.equal(first, 'applied');
  assert.equal(second, 'duplicate');
  assert.equal(wallet.getSubscriptionBalance(), 260);
  assert.equal(wallet.grants.length, 1);
});

test('24. Failed payment webhook grants no credits and keeps the active plan', async () => {
  const { db, wallet, service } = makeWebhookService();
  await service.handleVerifiedEvent(db.client, subscriptionActiveEvent(), 'evt_init_fail_base');
  const before = wallet.getSubscriptionBalance();
  const outcome = await service.handleVerifiedEvent(
    db.client,
    {
      type: 'payment.failed',
      timestamp: '2026-12-02T10:00:00.000Z',
      data: {
        payment_id: 'pay_fail_policy',
        status: 'failed',
        total_amount: 2900,
        currency: 'USD',
        subscription_id: 'sub_policy_1',
        customer_id: 'cus_policy_1',
      },
    },
    'evt_fail_1'
  );
  assert.equal(outcome, 'applied');
  assert.equal(wallet.getSubscriptionBalance(), before);
  assert.equal(wallet.grants.length, 1);
  assert.equal(db.tables.mavly_billing_entitlements[0].plan, 'Pro');
});

test('25. Unverified/tampered webhook signatures are rejected', () => {
  const body = JSON.stringify(subscriptionActiveEvent());
  const id = 'msg_policy_1';
  const ts = String(Math.floor(Date.now() / 1000));
  const unsigned = verifyDodoWebhookSignature({
    rawBody: body,
    webhookId: id,
    webhookTimestamp: ts,
    webhookSignature: '',
    secret: 'whsec_dGVzdC1zdGFuZGFyZC13ZWJob29rLXNlY3JldA==',
  });
  assert.equal(unsigned.ok, false);

  const key = Buffer.from('dGVzdC1zdGFuZGFyZC13ZWJob29rLXNlY3JldA==', 'base64');
  const signature = crypto
    .createHmac('sha256', key)
    .update(`${id}.${ts}.${body}`)
    .digest('base64');
  const tampered = verifyDodoWebhookSignature({
    rawBody: `${body} `,
    webhookId: id,
    webhookTimestamp: ts,
    webhookSignature: `v1,${signature}`,
    secret: 'whsec_dGVzdC1zdGFuZGFyZC13ZWJob29rLXNlY3JldA==',
  });
  assert.equal(tampered.ok, false);

  const valid = verifyDodoWebhookSignature({
    rawBody: body,
    webhookId: id,
    webhookTimestamp: ts,
    webhookSignature: `v1,${signature}`,
    secret: 'whsec_dGVzdC1zdGFuZGFyZC13ZWJob29rLXNlY3JldA==',
  });
  assert.equal(valid.ok, true);
});

test('26. Frontend locks non-current paid plans and shows the exact subscription modal', () => {
  const pricing = fs.readFileSync('src/components/PricingSection.tsx', 'utf8');
  const provider = fs.readFileSync(
    'src/components/billing/MavlyCheckoutProvider.tsx',
    'utf8'
  );

  assert.match(pricing, /hasActivePaidSub/);
  assert.match(pricing, /isLockedPlan/);
  assert.match(pricing, />\s*Current Plan\s*</);
  assert.match(pricing, /Lock/);
  assert.match(pricing, /disabled=\{\s*isCurrentTier \|\| isLockedPlan \|\| isCheckoutBusy/);
  assert.match(pricing, /Your subscription is active/);
  assert.match(
    pricing,
    /You have already purchased a subscription plan\. You cannot upgrade or switch to another plan while your current subscription is active\.\\n\\nYou can continue using your current plan and recharge additional credits whenever you need them\.\\n\\nYou can select a new subscription plan after your current billing period ends\./
  );
  assert.match(pricing, /Recharge Credits/);
  assert.match(pricing, /Got it/);
  assert.match(pricing, /\/dashboard\/credits/);
  assert.match(provider, /ACTIVE_SUBSCRIPTION_LOCKED/);
  assert.match(provider, /mavly:subscription-locked/);
});

test('27. Frozen legal pages are untouched and match the lock manifest SHA-256 hashes', () => {
  const expected: Record<string, string> = {
    'src/components/TermsPage.tsx':
      '3e617885c960a9418978b35056b66e912af4956eb50e1a788cc48f6b9c1fc0d5',
    'src/components/PrivacyPolicyPage.tsx':
      '3cbe0bbf2b5a0b4ac24fc101267c073fa7181dd7f8e11faa2a4086836739ac8f',
    'src/components/RefundPolicyPage.tsx':
      'ecb1c34b90b02c6b318bdea2021ff9e8f71cc4b43b1b7a93911a88b33349909e',
    'src/components/CookiePolicyPage.tsx':
      '9aad3d5adf17a6a57b91ff81217b9241060b736e582b86f8860c584f7d7b15d2',
    'src/components/AcceptableUsePage.tsx':
      '192dd38eab73d2d1bbd28fd2bff1105727a1b4cab7c743dc0c8c3e1ace2e145e',
  };
  const manifest = fs.readFileSync('docs/locks/legal-pages.lock.md', 'utf8');
  for (const [file, hash] of Object.entries(expected)) {
    assert.ok(manifest.includes(`/${file}`), `${file} must remain in lock manifest`);
    const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    assert.equal(actual, hash, `${file} must remain frozen`);
  }
});

/* ========================================================================== */
/* Pure helper coverage                                                        */
/* ========================================================================== */

test('subscription lock helper handles active/trialing/cancelled/expired states', () => {
  const future = new Date(Date.now() + 3600_000).toISOString();
  const past = new Date(Date.now() - 3600_000).toISOString();
  assert.equal(rowBlocksSubscriptionPurchase({ plan: 'Starter', status: 'active', current_period_end: future }), true);
  assert.equal(rowBlocksSubscriptionPurchase({ plan: 'Pro', status: 'trialing', current_period_end: future }), true);
  assert.equal(
    rowBlocksSubscriptionPurchase({
      plan: 'Pro',
      status: 'cancelled',
      current_period_end: future,
      cancel_at_next_billing_date: true,
    }),
    true
  );
  assert.equal(rowBlocksSubscriptionPurchase({ plan: 'Pro', status: 'cancelled', current_period_end: past }), false);
  assert.equal(rowBlocksSubscriptionPurchase({ plan: 'Pro', status: 'expired', current_period_end: future }), false);
  assert.equal(rowBlocksSubscriptionPurchase({ plan: 'Free', status: 'active', current_period_end: future }), false);
  assert.equal(
    hasBlockingSubscriptionState([], [{ plan: 'Starter', status: 'active', current_period_end: future }]),
    true
  );
});
