/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MAVLY_PLANS, MAVLY_PLAN_IDS } from '../server/payments/plans.ts';
import { MAVLY_CREDIT_PACKS, MAVLY_CREDIT_PACK_IDS } from '../server/payments/creditPacks.ts';
import {
  DEFAULT_TARGET_MARGIN,
  DEFAULT_MINIMUM_MARGIN,
  DEFAULT_PREFERRED_MARGIN,
} from '../server/credits/v2/config.ts';

// ---------------------------------------------------------------------------
// 1. Protected Files Existence Verification
// ---------------------------------------------------------------------------

const PROTECTED_CORE_FILES = [
  // Dodo Payments
  'server/payments/dodoClient.ts',
  'server/payments/dodoWebhooks.ts',
  'server/payments/billingService.ts',
  'server/payments/creditPacks.ts',
  'server/payments/plans.ts',
  'server/payments/subscriptionLock.ts',
  'server/routes/billingRouter.ts',
  'src/components/billing/MavlyCheckoutProvider.tsx',
  // Authentication & Accounts
  'src/components/LoginPage.tsx',
  'src/components/auth/AuthCallbackPage.tsx',
  'src/context/AuthContext.tsx',
  'server/adminAuth.ts',
  'server/routes/accountRouter.ts',
  // Pricing & Entitlements
  'src/components/PricingSection.tsx',
  'server/entitlements/catalog.ts',
  'server/entitlements/resolver.ts',
  'server/routes/entitlementsRouter.ts',
  // Credit Engine
  'server/credits/creditEngine.ts',
  'server/credits/creditMath.ts',
  'server/credits/generationBilling.ts',
  'server/credits/v2/financialEngine.ts',
  'server/credits/v2/settlementService.ts',
  'server/credits/v2/marginController.ts',
  'server/routes/creditsRouter.ts',
  'src/components/credits/MavlyCreditWidget.tsx',
  // Legal Pages
  'src/components/TermsPage.tsx',
  'src/components/PrivacyPolicyPage.tsx',
  'src/components/RefundPolicyPage.tsx',
  'src/components/CookiePolicyPage.tsx',
  'src/components/AcceptableUsePage.tsx',
  // Architecture Lock Docs
  'docs/architecture/PROTECTED_SYSTEMS.md',
  'docs/architecture/ARCHITECTURE_LOCK.md',
  'docs/locks/legal-pages.lock.md',
];

test('architecture-lock: all protected core files exist', () => {
  for (const relativePath of PROTECTED_CORE_FILES) {
    const fullPath = path.resolve(process.cwd(), relativePath);
    assert.ok(
      fs.existsSync(fullPath),
      `Protected file missing: ${relativePath}`
    );
  }
});

// ---------------------------------------------------------------------------
// 2. Frozen Legal Pages Cryptographic Hash Check
// ---------------------------------------------------------------------------

const FROZEN_LEGAL_HASHES: Record<string, string> = {
  'src/components/TermsPage.tsx':
    '3e617885c960a9418978b35056b66e912af4956eb50e1a788cc48f6b9c1fc0d5',
  'src/components/PrivacyPolicyPage.tsx':
    '3cbe0bbf2b5a0b4ac24fc101267c073fa7181dd7f8e11faa2a4086836739ac8f',
  'src/components/RefundPolicyPage.tsx':
    'ecb1c34b90b02c6b318bdea2021ff9e8f71cc4b43b1b7a93911a88b33349909e',
  'src/components/CookiePolicyPage.tsx':
    '9aad3d5adf17a6a57b91ff81217b9241060b736e582b86f8860c584f7d7b15d2',
  'src/components/AcceptableUsePage.tsx':
    '192dd38eab73d2d1bbd28fd2bff1105727a1b4cab7c743dc0c8c3e1ace2e145e',
};

test('architecture-lock: legal pages match locked cryptographic SHA-256 hashes', () => {
  for (const [filePath, expectedHash] of Object.entries(FROZEN_LEGAL_HASHES)) {
    const fullPath = path.resolve(process.cwd(), filePath);
    assert.ok(fs.existsSync(fullPath), `Legal page missing: ${filePath}`);
    const content = fs.readFileSync(fullPath);
    const actualHash = crypto.createHash('sha256').update(content).digest('hex');
    assert.equal(
      actualHash,
      expectedHash,
      `UNAUTHORIZED MODIFICATION DETECTED in legal page: ${filePath}`
    );
  }
});

// ---------------------------------------------------------------------------
// 3. Pricing Plan & Credit Allowance Immutability Check
// ---------------------------------------------------------------------------

test('architecture-lock: official subscription plans and prices are unchanged', () => {
  assert.deepEqual(MAVLY_PLAN_IDS, ['starter', 'pro', 'agency']);

  const starter = MAVLY_PLANS.starter;
  assert.equal(starter.monthlyMinor, 1900);
  assert.equal(starter.yearlyMinor, 18240);
  assert.equal(starter.monthlyCredits, 100);

  const pro = MAVLY_PLANS.pro;
  assert.equal(pro.monthlyMinor, 2900);
  assert.equal(pro.yearlyMinor, 27840);
  assert.equal(pro.monthlyCredits, 150);

  const agency = MAVLY_PLANS.agency;
  assert.equal(agency.monthlyMinor, 5900);
  assert.equal(agency.yearlyMinor, 56640);
  assert.equal(agency.monthlyCredits, 260);
});

test('architecture-lock: one-time credit pack catalog is unchanged', () => {
  assert.deepEqual(MAVLY_CREDIT_PACK_IDS, [
    'mini',
    'basic',
    'growth',
    'pro',
    'business',
    'enterprise',
  ]);

  const expectedPacks: Record<string, { credits: number; priceMinor: number }> = {
    mini: { credits: 20, priceMinor: 500 },
    basic: { credits: 40, priceMinor: 1000 },
    growth: { credits: 100, priceMinor: 2500 },
    pro: { credits: 200, priceMinor: 5000 },
    business: { credits: 400, priceMinor: 9500 },
    enterprise: { credits: 800, priceMinor: 18500 },
  };

  for (const [id, expected] of Object.entries(expectedPacks)) {
    const actual = MAVLY_CREDIT_PACKS[id as keyof typeof MAVLY_CREDIT_PACKS];
    assert.ok(actual, `Missing pack: ${id}`);
    assert.equal(actual.credits, expected.credits);
    assert.equal(actual.priceMinor, expected.priceMinor);
  }
});

// ---------------------------------------------------------------------------
// 4. Credit Engine Margin Constants Check
// ---------------------------------------------------------------------------

test('architecture-lock: credit engine V2 target margins are intact', () => {
  assert.equal(DEFAULT_TARGET_MARGIN, '0.65', 'Target margin must remain 65%');
  assert.equal(DEFAULT_MINIMUM_MARGIN, '0.60', 'Minimum margin must remain 60%');
  assert.equal(DEFAULT_PREFERRED_MARGIN, '0.70', 'Preferred margin must remain 70%');
});

// ---------------------------------------------------------------------------
// 5. Architecture Lock Documentation Completeness Check
// ---------------------------------------------------------------------------

test('architecture-lock: protected systems and lock specifications are documented', () => {
  const protectedSystemsDoc = fs.readFileSync(
    path.resolve(process.cwd(), 'docs/architecture/PROTECTED_SYSTEMS.md'),
    'utf8'
  );
  assert.ok(protectedSystemsDoc.includes('Dodo Payments (Absolute Lock)'));
  assert.ok(protectedSystemsDoc.includes('Login & Authentication (Locked)'));
  assert.ok(protectedSystemsDoc.includes('Pricing Pages & Pricing System (Locked)'));
  assert.ok(protectedSystemsDoc.includes('Credit Engine & Credit System (Absolute Lock)'));
  assert.ok(protectedSystemsDoc.includes('Legal Pages (Absolute Lock)'));

  const architectureLockDoc = fs.readFileSync(
    path.resolve(process.cwd(), 'docs/architecture/ARCHITECTURE_LOCK.md'),
    'utf8'
  );
  assert.ok(architectureLockDoc.includes('Mavly SaaS Platform (Self-Hosted on Vercel)'));
  assert.ok(architectureLockDoc.includes('Customer-Generated Websites (Exclusive to Totalum)'));
  assert.ok(architectureLockDoc.includes('Migration Sequence Immutability'));
});
