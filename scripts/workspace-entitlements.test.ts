import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blockedFeatureForTab,
  DASHBOARD_SECTION_FEATURES,
  REQUIRED_PLAN_LABEL,
} from '../src/components/workspace/workspaceEntitlements.ts';
import type { EffectiveEntitlements } from '../src/services/entitlementsApi.ts';

/**
 * Free-plan workspace behaviour.
 *
 * A Pro-only dashboard section must show an upgrade notice instead of calling a
 * Pro-only endpoint, and it must never affect project loading, preview or
 * generation. The server keeps enforcing the same rules; this only checks the
 * presentation gate.
 */

function entitlements(
  planKey: EffectiveEntitlements['planKey'],
  features: EffectiveEntitlements['entitlements']
): EffectiveEntitlements {
  return {
    userId: 'user-1',
    subscriptionId: null,
    planKey,
    planName: planKey === 'none' ? 'Free' : planKey,
    subscriptionStatus: planKey === 'none' ? 'none' : 'active',
    billingInterval: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    entitled: features.length > 0,
    denialReason: features.length > 0 ? null : 'NO_ACTIVE_SUBSCRIPTION',
    entitlements: features,
    limits: {},
    configuredLimits: [],
    subscriptionCredits: '0',
    adminPlanCredits: '0',
    purchasedCredits: '0',
    availableCredits: '0',
    customCreditAllocation: null,
  };
}

const FREE = entitlements('none', []);
const PRO = entitlements('pro', [
  'website.generate',
  'website.preview',
  'explorer.database',
  'explorer.code',
  'github.integration',
]);

test('a Free user is blocked from the Pro database explorer', () => {
  assert.equal(blockedFeatureForTab('database', FREE), 'explorer.database');
});

test('a Free user is blocked from the Pro code explorer', () => {
  assert.equal(blockedFeatureForTab('code', FREE), 'explorer.code');
});

test('a Pro user gets no restriction on those sections', () => {
  assert.equal(blockedFeatureForTab('database', PRO), null);
  assert.equal(blockedFeatureForTab('code', PRO), null);
  assert.equal(blockedFeatureForTab('versions', PRO), null);
});

test('sections included in every plan are never gated', () => {
  for (const tab of [
    'domains',
    'analytics',
    'connectors',
    'settings',
  ] as const) {
    assert.equal(blockedFeatureForTab(tab, FREE), null, tab);
  }
});

test('a not-yet-loaded entitlement object never blocks the workspace', () => {
  assert.equal(blockedFeatureForTab('database', null), null);
  assert.equal(blockedFeatureForTab('code', null), null);
});

test('only the explorer and GitHub sections carry a feature requirement', () => {
  assert.deepEqual(
    Object.keys(DASHBOARD_SECTION_FEATURES).sort(),
    ['code', 'database', 'versions']
  );
});

test('every gated feature names a plan in the upgrade notice', () => {
  for (const feature of Object.values(DASHBOARD_SECTION_FEATURES)) {
    if (!feature) continue;
    assert.ok(REQUIRED_PLAN_LABEL[feature], feature);
  }
});