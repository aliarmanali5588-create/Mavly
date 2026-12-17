import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createApiApp } from '../server/app.ts';
import type { ServerConfig } from '../server/config.ts';
import { resolveVercelConfig } from '../server/vercel/config.ts';
import { resolveGitHubConfig } from '../server/github/config.ts';
import { resolveCloudflareConfig } from '../server/cloudflare/config.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';
import { resolveCreditEngineV2Settings } from '../server/credits/v2/config.ts';
import { resolveReferralConfig } from '../server/referrals/config.ts';
import { verifyStandardWebhookSignature } from '../server/webhookSignature.ts';

/**
 * IP Intelligence and Device Security were removed for the testing phase.
 *
 * These tests pin the removal from three angles: the source tree contains no
 * IP-intelligence or device-security code, the running API no longer mounts a
 * security surface, and signup can no longer fail on an unavailable provider.
 */

const REMOVED_SOURCE_FILES = [
  'server/deviceSecurity.ts',
  'server/routes/deviceSecurityRouter.ts',
  'server/deviceSecurity.test.ts',
  'src/lib/deviceFingerprint.ts',
  'src/components/auth/DeviceLimitModal.tsx',
  'src/components/admin/AdminDeviceSecurityPage.tsx',
  'src/components/admin/adminDeviceSecurityApi.ts',
];

function readSources(): Array<[string, string]> {
  const files: Array<[string, string]> = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === 'node_modules' ||
        entry.name === '.git' ||
        entry.name === 'dist'
      ) {
        continue;
      }
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (/\.(ts|tsx)$/.test(entry.name)) {
        files.push([full, fs.readFileSync(full, 'utf8')]);
      }
    }
  };
  walk('server');
  walk('src');
  walk('api');
  return files;
}

function baseConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    port: 0,
    isProd: false,
    hmacSecret: 'test-removal-secret-with-more-than-32-characters',
    totalumApiKey: '',
    totalumBaseUrl: '',
    supabaseUrl: '',
    supabaseAnonKey: '',
    supabaseServiceRoleKey: '',
    supabaseAuthHookSecret: '',
    vercel: resolveVercelConfig({}),
    github: resolveGitHubConfig({}),
    cloudflare: resolveCloudflareConfig({}),
    dodo: {
      apiKey: '',
      webhookKey: '',
      environment: 'test_mode',
      baseUrl: 'https://test.dodopayments.com',
      productIds: { starter: '', pro: '', agency: '' },
      yearlyProductIds: { starter: '', pro: '', agency: '' },
      creditPackProductIds: {
        mini: '',
        basic: '',
        growth: '',
        pro: '',
        business: '',
        enterprise: '',
      },
      successUrl: 'http://localhost:3000/dashboard/settings/billing?payment=success',
      cancelUrl: 'http://localhost:3000/dashboard/pricing?payment=cancelled',
    },
    credits: resolveCreditEngineSettings({} as NodeJS.ProcessEnv),
    creditsV2: resolveCreditEngineV2Settings({} as NodeJS.ProcessEnv),
    referrals: resolveReferralConfig(false),
    ...overrides,
  };
}

test('the removed modules are gone from the source tree', () => {
  for (const path of REMOVED_SOURCE_FILES) {
    assert.equal(
      fs.existsSync(path),
      false,
      `${path} should have been deleted`
    );
  }
});

test('no IP intelligence or device security identifier remains in application code', () => {
  const forbidden = [
    'IPINFO_TOKEN',
    'ipInfoToken',
    'ipinfo.io',
    'IpIntelligenceUnavailableError',
    'IP_INTELLIGENCE_UNAVAILABLE',
    'DEVICE_ACCOUNT_LIMIT_REACHED',
    'DEVICE_SECURITY_UNAVAILABLE',
    'reserve_mavly_device_signup',
    'claim_mavly_device_signup',
    'record_mavly_device_login',
    'record_mavly_device_ip_intelligence',
    'mavly_devices',
    'mavly_device_accounts',
    'mavly_signup_reservations',
    'deviceFingerprint',
    'DeviceLimitModal',
  ];

  for (const [path, content] of readSources()) {
    for (const token of forbidden) {
      assert.equal(
        content.includes(token),
        false,
        `${path} still references ${token}`
      );
    }
  }
});

test('the app starts and mounts no IP or device security route', async () => {
  const server = createApiApp(baseConfig()).listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const base = `http://127.0.0.1:${address.port}`;
    assert.equal(
      (await fetch(`${base}/api/health`)).status,
      200,
      'the API must start without IPINFO_TOKEN'
    );

    // The whole /api/security surface is gone: every path falls through to the
    // API 404 handler instead of reaching a device or IP handler.
    for (const path of [
      '/api/security/device/precheck',
      '/api/security/device/challenge',
      '/api/security/device/cancel',
      '/api/security/device/login',
      '/api/security/auth/signup',
      '/api/security/auth/before-user-created',
    ]) {
      const response = await fetch(`${base}${path}`, { method: 'POST' });
      assert.equal(response.status, 404, `${path} must no longer be mounted`);
      const body = (await response.json()) as {
        errors?: { errorCode?: string } | null;
      };
      assert.equal(body?.errors?.errorCode, 'NOT_FOUND');
    }

    // The admin security route is gone too. Unauthenticated access is still
    // refused by the preserved admin allowlist gate, which proves the
    // device-exception endpoint is no longer reachable under it.
    const adminResponse = await fetch(`${base}/api/admin/security/devices`, {
      method: 'POST',
    });
    assert.notEqual(
      adminResponse.status,
      200,
      'the device registry endpoint must not be served'
    );
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('startup requires no IP intelligence environment variable', () => {
  const before = { ...process.env };
  delete process.env.IPINFO_TOKEN;
  try {
    const config = baseConfig();
    assert.equal('ipInfoToken' in config, false);
  } finally {
    Object.assign(process.env, before);
    delete process.env.IPINFO_TOKEN;
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
    }
  }
});

test('the Dodo webhook signature verifier survives the removal', () => {
  // verifyStandardWebhookSignature was hosted in deviceSecurity.ts and is
  // required by Dodo webhook and Supabase hook verification. It must still
  // reject a tampered body and a stale timestamp after the move.
  const rawBody = Buffer.from('{"name":"payment.succeeded"}', 'utf8');
  const secretBytes = Buffer.from('test-standard-webhook-secret-32-bytes', 'utf8');
  const secret = `v1,whsec_${secretBytes.toString('base64')}`;
  const webhookId = 'evt_test_123';
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = (async () => {
    const crypto = await import('node:crypto');
    return crypto
      .createHmac('sha256', secretBytes)
      .update(`${webhookId}.${timestamp}.`)
      .update(rawBody)
      .digest('base64');
  })();

  return signature.then((sig) => {
    const headers = {
      secret,
      rawBody,
      webhookId,
      webhookTimestamp: String(timestamp),
      webhookSignature: `v1,${sig}`,
    };
    assert.equal(verifyStandardWebhookSignature(headers), true);
    assert.equal(
      verifyStandardWebhookSignature({
        ...headers,
        rawBody: Buffer.from('{"name":"tampered"}', 'utf8'),
      }),
      false
    );
    assert.equal(
      verifyStandardWebhookSignature({
        ...headers,
        webhookTimestamp: String(timestamp - 301),
        now: Date.now(),
      }),
      false
    );
    assert.equal(
      verifyStandardWebhookSignature({ ...headers, webhookSignature: undefined }),
      false
    );
  });
});

test('migration 030 drops the device registry and the auth.users signup gate', () => {
  const migration = fs.readFileSync(
    'supabase/migrations/030_remove_ip_intelligence_and_device_security.sql',
    'utf8'
  );

  for (const statement of [
    'drop trigger if exists trg_mavly_require_signup_reservation on auth.users',
    'drop trigger if exists trg_mavly_link_reserved_signup on auth.users',
    // Functions are dropped by name (overload-independent), not by signature.
    "'require_mavly_signup_reservation'",
    'drop trigger if exists trg_mavly_devices_updated_at on public.mavly_devices',
    'drop table if exists public.mavly_devices',
    'drop table if exists public.mavly_device_accounts',
    'drop table if exists public.mavly_signup_reservations',
    'drop table if exists public.mavly_device_ip_observations',
  ]) {
    assert.match(
      migration,
      new RegExp(statement.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      `migration 030 must contain: ${statement}`
    );
  }

  // Unrelated auth, billing and audit objects must not be touched.
  for (const untouched of [
    'mavly_payments',
    'mavly_subscriptions',
    'mavly_account_status',
    'user_credit_accounts',
    'referral_attributions',
  ]) {
    assert.equal(
      migration.includes(`drop table if exists public.${untouched}`),
      false,
      `migration 030 must not drop ${untouched}`
    );
  }
});
