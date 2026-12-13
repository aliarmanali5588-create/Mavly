import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveEntitlements,
  activeAdminGrant,
  type AdminPlanAssignmentRecord,
  type EntitlementRecord,
} from '../server/entitlements/resolver.ts';
import {
  allowanceForPlan,
  creditPeriodKey,
  planAllowanceKey,
  planPeriodAllowance,
  reconcilePlanAllowance,
} from '../server/credits/planAllowance.ts';
import { validateCustomConfig } from '../server/entitlements/adminPlanAssignment.ts';
import { PLAN_FEATURES } from '../server/entitlements/catalog.ts';

/**
 * Administrator plan assignment.
 *
 * These tests cover the resolver precedence, the plan-to-feature mapping and
 * the deterministic credit reconciliation. No database, Dodo API or real
 * balance is involved.
 */

const NOW = new Date('2026-12-13T12:00:00.000Z');

function billing(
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

function assignment(
  overrides: Partial<AdminPlanAssignmentRecord> = {}
): AdminPlanAssignmentRecord {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    plan_key: 'pro',
    status: 'active',
    starts_at: '2026-12-01T00:00:00.000Z',
    expires_at: '2027-01-12T00:00:00.000Z',
    custom_features: null,
    custom_credit_allocation: null,
    custom_limits: null,
    ...overrides,
  };
}

function resolve(
  input: Partial<Parameters<typeof resolveEntitlements>[0]> = {}
) {
  return resolveEntitlements({
    userId: 'user-1',
    entitlement: billing(),
    adminAssignment: null,
    now: NOW,
    ...input,
  });
}

test('an active admin Starter grant upgrades a Free user without payment', () => {
  const result = resolve({
    entitlement: null,
    adminAssignment: assignment({ plan_key: 'starter' }),
  });
  assert.ok(result.ok);
  assert.equal(result.entitlements.planKey, 'starter');
  assert.equal(result.entitlements.planSource, 'admin_grant');
  assert.equal(result.entitlements.paidSubscriptionActive, false);
  assert.equal(result.entitlements.entitled, true);
  for (const feature of PLAN_FEATURES.starter) {
    assert.ok(result.entitlements.entitlements.includes(feature), feature);
  }
  assert.equal(
    result.entitlements.entitlements.includes('explorer.database'),
    false
  );
});

test('an admin Pro grant enables Pro and keeps Agency restricted', () => {
  const result = resolve({
    entitlement: null,
    adminAssignment: assignment({ plan_key: 'pro' }),
  });
  assert.ok(result.ok);
  assert.equal(result.entitlements.planKey, 'pro');
  for (const feature of PLAN_FEATURES.pro) {
    assert.ok(result.entitlements.entitlements.includes(feature), feature);
  }
  assert.equal(
    result.entitlements.entitlements.includes('agency.client_organization'),
    false
  );
});

test('an admin Agency grant enables the configured Agency features', () => {
  const result = resolve({
    entitlement: null,
    adminAssignment: assignment({ plan_key: 'agency' }),
    limits: [
      { plan_key: 'agency', resource: 'projects', limit_value: 40 },
      {
        plan_key: 'starter',
        resource: 'projects',
        limit_value: 5,
      },
    ],
  });
  assert.ok(result.ok);
  assert.equal(result.entitlements.planKey, 'agency');
  assert.equal(result.entitlements.limits.projects, 40);
  for (const feature of PLAN_FEATURES.agency) {
    assert.ok(result.entitlements.entitlements.includes(feature), feature);
  }
});

test('an admin Free assignment removes paid overrides', () => {
  const result = resolve({
    entitlement: null,
    adminAssignment: assignment({ plan_key: 'free' }),
  });
  assert.ok(result.ok);
  // `free` is the assignment's stored spelling; the effective plan is `none`.
  assert.equal(result.entitlements.planKey, 'none');
  assert.equal(result.entitlements.planSource, 'admin_grant');
  assert.deepEqual(result.entitlements.entitlements, []);
  assert.equal(result.entitlements.entitled, false);
});

test('a Custom grant receives only explicitly approved features', () => {
  const result = resolve({
    entitlement: null,
    adminAssignment: assignment({
      plan_key: 'custom',
      custom_features: ['website.generate', 'explorer.database'],
      custom_credit_allocation: 40,
    }),
  });
  assert.ok(result.ok);
  assert.equal(result.entitlements.planKey, 'custom');
  assert.deepEqual(
    [...result.entitlements.entitlements].sort(),
    ['explorer.database', 'website.generate']
  );
  assert.equal(result.entitlements.planMonthlyCredits, '40');
});

test('an admin grant outranks an active paid subscription', () => {
  const result = resolve({
    entitlement: billing({ plan: 'Starter' }),
    adminAssignment: assignment({ plan_key: 'agency' }),
  });
  assert.ok(result.ok);
  assert.equal(result.entitlements.planKey, 'agency');
  assert.equal(result.entitlements.planSource, 'admin_grant');
  // An admin grant is never presented as a paid subscription, and it does not
  // adopt the subscription's id.
  assert.equal(result.entitlements.paidSubscriptionActive, false);
  assert.equal(result.entitlements.subscriptionId, null);
});

test('an expired admin grant reverts to the verified billing plan', () => {
  const result = resolve({
    entitlement: billing({ plan: 'Starter' }),
    adminAssignment: assignment({
      plan_key: 'agency',
      expires_at: '2026-12-01T00:00:00.000Z',
    }),
  });
  assert.ok(result.ok);
  assert.equal(result.entitlements.planKey, 'starter');
  assert.equal(result.entitlements.planSource, 'dodo_subscription');
  assert.equal(result.entitlements.adminAssignmentId, null);
});

test('an expired admin grant with no subscription falls back to Free', () => {
  const result = resolve({
    entitlement: null,
    adminAssignment: assignment({
      plan_key: 'pro',
      expires_at: '2026-12-02T00:00:00.000Z',
    }),
  });
  assert.ok(result.ok);
  assert.equal(result.entitlements.planKey, 'none');
  assert.equal(result.entitlements.planSource, 'default_free');
});

test('a revoked admin grant grants nothing', () => {
  const result = resolve({
    entitlement: null,
    adminAssignment: assignment({ plan_key: 'pro', status: 'revoked' }),
  });
  assert.ok(result.ok);
  assert.equal(result.entitlements.planSource, 'default_free');
  assert.equal(result.entitlements.entitled, false);
});

test('a future admin grant is not active yet', () => {
  assert.equal(
    activeAdminGrant(
      assignment({ starts_at: '2027-01-01T00:00:00.000Z' }),
      NOW
    ),
    null
  );
});

test('an admin grant never invents a subscription id', () => {
  const result = resolve({
    entitlement: null,
    adminAssignment: assignment({ plan_key: 'pro' }),
  });
  assert.ok(result.ok);
  assert.equal(result.entitlements.subscriptionId, null);
});

test('plan allowances match the approved monthly allocations', () => {
  assert.equal(planPeriodAllowance({ planKey: 'starter' }), '100');
  assert.equal(planPeriodAllowance({ planKey: 'pro' }), '150');
  assert.equal(planPeriodAllowance({ planKey: 'agency' }), '260');
  assert.equal(planPeriodAllowance({ planKey: 'free' }), null);
  assert.equal(
    planPeriodAllowance({ planKey: 'free', freeAllowance: '25' }),
    '25.00000000'
  );
  assert.equal(
    planPeriodAllowance({ planKey: 'custom', customAllocation: '75' }),
    '75.00000000'
  );
  assert.equal(planPeriodAllowance({ planKey: 'custom' }), null);
  assert.equal(
    planPeriodAllowance({ planKey: 'custom', customAllocation: 0 }),
    '0.00000000'
  );
});

test('Custom plan configuration requires an explicit credit allowance', () => {
  const missing = validateCustomConfig({
    features: [],
    creditAllocation: null,
    limits: {},
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) {
    assert.equal(missing.code, 'CUSTOM_CREDIT_ALLOCATION_REQUIRED');
  }

  const zero = validateCustomConfig({
    features: [],
    creditAllocation: 0,
    limits: {},
  });
  assert.equal(zero.ok, true);
  if (zero.ok) assert.equal(zero.creditAllocation, '0');
  assert.equal(allowanceForPlan('free', null, 25), '25.00000000');
});

test('an upgrade reconciles remaining credits instead of stacking', () => {
  // Starter 100 granted, 30 consumed, upgraded to Pro (150) in the same period.
  const result = reconcilePlanAllowance({
    newPlanAllowance: '150',
    consumedInPeriod: '30',
    currentPlanAllowance: '100',
  });
  assert.ok(result.ok);
  // 150 for Pro, minus the 30 already consumed = 120 remaining. The account
  // held 70 Starter credits, so the signed change is +50.
  assert.equal(result.targetAllowance, '120.00000000');
  assert.equal(result.delta, '50.00000000');
});

test('a downgrade reconciles the remaining allowance down', () => {
  // Pro 150 granted, 30 consumed, downgraded to Starter (100).
  const result = reconcilePlanAllowance({
    newPlanAllowance: '100',
    consumedInPeriod: '30',
    currentPlanAllowance: '150',
  });
  assert.ok(result.ok);
  assert.equal(result.targetAllowance, '70.00000000');
  assert.equal(result.delta, '-50.00000000');
});

test('consumption above the new allowance never goes negative', () => {
  const result = reconcilePlanAllowance({
    newPlanAllowance: '100',
    consumedInPeriod: '130',
    currentPlanAllowance: '150',
  });
  assert.ok(result.ok);
  assert.equal(result.targetAllowance, '0.00000000');
});

test('assigning Free removes only the plan allowance', () => {
  const result = reconcilePlanAllowance({
    newPlanAllowance: null,
    consumedInPeriod: '30',
    currentPlanAllowance: '70',
  });
  assert.ok(result.ok);
  assert.equal(result.delta, '-40.00000000');
  assert.equal(result.targetAllowance, '0.00000000');
});

test('a repeated assignment is idempotent by key', () => {
  const key = planAllowanceKey({
    userId: 'user-1',
    planSource: 'admin_grant',
    assignmentId: 'assignment-1',
    period: '2026-12',
  });
  const again = planAllowanceKey({
    userId: 'user-1',
    planSource: 'admin_grant',
    assignmentId: 'assignment-1',
    period: '2026-12',
  });
  assert.equal(key, again);
  assert.match(key, /^plan:user-1:admin_grant:assignment-1:2026-12$/);
});

test('the credit period is the UTC calendar month', () => {
  assert.equal(creditPeriodKey(NOW), '2026-12');
  assert.equal(
    creditPeriodKey(new Date('2027-01-01T00:00:00.000Z')),
    '2027-01'
  );
});

test('an invalid consumed value fails instead of guessing', () => {
  const result = reconcilePlanAllowance({
    newPlanAllowance: '150',
    consumedInPeriod: 'not-a-number',
    currentPlanAllowance: '100',
  });
  assert.equal(result.ok, false);
});