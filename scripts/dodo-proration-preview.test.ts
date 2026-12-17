/**
 * Plan-change routes are now locked by the one-active-subscription policy.
 *
 * These tests verify that /change-plan/preview and /change-plan reject every
 * active subscription (including scheduled cancellation) with 409
 * ACTIVE_SUBSCRIPTION_LOCKED before calling Dodo, and preserve the pure
 * proration/currency/preview helper behavior used elsewhere.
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
import { DodoClient } from '../server/payments/dodoClient.ts';
import { resolvePlanChangePolicy } from '../server/payments/plans.ts';
import {
  currencyExponent,
  formatMinorCurrency,
  minorToDecimal,
  sumMinorAmounts,
} from '../src/lib/currency.ts';
import {
  comparePreviewFinancials,
  prorationMinorUnitTolerance,
} from '../server/payments/previewStore.ts';

type Row = Record<string, unknown>;

const USER_ID = '22222222-2222-4222-8222-222222222222';
const USER_EMAIL = 'proration@example.test';
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_USER_EMAIL = 'other@example.test';
const ACCESS_TOKEN = 'test-access-token';
const OTHER_ACCESS_TOKEN = 'other-access-token';

interface DodoCall {
  method: string;
  path: string;
  body: Row;
  headers: Record<string, string | string[] | undefined>;
}

interface StubState {
  subscriptions: Row[];
  entitlements: Row[];
  customers: Row[];
  checkoutSessions: Row[];
  dodoRequests: DodoCall[];
  remoteSubOverrides: Partial<Row>;
  previewResponse: Row;
  previewError: { status: number; code: string; message: string } | null;
  changePlanError: { status: number; code: string; message: string } | null;
  changePlanReturnsLink: boolean;
  paymentDetailsOverride: Partial<Row> | null;
}

function makeState(): StubState {
  const periodEnd = new Date(Date.now() + 20 * 24 * 3600_000).toISOString();
  const nextCycleDate = new Date(Date.now() + 30 * 24 * 3600_000).toISOString();
  return {
    subscriptions: [
      {
        provider_subscription_id: 'sub_starter_1',
        user_id: USER_ID,
        plan: 'Starter',
        status: 'active',
        billing_cycle: 'monthly',
        provider_product_id: 'pdt_starter_monthly',
        current_period_end: periodEnd,
      },
    ],
    entitlements: [
      {
        mavly_user_id: USER_ID,
        plan: 'Starter',
        status: 'active',
        provider: 'dodo',
        provider_subscription_id: 'sub_starter_1',
        billing_cycle: 'monthly',
        current_period_end: periodEnd,
      },
    ],
    customers: [{ mavly_user_id: USER_ID, provider_customer_id: 'cus_1' }],
    checkoutSessions: [],
    dodoRequests: [],
    remoteSubOverrides: {},
    previewResponse: {
      immediate_charge: {
        summary: {
          currency: 'INR',
          total_amount: 113042,
          tax: 17244,
          settlement_amount: 1357,
          settlement_currency: 'USD',
          settlement_tax: 207,
          customer_credits: 0,
          customer_credits_currency: 'INR',
        },
        line_items: [
          {
            id: 'li_unused_starter',
            type: 'subscription',
            name: 'Unused time on Starter',
            product_id: 'pdt_starter_monthly',
            currency: 'INR',
            unit_price: 158000,
            quantity: 1,
            proration_factor: -0.92,
            subtotal: -145360,
            tax: -26165,
            total_amount: -171525,
          },
          {
            id: 'li_pro_full',
            type: 'subscription',
            name: 'Pro (Monthly)',
            product_id: 'pdt_pro_monthly',
            currency: 'INR',
            unit_price: 241158,
            quantity: 1,
            proration_factor: 1,
            subtotal: 241158,
            tax: 43409,
            total_amount: 284567,
          },
        ],
      },
      future_payments: [
        {
          billing_date: nextCycleDate,
          amount: 284567,
          currency: 'INR',
          tax: 43409,
        },
      ],
      new_plan: {
        subscription_id: 'sub_starter_1',
        status: 'active',
        product_id: 'pdt_pro_monthly',
        currency: 'INR',
        recurring_pre_tax_amount: 241158,
        next_billing_date: nextCycleDate,
        payment_frequency_interval: 'Month',
      },
    },
    previewError: null,
    changePlanError: null,
    changePlanReturnsLink: true,
    paymentDetailsOverride: null,
  };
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
      const authHeader = String(req.headers.authorization ?? '');
      const isOther = authHeader.includes(OTHER_ACCESS_TOKEN);
      res.end(
        JSON.stringify({
          id: isOther ? OTHER_USER_ID : USER_ID,
          email: isOther ? OTHER_USER_EMAIL : USER_EMAIL,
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
                : [];
      res.end(JSON.stringify(wantsObject ? (rows[0] ?? null) : rows));
      return;
    }

    if (req.method === 'POST' && path.startsWith('/rest/v1/rpc/')) {
      const fn = path.slice('/rest/v1/rpc/'.length);
      const body = raw ? (JSON.parse(raw) as Row) : {};
      if (fn === 'record_checkout_session_v2') {
        state.checkoutSessions.push({ ...body });
        res.end(JSON.stringify({ data: null, error: null }));
        return;
      }
      if (fn === 'upsert_provider_subscription') {
        const sub = state.subscriptions.find(
          (r) => r.provider_subscription_id === body.p_subscription_id
        );
        const next: Row = {
          provider_subscription_id: body.p_subscription_id,
          user_id: body.p_user_id,
          plan: body.p_plan,
          status: body.p_status,
          billing_cycle: body.p_billing_cycle,
          provider_product_id: body.p_product_id,
          current_period_end: body.p_period_end,
        };
        if (sub) Object.assign(sub, next);
        else state.subscriptions.push(next);
        res.end(JSON.stringify(next));
        return;
      }
      if (fn === 'apply_billing_entitlement') {
        const ent = state.entitlements.find((r) => r.mavly_user_id === body.p_user_id);
        const next: Row = {
          mavly_user_id: body.p_user_id,
          plan: body.p_plan,
          status: body.p_status,
          provider_subscription_id: body.p_subscription_id,
          billing_cycle: body.p_billing_cycle,
          current_period_end: body.p_period_end,
        };
        if (ent) Object.assign(ent, next);
        else state.entitlements.push(next);
        res.end(JSON.stringify(next));
        return;
      }
      res.end(JSON.stringify({ data: null, error: null }));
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
    state.dodoRequests.push({
      method: req.method ?? 'GET',
      path,
      body,
      headers: req.headers,
    });
    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'GET' && path.startsWith('/subscriptions/')) {
      const id = path.slice('/subscriptions/'.length);
      const sub = state.subscriptions.find((r) => r.provider_subscription_id === id);
      if (!sub) {
        res.statusCode = 404;
        res.end(JSON.stringify({ message: 'Subscription not found', code: 'NOT_FOUND' }));
        return;
      }
      res.end(
        JSON.stringify({
          subscription_id: sub.provider_subscription_id,
          status: sub.status,
          product_id: sub.provider_product_id,
          currency: 'INR',
          recurring_pre_tax_amount: 158000,
          previous_billing_date: new Date(Date.now() - 2 * 24 * 3600_000).toISOString(),
          next_billing_date: sub.current_period_end,
          cancel_at_next_billing_date: false,
          customer: { customer_id: 'cus_1', email: USER_EMAIL },
          metadata: { mavly_user_id: USER_ID },
          ...state.remoteSubOverrides,
        })
      );
      return;
    }

    if (req.method === 'POST' && path.endsWith('/change-plan/preview')) {
      if (state.previewError) {
        res.statusCode = state.previewError.status;
        res.end(
          JSON.stringify({
            message: state.previewError.message,
            code: state.previewError.code,
          })
        );
        return;
      }
      res.end(JSON.stringify(state.previewResponse));
      return;
    }

    if (req.method === 'POST' && path.endsWith('/change-plan')) {
      if (state.changePlanError) {
        res.statusCode = state.changePlanError.status;
        res.end(
          JSON.stringify({
            message: state.changePlanError.message,
            code: state.changePlanError.code,
          })
        );
        return;
      }
      const id = path.split('/')[2];
      const sub = state.subscriptions.find((r) => r.provider_subscription_id === id);
      const productId = String(body.product_id ?? '');
      if (sub && !state.changePlanReturnsLink) {
        sub.provider_product_id = productId;
        sub.plan = productId.includes('agency')
          ? 'Agency'
          : productId.includes('pro')
            ? 'Pro'
            : 'Starter';
        sub.billing_cycle = productId.includes('yearly') ? 'yearly' : 'monthly';
      }
      res.end(
        JSON.stringify({
          subscription_id: id,
          status: 'active',
          product_id: state.changePlanReturnsLink ? sub?.provider_product_id : productId,
          ...(state.changePlanReturnsLink
            ? {
                payment_id: 'pay_upgrade_preview_1',
                payment_link: 'https://test.checkout.dodopayments.com/pay_upgrade_preview_1',
                expires_on: new Date(Date.now() + 3600_000).toISOString(),
              }
            : {}),
        })
      );
      return;
    }

    if (req.method === 'GET' && path.startsWith('/payments/')) {
      const paymentId = path.slice('/payments/'.length);
      if (state.paymentDetailsOverride) {
        res.end(
          JSON.stringify({
            payment_id: paymentId,
            status: 'requires_payment_method',
            currency: 'INR',
            total_amount: 113042,
            ...state.paymentDetailsOverride,
          })
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ message: 'Payment not found', code: 'NOT_FOUND' }));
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

async function postJson(
  baseUrl: string,
  path: string,
  payload: Row,
  token: string = ACCESS_TOKEN
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: (await res.json()) as Row };
}

const LOCKED_CODE = 'ACTIVE_SUBSCRIPTION_LOCKED';
const LOCKED_MESSAGE =
  'You already have an active subscription. Plan changes are unavailable until your current billing period ends.';

function assertLocked(res: { status: number; body: Row }) {
  assert.equal(res.status, 409);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, LOCKED_CODE);
  assert.equal(res.body.message, LOCKED_MESSAGE);
  const errors = res.body.errors as Row;
  assert.equal(errors.errorCode, LOCKED_CODE);
  assert.equal(errors.errorMessage, LOCKED_MESSAGE);
  assert.equal(res.body.data, null);
}

test('1. Active subscription preview is rejected before calling Dodo (no session/entitlement/credits)', async () => {
  const state = makeState();
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.checkoutSessions.length, 0);
    assert.equal(state.subscriptions[0].plan, 'Starter');
    assert.equal(state.entitlements[0].plan, 'Starter');
  });
});

test('2 & 3. Active subscriptions cannot confirm any upgrade or downgrade route', async () => {
  for (const [plan, cycle] of [
    ['pro', 'monthly'],
    ['agency', 'monthly'],
    ['starter', 'yearly'],
  ] as const) {
    const state = makeState();
    await withServer(state, async (baseUrl) => {
      const res = await postJson(baseUrl, '/api/billing/change-plan', {
        plan,
        cycle,
        attemptId: `att_${plan}_${cycle}`,
      });
      assertLocked(res);
      assert.equal(state.dodoRequests.length, 0);
      assert.equal(state.checkoutSessions.length, 0);
      assert.equal(state.subscriptions[0].plan, 'Starter');
      assert.equal(state.entitlements[0].plan, 'Starter');
    });
  }
});

test('4. Downgrades cannot execute as a $0 switch while the subscription is active', async () => {
  const state = makeState();
  state.subscriptions[0].plan = 'Agency';
  state.subscriptions[0].provider_product_id = 'pdt_agency_monthly';
  state.entitlements[0].plan = 'Agency';
  await withServer(state, async (baseUrl) => {
    const previewRes = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assertLocked(previewRes);

    const confirmRes = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assertLocked(confirmRes);

    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.subscriptions[0].plan, 'Agency');
    assert.equal(state.entitlements[0].plan, 'Agency');
  });
});

test('5 & 6. Plan-change policy helper still resolves upgrade/downgrade modes for internal consistency', () => {
  const sameTierUp = resolvePlanChangePolicy({
    currentPlan: 'starter',
    currentCycle: 'monthly',
    targetPlan: 'starter',
    targetCycle: 'yearly',
  });
  assert.equal(sameTierUp.isUpgrade, true);
  assert.equal(sameTierUp.prorationBillingMode, 'prorated_immediately');

  const sameTierDown = resolvePlanChangePolicy({
    currentPlan: 'pro',
    currentCycle: 'yearly',
    targetPlan: 'pro',
    targetCycle: 'monthly',
  });
  assert.equal(sameTierDown.isUpgrade, false);
  assert.equal(sameTierDown.prorationBillingMode, 'prorated_immediately_keep_cycle');
});

test('7 & 8. Scheduled cancellation stays locked; expired subscription has no change-plan path', async () => {
  const scheduledState = makeState();
  scheduledState.subscriptions[0].status = 'cancelled';
  scheduledState.subscriptions[0].cancel_at_next_billing_date = true;
  scheduledState.entitlements[0].status = 'cancelled';
  scheduledState.entitlements[0].cancel_at_next_billing_date = true;
  scheduledState.remoteSubOverrides = { cancel_at_next_billing_date: true };
  await withServer(scheduledState, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assertLocked(res);
    assert.equal(scheduledState.dodoRequests.length, 0);
  });

  const expiredState = makeState();
  const pastEnd = new Date(Date.now() - 24 * 3600_000).toISOString();
  expiredState.subscriptions[0].status = 'expired';
  expiredState.subscriptions[0].current_period_end = pastEnd;
  expiredState.entitlements[0].status = 'expired';
  expiredState.entitlements[0].current_period_end = pastEnd;
  await withServer(expiredState, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assert.equal(res.status, 409);
    assert.equal((res.body.errors as Row).errorCode, 'SUBSCRIPTION_NOT_ACTIVE');
    assert.equal(
      expiredState.dodoRequests.some(
        (r) => r.path.endsWith('/change-plan') || r.path.endsWith('/change-plan/preview')
      ),
      false
    );
  });
});

test('9. Locked change-plan never calls Dodo, previews, or records checkout sessions', async () => {
  const state = makeState();
  state.previewError = {
    status: 422,
    code: 'UNSUPPORTED_OPERATION',
    message: 'should not be reached',
  };
  await withServer(state, async (baseUrl) => {
    const preview = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'agency',
      cycle: 'yearly',
    });
    const confirm = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'agency',
      cycle: 'yearly',
    });
    assertLocked(preview);
    assertLocked(confirm);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.checkoutSessions.length, 0);
  });
});

test('10. Locked responses remain 409 independent of provider configuration errors', async () => {
  const state = makeState();
  state.changePlanError = {
    status: 429,
    code: 'RATE_LIMIT',
    message: 'Too many requests',
  };
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
    });
    assertLocked(res);
    assert.equal(state.dodoRequests.length, 0);
  });
});

test('11. Duplicate confirm requests are both rejected with the exact lock response', async () => {
  const state = makeState();
  await withServer(state, async (baseUrl) => {
    const payload = { plan: 'pro', cycle: 'monthly', attemptId: 'att_dup_same_1' };
    const first = await postJson(baseUrl, '/api/billing/change-plan', payload);
    const second = await postJson(baseUrl, '/api/billing/change-plan', payload);
    assertLocked(first);
    assertLocked(second);
    assert.equal(state.dodoRequests.length, 0);
    assert.equal(state.checkoutSessions.length, 0);
  });
});

test('12. Minor-unit Decimal math handles 0, 2, and 3 decimal ISO currencies without float drift', () => {
  assert.equal(currencyExponent('JPY'), 0);
  assert.equal(currencyExponent('INR'), 2);
  assert.equal(currencyExponent('BHD'), 3);

  assert.equal(minorToDecimal(113042, 'INR').toString(), '1130.42');
  assert.equal(minorToDecimal(1500, 'JPY').toString(), '1500');
  assert.equal(minorToDecimal(1250, 'BHD').toString(), '1.25');

  assert.equal(sumMinorAmounts([10, 20, -5]), 25);
  assert.match(formatMinorCurrency(113042, 'INR'), /1,130\.42/);
  assert.match(formatMinorCurrency(2900, 'USD', { trimWholeDecimals: true }), /29$/);
});

test('13. DodoClient.previewChangePlan normalizes new_plan even when subscription_id is omitted', async () => {
  const fakeFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        immediate_charge: {
          summary: {
            total_amount: 113042,
            currency: 'INR',
            tax: 17244,
          },
          line_items: [
            {
              type: 'subscription',
              unit_price: 241158,
              quantity: 1,
              proration_factor: 1,
            },
          ],
        },
        new_plan: {
          product_id: 'pdt_pro_monthly',
          currency: 'INR',
          recurring_pre_tax_amount: 241158,
          next_billing_date: '2027-01-16T00:00:00Z',
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

  const client = new DodoClient(
    {
      ...resolveDodoConfig(false),
      apiKey: 'dodo_test_stub',
      baseUrl: 'https://test.dodopayments.com',
    },
    { fetchImpl: fakeFetch }
  );

  const preview = await client.previewChangePlan({
    subscriptionId: 'sub_123',
    productId: 'pdt_pro_monthly',
    prorationBillingMode: 'prorated_immediately',
  });

  assert.equal(preview.immediate_charge.summary.total_amount, 113042);
  assert.equal(preview.immediate_charge.line_items.length, 1);
  assert.equal(preview.immediate_charge.line_items[0].total_amount, 241158);
  assert.equal(preview.new_plan?.subscription_id, 'sub_123');
  assert.equal(preview.new_plan?.recurring_pre_tax_amount, 241158);
});

test('21. Currency-aware proration rounding tolerance & financial comparison rules', () => {
  assert.equal(
    prorationMinorUnitTolerance('INR', 113042, 'prorated_immediately'),
    5
  );
  assert.equal(
    prorationMinorUnitTolerance('USD', 2900, 'prorated_immediately'),
    2
  );
  assert.equal(
    prorationMinorUnitTolerance('JPY', 1500, 'prorated_immediately'),
    1
  );
  assert.equal(
    prorationMinorUnitTolerance('USD', 2900, 'full_immediately'),
    0
  );

  const base = {
    subscriptionStatus: 'active',
    targetProductId: 'pdt_pro_monthly',
    targetBillingCycle: 'monthly' as const,
    quantity: 1,
    prorationBillingMode: 'prorated_immediately' as const,
    adaptiveCurrencyFeesInclusive: null,
    immediateTotalMinor: 113042,
    chargeCurrency: 'INR',
    subtotalMinor: 95798,
    taxMinor: 17244,
    settlementAmountMinor: 1357,
    settlementCurrency: 'USD',
    futureRenewalAmountMinor: 284567,
    futureRenewalCurrency: 'INR',
    futureRenewalConfirmed: true,
  };

  const driftRes = comparePreviewFinancials(base, {
    ...base,
    immediateTotalMinor: 113044,
    subtotalMinor: 95800,
  });
  assert.equal(driftRes.materialChange, false);

  const materialRes = comparePreviewFinancials(base, {
    ...base,
    immediateTotalMinor: 115042,
    subtotalMinor: 97798,
  });
  assert.equal(materialRes.materialChange, true);
  assert.equal(materialRes.reason, 'immediate_charge_changed');
});
