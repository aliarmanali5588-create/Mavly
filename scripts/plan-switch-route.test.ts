/**
 * Regression tests A–J for the one-active-subscription policy, driven through
 * the real HTTP route (POST /api/billing/checkout) rather than the service
 * layer.
 *
 * Once a paid plan is active, every other subscription checkout / plan change
 * must be rejected with HTTP 409 `ACTIVE_SUBSCRIPTION_LOCKED` before any
 * provider call, payment session, entitlement write or credit grant. Scheduled
 * cancellation does not unlock plans until the paid period ends.
 *
 * Supabase and Dodo are stubbed over HTTP so no network or database is needed.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { createBillingRouter } from '../server/routes/billingRouter.ts';
import { resolveDodoConfig, type ServerConfig } from '../server/config.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';
import { resolveVercelConfig } from '../server/vercel/config.ts';
import { resolveGitHubConfig } from '../server/github/config.ts';
import { resolveCloudflareConfig } from '../server/cloudflare/config.ts';
import { resolveReferralConfig } from '../server/referrals/config.ts';

type Row = Record<string, unknown>;

const USER_ID = '11111111-1111-4111-8111-111111111111';
const USER_EMAIL = 'switch@example.test';
const ACCESS_TOKEN = 'test-access-token';

interface StubState {
  subscriptions: Row[];
  entitlements: Row[];
  customers: Row[];
  checkoutSessions: Row[];
  payments: Row[];
  /** Every Dodo request the route made, in order. */
  dodoRequests: Array<{ method: string; path: string; body: Row }>;
  /** When set, POST /subscriptions/:id/change-plan answers with this status. */
  changePlanStatus: number;
  /** When true, change-plan returns a payment link (upgrade needs payment). */
  changePlanReturnsLink: boolean;
  /** Product id the provider reports after a successful change. */
  providerProductAfterChange: string | null;
}

function makeState(): StubState {
  return {
    subscriptions: [],
    entitlements: [],
    customers: [],
    checkoutSessions: [],
    payments: [],
    dodoRequests: [],
    changePlanStatus: 200,
    changePlanReturnsLink: false,
    providerProductAfterChange: null,
  };
}

/** Minimal PostgREST-flavoured stub: enough for the queries the route makes. */
function makeSupabaseStub(state: StubState) {
  return http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    res.setHeader('Content-Type', 'application/json');

    // GoTrue: token → user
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

    // PostgREST table reads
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
      if (wantsObject) {
        res.end(JSON.stringify(rows[0] ?? null));
      } else {
        res.end(JSON.stringify(rows));
      }
      return;
    }

    // PostgREST RPCs used by the plan-change path
    if (req.method === 'POST' && path.startsWith('/rest/v1/rpc/')) {
      const fn = path.slice('/rest/v1/rpc/'.length);
      const body = raw ? (JSON.parse(raw) as Row) : {};
      if (fn === 'record_checkout_session_v2') {
        state.checkoutSessions.push({
          id: `cs_${state.checkoutSessions.length + 1}`,
          provider_subscription_id: body.p_target_subscription_id ?? null,
          mavly_user_id: body.p_user_id ?? null,
          mavly_user_email: body.p_user_email ?? null,
          plan: body.p_plan ?? null,
          billing_cycle: body.p_billing_cycle ?? null,
          checkout_kind: body.p_checkout_kind ?? null,
          product_id: body.p_product_id ?? null,
          status: 'pending',
        });
        res.end(JSON.stringify({ data: null, error: null }));
        return;
      }
      if (fn === 'upsert_provider_subscription') {
        const existing = state.subscriptions.find(
          (r) => r.provider_subscription_id === body.p_subscription_id
        );
        const next: Row = {
          provider_subscription_id: body.p_subscription_id,
          user_id: body.p_user_id,
          plan: body.p_plan,
          status: body.p_status,
          billing_cycle: body.p_billing_cycle,
          provider_product_id: body.p_product_id,
          current_period_start: body.p_period_start,
          current_period_end: body.p_period_end,
          last_provider_event_at: body.p_event_at,
        };
        if (existing) Object.assign(existing, next);
        else state.subscriptions.push(next);
        res.end(JSON.stringify(next));
        return;
      }
      if (fn === 'apply_billing_entitlement') {
        const existing = state.entitlements.find(
          (r) => r.mavly_user_id === body.p_user_id
        );
        const next: Row = {
          mavly_user_id: body.p_user_id,
          plan: body.p_plan,
          status: body.p_status,
          provider: body.p_provider,
          provider_subscription_id: body.p_subscription_id,
          billing_cycle: body.p_billing_cycle,
          current_period_start: body.p_period_start,
          current_period_end: body.p_period_end,
        };
        if (existing) Object.assign(existing, next);
        else state.entitlements.push(next);
        res.end(JSON.stringify(next));
        return;
      }
      if (fn === 'link_dodo_customer') {
        res.end(JSON.stringify({ data: null, error: null }));
        return;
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

/** Dodo stub: records every call and answers change-plan / products. */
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
      const price = id.includes('pro') ? 2900 : id.includes('agency') ? 5900 : 1900;
      res.end(
        JSON.stringify({
          product_id: id,
          is_recurring: true,
          price_detail: { price, currency: 'USD', type: 'subscription' },
        })
      );
      return;
    }

    if (req.method === 'POST' && path === '/checkouts') {
      res.end(
        JSON.stringify({
          session_id: 'cks_should_not_happen',
          checkout_url: 'https://test.checkout.dodopayments.com/cks_should_not_happen',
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

    if (req.method === 'POST' && path.endsWith('/change-plan')) {
      if (state.changePlanStatus !== 200) {
        res.statusCode = state.changePlanStatus;
        res.end(
          JSON.stringify({
            message: 'Provider refused the plan change',
            code: 'PLAN_CHANGE_REJECTED',
          })
        );
        return;
      }
      const subscriptionId = path.split('/')[2];
      const existing = state.subscriptions.find(
        (r) => r.provider_subscription_id === subscriptionId
      );
      const productId = String(body.product_id ?? '');
      const nextProduct = state.providerProductAfterChange ?? productId;
      if (existing) {
        existing.provider_product_id = nextProduct;
        existing.plan = nextProduct.includes('agency')
          ? 'Agency'
          : nextProduct.includes('pro')
            ? 'Pro'
            : 'Starter';
      }
      res.end(
        JSON.stringify({
          subscription_id: subscriptionId,
          status: 'active',
          product_id: nextProduct,
          ...(state.changePlanReturnsLink
            ? {
                payment_id: 'pay_upgrade_1',
                payment_link: 'https://test.checkout.dodopayments.com/pay_upgrade_1',
                expires_on: new Date(Date.now() + 3600_000).toISOString(),
              }
            : {}),
        })
      );
      return;
    }

    if (req.method === 'GET' && path.startsWith('/subscriptions/')) {
      const id = path.slice('/subscriptions/'.length);
      const existing = state.subscriptions.find(
        (r) => r.provider_subscription_id === id
      );
      // Dodo's subscription shape uses `product_id`, not the local
      // `provider_product_id` column, and always carries `subscription_id`.
      res.end(
        JSON.stringify(
          existing
            ? {
                subscription_id: existing.provider_subscription_id,
                status: existing.status,
                product_id: existing.provider_product_id,
                currency: 'USD',
                recurring_pre_tax_amount: 1900,
                previous_billing_date: new Date(
                  Date.now() - 2 * 24 * 3600_000
                ).toISOString(),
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
      webhookKey: 'whsec_test',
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
  fn: (baseUrl: string) => Promise<T>
): Promise<T> {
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
    return await fn(baseUrl);
  } finally {
    await new Promise<void>((r) => appServer.close(() => r()));
    await new Promise<void>((r) => supabase.close(() => r()));
    await new Promise<void>((r) => dodo.close(() => r()));
  }
}

async function postCheckout(
  baseUrl: string,
  payload: Row
): Promise<{ status: number; body: Row }> {
  const res = await fetch(`${baseUrl}/api/billing/checkout`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ACCESS_TOKEN}`,
    },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: (await res.json()) as Row };
}

function seedActiveStarter(state: StubState, cycle: 'monthly' | 'yearly' = 'monthly') {
  const periodEnd = new Date(Date.now() + 20 * 24 * 3600_000).toISOString();
  state.subscriptions.push({
    provider_subscription_id: 'sub_starter_1',
    user_id: USER_ID,
    plan: 'Starter',
    status: 'active',
    billing_cycle: cycle,
    provider_product_id:
      cycle === 'yearly' ? 'pdt_starter_yearly' : 'pdt_starter_monthly',
    current_period_end: periodEnd,
  });
  state.entitlements.push({
    mavly_user_id: USER_ID,
    plan: 'Starter',
    status: 'active',
    provider: 'dodo',
    provider_subscription_id: 'sub_starter_1',
    billing_cycle: cycle,
    current_period_end: periodEnd,
  });
}

const LOCKED_CODE = 'ACTIVE_SUBSCRIPTION_LOCKED';
const LOCKED_MESSAGE =
  'You already have an active subscription. Plan changes are unavailable until your current billing period ends.';

function assertSubscriptionLocked(res: { status: number; body: Row }) {
  assert.equal(res.status, 409);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, LOCKED_CODE);
  assert.equal(res.body.message, LOCKED_MESSAGE);
  const errors = res.body.errors as Row;
  assert.equal(errors.errorCode, LOCKED_CODE);
  assert.equal(errors.errorMessage, LOCKED_MESSAGE);
  assert.equal(res.body.data, null);
}

function seedPro(state: StubState) {
  const periodEnd = new Date(Date.now() + 20 * 24 * 3600_000).toISOString();
  state.subscriptions.push({
    provider_subscription_id: 'sub_pro_1',
    user_id: USER_ID,
    plan: 'Pro',
    status: 'active',
    billing_cycle: 'monthly',
    provider_product_id: 'pdt_pro_monthly',
    current_period_end: periodEnd,
  });
  state.entitlements.push({
    mavly_user_id: USER_ID,
    plan: 'Pro',
    status: 'active',
    provider: 'dodo',
    provider_subscription_id: 'sub_pro_1',
    billing_cycle: 'monthly',
    current_period_end: periodEnd,
  });
}

// ---------------------------------------------------------------------------
// A — Active Starter requesting Pro is rejected before any provider call
// ---------------------------------------------------------------------------
test('Test A: active Starter subscriber cannot checkout Pro', async () => {
  const state = makeState();
  seedActiveStarter(state);

  await withServer(state, async (baseUrl) => {
    const res = await postCheckout(baseUrl, { plan: 'pro', cycle: 'monthly' });
    assertSubscriptionLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.subscriptions.length, 1);
    assert.equal(state.subscriptions[0].plan, 'Starter');
    assert.equal(state.entitlements.length, 1);
    assert.equal(state.entitlements[0].plan, 'Starter');
    assert.equal(state.checkoutSessions.length, 0);
  });
});

// ---------------------------------------------------------------------------
// B — Active Starter requesting Agency is rejected before any provider call
// ---------------------------------------------------------------------------
test('Test B: active Starter subscriber cannot checkout Agency', async () => {
  const state = makeState();
  seedActiveStarter(state);

  await withServer(state, async (baseUrl) => {
    const res = await postCheckout(baseUrl, { plan: 'agency', cycle: 'monthly' });
    assertSubscriptionLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.checkoutSessions.length, 0);
    assert.equal(state.subscriptions.length, 1);
    assert.equal(state.entitlements.length, 1);
  });
});

// ---------------------------------------------------------------------------
// C — Active Starter requesting Starter (same plan) is also locked cleanly
// ---------------------------------------------------------------------------
test('Test C: active Starter subscriber cannot open another Starter subscription', async () => {
  const state = makeState();
  seedActiveStarter(state);

  await withServer(state, async (baseUrl) => {
    const res = await postCheckout(baseUrl, { plan: 'starter', cycle: 'monthly' });

    assertSubscriptionLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.subscriptions.length, 1);
    assert.equal(state.entitlements.length, 1);
  });
});

// ---------------------------------------------------------------------------
// D — Existing subscription kept untouched and no second checkout opened
// ---------------------------------------------------------------------------
test('Test D: rejected plan request keeps the existing subscription untouched', async () => {
  const state = makeState();
  seedActiveStarter(state);
  state.changePlanStatus = 500;

  await withServer(state, async (baseUrl) => {
    const res = await postCheckout(baseUrl, { plan: 'pro', cycle: 'monthly' });

    assertSubscriptionLocked(res);
    assert.equal(
      state.dodoRequests.some((r) => r.path === '/checkouts'),
      false
    );
    assert.equal(
      state.dodoRequests.some((r) => r.path.endsWith('/change-plan')),
      false
    );
    assert.equal(state.subscriptions.length, 1);
    assert.equal(state.subscriptions[0].plan, 'Starter');
    assert.equal(state.entitlements[0].plan, 'Starter');
  });
});

// ---------------------------------------------------------------------------
// E — No provider reconciliation or plan mutation happens on rejected switch
// ---------------------------------------------------------------------------
test('Test E: rejected plan switch cannot move subscription or entitlement', async () => {
  const state = makeState();
  seedActiveStarter(state);
  state.providerProductAfterChange = 'pdt_pro_monthly';

  await withServer(state, async (baseUrl) => {
    const res = await postCheckout(baseUrl, { plan: 'pro', cycle: 'monthly' });
    assertSubscriptionLocked(res);

    assert.equal(state.subscriptions[0].plan, 'Starter');
    assert.equal(state.subscriptions[0].provider_product_id, 'pdt_starter_monthly');
    assert.equal(state.entitlements[0].plan, 'Starter');
    assert.equal(state.dodoRequests.length, 0);
  });
});

// ---------------------------------------------------------------------------
// I — Stale checkout metadata cannot bypass the lock
// ---------------------------------------------------------------------------
test('Test I: stale Starter checkout metadata cannot bypass active Pro lock', async () => {
  const state = makeState();
  seedPro(state);
  state.checkoutSessions.push({
    id: 'cs_old_starter',
    provider_subscription_id: 'sub_pro_1',
    mavly_user_id: USER_ID,
    mavly_user_email: USER_EMAIL,
    plan: 'Starter',
    billing_cycle: 'monthly',
    checkout_kind: 'subscription',
    product_id: 'pdt_starter_monthly',
    status: 'completed',
  });

  await withServer(state, async (baseUrl) => {
    const res = await postCheckout(baseUrl, { plan: 'starter', cycle: 'monthly' });
    assertSubscriptionLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.subscriptions.length, 1);
    assert.equal(state.subscriptions[0].plan, 'Pro');
  });
});

// ---------------------------------------------------------------------------
// J — Active Pro requesting Agency is rejected
// ---------------------------------------------------------------------------
test('Test J: active Pro subscriber cannot checkout Agency', async () => {
  const state = makeState();
  seedPro(state);

  await withServer(state, async (baseUrl) => {
    const res = await postCheckout(baseUrl, { plan: 'agency', cycle: 'monthly' });
    assertSubscriptionLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.subscriptions.length, 1);
    assert.equal(state.subscriptions[0].plan, 'Pro');
  });
});

// ---------------------------------------------------------------------------
// Extra: active subscription without a provider id is still locked
// ---------------------------------------------------------------------------
test('Active subscription without a provider id is rejected without opening checkout', async () => {
  const state = makeState();
  const periodEnd = new Date(Date.now() + 20 * 24 * 3600_000).toISOString();
  state.entitlements.push({
    mavly_user_id: USER_ID,
    plan: 'Starter',
    status: 'active',
    provider: 'dodo',
    provider_subscription_id: null,
    billing_cycle: 'monthly',
    current_period_end: periodEnd,
  });

  await withServer(state, async (baseUrl) => {
    const res = await postCheckout(baseUrl, { plan: 'pro', cycle: 'monthly' });

    assertSubscriptionLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.subscriptions.length, 0);
    assert.equal(state.entitlements.length, 1);
  });
});

// ---------------------------------------------------------------------------
// Extra: scheduled cancellation still locks until the period actually ends
// ---------------------------------------------------------------------------
test('Scheduled cancellation still locks plan switching until period end', async () => {
  const state = makeState();
  const periodEnd = new Date(Date.now() + 10 * 24 * 3600_000).toISOString();
  state.subscriptions.push({
    provider_subscription_id: 'sub_cancel_1',
    user_id: USER_ID,
    plan: 'Starter',
    status: 'cancelled',
    billing_cycle: 'monthly',
    provider_product_id: 'pdt_starter_monthly',
    current_period_end: periodEnd,
    cancel_at_next_billing_date: true,
  });
  state.entitlements.push({
    mavly_user_id: USER_ID,
    plan: 'Starter',
    status: 'cancelled',
    provider: 'dodo',
    provider_subscription_id: 'sub_cancel_1',
    billing_cycle: 'monthly',
    current_period_end: periodEnd,
    cancel_at_next_billing_date: true,
  });

  await withServer(state, async (baseUrl) => {
    const res = await postCheckout(baseUrl, { plan: 'pro', cycle: 'monthly' });
    assertSubscriptionLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.subscriptions.length, 1);
  });
});

// ---------------------------------------------------------------------------
// Extra: after the paid period expires a new plan can be selected again
// ---------------------------------------------------------------------------
test('Expired subscription allows selecting a new plan after period end', async () => {
  const state = makeState();
  const pastEnd = new Date(Date.now() - 24 * 3600_000).toISOString();
  state.subscriptions.push({
    provider_subscription_id: 'sub_expired_1',
    user_id: USER_ID,
    plan: 'Starter',
    status: 'expired',
    billing_cycle: 'monthly',
    provider_product_id: 'pdt_starter_monthly',
    current_period_end: pastEnd,
  });
  state.entitlements.push({
    mavly_user_id: USER_ID,
    plan: 'Starter',
    status: 'expired',
    provider: 'dodo',
    provider_subscription_id: 'sub_expired_1',
    billing_cycle: 'monthly',
    current_period_end: pastEnd,
  });

  await withServer(state, async (baseUrl) => {
    const res = await postCheckout(baseUrl, { plan: 'pro', cycle: 'monthly' });
    assert.equal(res.status, 200);
    const data = res.body.data as Row;
    assert.equal(data.plan, 'pro');
    assert.equal(data.billingCycle, 'monthly');
    assert.equal(
      state.dodoRequests.filter((r) => r.path === '/checkouts').length,
      1
    );
  });
});
