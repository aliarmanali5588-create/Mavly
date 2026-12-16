import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOAuthCallbackUrl,
  describeOAuthError,
  sanitizeRedirectPath,
  userMatchesOAuthProvider,
} from '../src/lib/authOAuth.ts';

test('describeOAuthError returns specific non-sensitive messages for callback and hook errors', () => {
  assert.match(
    describeOAuthError('server_error', 'Database error saving new user'),
    /could not finish creating your account/i
  );
  assert.match(
    describeOAuthError('server_error', 'Error running hook URI'),
    /could not finish creating your account/i
  );
  // Migration 030 removed IP intelligence and the device registry, so those
  // codes can no longer be produced by signup. They must fall through to the
  // generic message instead of naming a security check that no longer exists.
  assert.match(
    describeOAuthError('403', 'UNRESERVED_AUTH_SIGNUP'),
    /could not complete sign-in/i
  );
  assert.match(
    describeOAuthError('503', 'IP_INTELLIGENCE_UNAVAILABLE'),
    /could not complete sign-in/i
  );
  assert.match(
    describeOAuthError('rate_limited', 'RATE_LIMITED'),
    /Too many sign-up attempts/i
  );
  assert.match(
    describeOAuthError('bad_oauth_state', 'bad_oauth_callback'),
    /session expired or was interrupted/i
  );
  assert.match(
    describeOAuthError('access_denied', 'User denied access'),
    /cancelled/i
  );
});

test('sanitizeRedirectPath rejects open redirects and auth loops', () => {
  assert.equal(sanitizeRedirectPath('/dashboard', 'https://www.mavly.xyz'), '/dashboard');
  assert.equal(sanitizeRedirectPath('/dashboard/pricing?plan=pro', 'https://www.mavly.xyz'), '/dashboard/pricing?plan=pro');
  assert.equal(sanitizeRedirectPath('https://evil.example/steal', 'https://www.mavly.xyz'), '/dashboard');
  assert.equal(sanitizeRedirectPath('//evil.example', 'https://www.mavly.xyz'), '/dashboard');
  assert.equal(sanitizeRedirectPath('/auth/callback?next=/dashboard', 'https://www.mavly.xyz'), '/dashboard');
  assert.equal(sanitizeRedirectPath('/login', 'https://www.mavly.xyz'), '/dashboard');
});

test('buildOAuthCallbackUrl stays on current origin and preserves sanitized next', () => {
  assert.equal(
    buildOAuthCallbackUrl('/dashboard/websites', 'https://www.mavly.xyz'),
    'https://www.mavly.xyz/auth/callback?next=%2Fdashboard%2Fwebsites'
  );
});

test('userMatchesOAuthProvider validates Google and GitHub identities', () => {
  assert.equal(
    userMatchesOAuthProvider({ app_metadata: { provider: 'google' }, identities: [{ provider: 'google' }] }, 'google'),
    true
  );
  assert.equal(
    userMatchesOAuthProvider({ app_metadata: { provider: 'github' }, identities: [{ provider: 'github' }] }, 'google'),
    false
  );
});
