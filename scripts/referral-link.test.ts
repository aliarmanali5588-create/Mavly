import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildReferralPreviewUrl,
  formatReferralDate,
  referralActivityDetail,
  referralStatusLabel,
  validateReferralDraft,
} from '../src/services/referralLink.ts';

/**
 * Frontend rules for the invite page. These are the only client-side
 * decisions: how a draft slug is pre-validated, how the share URL is built,
 * and how an activity row is labelled. Rewards themselves are never computed
 * in the browser.
 */

test('the invite page accepts valid slugs and normalizes case and spaces', () => {
  assert.deepEqual(validateReferralDraft('  Alice  '), {
    ok: true,
    slug: 'alice',
    message: null,
  });
  assert.equal(validateReferralDraft('alice-design').ok, true);
  assert.equal(validateReferralDraft('studio2').ok, true);
});

test('the invite page rejects malformed, short and long slugs before saving', () => {
  for (const value of [
    '',
    '   ',
    'ab',
    'a'.repeat(33),
    '-alice',
    'alice-',
    'al--ice',
    'alice_1',
    'alice.design',
    'ali ce',
  ]) {
    const result = validateReferralDraft(value);
    assert.equal(result.ok, false, `expected ${JSON.stringify(value)} to fail`);
    assert.ok(result.message, 'a rejection always explains the rule');
  }
});

test('the share URL is rebuilt from the saved origin, never from user input', () => {
  assert.equal(
    buildReferralPreviewUrl('https://www.mavly.xyz/signup?ref=saved', 'alice'),
    'https://www.mavly.xyz/signup?ref=alice'
  );
  // A slug cannot smuggle a different host or extra query parameters.
  assert.equal(
    buildReferralPreviewUrl('https://www.mavly.xyz/signup?ref=saved', 'a b&next=evil'),
    'https://www.mavly.xyz/signup?ref=a%20b%26next%3Devil'
  );
  assert.equal(buildReferralPreviewUrl(null, 'alice'), '');
  assert.equal(buildReferralPreviewUrl('https://www.mavly.xyz/signup?ref=saved', ''), '');
  assert.equal(buildReferralPreviewUrl('not a url', 'alice'), '');
});

test('activity labels never imply credits for a signup alone', () => {
  assert.equal(referralStatusLabel('pending'), 'Pending');
  assert.equal(referralStatusLabel('qualified'), 'Completed');
  assert.equal(referralStatusLabel('reversed'), 'Reversed');

  const pending = referralActivityDetail({
    status: 'pending',
    email: 'f***@example.com',
    attributedAt: '2026-01-02T00:00:00.000Z',
    qualifiedAt: null,
    reversedAt: null,
    credits: 0,
  });
  assert.match(pending, /Signed up/);
  assert.match(pending, /No credits yet/);
  assert.doesNotMatch(pending, /Reward/);

  const qualified = referralActivityDetail({
    status: 'qualified',
    email: 'f***@example.com',
    attributedAt: '2026-01-02T00:00:00.000Z',
    qualifiedAt: '2026-01-05T00:00:00.000Z',
    reversedAt: null,
    credits: 100,
  });
  assert.match(qualified, /Reward/);
  assert.doesNotMatch(qualified, /No credits yet/);

  const reversed = referralActivityDetail({
    status: 'reversed',
    email: 'f***@example.com',
    attributedAt: '2026-01-02T00:00:00.000Z',
    qualifiedAt: '2026-01-05T00:00:00.000Z',
    reversedAt: '2026-01-09T00:00:00.000Z',
    credits: 100,
  });
  assert.match(reversed, /Reversed/);
});

test('invalid dates render as a dash instead of "Invalid Date"', () => {
  assert.equal(formatReferralDate(null), '—');
  assert.equal(formatReferralDate('not-a-date'), '—');
  assert.notEqual(formatReferralDate('2026-01-02T00:00:00.000Z'), '—');
});
