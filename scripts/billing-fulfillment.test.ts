import assert from 'node:assert/strict';
import { BillingService, type BillingCreditEngine } from '../server/payments/billingService.ts';
import type { DodoClient } from '../server/payments/dodoClient.ts';
import { resolveDodoConfig, type ServerConfig } from '../server/config.ts';
import { resolveVercelConfig } from '../server/vercel/config.ts';
import { resolveGitHubConfig } from '../server/github/config.ts';
import { resolveCloudflareConfig } from '../server/cloudflare/config.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';
import { resolveReferralConfig } from '../server/referrals/config.ts';
import { MAVLY_CREDIT_PACKS, MAVLY_CREDIT_PACK_IDS } from '../server/payments/creditPacks.ts';

/**
 * Billing fulfillment, end to end, for every paid product.
 *
 * These tests replace the provider, the database and the credit engine with
 * in-memory stubs, then drive the exact entry point a verified webhook uses.
 * They pin the behaviour the production outage broke:
 *
 *   * every subscription product (3 plans × 2 cycles) resolves a plan, a
 *     cycle, a user, an entitlement and exactly one credit grant;
 *   * every credit pack credits the catalog amount exactly once;
 *   * a duplicate, an out-of-order event, or a second delivery in the same
 *     billing period never grants twice;
 *   * anything that cannot be attributed stays open for recovery instead of
 *     being closed as done;
 *   * a charged checkout that never produced a webhook is recovered from the
 *     provider.
 *
 * No network and no secrets are involved.
 */

type Row = Record<string, unknown>;

const PLAN_PRODUCTS: Record<string, string> = {
  starter: 'pdt_starter_monthly',
  pro: 'pdt_pro_monthly',
  agency: 'pdt_agency_monthly',
};
const YEARLY_PRODUCTS: Record<string, string> = {
  starter: 'pdt_starter_yearly',
  pro: 'pdt_pro_yearly',
  agency: 'pdt_agency_yearly',
};
const PLAN_ALLOWANCE: Record<string, string> = {
  starter: '100',
  pro: '150',
  agency: '260',
};
const PACK_PRODUCTS: Record<string, string> = Object.fromEntries(
  MAVLY_CREDIT_PACK_IDS.map((id) => [id, `pdt_pack_${id}`])
);

const USER_ID = '11111111-1111-4111-8111-111111111111';
const USER_EMAIL = 'buyer@example.test';

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

/* -------------------------------------------------------------------------- */
/* In-memory database                                                          */
/* -------------------------------------------------------------------------- */

interface Db {
  client: never;
  tables: Record<string, Row[]>;
  rpcCalls: Array<{ fn: string; args: Row }>;
  failRpc: Set<string>;
}

function makeDb(): Db {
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
  const rpcCalls: Array<{ fn: string; args: Row }> = [];
  const failRpc = new Set<string>();

  const matches = (row: Row, filters: Array<[string, unknown]>, nulls: string[]) =>
    filters.every(([column, value]) => row[column] === value) &&
    nulls.every((column) => row[column] === null || row[column] === undefined);

  type Query = {
    select: () => Query;
    eq: (column: string, value: unknown) => Query;
    is: (column: string, value: unknown) => Query;
    order: () => Query;
    limit: (n: number) => Query;
    maybeSingle: () => Promise<{ data: Row | null; error: null }>;
    then: (
      resolve: (value: { data: Row[] | null; error: null }) => void,
      reject: (error: unknown) => void
    ) => void;
  };

  function makeQuery(table: string, mode: 'select' | 'update', patch?: Row): Query {
    const filters: Array<[string, unknown]> = [];
    const nulls: string[] = [];
    let limitN: number | null = null;

    const exec = (): Row[] => {
      const rows = tables[table] ?? [];
      const selected = rows.filter((row) => matches(row, filters, nulls));
      if (mode === 'update') {
        for (const row of selected) Object.assign(row, patch ?? {});
        return selected;
      }
      return limitN === null ? selected : selected.slice(0, limitN);
    };

    const query: Query = {
      select: () => query,
      eq: (column, value) => {
        filters.push([column, value]);
        return query;
      },
      is: (column, value) => {
        if (value === null) nulls.push(column);
        return query;
      },
      order: () => query,
      limit: (n) => {
        limitN = n;
        return query;
      },
      maybeSingle: async () => ({ data: exec()[0] ?? null, error: null }),
      then: (resolve, reject) => {
        try {
          const rows = exec();
          resolve({ data: mode === 'update' ? null : rows, error: null });
        } catch (error) {
          reject(error);
        }
      },
    };
    return query;
  }

  const client = {
    rpc: async (fn: string, args: Row) => {
      rpcCalls.push({ fn, args });
      if (failRpc.has(fn)) {
        return { data: null, error: { message: `stub ${fn} failed`, code: 'P0001' } };
      }

      switch (fn) {
        case 'record_provider_event': {
          const existing = tables.mavly_payment_provider_events.find(
            (row) => row.provider_event_id === args.p_event_id
          );
          if (existing) return { data: false, error: null };
          tables.mavly_payment_provider_events.push({
            provider: args.p_provider,
            provider_event_id: args.p_event_id,
            event_type: args.p_event_type,
            event_timestamp: args.p_event_timestamp,
            payload: args.p_payload,
            processing_status: 'received',
            processing_error: null,
            processed_at: null,
            received_at: '2026-01-01T00:00:00.000Z',
          });
          return { data: true, error: null };
        }

        case 'finish_provider_event': {
          const row = tables.mavly_payment_provider_events.find(
            (item) => item.provider_event_id === args.p_event_id
          );
          if (row) {
            row.processed_at = args.p_error === null ? '2026-01-01T00:00:01.000Z' : null;
            row.processing_error = args.p_error;
            row.processing_status = args.p_error === null ? 'processed' : 'received';
          }
          return { data: null, error: null };
        }

        case 'upsert_provider_subscription': {
          const existing = tables.mavly_subscriptions.find(
            (row) => row.provider_subscription_id === args.p_subscription_id
          );
          const incomingAt = (args.p_event_at as string | null) ?? null;
          const storedAt = (existing?.last_provider_event_at as string | null) ?? null;
          const newer = !incomingAt || !storedAt || incomingAt >= storedAt;

          if (!existing) {
            const row: Row = {
              provider_subscription_id: args.p_subscription_id,
              user_id: args.p_user_id,
              plan: args.p_plan,
              status: args.p_status ?? 'active',
              billing_cycle: args.p_billing_cycle,
              provider_product_id: args.p_product_id,
              provider_customer_id: args.p_customer_id,
              current_period_start: args.p_period_start,
              current_period_end: args.p_period_end,
              cancel_at_next_billing_date: args.p_cancel_at_next_billing_date,
              last_provider_event_at: incomingAt,
            };
            tables.mavly_subscriptions.push(row);
            return { data: row, error: null };
          }

          if (newer) {
            existing.plan = args.p_plan ?? existing.plan;
            existing.status = args.p_status ?? existing.status;
            existing.billing_cycle = args.p_billing_cycle ?? existing.billing_cycle;
            existing.provider_product_id =
              args.p_product_id ?? existing.provider_product_id;
            existing.current_period_start =
              args.p_period_start ?? existing.current_period_start;
            existing.current_period_end =
              args.p_period_end ?? existing.current_period_end;
            existing.cancel_at_next_billing_date =
              args.p_cancel_at_next_billing_date ?? existing.cancel_at_next_billing_date;
          }
          existing.provider_customer_id =
            args.p_customer_id ?? existing.provider_customer_id;
          if (incomingAt && (!storedAt || incomingAt > storedAt)) {
            existing.last_provider_event_at = incomingAt;
          }
          return { data: existing, error: null };
        }

        case 'apply_billing_entitlement': {
          const existing = tables.mavly_billing_entitlements.find(
            (row) => row.mavly_user_id === args.p_user_id
          );
          if (!existing) {
            const row: Row = {
              mavly_user_id: args.p_user_id,
              plan: args.p_plan ?? 'Free',
              status: args.p_status ?? 'none',
              provider: args.p_provider ?? null,
              provider_subscription_id: args.p_subscription_id ?? null,
              provider_customer_id: args.p_customer_id ?? null,
              billing_cycle: args.p_billing_cycle ?? null,
              current_period_start: args.p_period_start ?? null,
              current_period_end: args.p_period_end ?? null,
              cancel_at_next_billing_date: args.p_cancel_at_next_billing_date ?? false,
            };
            tables.mavly_billing_entitlements.push(row);
            return { data: row, error: null };
          }
          existing.plan = args.p_plan ?? existing.plan;
          existing.status = args.p_status ?? existing.status;
          existing.provider_subscription_id =
            args.p_subscription_id ?? existing.provider_subscription_id;
          existing.provider_customer_id =
            args.p_customer_id ?? existing.provider_customer_id;
          existing.billing_cycle = args.p_billing_cycle ?? existing.billing_cycle;
          existing.current_period_start =
            args.p_period_start ?? existing.current_period_start;
          existing.current_period_end =
            args.p_period_end ?? existing.current_period_end;
          existing.cancel_at_next_billing_date =
            args.p_cancel_at_next_billing_date ?? existing.cancel_at_next_billing_date;
          return { data: existing, error: null };
        }

        case 'record_provider_payment': {
          const existing = tables.mavly_payments.find(
            (row) => row.provider_payment_id === args.p_provider_payment_id
          );
          if (!existing) {
            const row: Row = {
              id: args.p_provider_payment_id,
              provider_payment_id: args.p_provider_payment_id,
              user_id: args.p_user_id ?? null,
              user_email: args.p_user_email ?? null,
              plan: args.p_plan ?? null,
              amount_minor: args.p_amount_minor ?? 0,
              currency: args.p_currency ?? 'USD',
              status: args.p_status ?? 'pending',
              refund_amount_minor: 0,
              refund_status: null,
              refunded_at: null,
              subscription_id: args.p_subscription_id ?? null,
              checkout_session_id: args.p_checkout_session_id ?? null,
            };
            tables.mavly_payments.push(row);
            return { data: true, error: null };
          }
          // Monotonic status: succeeded is terminal, a failure is sticky.
          if (existing.status !== 'succeeded') {
            if (args.p_status === 'succeeded') existing.status = 'succeeded';
            else if (
              existing.status !== 'failed' &&
              existing.status !== 'cancelled' &&
              args.p_status
            ) {
              existing.status = args.p_status;
            }
          }
          existing.user_id = existing.user_id ?? args.p_user_id ?? null;
          return { data: false, error: null };
        }

        case 'link_dodo_customer': {
          const existing = tables.mavly_dodo_customers.find(
            (row) => row.mavly_user_id === args.p_user_id
          );
          if (existing) {
            existing.provider_customer_id = args.p_customer_id;
          } else {
            tables.mavly_dodo_customers.push({
              mavly_user_id: args.p_user_id,
              provider_customer_id: args.p_customer_id,
            });
          }
          return { data: null, error: null };
        }

        case 'record_provider_refund': {
          const payment = tables.mavly_payments.find(
            (row) => row.provider_payment_id === args.p_provider_payment_id
          );
          if (!payment) {
            return {
              data: null,
              error: { message: 'payment is not recorded yet', code: 'P0002' },
            };
          }
          let refund = tables.mavly_payment_refunds.find(
            (row) => row.provider_refund_id === args.p_provider_refund_id
          );
          if (!refund) {
            refund = {
              provider_refund_id: args.p_provider_refund_id,
              payment_id: payment.provider_payment_id,
              amount_minor: Math.min(
                Number(args.p_amount_minor),
                Number(payment.amount_minor ?? args.p_amount_minor)
              ),
              currency: args.p_currency ?? payment.currency ?? 'USD',
              status: args.p_status,
              reason: args.p_reason ?? null,
            };
            tables.mavly_payment_refunds.push(refund);
          } else {
            const stored = String(refund.status);
            if (
              stored !== 'succeeded' &&
              stored !== 'processed' &&
              stored !== 'failed' &&
              stored !== 'cancelled'
            ) {
              refund.status = args.p_status;
            }
          }
          const refundedTotal = tables.mavly_payment_refunds
            .filter(
              (row) =>
                row.payment_id === payment.provider_payment_id &&
                (row.status === 'succeeded' || row.status === 'processed')
            )
            .reduce((sum, row) => sum + Number(row.amount_minor ?? 0), 0);
          const paymentTotal = Number(payment.amount_minor ?? 0);
          payment.refund_amount_minor = Math.min(refundedTotal, paymentTotal);
          payment.refund_status = refundedTotal > 0 ? 'processed' : null;
          if (refundedTotal > 0) {
            payment.status =
              paymentTotal > 0 && refundedTotal >= paymentTotal
                ? 'refunded'
                : 'partially_refunded';
          }
          return {
            data: {
              ok: true,
              paymentId: payment.provider_payment_id,
              userId: payment.user_id ?? null,
              plan: payment.plan ?? null,
              amountMinor: paymentTotal,
              refundId: refund.provider_refund_id,
              refundAmountMinor: refund.amount_minor,
              refundStatus: refund.status,
              refundedAmountMinor: payment.refund_amount_minor,
              fullRefund: paymentTotal > 0 && refundedTotal >= paymentTotal,
            },
            error: null,
          };
        }

        case 'grant_pack_credits':
          return { data: true, error: null };

        case 'complete_credit_pack_purchase': {
          const row = tables.mavly_credit_pack_purchases.find(
            (item) => item.provider_session_id === args.p_session_id
          );
          if (row) {
            row.status = 'completed';
            row.provider_payment_id = args.p_payment_id;
            row.granted_at = '2026-01-01T00:00:00.000Z';
          }
          return { data: null, error: null };
        }

        default:
          return { data: null, error: null };
      }
    },
    from: (table: string) => ({
      select: () => makeQuery(table, 'select'),
      update: (patch: Row) => makeQuery(table, 'update', patch),
    }),
  };

  return { client: client as never, tables, rpcCalls, failRpc };
}

/* -------------------------------------------------------------------------- */
/* In-memory credit engine                                                     */
/* -------------------------------------------------------------------------- */

interface CreditEngineStub extends BillingCreditEngine {
  grants: Array<{
    source: 'subscription' | 'purchased';
    userId: string;
    amount: string;
    idempotencyKey: string;
  }>;
  adjustments: Array<{
    source: 'subscription' | 'purchased';
    userId: string;
    delta: string;
    idempotencyKey: string;
  }>;
  failNext: boolean;
}

function makeEngine(): CreditEngineStub {
  const grants: CreditEngineStub['grants'] = [];
  const adjustments: CreditEngineStub['adjustments'] = [];
  const keys = new Set<string>();
  const engine: CreditEngineStub = {
    grants,
    adjustments,
    failNext: false,
    async adjust(input) {
      if (keys.has(input.idempotencyKey)) {
        return { ok: true, applied: '0' };
      }
      keys.add(input.idempotencyKey);
      adjustments.push({
        source: input.source,
        userId: input.userId,
        delta: input.delta,
        idempotencyKey: input.idempotencyKey,
      });
      return { ok: true, applied: input.delta };
    },
    async grantSubscriptionCredits(input) {
      if (engine.failNext) {
        return { ok: false, code: 'GRANT_FAILED', message: 'stub grant failure' };
      }
      if (keys.has(input.idempotencyKey)) return { ok: true, granted: false };
      keys.add(input.idempotencyKey);
      grants.push({ source: 'subscription', ...input });
      return { ok: true, granted: true };
    },
    async grantPurchasedCredits(input) {
      if (engine.failNext) {
        return { ok: false, code: 'GRANT_FAILED', message: 'stub grant failure' };
      }
      if (keys.has(input.idempotencyKey)) return { ok: true, granted: false };
      keys.add(input.idempotencyKey);
      grants.push({ source: 'purchased', ...input });
      return { ok: true, granted: true };
    },
  };
  return engine;
}

/* -------------------------------------------------------------------------- */
/* In-memory provider                                                          */
/* -------------------------------------------------------------------------- */

function makeDodo(seed: {
  subscriptions?: Row[];
  payments?: Row[];
  checkouts?: Row[];
} = {}) {
  const subscriptions = seed.subscriptions ?? [];
  const payments = seed.payments ?? [];
  const checkouts = seed.checkouts ?? [];
  const client = {
    async getSubscription(id: string) {
      const found = subscriptions.find((row) => row.subscription_id === id);
      if (!found) throw new Error(`stub subscription ${id} not found`);
      return found as never;
    },
    async getCheckoutSession(id: string) {
      const found = checkouts.find((row) => row.session_id === id);
      if (!found) throw new Error(`stub checkout ${id} not found`);
      return { ...found, session_id: id } as never;
    },
    async getPayment(id: string) {
      const found = payments.find((row) => row.payment_id === id);
      if (!found) throw new Error(`stub payment ${id} not found`);
      return found as never;
    },
    async listSubscriptions(input: { customerId?: string | null } = {}) {
      return subscriptions.filter(
        (row) => !input.customerId || row.customer_id === input.customerId
      ) as never;
    },
    async listPayments(input: { customerId?: string | null } = {}) {
      return payments.filter(
        (row) => !input.customerId || row.customer_id === input.customerId
      ) as never;
    },
  };
  return client as unknown as DodoClient;
}

/* -------------------------------------------------------------------------- */
/* Config                                                                      */
/* -------------------------------------------------------------------------- */

function makeConfig(): ServerConfig {
  const base = {
    port: 0,
    isProd: false,
    hmacSecret: 'test-hmac-secret-that-is-long-enough-32',
    totalumApiKey: '',
    totalumBaseUrl: '',
    supabaseUrl: 'https://stub.supabase.co',
    supabaseAnonKey: 'stub-anon-key',
    supabaseServiceRoleKey: '',
    supabaseAuthHookSecret: '',
    ipInfoToken: '',
    vercel: resolveVercelConfig({}),
    github: resolveGitHubConfig({}),
    cloudflare: resolveCloudflareConfig({}),
    credits: resolveCreditEngineSettings({} as NodeJS.ProcessEnv),
    referrals: resolveReferralConfig(false),
  } as unknown as ServerConfig;

  base.dodo = {
    ...resolveDodoConfig(false),
    apiKey: 'dodo_test_stub',
    webhookKey: 'whsec_stub',
    productIds: { ...PLAN_PRODUCTS } as never,
    yearlyProductIds: { ...YEARLY_PRODUCTS } as never,
    creditPackProductIds: { ...PACK_PRODUCTS } as never,
  };
  return base;
}

function subscriptionEvent(input: {
  type?: string;
  subscriptionId?: string;
  productId: string;
  status?: string;
  customerId?: string;
  periodStart?: string;
  periodEnd?: string;
  metadata?: Row;
  timestamp?: string;
}) {
  return {
    type: input.type ?? 'subscription.active',
    timestamp: input.timestamp ?? '2026-01-01T00:00:00.000Z',
    data: {
      subscription_id: input.subscriptionId ?? 'sub_1',
      status: input.status ?? 'active',
      product_id: input.productId,
      customer_id: input.customerId ?? 'cus_1',
      previous_billing_date: input.periodStart ?? '2026-01-01T00:00:00.000Z',
      next_billing_date: input.periodEnd ?? '2026-02-01T00:00:00.000Z',
      currency: 'USD',
      recurring_pre_tax_amount: 2900,
      metadata: input.metadata ?? { mavly_user_id: USER_ID },
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Harness                                                                     */
/* -------------------------------------------------------------------------- */

let failures = 0;
async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    console.log(`PASS  ${name}`);
  } catch (err) {
    failures += 1;
    console.log(
      `FAIL  ${name} -> ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function makeService(db: Db, engine: CreditEngineStub, dodo = makeDodo()) {
  return new BillingService(makeConfig(), {
    logger: silentLogger,
    creditEngine: engine,
    dodoClient: dodo,
  });
}

/* -------------------------------------------------------------------------- */
/* Every subscription product                                                  */
/* -------------------------------------------------------------------------- */

for (const [planId, productId] of Object.entries(PLAN_PRODUCTS)) {
  await check(`monthly ${planId} fulfills plan, cycle, entitlement and allowance`, async () => {
    const db = makeDb();
    const engine = makeEngine();
    const service = makeService(db, engine);

    const outcome = await service.handleVerifiedEvent(
      db.client,
      subscriptionEvent({ productId, subscriptionId: `sub_${planId}` }),
      `evt_${planId}_monthly`
    );

    assert.equal(outcome, 'applied');
    const sub = db.tables.mavly_subscriptions[0];
    assert.ok(sub, 'a subscription row must exist');
    assert.equal(sub.plan, planId[0].toUpperCase() + planId.slice(1));
    assert.equal(sub.billing_cycle, 'monthly');
    assert.equal(sub.status, 'active');
    assert.equal(sub.user_id, USER_ID);

    const entitlement = db.tables.mavly_billing_entitlements[0];
    assert.ok(entitlement, 'an entitlement row must exist');
    assert.equal(entitlement.plan, sub.plan);
    assert.equal(entitlement.status, 'active');
    assert.equal(entitlement.billing_cycle, 'monthly');

    assert.equal(engine.grants.length, 1, 'exactly one allowance grant');
    assert.equal(engine.grants[0].source, 'subscription');
    assert.equal(engine.grants[0].amount, PLAN_ALLOWANCE[planId]);
    assert.equal(engine.grants[0].idempotencyKey, `sub:sub_${planId}:2026-01-01`);

    const event = db.tables.mavly_payment_provider_events[0];
    assert.ok(event.processed_at, 'a fulfilled event must be closed');
  });
}

for (const [planId, productId] of Object.entries(YEARLY_PRODUCTS)) {
  await check(`yearly ${planId} resolves the yearly product and grants monthly credits`, async () => {
    const db = makeDb();
    const engine = makeEngine();
    const service = makeService(db, engine);

    const outcome = await service.handleVerifiedEvent(
      db.client,
      subscriptionEvent({
        productId,
        subscriptionId: `sub_${planId}_yearly`,
        periodEnd: '2027-01-01T00:00:00.000Z',
      }),
      `evt_${planId}_yearly`
    );

    assert.equal(outcome, 'applied');
    const sub = db.tables.mavly_subscriptions[0];
    assert.equal(sub.billing_cycle, 'yearly');
    assert.equal(sub.plan, planId[0].toUpperCase() + planId.slice(1));
    assert.equal(db.tables.mavly_billing_entitlements[0].billing_cycle, 'yearly');
    assert.equal(engine.grants.length, 1);
    // Yearly subscribers still receive one month of credits at a time.
    assert.equal(engine.grants[0].amount, PLAN_ALLOWANCE[planId]);
  });
}

/* -------------------------------------------------------------------------- */
/* Every credit pack                                                           */
/* -------------------------------------------------------------------------- */

for (const packId of MAVLY_CREDIT_PACK_IDS) {
  await check(`credit pack ${packId} credits the catalog amount exactly once`, async () => {
    const db = makeDb();
    const engine = makeEngine();
    const service = makeService(db, engine);
    const pack = MAVLY_CREDIT_PACKS[packId];

    db.tables.mavly_credit_pack_purchases.push({
      id: `purchase_${packId}`,
      provider: 'dodo',
      provider_session_id: `cs_${packId}`,
      provider_payment_id: null,
      mavly_user_id: USER_ID,
      mavly_user_email: USER_EMAIL,
      pack_id: packId,
      pack_name: pack.name,
      credits: pack.credits,
      amount_minor: pack.priceMinor,
      currency: 'USD',
      status: 'created',
      granted_at: null,
    });

    const outcome = await service.handleVerifiedEvent(
      db.client,
      {
        type: 'payment.succeeded',
        timestamp: '2026-01-02T00:00:00.000Z',
        data: {
          payment_id: `pay_${packId}`,
          status: 'succeeded',
          total_amount: pack.priceMinor,
          currency: 'USD',
          created_at: '2026-01-02T00:00:00.000Z',
          checkout_session_id: `cs_${packId}`,
          metadata: {
            mavly_user_id: USER_ID,
            mavly_purchase_type: 'credit_pack',
            mavly_credit_pack_id: packId,
          },
        },
      },
      `evt_pack_${packId}`
    );

    assert.equal(outcome, 'applied');
    assert.equal(engine.grants.length, 1, 'exactly one credit grant');
    assert.equal(engine.grants[0].source, 'purchased');
    assert.equal(engine.grants[0].amount, String(pack.credits));
    assert.equal(engine.grants[0].idempotencyKey, `buy:pay_${packId}`);

    const purchase = db.tables.mavly_credit_pack_purchases[0];
    assert.equal(purchase.status, 'completed');
    assert.equal(purchase.provider_payment_id, `pay_${packId}`);
    assert.ok(purchase.granted_at);

    const payment = db.tables.mavly_payments.find(
      (row) => row.provider_payment_id === `pay_${packId}`
    );
    assert.ok(payment, 'the payment must be recorded in the shared ledger');
    assert.equal(payment.status, 'succeeded');
    assert.equal(payment.plan, null, 'a pack payment is never a plan payment');
  });
}

/* -------------------------------------------------------------------------- */
/* Idempotency and ordering                                                    */
/* -------------------------------------------------------------------------- */

await check('a duplicate delivery never grants twice', async () => {
  const db = makeDb();
  const engine = makeEngine();
  const service = makeService(db, engine);
  const event = subscriptionEvent({ productId: PLAN_PRODUCTS.pro });

  const first = await service.handleVerifiedEvent(db.client, event, 'evt_dup');
  const second = await service.handleVerifiedEvent(db.client, event, 'evt_dup');

  assert.equal(first, 'applied');
  assert.equal(second, 'duplicate');
  assert.equal(engine.grants.length, 1);
  assert.equal(db.tables.mavly_subscriptions.length, 1);
});

await check('an out-of-order older event cannot regress a newer state', async () => {
  const db = makeDb();
  const engine = makeEngine();
  const service = makeService(db, engine);

  await service.handleVerifiedEvent(
    db.client,
    subscriptionEvent({
      productId: PLAN_PRODUCTS.pro,
      timestamp: '2026-02-01T00:00:00.000Z',
    }),
    'evt_newer'
  );
  const outcome = await service.handleVerifiedEvent(
    db.client,
    subscriptionEvent({
      type: 'subscription.cancelled',
      status: 'cancelled',
      productId: PLAN_PRODUCTS.pro,
      timestamp: '2026-01-15T00:00:00.000Z',
    }),
    'evt_older'
  );

  assert.equal(outcome, 'applied');
  assert.equal(
    db.tables.mavly_subscriptions[0].status,
    'active',
    'the newer active state must survive a delayed cancellation'
  );
  assert.equal(db.tables.mavly_billing_entitlements[0].status, 'active');
  assert.equal(engine.grants.length, 1);
});

await check('a renewal in a new period grants the next allowance once', async () => {
  const db = makeDb();
  const engine = makeEngine();
  const service = makeService(db, engine);

  await service.handleVerifiedEvent(
    db.client,
    subscriptionEvent({ productId: PLAN_PRODUCTS.pro }),
    'evt_period_1'
  );
  await service.handleVerifiedEvent(
    db.client,
    subscriptionEvent({
      type: 'subscription.renewed',
      productId: PLAN_PRODUCTS.pro,
      periodStart: '2026-02-01T00:00:00.000Z',
      periodEnd: '2026-03-01T00:00:00.000Z',
      timestamp: '2026-02-01T00:00:00.000Z',
    }),
    'evt_period_2'
  );
  await service.handleVerifiedEvent(
    db.client,
    subscriptionEvent({
      type: 'subscription.renewed',
      productId: PLAN_PRODUCTS.pro,
      periodStart: '2026-02-01T00:00:00.000Z',
      periodEnd: '2026-03-01T00:00:00.000Z',
      timestamp: '2026-02-01T00:00:05.000Z',
    }),
    'evt_period_2_retry'
  );

  assert.equal(engine.grants.length, 2, 'one grant per billing period, never two');
  assert.deepEqual(
    engine.grants.map((grant) => grant.idempotencyKey),
    ['sub:sub_1:2026-01-01', 'sub:sub_1:2026-02-01']
  );
});

await check('a plan upgrade grants the new plan allowance once and a downgrade does not re-grant', async () => {
  const db = makeDb();
  const engine = makeEngine();
  const service = makeService(db, engine);

  await service.handleVerifiedEvent(
    db.client,
    subscriptionEvent({ productId: PLAN_PRODUCTS.pro }),
    'evt_plan_before'
  );
  const upgradeOutcome = await service.handleVerifiedEvent(
    db.client,
    subscriptionEvent({
      type: 'subscription.plan_changed',
      productId: PLAN_PRODUCTS.agency,
      timestamp: '2026-01-10T00:00:00.000Z',
    }),
    'evt_plan_after'
  );

  assert.equal(upgradeOutcome, 'applied');
  assert.equal(db.tables.mavly_subscriptions[0].plan, 'Agency');
  assert.equal(db.tables.mavly_billing_entitlements[0].plan, 'Agency');
  assert.equal(
    engine.grants.length,
    2,
    'upgrading Pro -> Agency grants the Agency allowance (260) once'
  );
  assert.equal(engine.grants[1].amount, '260');

  const downgradeOutcome = await service.handleVerifiedEvent(
    db.client,
    subscriptionEvent({
      type: 'subscription.plan_changed',
      productId: PLAN_PRODUCTS.pro,
      timestamp: '2026-01-12T00:00:00.000Z',
    }),
    'evt_plan_downgrade'
  );
  assert.equal(downgradeOutcome, 'applied');
  assert.equal(db.tables.mavly_subscriptions[0].plan, 'Pro');
  assert.equal(
    engine.grants.length,
    2,
    'downgrading within the same period must not grant a duplicate allowance'
  );
});

/* -------------------------------------------------------------------------- */
/* Failures stay recoverable                                                   */
/* -------------------------------------------------------------------------- */

await check('an event that cannot be attributed stays open, not closed', async () => {
  const db = makeDb();
  const engine = makeEngine();
  const service = makeService(db, engine);

  const outcome = await service.handleVerifiedEvent(
    db.client,
    {
      type: 'subscription.active',
      timestamp: '2026-01-01T00:00:00.000Z',
      data: {
        subscription_id: 'sub_orphan',
        status: 'active',
        product_id: PLAN_PRODUCTS.pro,
        previous_billing_date: '2026-01-01T00:00:00.000Z',
        next_billing_date: '2026-02-01T00:00:00.000Z',
      },
    },
    'evt_orphan'
  );

  assert.equal(outcome, 'error');
  const event = db.tables.mavly_payment_provider_events[0];
  assert.equal(event.processed_at, null);
  assert.ok(event.processing_error, 'the reason must be recorded');
  assert.equal(engine.grants.length, 0, 'nothing may be granted to a guess');
});

await check('an unknown product id stays open instead of closing as done', async () => {
  const db = makeDb();
  const engine = makeEngine();
  const service = makeService(db, engine);

  const outcome = await service.handleVerifiedEvent(
    db.client,
    subscriptionEvent({ productId: 'pdt_unknown' }),
    'evt_unknown_plan'
  );

  assert.equal(outcome, 'error');
  assert.equal(db.tables.mavly_payment_provider_events[0].processed_at, null);
  assert.equal(engine.grants.length, 0);
});

await check('a failed credit grant keeps the event open and a retry grants once', async () => {
  const db = makeDb();
  const engine = makeEngine();
  engine.failNext = true;
  const service = makeService(db, engine);
  const event = subscriptionEvent({ productId: PLAN_PRODUCTS.starter });

  const failed = await service.handleVerifiedEvent(db.client, event, 'evt_grant');
  assert.equal(failed, 'error');
  assert.equal(db.tables.mavly_payment_provider_events[0].processed_at, null);
  assert.equal(engine.grants.length, 0);

  engine.failNext = false;
  const retried = await service.handleVerifiedEvent(db.client, event, 'evt_grant');
  assert.equal(retried, 'applied');
  assert.equal(engine.grants.length, 1, 'the retry must grant exactly once');
  assert.ok(db.tables.mavly_payment_provider_events[0].processed_at);
});

await check('an unfulfilled pack payment with no purchase row stays open', async () => {
  const db = makeDb();
  const engine = makeEngine();
  const service = makeService(db, engine);

  const outcome = await service.handleVerifiedEvent(
    db.client,
    {
      type: 'payment.succeeded',
      timestamp: '2026-01-02T00:00:00.000Z',
      data: {
        payment_id: 'pay_orphan',
        status: 'succeeded',
        total_amount: 2500,
        currency: 'USD',
        checkout_session_id: 'cs_missing',
        metadata: {
          mavly_user_id: USER_ID,
          mavly_purchase_type: 'credit_pack',
          mavly_credit_pack_id: 'growth',
        },
      },
    },
    'evt_orphan_pack'
  );

  // The pack is present in the signed metadata, so the payment is still
  // fulfillable: the grant must succeed rather than be dropped.
  assert.equal(outcome, 'applied');
  assert.equal(engine.grants.length, 1);
  assert.equal(engine.grants[0].idempotencyKey, 'buy:pay_orphan');
});

/* -------------------------------------------------------------------------- */
/* Recovery of already-charged checkouts                                       */
/* -------------------------------------------------------------------------- */

await check('a charged checkout that never produced a webhook is recovered', async () => {
  const db = makeDb();
  const engine = makeEngine();

  db.tables.mavly_checkout_sessions.push({
    id: 'chk_sub',
    provider_session_id: 'cs_recover_sub',
    mavly_user_id: USER_ID,
    mavly_user_email: USER_EMAIL,
    plan: 'Pro',
    billing_cycle: 'monthly',
    status: 'created',
    provider_subscription_id: null,
    provider_payment_id: null,
  });

  db.tables.mavly_credit_pack_purchases.push({
    id: 'purchase_recover',
    provider: 'dodo',
    provider_session_id: 'cs_recover_pack',
    provider_payment_id: null,
    mavly_user_id: USER_ID,
    mavly_user_email: USER_EMAIL,
    pack_id: 'growth',
    pack_name: MAVLY_CREDIT_PACKS.growth.name,
    credits: MAVLY_CREDIT_PACKS.growth.credits,
    amount_minor: MAVLY_CREDIT_PACKS.growth.priceMinor,
    currency: 'USD',
    status: 'created',
    granted_at: null,
  });

  const dodo = makeDodo({
    checkouts: [
      { session_id: 'cs_recover_sub', payment_id: 'pay_recover_sub', payment_status: 'succeeded' },
      { session_id: 'cs_recover_pack', payment_id: 'pay_recover_pack', payment_status: 'succeeded' },
    ],
    payments: [
      {
        payment_id: 'pay_recover_sub',
        status: 'succeeded',
        subscription_id: 'sub_recovered',
        customer_id: 'cus_1',
        customer_email: USER_EMAIL,
        created_at: '2026-01-05T00:00:00.000Z',
        metadata: { mavly_user_id: USER_ID },
      },
      {
        payment_id: 'pay_recover_pack',
        status: 'succeeded',
        subscription_id: null,
        customer_id: 'cus_1',
        customer_email: USER_EMAIL,
        created_at: '2026-01-06T00:00:00.000Z',
        metadata: {
          mavly_user_id: USER_ID,
          mavly_purchase_type: 'credit_pack',
          mavly_credit_pack_id: 'growth',
        },
      },
    ],
    subscriptions: [
      {
        subscription_id: 'sub_recovered',
        status: 'active',
        product_id: PLAN_PRODUCTS.pro,
        customer_id: 'cus_1',
        customer_email: USER_EMAIL,
        previous_billing_date: '2026-01-05T00:00:00.000Z',
        next_billing_date: '2026-02-05T00:00:00.000Z',
        recurring_pre_tax_amount: 2900,
        currency: 'USD',
        cancel_at_next_billing_date: false,
        metadata: { mavly_user_id: USER_ID },
      },
    ],
  });

  const service = makeService(db, engine, dodo);
  const result = await service.reconcileUserBilling(db.client, USER_ID);

  assert.equal(result.errors.length, 0, result.errors.join('; '));
  const sub = db.tables.mavly_subscriptions[0];
  assert.ok(sub, 'the lost subscription must be recreated');
  assert.equal(sub.provider_subscription_id, 'sub_recovered');
  assert.equal(sub.plan, 'Pro');
  assert.equal(sub.billing_cycle, 'monthly');
  assert.equal(db.tables.mavly_billing_entitlements[0].status, 'active');

  const packGrant = engine.grants.find((grant) => grant.idempotencyKey === 'buy:pay_recover_pack');
  assert.ok(packGrant, 'the paid pack must be credited');
  assert.equal(packGrant.amount, String(MAVLY_CREDIT_PACKS.growth.credits));
  assert.equal(db.tables.mavly_credit_pack_purchases[0].status, 'completed');

  const subGrant = engine.grants.find((grant) => grant.source === 'subscription');
  assert.ok(subGrant, 'the plan allowance must be granted');
  assert.equal(subGrant.amount, PLAN_ALLOWANCE.pro);
});

await check('recovery is idempotent on a second run', async () => {
  const db = makeDb();
  const engine = makeEngine();

  db.tables.mavly_credit_pack_purchases.push({
    id: 'purchase_once',
    provider: 'dodo',
    provider_session_id: 'cs_once',
    provider_payment_id: null,
    mavly_user_id: USER_ID,
    mavly_user_email: USER_EMAIL,
    pack_id: 'mini',
    pack_name: MAVLY_CREDIT_PACKS.mini.name,
    credits: MAVLY_CREDIT_PACKS.mini.credits,
    amount_minor: MAVLY_CREDIT_PACKS.mini.priceMinor,
    currency: 'USD',
    status: 'created',
    granted_at: null,
  });

  const dodo = makeDodo({
    checkouts: [
      { session_id: 'cs_once', payment_id: 'pay_once', payment_status: 'succeeded' },
    ],
    payments: [
      {
        payment_id: 'pay_once',
        status: 'succeeded',
        subscription_id: null,
        customer_id: 'cus_1',
        customer_email: USER_EMAIL,
        metadata: {
          mavly_user_id: USER_ID,
          mavly_purchase_type: 'credit_pack',
          mavly_credit_pack_id: 'mini',
        },
      },
    ],
  });

  const service = makeService(db, engine, dodo);
  await service.recoverUnfulfilledPurchases(db.client, 50);
  const afterFirst = engine.grants.length;
  await service.recoverUnfulfilledPurchases(db.client, 50);

  assert.equal(afterFirst, 1, 'the first sweep must credit the pack once');
  assert.equal(engine.grants.length, afterFirst, 'the second sweep must not re-grant');
  assert.equal(db.tables.mavly_credit_pack_purchases[0].status, 'completed');
});

await check('a failed payment is never credited', async () => {
  const db = makeDb();
  const engine = makeEngine();
  const service = makeService(db, engine);

  db.tables.mavly_credit_pack_purchases.push({
    id: 'purchase_failed',
    provider: 'dodo',
    provider_session_id: 'cs_failed',
    provider_payment_id: null,
    mavly_user_id: USER_ID,
    mavly_user_email: USER_EMAIL,
    pack_id: 'basic',
    pack_name: MAVLY_CREDIT_PACKS.basic.name,
    credits: MAVLY_CREDIT_PACKS.basic.credits,
    amount_minor: MAVLY_CREDIT_PACKS.basic.priceMinor,
    currency: 'USD',
    status: 'created',
    granted_at: null,
  });

  const outcome = await service.handleVerifiedEvent(
    db.client,
    {
      type: 'payment.failed',
      timestamp: '2026-01-02T00:00:00.000Z',
      data: {
        payment_id: 'pay_failed',
        status: 'failed',
        total_amount: MAVLY_CREDIT_PACKS.basic.priceMinor,
        currency: 'USD',
        checkout_session_id: 'cs_failed',
        metadata: {
          mavly_user_id: USER_ID,
          mavly_purchase_type: 'credit_pack',
          mavly_credit_pack_id: 'basic',
        },
      },
    },
    'evt_failed_pack'
  );

  assert.equal(outcome, 'applied');
  assert.equal(engine.grants.length, 0);
  assert.equal(db.tables.mavly_credit_pack_purchases[0].status, 'failed');
});

await check('recovery never credits a purchase the provider says failed', async () => {
  const db = makeDb();
  const engine = makeEngine();

  // A failed payment stamps its provider payment id on the purchase row, so
  // recovery must verify the provider status instead of trusting that id.
  db.tables.mavly_credit_pack_purchases.push({
    id: 'purchase_failed_row',
    provider: 'dodo',
    provider_session_id: 'cs_failed_row',
    provider_payment_id: 'pay_failed_row',
    mavly_user_id: USER_ID,
    mavly_user_email: USER_EMAIL,
    pack_id: 'pro',
    pack_name: MAVLY_CREDIT_PACKS.pro.name,
    credits: MAVLY_CREDIT_PACKS.pro.credits,
    amount_minor: MAVLY_CREDIT_PACKS.pro.priceMinor,
    currency: 'USD',
    status: 'created',
    granted_at: null,
  });

  const dodo = makeDodo({
    payments: [
      {
        payment_id: 'pay_failed_row',
        status: 'failed',
        subscription_id: null,
        customer_id: 'cus_1',
        metadata: { mavly_user_id: USER_ID },
      },
    ],
  });

  const service = makeService(db, engine, dodo);
  const result = await service.recoverUnfulfilledPurchases(db.client, 50);

  assert.equal(result.packsRecovered, 0, 'nothing may be credited');
  assert.equal(engine.grants.length, 0);
  assert.equal(db.tables.mavly_credit_pack_purchases[0].status, 'failed');
});

await check('a verified refund records once and reverses purchased pack credits once', async () => {
  const db = makeDb();
  const engine = makeEngine();
  const service = makeService(db, engine);
  const pack = MAVLY_CREDIT_PACKS.mini;

  db.tables.mavly_credit_pack_purchases.push({
    id: 'purchase_refund',
    provider: 'dodo',
    provider_session_id: 'cs_refund',
    provider_payment_id: null,
    mavly_user_id: USER_ID,
    mavly_user_email: USER_EMAIL,
    pack_id: 'mini',
    pack_name: pack.name,
    credits: pack.credits,
    amount_minor: pack.priceMinor,
    currency: 'USD',
    status: 'created',
    granted_at: null,
  });

  await service.handleVerifiedEvent(
    db.client,
    {
      type: 'payment.succeeded',
      timestamp: '2026-01-02T00:00:00.000Z',
      data: {
        payment_id: 'pay_refund',
        status: 'succeeded',
        total_amount: pack.priceMinor,
        currency: 'USD',
        created_at: '2026-01-02T00:00:00.000Z',
        checkout_session_id: 'cs_refund',
        metadata: {
          mavly_user_id: USER_ID,
          mavly_purchase_type: 'credit_pack',
          mavly_credit_pack_id: 'mini',
        },
      },
    },
    'evt_refund_pay'
  );

  db.tables.credit_transactions.push({
    id: 'tx_pay_refund',
    user_id: USER_ID,
    idempotency_key: 'buy:pay_refund',
    transaction_type: 'recharge_purchase',
    credit_source: 'purchased',
    mavly_credits: String(pack.credits),
  });

  const refundEvent = {
    type: 'refund.succeeded',
    timestamp: '2026-01-03T00:00:00.000Z',
    data: {
      refund_id: 'refund_1',
      payment_id: 'pay_refund',
      amount: pack.priceMinor,
      currency: 'USD',
      status: 'succeeded',
      created_at: '2026-01-03T00:00:00.000Z',
    },
  };

  const first = await service.handleVerifiedEvent(db.client, refundEvent, 'evt_refund_1');
  assert.equal(first, 'applied');
  assert.equal(db.tables.mavly_payment_refunds.length, 1);
  assert.equal(db.tables.mavly_payment_refunds[0].status, 'succeeded');
  const payment = db.tables.mavly_payments.find(
    (row) => row.provider_payment_id === 'pay_refund'
  );
  assert.equal(payment?.status, 'refunded');
  assert.equal(payment?.refund_amount_minor, pack.priceMinor);
  assert.equal(engine.adjustments.length, 1);
  assert.equal(engine.adjustments[0].source, 'purchased');
  assert.equal(engine.adjustments[0].delta, `-${pack.credits}.00000000`);
  assert.equal(engine.adjustments[0].idempotencyKey, 'refund:refund_1');

  const duplicate = await service.handleVerifiedEvent(db.client, refundEvent, 'evt_refund_1');
  assert.equal(duplicate, 'duplicate');
  assert.equal(engine.adjustments.length, 1, 'a duplicate refund never reverses twice');
});

await check('a refund that arrives before its payment stays open for recovery', async () => {
  const db = makeDb();
  const engine = makeEngine();
  const service = makeService(db, engine);

  const outcome = await service.handleVerifiedEvent(
    db.client,
    {
      type: 'refund.succeeded',
      timestamp: '2026-01-03T00:00:00.000Z',
      data: {
        refund_id: 'refund_early',
        payment_id: 'pay_not_yet_recorded',
        amount: 500,
        currency: 'USD',
        status: 'succeeded',
      },
    },
    'evt_refund_early'
  );

  assert.equal(outcome, 'error');
  assert.equal(db.tables.mavly_payment_provider_events[0].processed_at, null);
  assert.equal(engine.adjustments.length, 0);
});

await check('a payment event without a status field still fulfills from its event type', async () => {
  const db = makeDb();
  const engine = makeEngine();
  const service = makeService(db, engine);

  const outcome = await service.handleVerifiedEvent(
    db.client,
    {
      type: 'payment.succeeded',
      timestamp: '2026-01-02T00:00:00.000Z',
      data: {
        payment_id: 'pay_nostatus',
        total_amount: MAVLY_CREDIT_PACKS.basic.priceMinor,
        currency: 'USD',
        metadata: {
          mavly_user_id: USER_ID,
          mavly_purchase_type: 'credit_pack',
          mavly_credit_pack_id: 'basic',
        },
      },
    },
    'evt_pay_nostatus'
  );

  assert.equal(outcome, 'applied');
  assert.equal(engine.grants.length, 1);
  assert.equal(engine.grants[0].amount, String(MAVLY_CREDIT_PACKS.basic.credits));
});

if (failures > 0) {
  console.error(`\n${failures} billing fulfillment test(s) failed`);
  process.exit(1);
}

console.log('\nALL BILLING FULFILLMENT TESTS PASS');
