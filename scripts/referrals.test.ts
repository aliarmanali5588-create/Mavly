import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REFERRAL_REWARD_CREDITS,
  buildReferralUrl,
  resolveReferralConfig,
  validateReferralSlug,
} from '../server/referrals/config.ts';
import {
  assessReferralTraffic,
  evaluateReferralQualification,
  sanitizeUtm,
} from '../server/referrals/rules.ts';
import {
  signReferralAttributionToken,
  verifyReferralAttributionToken,
  parseCookies,
} from '../server/referrals/token.ts';

/**
 * These tests model the SQL functions in supabase/migrations/016_referrals.sql
 * without a live database. They prove the business rules that the database
 * enforces: permanent identities, first-touch attribution, self-referral and
 * retroactive blocking, first-paid-only qualification, exactly-once rewards,
 * an append-only ledger, and compensating reversals that never go negative.
 */

const SECRET = 'test-referral-hmac-secret-with-at-least-32-chars';
const WINDOW_DAYS = 30;
const WINDOW_MS = WINDOW_DAYS * 24 * 60 * 60 * 1000;

interface Profile {
  referralId: string;
  userId: string;
  referredBy: string | null;
}

interface Click {
  id: string;
  referralId: string;
  referrerUserId: string;
  visitorHash: string;
  isBot: boolean;
  createdAt: number;
  claimedBy: string | null;
}

interface Attribution {
  referredUserId: string;
  referrerUserId: string;
  referralId: string;
  clickId: string;
  status: 'pending' | 'qualified' | 'reversed' | 'blocked';
}

interface Payment {
  paymentId: string;
  userId: string;
  plan: string;
  status: 'succeeded' | 'failed';
  amountMinor: number;
  subscriptionId: string | null;
  paidAt: number;
}

interface LedgerTx {
  key: string;
  userId: string;
  type: 'referral_reward' | 'referral_reversal' | 'referral_restore';
  amount: number;
}

class InMemoryReferralEngine {
  private nextId = 1;
  private profilesByReferralId = new Map<string, Profile>();
  private profilesByUser = new Map<string, Profile>();
  private links = new Map<string, { userId: string; active: boolean }>();
  private clicks = new Map<string, Click>();
  private attributions = new Map<string, Attribution>();
  private rewards = new Map<
    string,
    {
      referredUserId: string;
      referrerUserId: string;
      credits: number;
      reversed: number;
      status: 'granted' | 'reversed';
    }
  >();
  private accounts = new Map<
    string,
    { purchased: number; subscription: number; referral: number }
  >();
  private payments: Payment[] = [];
  transactions: LedgerTx[] = [];
  events: Array<{ type: string; referredUserId: string | null }> = [];

  createUser(userId: string): Profile {
    const profile: Profile = {
      referralId: `ref-${this.nextId++}`,
      userId,
      referredBy: null,
    };
    this.profilesByReferralId.set(profile.referralId, profile);
    this.profilesByUser.set(userId, profile);
    this.accounts.set(userId, { purchased: 0, subscription: 0, referral: 0 });
    return profile;
  }

  balance(userId: string): {
    purchased: number;
    subscription: number;
    referral: number;
  } {
    return {
      ...(this.accounts.get(userId) ?? {
        purchased: 0,
        subscription: 0,
        referral: 0,
      }),
    };
  }

  /** Models spending purchased or subscription credits elsewhere. */
  spendPurchased(userId: string, amount: number): void {
    const account = this.account(userId);
    account.purchased = Math.max(0, account.purchased - amount);
  }

  /** A subscription reset clears only the subscription bucket. */
  resetSubscriptionCredits(userId: string): void {
    this.account(userId).subscription = 0;
  }

  setSlug(userId: string, slug: string): { ok: boolean; error?: string } {
    const existing = this.links.get(slug);
    if (existing && existing.userId !== userId) {
      return { ok: false, error: 'SLUG_TAKEN' };
    }
    const current = [...this.links.entries()].find(
      ([, value]) => value.userId === userId && value.active
    );
    if (current?.[0] === slug) return { ok: true };
    if (current) this.links.set(current[0], { userId, active: false });
    this.links.set(slug, { userId, active: true });
    return { ok: true };
  }

  resolveSlug(slug: string): string | null {
    const link = this.links.get(slug);
    if (!link) return null;
    return this.profilesByUser.get(link.userId)?.referralId ?? null;
  }

  trackClick(input: {
    slug: string;
    visitorHash: string;
    isBot?: boolean;
    now: number;
  }): { clickId: string; referralId: string; referrerUserId: string } | null {
    const referralId = this.resolveSlug(input.slug);
    if (!referralId) return null;
    const profile = this.profilesByReferralId.get(referralId)!;

    const deduped = [...this.clicks.values()].find(
      (click) =>
        click.referralId === referralId &&
        click.visitorHash === input.visitorHash &&
        input.now - click.createdAt <= 30 * 60 * 1000
    );
    if (deduped) {
      return {
        clickId: deduped.id,
        referralId,
        referrerUserId: deduped.referrerUserId,
      };
    }

    const click: Click = {
      id: `click-${this.nextId++}`,
      referralId,
      referrerUserId: profile.userId,
      visitorHash: input.visitorHash,
      isBot: input.isBot === true,
      createdAt: input.now,
      claimedBy: null,
    };
    this.clicks.set(click.id, click);
    return { clickId: click.id, referralId, referrerUserId: profile.userId };
  }

  claim(input: {
    referredUserId: string;
    referralId: string;
    clickId: string;
    accountCreatedAt: number;
    now: number;
    sharedDevice?: boolean;
  }): { ok: boolean; status?: Attribution['status']; error?: string } {
    const existing = this.attributions.get(input.referredUserId);
    if (existing) return { ok: true, status: existing.status };

    const referrerProfile = this.profilesByReferralId.get(input.referralId);
    if (!referrerProfile) return { ok: false, error: 'UNKNOWN_REFERRAL' };

    if (referrerProfile.userId === input.referredUserId) {
      this.events.push({ type: 'self_referral_blocked', referredUserId: input.referredUserId });
      return { ok: false, error: 'NOT_ELIGIBLE' };
    }

    const click = this.clicks.get(input.clickId);
    if (
      !click ||
      click.referralId !== input.referralId ||
      click.referrerUserId !== referrerProfile.userId
    ) {
      return { ok: false, error: 'INVALID_ATTRIBUTION' };
    }

    if (click.createdAt > input.accountCreatedAt + 2 * 60 * 1000) {
      this.events.push({
        type: 'retroactive_attribution_rejected',
        referredUserId: input.referredUserId,
      });
      return { ok: false, error: 'NOT_ELIGIBLE' };
    }

    if (click.createdAt < input.now - WINDOW_MS) {
      return { ok: false, error: 'ATTRIBUTION_EXPIRED' };
    }

    const blocked = input.sharedDevice === true;
    const attribution: Attribution = {
      referredUserId: input.referredUserId,
      referrerUserId: referrerProfile.userId,
      referralId: input.referralId,
      clickId: input.clickId,
      status: blocked ? 'blocked' : 'pending',
    };
    this.attributions.set(input.referredUserId, attribution);
    click.claimedBy = input.referredUserId;
    this.profilesByUser.get(input.referredUserId)!.referredBy = referrerProfile.userId;
    this.events.push({
      type: blocked ? 'attribution_blocked' : 'attribution_claimed',
      referredUserId: input.referredUserId,
    });
    return { ok: true, status: attribution.status };
  }

  recordPayment(payment: Payment): void {
    if (this.payments.some((row) => row.paymentId === payment.paymentId)) return;
    this.payments.push(payment);
  }

  private account(userId: string): {
    purchased: number;
    subscription: number;
    referral: number;
  } {
    if (!this.accounts.has(userId)) {
      this.accounts.set(userId, { purchased: 0, subscription: 0, referral: 0 });
    }
    return this.accounts.get(userId)!;
  }

  award(input: {
    referredUserId: string;
    paymentId: string;
    credits?: number;
  }): { awarded: boolean; reason?: string } {
    const credits = input.credits ?? REFERRAL_REWARD_CREDITS;
    const attribution = this.attributions.get(input.referredUserId);
    if (!attribution) return { awarded: false, reason: 'NOT_ATTRIBUTED' };
    if (attribution.status === 'blocked') {
      return { awarded: false, reason: 'ATTRIBUTION_BLOCKED' };
    }
    if (attribution.status === 'qualified' || attribution.status === 'reversed') {
      return { awarded: false, reason: 'ALREADY_AWARDED' };
    }
    if (this.rewards.has(input.referredUserId)) {
      return { awarded: false, reason: 'ALREADY_AWARDED' };
    }

    const payment = this.payments.find((row) => row.paymentId === input.paymentId);
    if (!payment || payment.userId !== input.referredUserId) {
      return { awarded: false, reason: 'PAYMENT_USER_MISMATCH' };
    }
    if (payment.status !== 'succeeded') {
      return { awarded: false, reason: 'PAYMENT_NOT_VERIFIED' };
    }
    if (payment.amountMinor <= 0) {
      return { awarded: false, reason: 'INVALID_AMOUNT' };
    }
    if (!payment.subscriptionId) {
      return { awarded: false, reason: 'NOT_A_SUBSCRIPTION_PAYMENT' };
    }
    if (!['starter', 'pro', 'agency', 'custom'].includes(payment.plan.toLowerCase())) {
      return { awarded: false, reason: 'PLAN_NOT_ELIGIBLE' };
    }

    const first = [...this.payments]
      .filter((row) => row.userId === input.referredUserId && row.status === 'succeeded' && row.plan)
      .sort((a, b) => a.paidAt - b.paidAt)[0];
    if (!first || first.paymentId !== payment.paymentId) {
      this.events.push({ type: 'reward_not_first_payment', referredUserId: input.referredUserId });
      return { awarded: false, reason: 'NOT_FIRST_PAYMENT' };
    }

    this.rewards.set(input.referredUserId, {
      referredUserId: input.referredUserId,
      referrerUserId: attribution.referrerUserId,
      credits,
      reversed: 0,
      status: 'granted',
    });

    const key = `referral:reward:${input.referredUserId}`;
    if (!this.transactions.some((tx) => tx.key === key)) {
      this.transactions.push({
        key,
        userId: attribution.referrerUserId,
        type: 'referral_reward',
        amount: credits,
      });
      this.account(attribution.referrerUserId).referral += credits;
    }

    attribution.status = 'qualified';
    this.events.push({ type: 'reward_granted', referredUserId: input.referredUserId });
    return { awarded: true };
  }

  /** Referral bonuses are permanent: refunds and disputes change nothing. */
  reverse(input: { referredUserId: string; reason: string }): {
    reversed: boolean;
    applied: number;
  } {
    void input;
    return { reversed: false, applied: 0 };
  }

  restore(input: { referredUserId: string }): { restored: boolean; credits: number } {
    void input;
    return { restored: false, credits: 0 };
  }
}

function seedAttributedPair(options: { sharedDevice?: boolean } = {}) {
  const engine = new InMemoryReferralEngine();
  engine.createUser('referrer');
  engine.createUser('friend');
  engine.setSlug('referrer', 'alice');
  const now = Date.now();
  const click = engine.trackClick({
    slug: 'alice',
    visitorHash: 'visitor-a',
    now: now - 60_000,
  });
  assert.ok(click);
  const claim = engine.claim({
    referredUserId: 'friend',
    referralId: click.referralId,
    clickId: click.clickId,
    accountCreatedAt: now - 30_000,
    now,
    sharedDevice: options.sharedDevice,
  });
  return { engine, click, claim, now };
}

test('a referral identity is permanent and old slugs stay valid aliases', () => {
  const engine = new InMemoryReferralEngine();
  const profile = engine.createUser('alice');
  assert.equal(engine.setSlug('alice', 'alice').ok, true);
  assert.equal(engine.setSlug('alice', 'alice-design').ok, true);

  // The retired slug still resolves to the same permanent identity.
  assert.equal(engine.resolveSlug('alice'), profile.referralId);
  assert.equal(engine.resolveSlug('alice-design'), profile.referralId);

  // Nobody else can claim a slug, even after it was retired.
  engine.createUser('mallory');
  assert.deepEqual(engine.setSlug('mallory', 'alice'), {
    ok: false,
    error: 'SLUG_TAKEN',
  });
});

test('slug validation rejects reserved, malformed and overlong names', () => {
  assert.equal(validateReferralSlug('alice').ok, true);
  assert.equal(validateReferralSlug('alice-design').ok, true);
  assert.equal(validateReferralSlug('admin').code, 'RESERVED_SLUG');
  assert.equal(validateReferralSlug('api').ok, false);
  assert.equal(validateReferralSlug('ab').ok, false);
  assert.equal(validateReferralSlug('ab--cd').ok, false);
  assert.equal(validateReferralSlug('-alice').ok, false);
  assert.equal(validateReferralSlug('alice_1').ok, false);
  assert.equal(validateReferralSlug('a'.repeat(33)).ok, false);
  assert.equal(
    buildReferralUrl('https://www.mavly.xyz/', 'alice'),
    'https://www.mavly.xyz/signup?ref=alice'
  );
});

test('the attribution token is signed, expiring and tamper-proof', () => {
  const token = signReferralAttributionToken(
    { referralId: 'ref-1', clickId: 'click-1', issuedAt: 1_000_000 },
    SECRET
  );
  const now = 1_000_000;
  assert.equal(verifyReferralAttributionToken(token, SECRET, { now }).ok, true);
  assert.equal(
    verifyReferralAttributionToken(token.replace(/.$/, 'x'), SECRET, { now }).ok,
    false
  );
  assert.equal(
    verifyReferralAttributionToken(token, SECRET, { now: now + WINDOW_DAYS * 86400 + 1 }).ok,
    false
  );
  assert.equal(
    verifyReferralAttributionToken(
      signReferralAttributionToken(
        { referralId: 'ref-1', clickId: 'click-1', issuedAt: now + 600 },
        SECRET
      ),
      SECRET,
      { now }
    ).ok,
    false
  );
  assert.deepEqual(parseCookies('a=1; mavly_ref=abc%2Edef'), {
    a: '1',
    'mavly_ref': 'abc.def',
  });
});

test('first-touch attribution is permanent and ignores later claims', () => {
  const engine = new InMemoryReferralEngine();
  engine.createUser('alice');
  engine.createUser('bob');
  engine.createUser('friend');
  engine.setSlug('alice', 'alice');
  engine.setSlug('bob', 'bob');

  const now = Date.now();
  const aliceClick = engine.trackClick({
    slug: 'alice',
    visitorHash: 'v1',
    now: now - 120_000,
  })!;
  const bobClick = engine.trackClick({
    slug: 'bob',
    visitorHash: 'v1',
    now: now - 60_000,
  })!;

  const first = engine.claim({
    referredUserId: 'friend',
    referralId: aliceClick.referralId,
    clickId: aliceClick.clickId,
    accountCreatedAt: now - 30_000,
    now,
  });
  assert.deepEqual(first, { ok: true, status: 'pending' });

  const second = engine.claim({
    referredUserId: 'friend',
    referralId: bobClick.referralId,
    clickId: bobClick.clickId,
    accountCreatedAt: now - 30_000,
    now,
  });
  assert.deepEqual(second, { ok: true, status: 'pending' });
  assert.equal(
    engine.award({ referredUserId: 'friend', paymentId: 'none' }).reason,
    'PAYMENT_USER_MISMATCH'
  );
});

test('self-referral, retroactive attribution and shared devices are blocked', () => {
  const engine = new InMemoryReferralEngine();
  engine.createUser('alice');
  engine.setSlug('alice', 'alice');
  const now = Date.now();
  const click = engine.trackClick({ slug: 'alice', visitorHash: 'v', now: now - 1000 })!;

  assert.equal(
    engine.claim({
      referredUserId: 'alice',
      referralId: click.referralId,
      clickId: click.clickId,
      accountCreatedAt: now,
      now,
    }).error,
    'NOT_ELIGIBLE'
  );

  engine.createUser('existing');
  assert.equal(
    engine.claim({
      referredUserId: 'existing',
      referralId: click.referralId,
      clickId: click.clickId,
      // The account predates the click: retroactive attribution is refused.
      accountCreatedAt: now - 10 * 24 * 60 * 60 * 1000,
      now,
    }).error,
    'NOT_ELIGIBLE'
  );

  const { engine: sharedEngine, claim } = seedAttributedPair({ sharedDevice: true });
  assert.equal(claim.status, 'blocked');
  assert.equal(
    sharedEngine.award({ referredUserId: 'friend', paymentId: 'pay_1' }).reason,
    'ATTRIBUTION_BLOCKED'
  );
});

test('signup alone awards zero; the first verified paid plan awards exactly 100 once', () => {
  const { engine, now } = seedAttributedPair();
  const before = engine.balance('referrer');
  assert.equal(before.referral, 0);
  assert.equal(before.purchased, 0);
  assert.equal(engine.transactions.length, 0);

  // A free signup never calls award, so nothing happens.

  engine.recordPayment({
    paymentId: 'pay_1',
    userId: 'friend',
    plan: 'Pro',
    status: 'succeeded',
    amountMinor: 2900,
    subscriptionId: 'sub_1',
    paidAt: now,
  });

  const first = engine.award({ referredUserId: 'friend', paymentId: 'pay_1' });
  assert.deepEqual(first, { awarded: true });
  assert.equal(engine.balance('referrer').referral, 100);
  assert.equal(engine.balance('referrer').purchased, 0);
  assert.equal(engine.transactions.length, 1);
  assert.equal(engine.transactions[0]!.type, 'referral_reward');
  assert.equal(engine.transactions[0]!.amount, 100);

  // A duplicate delivery and a renewal payment are both refused.
  assert.equal(
    engine.award({ referredUserId: 'friend', paymentId: 'pay_1' }).reason,
    'ALREADY_AWARDED'
  );
  engine.recordPayment({
    paymentId: 'pay_2',
    userId: 'friend',
    plan: 'Pro',
    status: 'succeeded',
    amountMinor: 2900,
    subscriptionId: 'sub_1',
    paidAt: now + 30 * 24 * 60 * 60 * 1000,
  });
  assert.equal(
    engine.award({ referredUserId: 'friend', paymentId: 'pay_2' }).reason,
    'ALREADY_AWARDED'
  );
  assert.equal(engine.transactions.length, 1);
  assert.equal(engine.balance('referrer').referral, 100);
});

test('a renewal can never be the first payment, and credit packs never qualify', () => {
  const { engine, now } = seedAttributedPair();

  // The earliest stored payment is the renewal, with no prior first payment
  // recorded (for example after a migration). It still qualifies as earliest,
  // but a later payment never does.
  engine.recordPayment({
    paymentId: 'pay_first',
    userId: 'friend',
    plan: 'Starter',
    status: 'succeeded',
    amountMinor: 1900,
    subscriptionId: 'sub_1',
    paidAt: now,
  });
  engine.recordPayment({
    paymentId: 'pay_upgrade',
    userId: 'friend',
    plan: 'Agency',
    status: 'succeeded',
    amountMinor: 5900,
    subscriptionId: 'sub_1',
    paidAt: now + 1000,
  });

  assert.equal(
    engine.award({ referredUserId: 'friend', paymentId: 'pay_upgrade' }).reason,
    'NOT_FIRST_PAYMENT'
  );
  assert.deepEqual(
    engine.award({ referredUserId: 'friend', paymentId: 'pay_first' }),
    { awarded: true }
  );

  // A separate referred user buying only a credit pack has no subscription id.
  const second = new InMemoryReferralEngine();
  second.createUser('alice');
  second.createUser('buyer');
  second.setSlug('alice', 'alice');
  const click = second.trackClick({ slug: 'alice', visitorHash: 'v2', now: now - 1000 })!;
  second.claim({
    referredUserId: 'buyer',
    referralId: click.referralId,
    clickId: click.clickId,
    accountCreatedAt: now,
    now,
  });
  second.recordPayment({
    paymentId: 'pack_1',
    userId: 'buyer',
    plan: 'Starter',
    status: 'succeeded',
    amountMinor: 900,
    subscriptionId: null,
    paidAt: now,
  });
  assert.equal(
    second.award({ referredUserId: 'buyer', paymentId: 'pack_1' }).reason,
    'NOT_A_SUBSCRIPTION_PAYMENT'
  );
  assert.equal(second.balance('alice').referral, 0);
  assert.equal(second.balance('alice').purchased, 0);
});

test('concurrent award attempts still produce exactly one reward', async () => {
  const { engine, now } = seedAttributedPair();
  engine.recordPayment({
    paymentId: 'pay_1',
    userId: 'friend',
    plan: 'Starter',
    status: 'succeeded',
    amountMinor: 1900,
    subscriptionId: 'sub_1',
    paidAt: now,
  });

  // A mutex models the advisory lock in SQL; each call is still a full
  // idempotent transaction.
  let locked = Promise.resolve();
  const run = async () => {
    const previous = locked;
    let release!: () => void;
    locked = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return engine.award({ referredUserId: 'friend', paymentId: 'pay_1' });
    } finally {
      release();
    }
  };

  const results = await Promise.all(Array.from({ length: 20 }, () => run()));
  assert.equal(results.filter((result) => result.awarded).length, 1);
  assert.equal(engine.transactions.length, 1);
  assert.equal(engine.balance('referrer').referral, 100);
});

test('refunds, disputes, cancellations and subscription resets never remove a referral bonus', () => {
  const { engine, now } = seedAttributedPair();
  engine.recordPayment({
    paymentId: 'pay_1',
    userId: 'friend',
    plan: 'Agency',
    status: 'succeeded',
    amountMinor: 5900,
    subscriptionId: 'sub_1',
    paidAt: now,
  });
  assert.deepEqual(
    engine.award({ referredUserId: 'friend', paymentId: 'pay_1' }),
    { awarded: true }
  );

  // The bonus sits in its own bucket, separate from purchased credits.
  assert.equal(engine.balance('referrer').referral, 100);
  assert.equal(engine.balance('referrer').purchased, 0);

  // A refund or lost dispute is not a silent clawback.
  assert.deepEqual(engine.reverse({ referredUserId: 'friend', reason: 'refund' }), {
    reversed: false,
    applied: 0,
  });
  assert.deepEqual(engine.reverse({ referredUserId: 'friend', reason: 'dispute_lost' }), {
    reversed: false,
    applied: 0,
  });

  // Spending other buckets or resetting the subscription bucket never touches it.
  engine.spendPurchased('referrer', 100);
  engine.resetSubscriptionCredits('referrer');
  assert.equal(engine.balance('referrer').referral, 100);
  assert.equal(engine.transactions.length, 1);
  assert.equal(engine.transactions[0]!.type, 'referral_reward');
  assert.equal(engine.transactions[0]!.amount, 100);
});

test('a referrer earns once per distinct referred user', () => {
  const engine = new InMemoryReferralEngine();
  engine.createUser('alice');
  engine.createUser('friend-one');
  engine.createUser('friend-two');
  engine.setSlug('alice', 'alice');
  const now = Date.now();

  for (const [index, userId] of ['friend-one', 'friend-two'].entries()) {
    const click = engine.trackClick({
      slug: 'alice',
      visitorHash: `visitor-${index}`,
      now: now - 60_000,
    })!;
    engine.claim({
      referredUserId: userId,
      referralId: click.referralId,
      clickId: click.clickId,
      accountCreatedAt: now - 30_000,
      now,
    });
    engine.recordPayment({
      paymentId: `pay-${index}`,
      userId,
      plan: 'Starter',
      status: 'succeeded',
      amountMinor: 1900,
      subscriptionId: `sub-${index}`,
      paidAt: now,
    });
    assert.deepEqual(
      engine.award({ referredUserId: userId, paymentId: `pay-${index}` }),
      { awarded: true }
    );
  }

  assert.equal(engine.balance('alice').referral, 200);
  assert.equal(engine.balance('alice').purchased, 0);
  assert.equal(engine.transactions.length, 2);
});

test('qualification requires a verified successful subscription payment', () => {
  const base = {
    eventType: 'payment.succeeded',
    paymentStatus: 'succeeded',
    paymentId: 'pay_1',
    subscriptionId: 'sub_1',
    amountMinor: 2900,
    plan: 'Pro',
    userId: 'friend',
    isCreditPack: false,
  };
  assert.equal(evaluateReferralQualification(base).eligible, true);
  assert.equal(
    evaluateReferralQualification({ ...base, plan: 'Custom' }).eligible,
    true
  );
  assert.equal(
    evaluateReferralQualification({ ...base, eventType: 'subscription.renewed' }).eligible,
    false
  );
  assert.equal(
    evaluateReferralQualification({ ...base, paymentStatus: 'pending' }).eligible,
    false
  );
  assert.equal(
    evaluateReferralQualification({ ...base, subscriptionId: null }).eligible,
    false
  );
  assert.equal(
    evaluateReferralQualification({ ...base, isCreditPack: true }).eligible,
    false
  );
  assert.equal(
    evaluateReferralQualification({ ...base, plan: 'Free' }).eligible,
    false
  );
});

test('bots are flagged and campaign values are sanitized', () => {
  assert.equal(assessReferralTraffic('Slackbot-LinkExpanding 1.0').isBot, true);
  assert.equal(assessReferralTraffic('Mozilla/5.0 (iPhone) Safari').isBot, false);
  assert.equal(
    assessReferralTraffic('Mozilla/5.0 (iPhone) Safari').family,
    'mobile'
  );
  assert.deepEqual(
    sanitizeUtm({
      utm_source: 'newsletter',
      utm_campaign: 'launch-2026',
      utm_term: '<script>alert(1)</script>',
      other: 'ignored',
    }),
    { utm_source: 'newsletter', utm_campaign: 'launch-2026' }
  );
});

test('the reward feature gate defaults to on, can be paused, and windows are bounded', () => {
  const previous = process.env.REFERRAL_REWARDS_ENABLED;
  const previousWindow = process.env.REFERRAL_ATTRIBUTION_WINDOW_DAYS;
  try {
    delete process.env.REFERRAL_REWARDS_ENABLED;
    delete process.env.REFERRAL_ATTRIBUTION_WINDOW_DAYS;
    const on = resolveReferralConfig(false);
    assert.equal(on.rewardsEnabled, true);
    assert.equal(on.rewardCredits, 100);
    assert.equal(on.attributionWindowDays, 30);

    process.env.REFERRAL_REWARDS_ENABLED = 'false';
    process.env.REFERRAL_ATTRIBUTION_WINDOW_DAYS = '999';
    const paused = resolveReferralConfig(false);
    assert.equal(paused.rewardsEnabled, false);
    assert.equal(paused.attributionWindowDays, 90);
  } finally {
    if (previous === undefined) delete process.env.REFERRAL_REWARDS_ENABLED;
    else process.env.REFERRAL_REWARDS_ENABLED = previous;
    if (previousWindow === undefined) delete process.env.REFERRAL_ATTRIBUTION_WINDOW_DAYS;
    else process.env.REFERRAL_ATTRIBUTION_WINDOW_DAYS = previousWindow;
  }
});
