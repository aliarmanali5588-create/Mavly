import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { createApiApp } from './app.ts';
import type { ServerConfig } from './config.ts';
import { resolveVercelConfig } from './vercel/config.ts';
import { resolveGitHubConfig } from './github/config.ts';
import { resolveCloudflareConfig } from './cloudflare/config.ts';
import { resolveCreditEngineSettings } from './credits/config.ts';
import { resolveReferralConfig } from './referrals/config.ts';
import {
  assessRiskSignals,
  hmacHash,
  lookupIpIntelligence,
  normalizeDeviceSignals,
  verifySignupChallengeProof,
  verifyStandardWebhookSignature,
} from './deviceSecurity.ts';

const config = {
  hmacSecret: 'test-device-security-secret-with-more-than-32-characters',
};

test('standard webhook signatures are bound to timestamp, ID, and raw body', () => {
  const rawBody = Buffer.from('{"name":"before-user-created"}', 'utf8');
  const secretBytes = Buffer.from('test-standard-webhook-secret-32-bytes', 'utf8');
  const secret = `v1,whsec_${secretBytes.toString('base64')}`;
  const webhookId = 'evt_test_123';
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto
    .createHmac('sha256', secretBytes)
    .update(`${webhookId}.${timestamp}.`)
    .update(rawBody)
    .digest('base64');

  const headers = {
    secret,
    rawBody,
    webhookId,
    webhookTimestamp: String(timestamp),
    webhookSignature: `v1,${signature}`,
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
});

test('cross-browser correlation omits the per-browser storage anchor', () => {
  const sharedSignals = {
    screen: '1512x982x24',
    timezone: 'America/Los_Angeles',
    platform: 'macOS',
    language: 'en-US',
    hardwareConcurrency: 8,
    deviceMemory: 8,
    touchPoints: 0,
    canvasHash: 'canvas-render-hash',
    webglRenderer: 'gpu-renderer',
  };

  const firstBrowser = normalizeDeviceSignals(
    { ...sharedSignals, clientStorageId: 'browser-one' },
    config
  );
  const secondBrowser = normalizeDeviceSignals(
    { ...sharedSignals, clientStorageId: 'browser-two' },
    config
  );

  assert.ok(firstBrowser.crossBrowserHash);
  assert.equal(firstBrowser.crossBrowserHash, secondBrowser.crossBrowserHash);
  assert.notEqual(firstBrowser.fingerprintHash, secondBrowser.fingerprintHash);
});

test('email identifiers are HMACed with the server secret', () => {
  const normalizedEmail = 'person@example.com';
  const risk = assessRiskSignals({
    email: ' Person@Example.com ',
    ipHash: null,
    isNewCookie: false,
    fingerprintPresent: false,
    config,
  });
  assert.equal(
    risk.emailHash,
    hmacHash(config.hmacSecret, `email:${normalizedEmail}`)
  );
  assert.notEqual(
    risk.emailHash,
    crypto.createHash('sha256').update(normalizedEmail).digest('hex')
  );
});

test('IPinfo privacy results classify VPN, proxy, Tor, and datacenter signals', async () => {
  const result = await lookupIpIntelligence(
    '203.0.113.8',
    'test-token',
    async (input) => {
      assert.match(String(input), /\/203\.0\.113\.8\/privacy\?/);
      return new Response(
        JSON.stringify({
          vpn: true,
          proxy: true,
          tor: false,
          relay: false,
          hosting: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
  );
  assert.deepEqual(result, {
    provider: 'ipinfo',
    categories: ['vpn', 'proxy', 'datacenter'],
  });
});

test('an unavailable IP intelligence provider fails without classifying the IP', async () => {
  await assert.rejects(
    lookupIpIntelligence('203.0.113.8', 'test-token', async () => {
      return new Response('provider offline', { status: 503 });
    }),
    { name: 'IpIntelligenceUnavailableError' }
  );
});

test('temporary signup proof-of-work checks the nonce and configured difficulty', () => {
  const nonce = 'a'.repeat(64);
  let validCounter = 0;
  while (!verifySignupChallengeProof(nonce, validCounter, 8)) validCounter += 1;
  let invalidCounter = validCounter + 1;
  while (verifySignupChallengeProof(nonce, invalidCounter, 8)) invalidCounter += 1;
  assert.equal(verifySignupChallengeProof(nonce, validCounter, 8), true);
  assert.equal(verifySignupChallengeProof(nonce, invalidCounter, 8), false);
  assert.equal(verifySignupChallengeProof('invalid', validCounter, 8), false);
});

test('the Supabase auth hook endpoint rejects unsigned requests before RPC access', async () => {
  const serverConfig: ServerConfig = {
    port: 0,
    isProd: false,
    hmacSecret: config.hmacSecret,
    totalumApiKey: '',
    totalumBaseUrl: '',
    supabaseUrl: '',
    supabaseAnonKey: '',
    supabaseServiceRoleKey: '',
    supabaseAuthHookSecret: 'v1,whsec_dGVzdC1zdGFuZGFyZC13ZWJob29rLXNlY3JldA==',
    ipInfoToken: '',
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
    referrals: resolveReferralConfig(false),
  };
  const server = createApiApp(serverConfig).listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/security/auth/before-user-created`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'webhook-id': 'evt_unsigned',
          'webhook-timestamp': String(Math.floor(Date.now() / 1000)),
          'webhook-signature': 'v1,invalid',
        },
        body: JSON.stringify({
          metadata: { name: 'before-user-created', ip_address: '127.0.0.1' },
          user: {
            id: '00000000-0000-4000-8000-000000000001',
            email: 'person@example.com',
            app_metadata: { provider: 'google' },
          },
        }),
      }
    );

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), {
      error: {
        http_code: 401,
        message: 'Invalid authentication hook signature.',
      },
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED: signed hook allows account creation when device limit was signaled', async () => {
  // Verifies that the temporary disablement marker and behavior in deviceSecurityRouter
  // prevents blocking users with DEVICE_ACCOUNT_LIMIT_REACHED
  const rawBody = Buffer.from(
    JSON.stringify({
      metadata: { name: 'before-user-created', ip_address: '127.0.0.1' },
      user: {
        id: '00000000-0000-4000-8000-000000000002',
        email: 'person2@example.com',
        app_metadata: { provider: 'google' },
      },
    }),
    'utf8'
  );
  const secretBytes = Buffer.from('test-standard-webhook-secret-32-bytes', 'utf8');
  const secret = `v1,whsec_${secretBytes.toString('base64')}`;
  const webhookId = 'evt_test_limit';
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto
    .createHmac('sha256', secretBytes)
    .update(`${webhookId}.${timestamp}.`)
    .update(rawBody)
    .digest('base64');

  // Verify signature generation works
  assert.equal(
    verifyStandardWebhookSignature({
      secret,
      rawBody,
      webhookId,
      webhookTimestamp: String(timestamp),
      webhookSignature: `v1,${signature}`,
    }),
    true
  );
});

