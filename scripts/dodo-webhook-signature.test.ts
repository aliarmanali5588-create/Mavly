import crypto from 'node:crypto';
import { verifyDodoWebhookSignature } from '../server/payments/dodoWebhooks.ts';

/**
 * Signs a payload exactly the way Dodo does (Standard Webhooks):
 *   signed = `${id}.${timestamp}.${body}`
 *   key    = base64decode(secret without `whsec_`)
 *   sig    = base64(HMAC-SHA256(signed, key))   header: `v1,<sig>`
 */
function sign(input: {
  id: string;
  timestamp: string;
  body: string;
  secret: string;
}): string {
  const key = Buffer.from(input.secret.replace(/^whsec_/, ''), 'base64');
  const digest = crypto
    .createHmac('sha256', key)
    .update(`${input.id}.${input.timestamp}.${input.body}`)
    .digest('base64');
  return `v1,${digest}`;
}

const SECRET = 'whsec_dGVzdC1zdGFuZGFyZC13ZWJob29rLXNlY3JldA==';
const NOW = Math.floor(Date.now() / 1000);

interface Case {
  name: string;
  run: () => { ok: boolean; reason?: string };
  expect: 'valid' | 'invalid';
}

const body = JSON.stringify({
  business_id: 'biz_1',
  type: 'subscription.active',
  timestamp: new Date().toISOString(),
  data: { subscription_id: 'sub_123', status: 'active' },
});

const cases: Case[] = [
  {
    name: 'correct signature verifies',
    expect: 'valid',
    run: () =>
      verifyDodoWebhookSignature({
        rawBody: body,
        webhookId: 'msg_1',
        webhookTimestamp: String(NOW),
        webhookSignature: sign({ id: 'msg_1', timestamp: String(NOW), body, secret: SECRET }),
        secret: SECRET,
      }),
  },
  {
    name: 'secret without whsec_ prefix also verifies',
    expect: 'valid',
    run: () =>
      verifyDodoWebhookSignature({
        rawBody: body,
        webhookId: 'msg_1',
        webhookTimestamp: String(NOW),
        webhookSignature: sign({
          id: 'msg_1',
          timestamp: String(NOW),
          body,
          secret: SECRET.replace(/^whsec_/, ''),
        }),
        secret: SECRET,
      }),
  },
  {
    name: 'multiple space-separated signatures, one valid',
    expect: 'valid',
    run: () =>
      verifyDodoWebhookSignature({
        rawBody: body,
        webhookId: 'msg_1',
        webhookTimestamp: String(NOW),
        webhookSignature: `v1,AAAA ${sign({
          id: 'msg_1',
          timestamp: String(NOW),
          body,
          secret: SECRET,
        })}`,
        secret: SECRET,
      }),
  },
  {
    name: 'tampered body is rejected',
    expect: 'invalid',
    run: () =>
      verifyDodoWebhookSignature({
        rawBody: `${body} `,
        webhookId: 'msg_1',
        webhookTimestamp: String(NOW),
        webhookSignature: sign({ id: 'msg_1', timestamp: String(NOW), body, secret: SECRET }),
        secret: SECRET,
      }),
  },
  {
    name: 'wrong secret is rejected',
    expect: 'invalid',
    run: () =>
      verifyDodoWebhookSignature({
        rawBody: body,
        webhookId: 'msg_1',
        webhookTimestamp: String(NOW),
        webhookSignature: sign({ id: 'msg_1', timestamp: String(NOW), body, secret: SECRET }),
        secret: 'whsec_b3RoZXIta2V5LXRoYXQtaXMtbG9uZy1lbm91Z2g=',
      }),
  },
  {
    name: 'stale timestamp (replay) is rejected',
    expect: 'invalid',
    run: () => {
      const old = String(NOW - 3600);
      return verifyDodoWebhookSignature({
        rawBody: body,
        webhookId: 'msg_1',
        webhookTimestamp: old,
        webhookSignature: sign({ id: 'msg_1', timestamp: old, body, secret: SECRET }),
        secret: SECRET,
      });
    },
  },
  {
    name: 'missing signature header is rejected',
    expect: 'invalid',
    run: () =>
      verifyDodoWebhookSignature({
        rawBody: body,
        webhookId: 'msg_1',
        webhookTimestamp: String(NOW),
        webhookSignature: '',
        secret: SECRET,
      }),
  },
  {
    name: 'signature for a different event id is rejected',
    expect: 'invalid',
    run: () =>
      verifyDodoWebhookSignature({
        rawBody: body,
        webhookId: 'msg_2',
        webhookTimestamp: String(NOW),
        webhookSignature: sign({ id: 'msg_1', timestamp: String(NOW), body, secret: SECRET }),
        secret: SECRET,
      }),
  },
];

let failures = 0;
for (const testCase of cases) {
  let result: { ok: boolean; reason?: string };
  try {
    result = testCase.run();
  } catch (err) {
    result = { ok: false, reason: `threw: ${String(err)}` };
  }
  const passed =
    testCase.expect === 'valid' ? result.ok === true : result.ok === false;
  if (!passed) failures += 1;
  console.log(
    `${passed ? 'PASS' : 'FAIL'}  ${testCase.name} -> ok=${result.ok}${
      result.reason ? ` (${result.reason})` : ''
    }`
  );
}

console.log(failures === 0 ? '\nALL SIGNATURE TESTS PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);