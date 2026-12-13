import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGENCY_FEATURES,
  PRO_FEATURES,
  STARTER_FEATURES,
  type MavlyFeature,
} from '../server/entitlements/catalog.ts';
import {
  resolveEntitlements,
  type EntitlementRecord,
} from '../server/entitlements/resolver.ts';

/**
 * Plan-to-feature and fail-closed tests for the entitlement resolver. These
 * do not call Dodo, Totalum or a database; they feed the same records the
 * service reads.
 */

const NOW = new Date('2026-12-13T12:00:00.000Z');

function entitlement(
  overrides: Partial<EntitlementRecord> = {}
): EntitlementRecord {
  return {
    plan: 'Starter',
    status: 'active',
    current_period_start: '2026-12-01T00:00:00.000Z',
    current_period_end: '2027-01-01T00:00:00.000Z',
    billing_cycle: 'monthly',
    cancel_at_next_billing_date: false,
    provider_subscription_id: 'sub_test',
    ...overrides,
  };
}

function resolve(
  plan: 'Starter' | 'Pro' | 'Agency' | 'Custom' | 'Free',
  overrides: Partial<EntitlementRecord> = {},
  extra: {
    customGrant?: Parameters<typeof resolveEntitlements>[0]['customGrant'];
    limits?: Parameters<typeof resolveEntitlements>[0]['limits'];
  } = {}
) {
  return resolveEntitlements({
    userId: 'user-1',
    entitlement: entitlement({ plan, ...overrides }),
    customGrant: extra.customGrant ?? null,
    limits: extra.limits ?? [],
    now: NOW,
  });
}

function allowed(
  result: ReturnType<typeof resolve>,
  feature: MavlyFeature
): boolean {
  if (!result.ok) return false;
  return (
    result.entitlements.entitled &&
    result.entitlements.entitlements.includes(feature)
  );
}

test('starter: exact feature set and exclusions', () => {
  const r = resolve('Starter');
  assert.equal(r.ok, true);
  for (const feature of STARTER_FEATURES) {
    assert.equal(allowed(r, feature), true, `${feature} should be allowed`);
  }
  for (const feature of [
    'domain.custom',
    'source_code.export',
    'github.integration',
    'templates.all',
    'explorer.database',
    'explorer.code',
    'environments.development_production',
    'project_management.advanced',
    'agency.project_groups',
    'support.priority',
  ] as MavlyFeature[]) {
    assert.equal(allowed(r, feature), false, `${feature} must be denied`);
  }
});

test('pro: inherits starter and adds pro features only', () => {
  const r = resolve('Pro');
  for (const feature of [...STARTER_FEATURES, ...PRO_FEATURES]) {
    assert.equal(allowed(r, feature), true, `${feature} should be allowed`);
  }
  assert.equal(allowed(r, 'agency.project_groups'), false);
  assert.equal(allowed(r, 'support.priority'), false);
});

test('agency: inherits pro and adds agency features', () => {
  const r = resolve('Agency');
  for (const feature of AGENCY_FEATURES) {
    assert.equal(allowed(r, feature), true, `${feature} should be allowed`);
  }
});

test('unpaid user receives no paid features', () => {
  for (const status of ['none', 'expired', 'past_due', 'unpaid', 'paused']) {
    const r = resolve('Pro', { status });
    assert.equal(r.ok, true);
    if (!r.ok) continue;
    assert.equal(r.entitlements.entitled, false);
    assert.deepEqual(r.entitlements.entitlements, []);
  }
});

test('missing billing period fails closed', () => {
  const r = resolve('Starter', { current_period_end: null });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.entitlements.entitled, false);
  assert.equal(r.entitlements.denialReason, 'NO_VERIFIED_BILLING_PERIOD');
});

test('unknown stored plan fails closed', () => {
  const r = resolve('Free');
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.entitlements.planKey, 'none');
  assert.equal(r.entitlements.entitled, false);
  assert.equal(r.entitlements.denialReason, 'UNKNOWN_PLAN');
});

test('cancel at period end keeps access until the paid-through date', () => {
  const beforeEnd = resolve('Pro', {
    status: 'cancelled',
    cancel_at_next_billing_date: true,
  });
  assert.equal(beforeEnd.ok && beforeEnd.entitlements.entitled, true);
  assert.equal(beforeEnd.ok && beforeEnd.entitlements.cancelAtPeriodEnd, true);

  const afterEnd = resolveEntitlements({
    userId: 'user-1',
    entitlement: entitlement({
      plan: 'Pro',
      status: 'cancelled',
      current_period_end: '2026-12-01T00:00:00.000Z',
    }),
    now: NOW,
  });
  assert.equal(afterEnd.ok && afterEnd.entitlements.entitled, false);
});

test('custom: only explicitly assigned features and limits', () => {
  const unconfigured = resolve('Custom');
  assert.equal(
    unconfigured.ok && unconfigured.entitlements.entitled,
    false
  );

  const configured = resolve('Custom', {}, {
    customGrant: {
      status: 'active',
      features: ['website.generate', 'domain.custom'],
      credit_allocation: 50,
      limits: { projects: 3 },
    },
  });
  assert.equal(configured.ok, true);
  if (!configured.ok) return;
  assert.deepEqual(configured.entitlements.entitlements, [
    'website.generate',
    'domain.custom',
  ]);
  assert.equal(configured.entitlements.limits.projects, 3);
  assert.equal(allowed(configured, 'source_code.export'), false);
  assert.equal(configured.entitlements.customCreditAllocation, '50');
});

test('custom: an unknown feature in a grant is ignored', () => {
  const r = resolve('Custom', {}, {
    customGrant: {
      status: 'active',
      features: ['website.generate', 'made.up.feature'],
      credit_allocation: 10,
      limits: {},
    },
  });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.entitlements.entitlements, ['website.generate']);
});

test('limits: only configured values are present and enforced', () => {
  const r = resolve('Agency', {}, {
    limits: [
      { plan_key: 'agency', resource: 'projects', limit_value: 25 },
      { plan_key: 'pro', resource: 'projects', limit_value: 5 },
      { plan_key: 'agency', resource: 'not_a_resource', limit_value: 99 },
    ],
  });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.entitlements.limits.projects, 25);
  assert.deepEqual(r.entitlements.configuredLimits, ['projects']);
  assert.equal(r.entitlements.limits.project_groups, undefined);
});
