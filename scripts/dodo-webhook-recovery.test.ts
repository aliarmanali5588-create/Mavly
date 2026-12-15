import assert from 'node:assert/strict';
import { BillingService } from '../server/payments/billingService.ts';
import { resolveDodoConfig, type ServerConfig } from '../server/config.ts';
import { resolveVercelConfig } from '../server/vercel/config.ts';
import { resolveGitHubConfig } from '../server/github/config.ts';
import { resolveCloudflareConfig } from '../server/cloudflare/config.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';
import { resolveReferralConfig } from '../server/referrals/config.ts';

/**
 * Webhook recoverability.
 *
 * The router applies a verified event before it acknowledges it, so a provider
 * that receives a 5xx redelivers. Even so, the event row must be the durable
 * record that a paid customer is owed something, because a redelivery is not
 * guaranteed. These tests pin the three properties that make that safe:
 *
 *   1. A failed apply leaves the event open (retry_pending), never closed.
 *   2. A redelivery of an open event re-applies it; a closed event is a
 *      genuine duplicate and changes nothing.
 *   3. The retry sweep replays anything still open.
 *
 * The Supabase client and the credit engine are hand-written in-memory stubs:
 * no network, no secrets.
 */

type Row = Record<string, unknown>;

interface StubOptions {
  /** When set, the first apply attempt throws before completing. */
  failFirstApply?: boolean;
}

function makeStub(options: StubOptions = {}) {
  const events: Row[] = [];
  const grants: string[] = [];
  const entitlements: Row[] = [];
  let applyAttempts = 0;

  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'record_provider_event') {
        const id = String(args.p_event_id);
        if (events.some((row) => row.provider_event_id === id)) {
          return { data: false, error: null };
        }
        events.push({
          provider_event_id: id,
          event_type: args.p_event_type,
          payload: args.p_payload,
          processed_at: null,
          processing_error: null,
        });
        return { data: true, error: null };
      }

      if (fn === 'finish_provider_event') {
        const row = events.find(
          (item) => item.provider_event_id === args.p_event_id
        );
        if (row) {
          row.processed_at = args.p_error === null ? 'now' : null;
          row.processing_error = args.p_error;
        }
        return { data: null, error: null };
      }

      if (fn === 'apply_billing_entitlement') {
        applyAttempts += 1;
        if (options.failFirstApply && applyAttempts === 1) {
          // Supabase resolves RPC failures as { data: null, error }, it does
          // not throw: the service must surface that as a failed apply.
          return { data: null, error: { message: 'stub entitlement write failed', code: 'P0001' } };
        }
        entitlements.push({ plan: args.p_plan, status: args.p_status });
        return { data: null, error: null };
      }

      return { data: null, error: null };
    },
    from: (table: string) => {
      // Every query in the service ends in one of these terminal shapes, so the
      // chain is built to satisfy whichever the caller uses.
      let eventFilter: unknown = null;
      const maybeSingle = async () => {
        if (table === 'mavly_payment_provider_events') {
          const row = events.find(
            (item) => item.provider_event_id === eventFilter
          );
          return { data: row ?? null, error: null };
        }
        if (table === 'mavly_checkout_sessions') {
          // The checkout row is the authoritative user mapping.
          return {
            data: {
              id: 'chk_stub_1',
              mavly_user_id: '00000000-0000-0000-0000-000000000001',
              mavly_user_email: 'stub@example.test',
              plan: 'Pro',
              billing_cycle: 'monthly',
              provider_subscription_id: 'sub_stub_1',
            },
            error: null,
          };
        }
        if (table === 'mavly_subscriptions') {
          return { data: null, error: null };
        }
        return { data: null, error: null };
      };
      const terminal = async () => {
        if (table === 'mavly_payment_provider_events') {
          return {
            data: events
              .filter((row) => row.processed_at === null)
              .map((row) => ({
                provider_event_id: row.provider_event_id,
                event_type: row.event_type,
                received_at: '2026-12-15T00:00:00.000Z',
              })),
            error: null,
          };
        }
        if (table === 'mavly_checkout_sessions') {
          // Read with `.limit(1)`, so the client resolves an array.
          const single = await maybeSingle();
          return { data: single.data ? [single.data] : [], error: null };
        }
        return { data: [], error: null };
      };

      // Each terminal is a real Promise, which is how the Supabase client
      // behaves: `await query.limit(n)` and `await query.maybeSingle()`.
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (column: string, value: unknown) => {
          if (column === 'provider_event_id') eventFilter = value;
          return chain;
        },
        is: () => chain,
        order: () => chain,
        limit: () => Promise.resolve(terminal()),
        maybeSingle: () => Promise.resolve(maybeSingle()),
        update: () => chain,
      };
      return chain;
    },
  };

  return {
    client: client as never,
    events,
    grants,
    entitlements,
    attempts: () => applyAttempts,
  };
}

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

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
  base.dodo = resolveDodoConfig(false);
  return base;
}

interface FakeCreditEngine {
  grants: Array<{ source: 'subscription' | 'purchased'; userId: string; amount: string; idempotencyKey: string }>;
  failNext: boolean;
  grantSubscriptionCredits(input: {
    userId: string;
    amount: string;
    idempotencyKey: string;
  }): Promise<{ ok: true; granted: boolean } | { ok: false; code: string; message: string }>;
  grantPurchasedCredits(input: {
    userId: string;
    amount: string;
    idempotencyKey: string;
  }): Promise<{ ok: true; granted: boolean } | { ok: false; code: string; message: string }>;
}

function makeEngine(): FakeCreditEngine {
  const engine: FakeCreditEngine = {
    grants: [],
    failNext: false,
    async grantSubscriptionCredits(input) {
      if (engine.failNext) {
        return { ok: false, code: 'GRANT_FAILED', message: 'stub grant failure' };
      }
      engine.grants.push({ source: 'subscription', ...input });
      return { ok: true, granted: true };
    },
    async grantPurchasedCredits(input) {
      if (engine.failNext) {
        return { ok: false, code: 'GRANT_FAILED', message: 'stub grant failure' };
      }
      engine.grants.push({ source: 'purchased', ...input });
      return { ok: true, granted: true };
    },
  };
  return engine;
}

function makeService(engine: FakeCreditEngine = makeEngine()) {
  return new BillingService(makeConfig(), { creditEngine: engine });
}

const subscriptionEvent = {
  type: 'subscription.active',
  timestamp: '2026-12-15T00:00:00.000Z',
  data: {
    subscription_id: 'sub_stub_1',
    status: 'active',
    product_id: 'pdt_test_pro',
    customer_id: 'cus_stub_1',
    metadata: { mavly_user_id: '00000000-0000-0000-0000-000000000001' },
  },
};

let failures = 0;
async function check(
  name: string,
  run: () => Promise<void>
): Promise<void> {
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

await check('a failed apply leaves the event retry_pending, not processed', async () => {
  const stub = makeStub({ failFirstApply: true });
  const service = makeService();
  const outcome = await service.handleVerifiedEvent(
    stub.client,
    subscriptionEvent,
    'evt-1'
  );

  assert.equal(outcome, 'error');
  assert.equal(stub.events.length, 1, 'the event must stay recorded');
  assert.equal(
    stub.events[0].processed_at,
    null,
    'an unapplied event must not look processed'
  );
  assert.ok(stub.events[0].processing_error, 'the error must be recorded');
});

await check('a redelivery of the open event re-applies it', async () => {
  const stub = makeStub({ failFirstApply: true });
  const service = makeService();

  await service.handleVerifiedEvent(stub.client, subscriptionEvent, 'evt-1');
  const outcome = await service.handleVerifiedEvent(
    stub.client,
    subscriptionEvent,
    'evt-1'
  );

  assert.equal(outcome, 'applied');
  assert.equal(stub.events[0].processed_at !== null, true);
  assert.equal(stub.entitlements.length, 1, 'exactly one entitlement write');
});

await check('a closed event is a duplicate and changes nothing', async () => {
  const stub = makeStub();
  const service = makeService();

  await service.handleVerifiedEvent(stub.client, subscriptionEvent, 'evt-1');
  const before = stub.entitlements.length;
  const outcome = await service.handleVerifiedEvent(
    stub.client,
    subscriptionEvent,
    'evt-1'
  );

  assert.equal(outcome, 'duplicate');
  assert.equal(
    stub.entitlements.length,
    before,
    'a duplicate must not write again'
  );
});

await check('the retry sweep recovers an acknowledged but unapplied event', async () => {
  const stub = makeStub({ failFirstApply: true });
  const service = makeService();

  await service.handleVerifiedEvent(stub.client, subscriptionEvent, 'evt-1');
  const pending = await service.listPendingEvents(stub.client, 10);
  assert.equal(pending.length, 1, 'the open event must be listed');

  const result = await service.retryPendingEvents(stub.client, 10);
  assert.equal(result.recovered, 1);
  assert.equal(stub.events[0].processed_at !== null, true);
});

if (failures > 0) {
  console.error(`\n${failures} webhook recoverability test(s) failed`);
  process.exit(1);
}

console.log('\nALL WEBHOOK RECOVERABILITY TESTS PASS');