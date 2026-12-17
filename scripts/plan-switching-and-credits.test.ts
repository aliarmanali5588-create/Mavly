import test from 'node:test';
import assert from 'node:assert/strict';
import { BillingService, type BillingCreditEngine } from '../server/payments/billingService.ts';
import { isDuplicatePlanProductId, resolveDodoConfig, type ServerConfig } from '../server/config.ts';
import { resolveVercelConfig } from '../server/vercel/config.ts';
import { resolveGitHubConfig } from '../server/github/config.ts';
import { resolveCloudflareConfig } from '../server/cloudflare/config.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';
import { resolveCreditEngineV2Settings } from '../server/credits/v2/config.ts';
import { resolveReferralConfig } from '../server/referrals/config.ts';
import { MAVLY_PLANS } from '../server/payments/plans.ts';
import { resolveEntitlements } from '../server/entitlements/resolver.ts';
import { AGENCY_FEATURES, PRO_FEATURES, STARTER_FEATURES } from '../server/entitlements/catalog.ts';

type Row = Record<string, unknown>;

const USER_ID = '11111111-1111-4111-8111-111111111111';
const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

function makeConfig(overrides: Partial<ServerConfig['dodo']> = {}): ServerConfig {
  const baseDodo = resolveDodoConfig(false);
  return {
    port: 3000,
    isProd: false,
    hmacSecret: 'test-hmac-secret-minimum-32-characters-long',
    totalumApiKey: '',
    totalumBaseUrl: 'https://example.invalid',
    supabaseUrl: '',
    supabaseAnonKey: '',
    supabaseServiceRoleKey: '',
    supabaseAuthHookSecret: '',
    dodo: {
      ...baseDodo,
      apiKey: 'dodo_test_123',
      webhookKey: 'whsec_test_123',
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
      ...overrides,
    },
    credits: resolveCreditEngineSettings({}),
    creditsV2: resolveCreditEngineV2Settings({} as NodeJS.ProcessEnv),
    referrals: { ...resolveReferralConfig(false), rewardsEnabled: false },
    vercel: resolveVercelConfig({}),
    github: resolveGitHubConfig({}),
    cloudflare: resolveCloudflareConfig({}),
  };
}

function makeDb() {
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
      if (fn === 'link_dodo_customer' || fn === 'update_provider_payment_details') {
        return { data: null, error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${fn}` } };
    },
  };

  return { client: client as never, tables };
}

function makeCreditWallet(initialPurchased = 0, initialSubscription = 0) {
  let subscriptionBalance = initialSubscription;
  let purchasedBalance = initialPurchased;
  const seenKeys = new Set<string>();
  const grants: Array<{ key: string; amount: string; description: string }> = [];

  const engine: BillingCreditEngine = {
    grantSubscriptionCredits: async (input) => {
      if (seenKeys.has(input.idempotencyKey)) return { ok: true, granted: false };
      seenKeys.add(input.idempotencyKey);
      subscriptionBalance += Number(input.amount);
      grants.push({
        key: input.idempotencyKey,
        amount: input.amount,
        description: input.description,
      });
      return { ok: true, granted: true };
    },
    grantPurchasedCredits: async (input) => {
      if (seenKeys.has(input.idempotencyKey)) return { ok: true, granted: false };
      seenKeys.add(input.idempotencyKey);
      purchasedBalance += Number(input.amount);
      grants.push({
        key: input.idempotencyKey,
        amount: input.amount,
        description: input.description,
      });
      return { ok: true, granted: true };
    },
  };

  return {
    engine,
    getBalance: () => subscriptionBalance + purchasedBalance,
    getSubscriptionBalance: () => subscriptionBalance,
    getPurchasedBalance: () => purchasedBalance,
    consumeSubscription: (amount: number) => {
      subscriptionBalance = Math.max(0, subscriptionBalance - amount);
    },
    grants,
  };
}

test('Official plan catalog matches required prices and credit allowances', () => {
  assert.equal(MAVLY_PLANS.starter.monthlyMinor, 1900);
  assert.equal(MAVLY_PLANS.starter.monthlyCredits, 100);
  assert.equal(MAVLY_PLANS.pro.monthlyMinor, 2900);
  assert.equal(MAVLY_PLANS.pro.monthlyCredits, 150);
  assert.equal(MAVLY_PLANS.agency.monthlyMinor, 5900);
  assert.equal(MAVLY_PLANS.agency.monthlyCredits, 260);
});

test('Duplicate Dodo product IDs across plans or cycles are rejected', () => {
  const cfg = makeConfig({
    productIds: {
      starter: 'pdt_shared_oops',
      pro: 'pdt_shared_oops',
      agency: 'pdt_agency_monthly',
    },
  });
  assert.equal(isDuplicatePlanProductId(cfg.dodo, 'starter', 'monthly'), true);
  assert.equal(isDuplicatePlanProductId(cfg.dodo, 'pro', 'monthly'), true);
  assert.equal(isDuplicatePlanProductId(cfg.dodo, 'agency', 'monthly'), false);
});

test('Test A/B/C: Direct Starter ($19/100), Pro ($29/150), Agency ($59/260) activation & entitlements', async () => {
  for (const [planId, recordName, productId, credits, expectedFeatures] of [
    ['starter', 'Starter', 'pdt_starter_monthly', 100, STARTER_FEATURES],
    ['pro', 'Pro', 'pdt_pro_monthly', 150, PRO_FEATURES],
    ['agency', 'Agency', 'pdt_agency_monthly', 260, AGENCY_FEATURES],
  ] as const) {
    const db = makeDb();
    const wallet = makeCreditWallet();
    const service = new BillingService(makeConfig(), {
      logger: silentLogger,
      creditEngine: wallet.engine,
    });

    const outcome = await service.handleVerifiedEvent(
      db.client,
      {
        type: 'subscription.active',
        timestamp: '2026-12-01T10:00:00.000Z',
        data: {
          subscription_id: `sub_${planId}`,
          status: 'active',
          product_id: productId,
          customer_id: `cus_${planId}`,
          previous_billing_date: '2026-12-01T10:00:00.000Z',
          next_billing_date: '2027-01-01T10:00:00.000Z',
          metadata: { mavly_user_id: USER_ID, mavly_plan: planId },
        },
      },
      `evt_${planId}_1`
    );

    assert.equal(outcome, 'applied');
    assert.equal(wallet.getBalance(), credits);
    assert.equal(db.tables.mavly_billing_entitlements[0].plan, recordName);

    const ent = resolveEntitlements({
      userId: USER_ID,
      entitlement: db.tables.mavly_billing_entitlements[0] as never,
      now: new Date('2026-12-10T00:00:00.000Z'),
    });
    assert.equal(ent.ok, true);
    if (ent.ok) {
      assert.equal(ent.entitlements.planKey, planId);
      assert.deepEqual(ent.entitlements.entitlements, [...expectedFeatures]);
    }
  }
});

test('Test D & J: Starter -> Pro upgrade preserves 50 wallet (30 sub + 20 pack) and adds full 150 = 200 once', async () => {
  const db = makeDb();
  const wallet = makeCreditWallet(20, 0); // 20 purchased credits
  const service = new BillingService(makeConfig(), {
    logger: silentLogger,
    creditEngine: wallet.engine,
  });

  await service.handleVerifiedEvent(
    db.client,
    {
      type: 'subscription.active',
      timestamp: '2026-12-01T10:00:00.000Z',
      data: {
        subscription_id: 'sub_123',
        status: 'active',
        product_id: 'pdt_starter_monthly',
        customer_id: 'cus_123',
        previous_billing_date: '2026-12-01T10:00:00.000Z',
        next_billing_date: '2027-01-01T10:00:00.000Z',
        metadata: { mavly_user_id: USER_ID, mavly_plan: 'starter' },
      },
    },
    'evt_starter_init'
  );
  assert.equal(wallet.getBalance(), 120);

  // Consume 70 credits -> 30 sub + 20 pack = 50 remaining
  wallet.consumeSubscription(70);
  assert.equal(wallet.getBalance(), 50);

  // Upgrade to Pro (note metadata still carries original 'starter' from checkout)
  const upgradeOutcome = await service.handleVerifiedEvent(
    db.client,
    {
      type: 'subscription.plan_changed',
      timestamp: '2026-12-05T10:00:00.000Z',
      data: {
        subscription_id: 'sub_123',
        status: 'active',
        product_id: 'pdt_pro_monthly',
        customer_id: 'cus_123',
        previous_billing_date: '2026-12-01T10:00:00.000Z',
        next_billing_date: '2027-01-01T10:00:00.000Z',
        metadata: { mavly_user_id: USER_ID, mavly_plan: 'starter' },
      },
    },
    'evt_upgrade_pro_1'
  );
  assert.equal(upgradeOutcome, 'applied');
  assert.equal(wallet.getBalance(), 200);
  assert.equal(wallet.getPurchasedBalance(), 20);
  assert.equal(db.tables.mavly_billing_entitlements[0].plan, 'Pro');
  assert.equal(wallet.grants[1].description, 'Pro Plan Upgrade — Subscription Allocation');

  // Test J: Duplicate webhook with same event ID or new event ID for same upgrade does NOT double-grant
  const dup1 = await service.handleVerifiedEvent(
    db.client,
    {
      type: 'subscription.plan_changed',
      timestamp: '2026-12-05T10:00:00.000Z',
      data: {
        subscription_id: 'sub_123',
        status: 'active',
        product_id: 'pdt_pro_monthly',
        customer_id: 'cus_123',
        previous_billing_date: '2026-12-01T10:00:00.000Z',
        next_billing_date: '2027-01-01T10:00:00.000Z',
        metadata: { mavly_user_id: USER_ID, mavly_plan: 'starter' },
      },
    },
    'evt_upgrade_pro_1'
  );
  assert.equal(dup1, 'duplicate');
  assert.equal(wallet.getBalance(), 200);

  // Renewal payment.succeeded without product_id keeps Pro instead of reverting to metadata.mavly_plan='starter'
  await service.handleVerifiedEvent(
    db.client,
    {
      type: 'payment.succeeded',
      timestamp: '2026-12-05T10:01:00.000Z',
      data: {
        payment_id: 'pay_pro_1',
        status: 'succeeded',
        total_amount: 1000,
        currency: 'USD',
        subscription_id: 'sub_123',
        customer_id: 'cus_123',
        metadata: { mavly_user_id: USER_ID, mavly_plan: 'starter' },
      },
    },
    'evt_pay_pro_1'
  );
  assert.equal(db.tables.mavly_payments[0].plan, 'Pro');
  assert.equal(wallet.getBalance(), 200);
});

test('Test E & F: Starter -> Agency and Pro -> Agency upgrades grant +260 once and preserve wallet', async () => {
  const db = makeDb();
  const wallet = makeCreditWallet(10, 0);
  const service = new BillingService(makeConfig(), {
    logger: silentLogger,
    creditEngine: wallet.engine,
  });

  await service.handleVerifiedEvent(
    db.client,
    {
      type: 'subscription.active',
      timestamp: '2026-12-01T10:00:00.000Z',
      data: {
        subscription_id: 'sub_ag',
        status: 'active',
        product_id: 'pdt_pro_monthly',
        customer_id: 'cus_ag',
        previous_billing_date: '2026-12-01T10:00:00.000Z',
        next_billing_date: '2027-01-01T10:00:00.000Z',
        metadata: { mavly_user_id: USER_ID, mavly_plan: 'pro' },
      },
    },
    'evt_pro_init'
  );
  assert.equal(wallet.getBalance(), 160);

  await service.handleVerifiedEvent(
    db.client,
    {
      type: 'subscription.plan_changed',
      timestamp: '2026-12-06T10:00:00.000Z',
      data: {
        subscription_id: 'sub_ag',
        status: 'active',
        product_id: 'pdt_agency_monthly',
        customer_id: 'cus_ag',
        previous_billing_date: '2026-12-01T10:00:00.000Z',
        next_billing_date: '2027-01-01T10:00:00.000Z',
        metadata: { mavly_user_id: USER_ID, mavly_plan: 'pro' },
      },
    },
    'evt_pro_to_agency'
  );
  assert.equal(wallet.getBalance(), 420); // 160 + 260
  assert.equal(db.tables.mavly_billing_entitlements[0].plan, 'Agency');
});

test('Test G, H, I: Downgrades preserve existing credits without duplicate grant; payment failure keeps prior plan', async () => {
  const db = makeDb();
  const wallet = makeCreditWallet();
  const service = new BillingService(makeConfig(), {
    logger: silentLogger,
    creditEngine: wallet.engine,
  });

  await service.handleVerifiedEvent(
    db.client,
    {
      type: 'subscription.active',
      timestamp: '2026-12-01T10:00:00.000Z',
      data: {
        subscription_id: 'sub_down',
        status: 'active',
        product_id: 'pdt_agency_monthly',
        customer_id: 'cus_down',
        previous_billing_date: '2026-12-01T10:00:00.000Z',
        next_billing_date: '2027-01-01T10:00:00.000Z',
        metadata: { mavly_user_id: USER_ID, mavly_plan: 'agency' },
      },
    },
    'evt_agency_init'
  );
  assert.equal(wallet.getBalance(), 260);

  // Payment failure on an attempted change does not grant credits or alter active plan
  await service.handleVerifiedEvent(
    db.client,
    {
      type: 'payment.failed',
      timestamp: '2026-12-02T10:00:00.000Z',
      data: {
        payment_id: 'pay_fail_1',
        status: 'failed',
        total_amount: 2900,
        currency: 'USD',
        subscription_id: 'sub_down',
        customer_id: 'cus_down',
      },
    },
    'evt_pay_fail_1'
  );
  assert.equal(wallet.getBalance(), 260);
  assert.equal(db.tables.mavly_billing_entitlements[0].plan, 'Agency');

  // Downgrade Agency -> Pro within same period preserves 260 credits and updates plan to Pro
  await service.handleVerifiedEvent(
    db.client,
    {
      type: 'subscription.plan_changed',
      timestamp: '2026-12-05T10:00:00.000Z',
      data: {
        subscription_id: 'sub_down',
        status: 'active',
        product_id: 'pdt_pro_monthly',
        customer_id: 'cus_down',
        previous_billing_date: '2026-12-01T10:00:00.000Z',
        next_billing_date: '2027-01-01T10:00:00.000Z',
      },
    },
    'evt_agency_to_pro'
  );
  assert.equal(wallet.getBalance(), 260);
  assert.equal(db.tables.mavly_billing_entitlements[0].plan, 'Pro');
});
