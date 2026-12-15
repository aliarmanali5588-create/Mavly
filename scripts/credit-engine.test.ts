import assert from 'node:assert/strict';
import test from 'node:test';
import { Decimal } from 'decimal.js';
import {
  availableCredits,
  convertTotalumToMavly,
  readTotalumCredits,
  splitCharge,
  toLedgerString,
} from '../server/credits/creditMath.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';

/**
 * These tests prove the financial rules of the credit engine without real
 * money or real Totalum credits. They model the exact reservation, split and
 * settlement rules implemented by the SQL functions in
 * supabase/migrations/013_credit_engine.sql, including a serialized account
 * lock and unique idempotency keys.
 */

interface Account {
  subscription: Decimal;
  purchased: Decimal;
  reserved: Decimal;
}

interface Tx {
  key: string;
  type: string;
  amount: Decimal;
  status: string;
  user: string;
  reservationKey?: string | null;
}

class InMemoryCreditLedger {
  private accounts = new Map<string, Account>();
  private transactions = new Map<string, Tx>();
  private lock: Promise<unknown> = Promise.resolve();

  /** Serializes every balance-changing operation, like SELECT ... FOR UPDATE. */
  private serialize<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private account(user: string): Account {
    let acc = this.accounts.get(user);
    if (!acc) {
      acc = {
        subscription: new Decimal(0),
        purchased: new Decimal(0),
        reserved: new Decimal(0),
      };
      this.accounts.set(user, acc);
    }
    return acc;
  }

  read(user: string) {
    const acc = this.account(user);
    return {
      subscription: toLedgerString(acc.subscription),
      purchased: toLedgerString(acc.purchased),
      reserved: toLedgerString(acc.reserved),
      available: toLedgerString(
        availableCredits({
          subscriptionCredits: acc.subscription,
          purchasedCredits: acc.purchased,
          reservedCredits: acc.reserved,
        })
      ),
    };
  }

  txCount(keyPrefix?: string): number {
    return [...this.transactions.keys()].filter((key) =>
      keyPrefix ? key.startsWith(keyPrefix) : true
    ).length;
  }

  grant(
    user: string,
    source: 'subscription' | 'purchased',
    amount: string,
    key: string
  ) {
    return this.serialize(() => {
      if (this.transactions.has(key)) return { granted: false, duplicate: true };
      const acc = this.account(user);
      const value = new Decimal(amount);
      if (source === 'subscription') acc.subscription = acc.subscription.plus(value);
      else acc.purchased = acc.purchased.plus(value);
      this.transactions.set(key, {
        key,
        type: source === 'subscription' ? 'subscription_grant' : 'recharge_purchase',
        amount: value,
        status: 'settled',
        user,
      });
      return { granted: true, duplicate: false };
    });
  }

  reserve(user: string, amount: string, key: string) {
    return this.serialize(() => {
      if (this.transactions.has(key)) {
        return { ok: true as const, duplicate: true };
      }
      const acc = this.account(user);
      const value = new Decimal(amount);
      const available = availableCredits({
        subscriptionCredits: acc.subscription,
        purchasedCredits: acc.purchased,
        reservedCredits: acc.reserved,
      });
      if (available.lt(value)) {
        return { ok: false as const, error: 'INSUFFICIENT_CREDITS' };
      }
      acc.reserved = acc.reserved.plus(value);
      this.transactions.set(key, {
        key,
        type: 'reservation',
        amount: value.neg(),
        status: 'pending',
        user,
      });
      return { ok: true as const, duplicate: false };
    });
  }

  release(user: string, reservationKey: string, key: string) {
    return this.serialize(() => {
      if (this.transactions.has(key)) return { released: '0', duplicate: true };
      const reservation = this.transactions.get(reservationKey);
      const amount =
        reservation && reservation.user === user
          ? reservation.amount.neg()
          : new Decimal(0);
      const acc = this.account(user);
      acc.reserved = Decimal.max(acc.reserved.minus(amount), 0);
      this.transactions.set(key, {
        key,
        type: 'reservation_release',
        amount,
        status: 'settled',
        user,
        reservationKey,
      });
      return { released: toLedgerString(amount), duplicate: false };
    });
  }

  settle(input: {
    user: string;
    key: string;
    reservationKey: string | null;
    totalumCredits: string;
  }) {
    return this.serialize(() => {
      if (this.transactions.has(input.key)) {
        return { duplicate: true, charged: '0', unbilled: '0' };
      }
      const acc = this.account(input.user);
      const reservation = input.reservationKey
        ? this.transactions.get(input.reservationKey)
        : null;
      const released =
        reservation && reservation.user === input.user
          ? reservation.amount.neg()
          : new Decimal(0);

      const availableAfter = acc.subscription
        .plus(acc.purchased)
        .minus(Decimal.max(acc.reserved.minus(released), 0));

      const requested = new Decimal(input.totalumCredits);
      const charge = Decimal.min(requested, availableAfter);
      const split = splitCharge({
        subscriptionCredits: acc.subscription,
        purchasedCredits: acc.purchased,
        amount: charge,
      });

      acc.subscription = acc.subscription.minus(split.subscriptionUsed);
      acc.purchased = acc.purchased.minus(split.purchasedUsed);
      acc.reserved = Decimal.max(acc.reserved.minus(released), 0);

      this.transactions.set(input.key, {
        key: input.key,
        type: 'actual_usage',
        amount: split.totalCharged.neg(),
        status: 'settled',
        user: input.user,
        reservationKey: input.reservationKey,
      });

      if (released.gt(0)) {
        this.transactions.set(`${input.key}:release`, {
          key: `${input.key}:release`,
          type: 'reservation_release',
          amount: released,
          status: 'settled',
          user: input.user,
          reservationKey: input.reservationKey,
        });
      }

      return {
        duplicate: false,
        charged: toLedgerString(split.totalCharged),
        unbilled: toLedgerString(split.unbilled),
        subscriptionUsed: toLedgerString(split.subscriptionUsed),
        purchasedUsed: toLedgerString(split.purchasedUsed),
      };
    });
  }

  /** Simulates a fixed action: reserve price, then settle actual or release. */
  fixedAction(input: {
    user: string;
    operationId: string;
    action: string;
    price: string;
    actual: string | null;
  }) {
    const reservationKey = `reserve:fixed:${input.action}:${input.operationId}`;
    const settlementKey = `usage:fixed:${input.action}:${input.operationId}`;
    return (async () => {
      const reserved = await this.reserve(input.user, input.price, reservationKey);
      if (!reserved.ok) return reserved;
      if (input.actual === null) {
        await this.release(input.user, reservationKey, `release:${reservationKey}`);
        return { pending: true };
      }
      const settled = await this.settle({
        user: input.user,
        key: settlementKey,
        reservationKey,
        totalumCredits: input.actual,
      });
      return { pending: false, ...settled };
    })();
  }

  /** Infrastructure charge keyed by project/date/category. */
  infra(input: {
    user: string;
    projectId: string;
    date: string;
    category: string;
    credits: string;
  }) {
    const key = `infra:${input.projectId}:${input.date}:${input.category}`;
    return this.settle({
      user: input.user,
      key,
      reservationKey: null,
      totalumCredits: input.credits,
    });
  }
}

function seededLedger(subscription = '100', purchased = '0') {
  const ledger = new InMemoryCreditLedger();
  return ledger.grant('u1', 'subscription', subscription, 'grant:sub:1').then(() => {
    if (purchased !== '0') {
      return ledger.grant('u1', 'purchased', purchased, 'grant:buy:1');
    }
    return undefined;
  }).then(() => ledger);
}

/* -------------------------------------------------------------------------- */
/* A. Generation                                                              */
/* -------------------------------------------------------------------------- */

test('generation: 10 credit run charges exactly 10', async () => {
  const ledger = await seededLedger('100');
  await ledger.reserve('u1', '10', 'reserve:gen:r1');
  const result = await ledger.settle({
    user: 'u1',
    key: 'usage:gen:r1',
    reservationKey: 'reserve:gen:r1',
    totalumCredits: '10',
  });
  assert.equal(result.charged, '10.00000000');
  assert.equal(ledger.read('u1').available, '90.00000000');
});

test('generation: fractional 15.5 credit run keeps decimal precision', async () => {
  const ledger = await seededLedger('100');
  await ledger.reserve('u1', '10', 'reserve:gen:r2');
  const result = await ledger.settle({
    user: 'u1',
    key: 'usage:gen:r2',
    reservationKey: 'reserve:gen:r2',
    totalumCredits: '15.5',
  });
  assert.equal(result.charged, '15.50000000');
  assert.equal(ledger.read('u1').available, '84.50000000');
  assert.equal(ledger.read('u1').reserved, '0.00000000');
});

test('generation: 21 credit run releases the unused reservation', async () => {
  const ledger = await seededLedger('100');
  await ledger.reserve('u1', '25', 'reserve:gen:r3');
  const result = await ledger.settle({
    user: 'u1',
    key: 'usage:gen:r3',
    reservationKey: 'reserve:gen:r3',
    totalumCredits: '21',
  });
  assert.equal(result.charged, '21.00000000');
  assert.equal(ledger.read('u1').available, '79.00000000');
  assert.equal(ledger.read('u1').reserved, '0.00000000');
});

test('generation: failed run with zero usage charges nothing', async () => {
  const ledger = await seededLedger('100');
  await ledger.reserve('u1', '10', 'reserve:gen:r4');
  const result = await ledger.settle({
    user: 'u1',
    key: 'usage:gen:r4',
    reservationKey: 'reserve:gen:r4',
    totalumCredits: '0',
  });
  assert.equal(result.charged, '0.00000000');
  assert.equal(ledger.read('u1').available, '100.00000000');
});

test('generation: failed run with partial usage charges only actual usage', async () => {
  const ledger = await seededLedger('100');
  await ledger.reserve('u1', '10', 'reserve:gen:r5');
  const result = await ledger.settle({
    user: 'u1',
    key: 'usage:gen:r5',
    reservationKey: 'reserve:gen:r5',
    totalumCredits: '3',
  });
  assert.equal(result.charged, '3.00000000');
  assert.equal(ledger.read('u1').available, '97.00000000');
});

test('generation: missing creditsSpent is never treated as zero', () => {
  assert.equal(readTotalumCredits(undefined), null);
  assert.equal(readTotalumCredits(null), null);
  assert.equal(readTotalumCredits(''), null);
  assert.equal(readTotalumCredits('NaN'), null);
});

/* -------------------------------------------------------------------------- */
/* B. Idempotency                                                             */
/* -------------------------------------------------------------------------- */

test('idempotency: the same run settles once even after 10 duplicates', async () => {
  const ledger = await seededLedger('100');
  await ledger.reserve('u1', '10', 'reserve:gen:r6');
  const results = [];
  for (let i = 0; i < 10; i += 1) {
    results.push(
      await ledger.settle({
        user: 'u1',
        key: 'usage:gen:r6',
        reservationKey: 'reserve:gen:r6',
        totalumCredits: '12',
      })
    );
  }
  assert.equal(results.filter((r) => !r.duplicate).length, 1);
  assert.equal(ledger.read('u1').available, '88.00000000');
  assert.equal(ledger.txCount('usage:gen:r6'), 2); // usage + one release
});

test('idempotency: duplicate SSE and polling responses reserve once', async () => {
  const ledger = await seededLedger('100');
  await Promise.all([
    ledger.reserve('u1', '10', 'reserve:gen:r7'),
    ledger.reserve('u1', '10', 'reserve:gen:r7'),
    ledger.reserve('u1', '10', 'reserve:gen:r7'),
  ]);
  assert.equal(ledger.read('u1').reserved, '10.00000000');
});

test('idempotency: retry after a server restart during settlement', async () => {
  const ledger = await seededLedger('100');
  await ledger.reserve('u1', '10', 'reserve:gen:r8');
  await ledger.settle({
    user: 'u1',
    key: 'usage:gen:r8',
    reservationKey: 'reserve:gen:r8',
    totalumCredits: '9',
  });
  // New process replays the same run.
  const retry = await ledger.settle({
    user: 'u1',
    key: 'usage:gen:r8',
    reservationKey: 'reserve:gen:r8',
    totalumCredits: '9',
  });
  assert.equal(retry.duplicate, true);
  assert.equal(ledger.read('u1').available, '91.00000000');
});

/* -------------------------------------------------------------------------- */
/* C. Concurrency                                                             */
/* -------------------------------------------------------------------------- */

test('concurrency: two simultaneous prompts cannot overspend', async () => {
  const ledger = await seededLedger('15');
  const [a, b] = await Promise.all([
    ledger.reserve('u1', '10', 'reserve:gen:c1'),
    ledger.reserve('u1', '10', 'reserve:gen:c2'),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1);
  assert.equal(ledger.read('u1').reserved, '10.00000000');
});

test('concurrency: two browser tabs submitting the same operation', async () => {
  const ledger = await seededLedger('100');
  await Promise.all([
    ledger.reserve('u1', '10', 'reserve:gen:tab'),
    ledger.reserve('u1', '10', 'reserve:gen:tab'),
  ]);
  assert.equal(ledger.read('u1').reserved, '10.00000000');
});

test('concurrency: operations on different projects settle independently', async () => {
  const ledger = await seededLedger('100');
  await Promise.all([
    ledger.reserve('u1', '10', 'reserve:gen:p1'),
    ledger.reserve('u1', '10', 'reserve:gen:p2'),
  ]);
  await Promise.all([
    ledger.settle({
      user: 'u1',
      key: 'usage:gen:p1',
      reservationKey: 'reserve:gen:p1',
      totalumCredits: '8',
    }),
    ledger.settle({
      user: 'u1',
      key: 'usage:gen:p2',
      reservationKey: 'reserve:gen:p2',
      totalumCredits: '7',
    }),
  ]);
  assert.equal(ledger.read('u1').available, '85.00000000');
});

test('concurrency: subscription grant and settlement at the same time', async () => {
  const ledger = await seededLedger('0');
  await Promise.all([
    ledger.grant('u1', 'subscription', '100', 'grant:sub:concurrent'),
    ledger.settle({
      user: 'u1',
      key: 'usage:gen:c3',
      reservationKey: null,
      totalumCredits: '10',
    }),
  ]);
  // The settlement may observe 0 or 100; either way it never goes negative.
  const available = new Decimal(ledger.read('u1').available);
  assert.ok(available.gte(0));
  assert.ok(available.lte(100));
});

/* -------------------------------------------------------------------------- */
/* D. Credit balances                                                        */
/* -------------------------------------------------------------------------- */

test('balances: subscription credits are consumed before purchased credits', () => {
  const split = splitCharge({
    subscriptionCredits: '30',
    purchasedCredits: '50',
    amount: '45',
  });
  assert.equal(split.subscriptionUsed.toString(), '30');
  assert.equal(split.purchasedUsed.toString(), '15');
  assert.equal(split.unbilled.toString(), '0');
});

test('balances: exact zero balance charges zero and never goes negative', () => {
  const split = splitCharge({
    subscriptionCredits: '0',
    purchasedCredits: '0',
    amount: '10',
  });
  assert.equal(split.totalCharged.toString(), '0');
  assert.equal(split.unbilled.toString(), '10');
});

test('balances: insufficient credits records the unbilled remainder', () => {
  const split = splitCharge({
    subscriptionCredits: '2',
    purchasedCredits: '3',
    amount: '10',
  });
  assert.equal(split.totalCharged.toString(), '5');
  assert.equal(split.unbilled.toString(), '5');
  assert.ok(split.subscriptionUsed.gte(0));
  assert.ok(split.purchasedUsed.gte(0));
});

test('balances: fractional conversion rounds once at ledger scale', () => {
  assert.equal(convertTotalumToMavly('10', '1').toString(), '10');
  assert.equal(toLedgerString(convertTotalumToMavly('15.5', '1')), '15.50000000');
  assert.equal(
    toLedgerString(convertTotalumToMavly('3', '1.333333333')),
    '4.00000000'
  );
  assert.equal(
    toLedgerString(convertTotalumToMavly('1.234567895', '1')),
    '1.23456790'
  );
});

/* -------------------------------------------------------------------------- */
/* E. Fixed operations                                                       */
/* -------------------------------------------------------------------------- */

test('fixed action: successful publish settles the authoritative charge', async () => {
  const ledger = await seededLedger('100');
  const result = await ledger.fixedAction({
    user: 'u1',
    operationId: 'op1',
    action: 'deploy',
    price: '5',
    actual: '5',
  });
  assert.equal((result as { charged: string }).charged, '5.00000000');
  assert.equal(ledger.read('u1').available, '95.00000000');
});

test('fixed action: failed publish with zero charge releases the reservation', async () => {
  const ledger = await seededLedger('100');
  const reserved = await ledger.reserve('u1', '5', 'reserve:fixed:deploy:op2');
  assert.equal(reserved.ok, true);
  await ledger.release('u1', 'reserve:fixed:deploy:op2', 'release:r:op2');
  assert.equal(ledger.read('u1').available, '100.00000000');
});

test('fixed action: ambiguous timeout stays pending, not charged', async () => {
  const ledger = await seededLedger('100');
  const result = await ledger.fixedAction({
    user: 'u1',
    operationId: 'op3',
    action: 'domain',
    price: '5',
    actual: null,
  });
  assert.equal((result as { pending: boolean }).pending, true);
  assert.equal(ledger.read('u1').available, '100.00000000');
  assert.equal(ledger.read('u1').reserved, '0.00000000');
});

test('fixed action: duplicate operation response charges once', async () => {
  const ledger = await seededLedger('100');
  await ledger.fixedAction({
    user: 'u1',
    operationId: 'op4',
    action: 'export',
    price: '2',
    actual: '2',
  });
  const second = await ledger.fixedAction({
    user: 'u1',
    operationId: 'op4',
    action: 'export',
    price: '2',
    actual: '2',
  });
  assert.equal((second as { duplicate: boolean }).duplicate, true);
  assert.equal(ledger.read('u1').available, '98.00000000');
});

/* -------------------------------------------------------------------------- */
/* F. Infrastructure                                                         */
/* -------------------------------------------------------------------------- */

test('infrastructure: repeated analytics windows charge once per identity', async () => {
  const ledger = await seededLedger('100');
  const args = {
    user: 'u1',
    projectId: 'proj-a',
    date: '2026-12-13',
    category: 'hosting',
    credits: '4',
  };
  const first = await ledger.infra(args);
  const second = await ledger.infra(args);
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(ledger.read('u1').available, '96.00000000');
});

test('infrastructure: usage is attributed per project and user', async () => {
  const ledger = await seededLedger('100');
  await ledger.grant('u2', 'subscription', '100', 'grant:sub:u2');
  await ledger.infra({
    user: 'u1',
    projectId: 'proj-a',
    date: '2026-12-13',
    category: 'hosting',
    credits: '4',
  });
  await ledger.infra({
    user: 'u2',
    projectId: 'proj-b',
    date: '2026-12-13',
    category: 'hosting',
    credits: '9',
  });
  assert.equal(ledger.read('u1').available, '96.00000000');
  assert.equal(ledger.read('u2').available, '91.00000000');
});

/* -------------------------------------------------------------------------- */
/* Configuration and safety gates                                            */
/* -------------------------------------------------------------------------- */

test('config: engine refuses to activate without an approved conversion rate', () => {
  const missing = resolveCreditEngineSettings({
    CREDIT_ENGINE_ENABLED: 'true',
  } as NodeJS.ProcessEnv);
  assert.equal(missing.active, false);
  assert.ok(missing.errors.length > 0);

  const unapproved = resolveCreditEngineSettings({
    CREDIT_ENGINE_ENABLED: 'true',
    MAVLY_CREDIT_CONVERSION_RATE: '1',
  } as NodeJS.ProcessEnv);
  assert.equal(unapproved.active, false);

  const approved = resolveCreditEngineSettings({
    CREDIT_ENGINE_ENABLED: 'true',
    MAVLY_CREDIT_CONVERSION_APPROVED: 'true',
    MAVLY_CREDIT_CONVERSION_RATE: '1',
  } as NodeJS.ProcessEnv);
  assert.equal(approved.active, true);
  assert.equal(approved.conversionRate, '1');
});

test('config: an invalid conversion rate is rejected', () => {
  const result = resolveCreditEngineSettings({
    CREDIT_ENGINE_ENABLED: 'true',
    MAVLY_CREDIT_CONVERSION_APPROVED: 'true',
    MAVLY_CREDIT_CONVERSION_RATE: '-1',
  } as NodeJS.ProcessEnv);
  assert.equal(result.active, false);
  assert.equal(result.conversionRate, null);
});

test('config: generation requires an upstream floor unless explicitly unmetered', () => {
  const noFloor = resolveCreditEngineSettings({
    CREDIT_ENGINE_ENABLED: 'true',
    MAVLY_CREDIT_CONVERSION_APPROVED: 'true',
    MAVLY_CREDIT_CONVERSION_RATE: '1',
  } as NodeJS.ProcessEnv);
  assert.equal(noFloor.upstreamConfigured, false);
  assert.ok(noFloor.upstreamErrors.length > 0);
  assert.equal(noFloor.allowUnmeteredGeneration, false);

  const unmetered = resolveCreditEngineSettings({
    CREDIT_ENGINE_ENABLED: 'true',
    MAVLY_CREDIT_CONVERSION_APPROVED: 'true',
    MAVLY_CREDIT_CONVERSION_RATE: '1',
    MAVLY_GENERATION_UNMETERED_ALLOWED: 'true',
  } as NodeJS.ProcessEnv);
  assert.equal(unmetered.allowUnmeteredGeneration, true);

  const floor = resolveCreditEngineSettings({
    CREDIT_ENGINE_ENABLED: 'true',
    MAVLY_CREDIT_CONVERSION_APPROVED: 'true',
    MAVLY_CREDIT_CONVERSION_RATE: '1',
    TOTALUM_MIN_AVAILABLE_CREDITS: '50',
  } as NodeJS.ProcessEnv);
  assert.equal(floor.upstreamConfigured, true);
  assert.equal(floor.upstreamMinAvailableCredits, '50');

  const disabledPreflight = resolveCreditEngineSettings({
    CREDIT_ENGINE_ENABLED: 'true',
    MAVLY_CREDIT_CONVERSION_APPROVED: 'true',
    MAVLY_CREDIT_CONVERSION_RATE: '1',
    TOTALUM_PREFLIGHT_ENABLED: 'false',
  } as NodeJS.ProcessEnv);
  assert.equal(disabledPreflight.upstreamConfigured, true);
});

test('config: the authorized ceiling is optional and malformed values fail closed', () => {
  const base = {
    CREDIT_ENGINE_ENABLED: 'true',
    MAVLY_CREDIT_CONVERSION_APPROVED: 'true',
    MAVLY_CREDIT_CONVERSION_RATE: '1',
    TOTALUM_MIN_AVAILABLE_CREDITS: '50',
  } as NodeJS.ProcessEnv;

  assert.equal(resolveCreditEngineSettings(base).generationMaxAuthorizedCredits, null);

  const explicit = resolveCreditEngineSettings({
    ...base,
    MAVLY_GENERATION_MAX_AUTHORIZED_CREDITS: '25',
  } as NodeJS.ProcessEnv);
  assert.equal(explicit.generationMaxAuthorizedCredits, '25');
  assert.equal(explicit.active, true);

  const malformed = resolveCreditEngineSettings({
    ...base,
    MAVLY_GENERATION_MAX_AUTHORIZED_CREDITS: 'twenty',
  } as NodeJS.ProcessEnv);
  assert.equal(malformed.generationMaxAuthorizedCredits, null);
  assert.equal(malformed.active, false);
});

test('config: the upstream budget derives from the approved conversion rate', () => {
  const base = {
    CREDIT_ENGINE_ENABLED: 'true',
    MAVLY_CREDIT_CONVERSION_APPROVED: 'true',
    MAVLY_CREDIT_CONVERSION_RATE: '0.5',
    TOTALUM_MIN_AVAILABLE_CREDITS: '50',
    MAVLY_GENERATION_RESERVATION_CREDITS: '10',
  } as NodeJS.ProcessEnv;

  const derived = resolveCreditEngineSettings(base);
  assert.equal(derived.upstreamReservationCredits, '20');

  const explicit = resolveCreditEngineSettings({
    ...base,
    TOTALUM_UPSTREAM_RESERVATION_CREDITS: '3',
  } as NodeJS.ProcessEnv);
  assert.equal(explicit.upstreamReservationCredits, '3');
});

test('billing: plan allowances match the approved monthly credits', async () => {
  const { monthlyCreditsForPlan } = await import(
    '../server/credits/allowances.ts'
  );
  assert.equal(monthlyCreditsForPlan('starter'), '100');
  assert.equal(monthlyCreditsForPlan('pro'), '150');
  assert.equal(monthlyCreditsForPlan('agency'), '260');
  assert.equal(monthlyCreditsForPlan('custom'), null);
});

test('billing: grant keys are stable per billing period and payment', async () => {
  const { subscriptionGrantKey, purchaseGrantKey } = await import(
    '../server/credits/allowances.ts'
  );
  const first = subscriptionGrantKey({
    subscriptionId: 'sub_123',
    periodStart: '2026-12-01T00:00:00.000Z',
  });
  const retry = subscriptionGrantKey({
    subscriptionId: 'sub_123',
    periodStart: '2026-12-01T00:00:00.000Z',
  });
  const nextPeriod = subscriptionGrantKey({
    subscriptionId: 'sub_123',
    periodStart: '2027-01-01T00:00:00.000Z',
  });
  assert.equal(first, retry);
  assert.notEqual(first, nextPeriod);
  assert.equal(purchaseGrantKey({ paymentId: 'pay_1' }), 'buy:pay_1');
});
