import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_AUTH_DESTINATION,
  sanitizeRedirectPath,
} from '../src/lib/authOAuth.ts';

const origin = 'https://mavly.test';

test('auth pages cannot be post-auth redirect destinations', () => {
  for (const path of [
    '/login',
    '/login/?next=%2Fdashboard',
    '/login#continue',
    '/signup',
    '/signup/?next=%2Fdashboard',
    '/signup#continue',
    '/auth/callback?code=temporary',
  ]) {
    assert.equal(sanitizeRedirectPath(path, origin), DEFAULT_AUTH_DESTINATION);
  }
});

test('protected route and query are preserved as the post-auth destination', () => {
  assert.equal(
    sanitizeRedirectPath(
      '/dashboard/settings/account?source=login#billing',
      origin
    ),
    '/dashboard/settings/account?source=login#billing'
  );
});
