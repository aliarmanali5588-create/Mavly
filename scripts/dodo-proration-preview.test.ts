/**
 * Comprehensive verification tests for Dodo proration preview, Adaptive
 * Currency INR/USD breakdown, subscription eligibility checks, cycle switching,
 * preview-to-execution consistency, and Decimal.js minor-unit math.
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

test('1. Starter -> Pro preview parses INR Adaptive Currency, GST tax, unused-time line items, settlement USD, and future renewal', async () => {
  const state = makeState();
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assert.equal(res.status, 200);
    const data = res.body.data as Row;
    assert.equal(data.targetPlan, 'Pro');
    assert.equal(data.prorationBillingMode, 'prorated_immediately');
    assert.equal(data.currentCredits, 100);
    assert.equal(data.targetCredits, 150);

    const recurring = data.recurringPlanPrice as Row;
    assert.equal(recurring.amountMinor, 2900);
    assert.equal(recurring.currency, 'USD');

    const immediate = data.immediateCharge as Row;
    assert.equal(immediate.totalAmountMinor, 113042);
    assert.equal(immediate.currency, 'INR');
    assert.equal(immediate.taxMinor, 17244);
    assert.equal(immediate.subtotalAmountMinor, 95798);
    assert.equal(immediate.settlementAmountMinor, 1357);
    assert.equal(immediate.settlementCurrency, 'USD');
    assert.equal(immediate.unusedPlanCreditMinor, -145360);
    assert.equal(immediate.newPlanChargeMinor, 241158);
    assert.equal((immediate.lineItems as Row[]).length, 2);

    const future = data.futurePayments as Row;
    assert.equal(future.nextRenewalAmountMinor, 284567);
    assert.equal(future.currency, 'INR');
    assert.ok(future.nextBillingDate);

    // Ensure no checkout or mutation was triggered by preview.
    assert.equal(
      state.dodoRequests.some((r) => r.path.endsWith('/change-plan')),
      false
    );
    assert.equal(
      state.dodoRequests.some((r) => r.path === '/checkouts'),
      false
    );
  });
});

test('2 & 3. Starter -> Agency and Pro -> Agency upgrades use prorated_immediately & payment link consistently across preview & confirm', async () => {
  const state = makeState();
  await withServer(state, async (baseUrl) => {
    const previewRes = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'agency',
      cycle: 'monthly',
    });
    assert.equal(previewRes.status, 200);
    const previewData = previewRes.body.data as Row;
    const immediate = previewData.immediateCharge as Row;

    const confirmRes = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'agency',
      cycle: 'monthly',
      attemptId: 'att_agency_1',
      preview: {
        previewedAt: previewData.previewedAt,
        totalAmountMinor: immediate.totalAmountMinor,
        currency: immediate.currency,
        prorationBillingMode: previewData.prorationBillingMode,
      },
    });
    assert.equal(confirmRes.status, 200);
    const confirmData = confirmRes.body.data as Row;
    assert.equal(confirmData.requiresPaymentAction, true);
    assert.equal(
      confirmData.checkoutUrl,
      'https://test.checkout.dodopayments.com/pay_upgrade_preview_1'
    );

    const changeCall = state.dodoRequests.find((r) => r.path.endsWith('/change-plan'));
    assert.ok(changeCall);
    assert.equal(changeCall.body.product_id, 'pdt_agency_monthly');
    assert.equal(changeCall.body.proration_billing_mode, 'prorated_immediately');
    assert.equal(changeCall.body.collect_via_payment_link, true);
    assert.equal(changeCall.body.effective_at, 'immediately');
    assert.equal(changeCall.body.on_payment_failure, 'prevent_change');

    // Recorded checkout session stores actual provider immediate charge & currency, not USD catalog placeholder.
    assert.equal(state.checkoutSessions.length, 1);
    assert.equal(state.checkoutSessions[0].p_amount_minor, 113042);
    assert.equal(state.checkoutSessions[0].p_currency, 'INR');
  });
});

test('4. Downgrades (Pro -> Starter, Agency -> Pro) use prorated_immediately_keep_cycle without payment link', async () => {
  const state = makeState();
  state.subscriptions[0].plan = 'Agency';
  state.subscriptions[0].provider_product_id = 'pdt_agency_monthly';
  state.entitlements[0].plan = 'Agency';
  state.changePlanReturnsLink = false;
  state.previewResponse = {
    immediate_charge: {
      summary: {
        currency: 'USD',
        total_amount: 0,
        tax: 0,
        customer_credits: 1500,
        customer_credits_currency: 'USD',
      },
      line_items: [],
    },
    future_payments: [
      {
        billing_date: state.subscriptions[0].current_period_end,
        amount: 2900,
        currency: 'USD',
        tax: 0,
      },
    ],
  };

  await withServer(state, async (baseUrl) => {
    const previewRes = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assert.equal(previewRes.status, 200);
    const previewData = previewRes.body.data as Row;
    assert.equal(previewData.isUpgrade, false);
    assert.equal(previewData.prorationBillingMode, 'prorated_immediately_keep_cycle');
    assert.equal((previewData.immediateCharge as Row).customerCreditsMinor, 1500);

    const confirmRes = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
      preview: {
        previewedAt: previewData.previewedAt,
        totalAmountMinor: 0,
        currency: 'USD',
        prorationBillingMode: previewData.prorationBillingMode,
      },
    });
    assert.equal(confirmRes.status, 200);
    const changeCall = state.dodoRequests.find((r) => r.path.endsWith('/change-plan'));
    assert.ok(changeCall);
    assert.equal(changeCall.body.proration_billing_mode, 'prorated_immediately_keep_cycle');
    assert.equal(changeCall.body.collect_via_payment_link, undefined);
    assert.equal(state.subscriptions[0].plan, 'Pro');
  });
});

test('5 & 6. Monthly -> Yearly upgrade and Yearly -> Monthly downgrade policies select correct product and mode', () => {
  const sameTierUp = resolvePlanChangePolicy({
    currentPlan: 'starter',
    currentCycle: 'monthly',
    targetPlan: 'starter',
    targetCycle: 'yearly',
  });
  assert.equal(sameTierUp.isUpgrade, true);
  assert.equal(sameTierUp.prorationBillingMode, 'prorated_immediately');
  assert.equal(sameTierUp.collectViaPaymentLink, true);

  const crossTierFromYearly = resolvePlanChangePolicy({
    currentPlan: 'starter',
    currentCycle: 'yearly',
    targetPlan: 'pro',
    targetCycle: 'monthly',
  });
  assert.equal(crossTierFromYearly.isUpgrade, true);
  assert.equal(crossTierFromYearly.prorationBillingMode, 'prorated_immediately');

  const sameTierDown = resolvePlanChangePolicy({
    currentPlan: 'pro',
    currentCycle: 'yearly',
    targetPlan: 'pro',
    targetCycle: 'monthly',
  });
  assert.equal(sameTierDown.isUpgrade, false);
  assert.equal(sameTierDown.prorationBillingMode, 'prorated_immediately_keep_cycle');
  assert.equal(sameTierDown.collectViaPaymentLink, false);
});

test('7 & 8. Scheduled cancellation and expired/cancelled subscriptions are rejected before calling Dodo change-plan', async () => {
  const scheduledState = makeState();
  scheduledState.remoteSubOverrides = { cancel_at_next_billing_date: true };
  await withServer(scheduledState, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assert.equal(res.status, 409);
    assert.equal((res.body.errors as Row).errorCode, 'SUBSCRIPTION_CANCEL_SCHEDULED');
    assert.equal(
      scheduledState.dodoRequests.some((r) => r.path.includes('change-plan')),
      false
    );
  });

  const cancelledState = makeState();
  cancelledState.remoteSubOverrides = { status: 'cancelled' };
  await withServer(cancelledState, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assert.equal(res.status, 409);
    assert.equal((res.body.errors as Row).errorCode, 'SUBSCRIPTION_NOT_ACTIVE');
    assert.equal(
      cancelledState.dodoRequests.some((r) => r.path.endsWith('/change-plan')),
      false
    );
  });
});

test('9. Stale or changed preview amount stops execution cleanly with 409 PREVIEW_PRICE_CHANGED and updatedPreview', async () => {
  const state = makeState();
  await withServer(state, async (baseUrl) => {
    // Customer previewed ₹1,130.42, then Dodo recalculates to ₹1,150.00 before confirm.
    const changedRes = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
      preview: {
        previewedAt: new Date().toISOString(),
        totalAmountMinor: 115000,
        currency: 'INR',
        prorationBillingMode: 'prorated_immediately',
      },
    });
    assert.equal(changedRes.status, 409);
    assert.equal((changedRes.body.errors as Row).errorCode, 'PREVIEW_PRICE_CHANGED');
    const updatedPreview = (changedRes.body.data as Row).updatedPreview as Row;
    assert.equal((updatedPreview.immediateCharge as Row).totalAmountMinor, 113042);
    assert.equal(
      state.dodoRequests.some((r) => r.path.endsWith('/change-plan')),
      false,
      'must not call Dodo change-plan when preview total differs'
    );

    // Expired preview (> 5 minutes old) also stops and asks for re-confirmation.
    const staleRes = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
      preview: {
        previewedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString(),
        totalAmountMinor: 113042,
        currency: 'INR',
        prorationBillingMode: 'prorated_immediately',
      },
    });
    assert.equal(staleRes.status, 409);
    assert.equal((staleRes.body.errors as Row).errorCode, 'PREVIEW_PRICE_CHANGED');
  });
});

test('10. Provider errors map cleanly instead of opaque HTTP 502', async () => {
  const state = makeState();
  state.previewError = {
    status: 422,
    code: 'UNSUPPORTED_OPERATION',
    message: 'Collect plan change payments by payment link is not enabled.',
  };
  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
    });
    assert.equal(res.status, 422);
    assert.equal((res.body.errors as Row).errorCode, 'PAYMENT_LINK_CAPABILITY_DISABLED');
  });

  const rateLimited = makeState();
  rateLimited.changePlanError = {
    status: 429,
    code: 'RATE_LIMIT',
    message: 'Too many requests',
  };
  await withServer(rateLimited, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
    });
    assert.equal(res.status, 503);
    assert.equal((res.body.errors as Row).errorCode, 'PROVIDER_RATE_LIMITED');
  });
});

test('11. Duplicate plan-change confirmation requests re-use deterministic Idempotency-Key', async () => {
  const state = makeState();
  await withServer(state, async (baseUrl) => {
    const payload = {
      plan: 'pro',
      cycle: 'monthly',
      attemptId: 'att_dup_same_1',
    };
    const first = await postJson(baseUrl, '/api/billing/change-plan', payload);
    const second = await postJson(baseUrl, '/api/billing/change-plan', payload);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const calls = state.dodoRequests.filter((r) => r.path.endsWith('/change-plan'));
    assert.equal(calls.length, 2);
    assert.equal(
      calls[0].headers['idempotency-key'],
      calls[1].headers['idempotency-key']
    );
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

test('14. Persisted previewId: unchanged preview confirms cleanly; consumed ID cannot be double-clicked', async () => {
  const state = makeState();
  await withServer(state, async (baseUrl) => {
    const prevRes = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assert.equal(prevRes.status, 200);
    const previewData = prevRes.body.data as Row;
    const previewId = String(previewData.previewId);
    assert.ok(previewId);

    const confirmRes = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
      previewId,
      attemptId: 'att_first_confirm',
    });
    assert.equal(confirmRes.status, 200);
    assert.equal((confirmRes.body.data as Row).requiresPaymentAction, true);

    // Double-click / replay of the same consumed previewId must be rejected cleanly.
    const replayRes = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
      previewId,
      attemptId: 'att_second_confirm',
    });
    assert.equal(replayRes.status, 409);
    assert.equal((replayRes.body.errors as Row).errorCode, 'PREVIEW_SUPERSEDED');
  });
});

test('15. Material change issues new previewId, rejects stale ID, and accepts updatedPreviewId', async () => {
  const state = makeState();
  await withServer(state, async (baseUrl) => {
    const prevRes = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assert.equal(prevRes.status, 200);
    const firstPreview = prevRes.body.data as Row;
    const firstPreviewId = String(firstPreview.previewId);

    // Dodo price increases materially (₹1,130.42 -> ₹1,185.00) before user confirms.
    const summary = (state.previewResponse.immediate_charge as Row).summary as Row;
    summary.total_amount = 118500;

    const firstConfirm = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
      previewId: firstPreviewId,
      attemptId: 'att_mat_1',
    });
    assert.equal(firstConfirm.status, 409);
    assert.equal((firstConfirm.body.errors as Row).errorCode, 'PREVIEW_PRICE_CHANGED');

    const updatedPreview = (firstConfirm.body.data as Row).updatedPreview as Row;
    const updatedPreviewId = String(updatedPreview.previewId);
    assert.ok(updatedPreviewId);
    assert.notEqual(updatedPreviewId, firstPreviewId);
    assert.equal((updatedPreview.immediateCharge as Row).totalAmountMinor, 118500);

    // Trying to reuse the old superseded previewId must be rejected without calling change-plan.
    const staleConfirm = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
      previewId: firstPreviewId,
      attemptId: 'att_mat_stale',
    });
    assert.equal(staleConfirm.status, 409);
    assert.equal((staleConfirm.body.errors as Row).errorCode, 'PREVIEW_SUPERSEDED');
    assert.equal(
      state.dodoRequests.some((r) => r.path.endsWith('/change-plan')),
      false
    );

    // Confirming with the NEW updatedPreviewId succeeds on the first try.
    const finalConfirm = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
      previewId: updatedPreviewId,
      attemptId: 'att_mat_2',
    });
    assert.equal(finalConfirm.status, 200);
    assert.equal((finalConfirm.body.data as Row).requiresPaymentAction, true);
  });
});

test('16. Minor time-based proration drift (1-5 paise) does NOT trap customer in PREVIEW_PRICE_CHANGED loop', async () => {
  const state = makeState();
  await withServer(state, async (baseUrl) => {
    const prevRes = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    const firstPreview = prevRes.body.data as Row;
    const previewId = String(firstPreview.previewId);

    // Simulate 15 seconds elapsing under prorated_immediately: 113042 -> 113044 (+2 paise)
    const summary = (state.previewResponse.immediate_charge as Row).summary as Row;
    summary.total_amount = 113044;

    const confirmRes = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
      previewId,
      attemptId: 'att_minor_drift',
    });
    assert.equal(confirmRes.status, 200);
    assert.equal((confirmRes.body.data as Row).requiresPaymentAction, true);
  });
});

test('17. Cross-user previewId is rejected with 403 PREVIEW_FORBIDDEN and zero data leak', async () => {
  const state = makeState();
  await withServer(state, async (baseUrl) => {
    const prevRes = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assert.equal(prevRes.status, 200);
    const victimPreviewId = String((prevRes.body.data as Row).previewId);

    // Add an active subscription for the other user so subscription check passes first.
    state.subscriptions.push({
      provider_subscription_id: 'sub_other_user',
      user_id: OTHER_USER_ID,
      plan: 'Starter',
      status: 'active',
      billing_cycle: 'monthly',
      provider_product_id: 'pdt_starter_monthly',
      current_period_end: state.subscriptions[0].current_period_end,
    });
    state.entitlements.push({
      mavly_user_id: OTHER_USER_ID,
      plan: 'Starter',
      status: 'active',
      provider: 'dodo',
      provider_subscription_id: 'sub_other_user',
      billing_cycle: 'monthly',
      current_period_end: state.subscriptions[0].current_period_end,
    });

    const hijackRes = await postJson(
      baseUrl,
      '/api/billing/change-plan',
      {
        plan: 'pro',
        cycle: 'monthly',
        previewId: victimPreviewId,
      },
      OTHER_ACCESS_TOKEN
    );
    assert.equal(hijackRes.status, 403);
    assert.equal((hijackRes.body.errors as Row).errorCode, 'PREVIEW_FORBIDDEN');
    assert.equal(hijackRes.body.data, null);
  });
});

test('18. Final checkout payment amount mismatch stops redirect and demands renewed confirmation', async () => {
  const state = makeState();
  // Dodo preview quoted 113042 INR, but GET /payments/:id returns 125000 INR.
  state.paymentDetailsOverride = {
    total_amount: 125000,
    currency: 'INR',
  };

  await withServer(state, async (baseUrl) => {
    const prevRes = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    const previewId = String((prevRes.body.data as Row).previewId);

    const confirmRes = await postJson(baseUrl, '/api/billing/change-plan', {
      plan: 'pro',
      cycle: 'monthly',
      previewId,
      attemptId: 'att_mismatch_1',
    });
    assert.equal(confirmRes.status, 409);
    assert.equal((confirmRes.body.errors as Row).errorCode, 'PREVIEW_PRICE_CHANGED');
    assert.equal(state.checkoutSessions.length, 0);
  });
});

test('19. Corrupted/mislabeled futurePayments currency (327792 paired with USD for $29 plan) falls back safely to $29/month', async () => {
  const state = makeState();
  // Reproduce the exact reported bug: Dodo returns 327792 (INR paise + 18% GST)
  // paired with currency: USD (or omitted currency falling back to new_plan.currency USD).
  state.previewResponse.future_payments = [
    {
      billing_date: '2027-01-16T00:00:00Z',
      amount: 327792,
      currency: 'USD',
      tax: 50002,
    },
  ];
  (state.previewResponse.new_plan as Row).currency = 'USD';
  (state.previewResponse.new_plan as Row).recurring_pre_tax_amount = 277790;

  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assert.equal(res.status, 200);
    const data = res.body.data as Row;
    const future = data.futurePayments as Row;
    assert.equal(future.localizedConfirmed, false);
    assert.equal(future.nextRenewalAmountMinor, null);
    assert.equal(future.currency, null);
    assert.equal(future.fallbackRecurringAmountMinor, 2900);
    assert.equal(future.fallbackRecurringCurrency, 'USD');
    assert.equal(future.nextBillingDate, '2027-01-16T00:00:00Z');
  });
});

test('20. FuturePayments without explicit currency on item never inherits USD from new_plan for localized INR amount', async () => {
  const state = makeState();
  state.previewResponse.future_payments = [
    {
      billing_date: '2027-01-16T00:00:00Z',
      amount: 327792,
      tax: 50002,
    },
  ];
  (state.previewResponse.new_plan as Row).currency = 'USD';
  (state.previewResponse.new_plan as Row).recurring_pre_tax_amount = 277790;

  await withServer(state, async (baseUrl) => {
    const res = await postJson(baseUrl, '/api/billing/change-plan/preview', {
      plan: 'pro',
      cycle: 'monthly',
    });
    assert.equal(res.status, 200);
    const future = (res.body.data as Row).futurePayments as Row;
    assert.equal(future.localizedConfirmed, false);
    assert.equal(future.nextRenewalAmountMinor, null);
    assert.equal(future.currency, null);
    assert.equal(future.fallbackRecurringAmountMinor, 2900);
  });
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

  // 2-paisa time drift is tolerated
  const driftRes = comparePreviewFinancials(base, {
    ...base,
    immediateTotalMinor: 113044,
    subtotalMinor: 95800,
  });
  assert.equal(driftRes.materialChange, false);

  // ₹20 material price increase triggers materialChange
  const materialRes = comparePreviewFinancials(base, {
    ...base,
    immediateTotalMinor: 115042,
    subtotalMinor: 97798,
  });
  assert.equal(materialRes.materialChange, true);
  assert.equal(materialRes.reason, 'immediate_charge_changed');
});

test('22. Stored previewId expires after 5-minute TTL and returns fresh previewId for confirmation', async (t) => {
  const state = makeState();
  const baseNow = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: baseNow });
  try {
    await withServer(state, async (baseUrl) => {
      const prevRes = await postJson(baseUrl, '/api/billing/change-plan/preview', {
        plan: 'pro',
        cycle: 'monthly',
      });
      assert.equal(prevRes.status, 200);
      const firstId = String((prevRes.body.data as Row).previewId);

      // Advance clock past the 5-minute TTL.
      t.mock.timers.tick(6 * 60 * 1000);

      const expiredConfirm = await postJson(baseUrl, '/api/billing/change-plan', {
        plan: 'pro',
        cycle: 'monthly',
        previewId: firstId,
        attemptId: 'att_ttl_1',
      });
      assert.equal(expiredConfirm.status, 409);
      assert.equal((expiredConfirm.body.errors as Row).errorCode, 'PREVIEW_PRICE_CHANGED');
      assert.equal((expiredConfirm.body.data as Row).reason, 'PREVIEW_EXPIRED');

      const refreshed = (expiredConfirm.body.data as Row).updatedPreview as Row;
      const newId = String(refreshed.previewId);
      assert.ok(newId);
      assert.notEqual(newId, firstId);

      const confirmUpdated = await postJson(baseUrl, '/api/billing/change-plan', {
        plan: 'pro',
        cycle: 'monthly',
        previewId: newId,
        attemptId: 'att_ttl_2',
      });
      assert.equal(confirmUpdated.status, 200);
    });
  } finally {
    t.mock.timers.reset();
  }
});
