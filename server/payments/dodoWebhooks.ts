import crypto from 'node:crypto';

/**
 * Dodo Payments webhook signature verification.
 *
 * Dodo signs each delivery with the Standard Webhooks scheme:
 *
 *   signed_content = `${webhook-id}.${webhook-timestamp}.${rawBody}`
 *   signing_key    = base64decode(webhookSecret with any `whsec_` prefix removed)
 *   signature      = base64( HMAC-SHA256(signed_content, signing_key) )
 *
 * The `webhook-signature` header holds one or more space-separated entries of
 * the form `v1,<base64>`. A delivery is valid when ANY v1 entry matches, and
 * the timestamp is within the tolerance window.
 *
 * The raw body must be the exact bytes received, before JSON parsing, so the
 * caller is responsible for capturing it.
 */

/** Standard Webhooks libraries allow 5 minutes of clock skew. */
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

export interface WebhookVerificationInput {
  /** Raw request body exactly as received. */
  rawBody: string | Buffer;
  /** `webhook-id` header. */
  webhookId: string;
  /** `webhook-timestamp` header, in seconds. */
  webhookTimestamp: string;
  /** `webhook-signature` header. */
  webhookSignature: string;
  /** Endpoint signing secret, with or without the `whsec_` prefix. */
  secret: string;
  toleranceSeconds?: number;
  now?: number;
}

export type WebhookVerificationResult =
  | { ok: true }
  | { ok: false; reason: string };

function decodeSigningKey(secret: string): Buffer | null {
  const trimmed = secret.trim();
  if (!trimmed) return null;
  const withoutPrefix = trimmed.startsWith('whsec_')
    ? trimmed.slice('whsec_'.length)
    : trimmed;
  try {
    return Buffer.from(withoutPrefix, 'base64');
  } catch {
    return null;
  }
}

/**
 * Constant-time comparison of two strings of possibly different lengths.
 * Returns false immediately on a length mismatch without leaking position.
 */
function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyDodoWebhookSignature(
  input: WebhookVerificationInput
): WebhookVerificationResult {
  const signingKey = decodeSigningKey(input.secret);
  if (!signingKey || signingKey.length === 0) {
    return { ok: false, reason: 'Webhook secret is missing or not valid base64.' };
  }

  if (!input.webhookId) return { ok: false, reason: 'Missing webhook-id header.' };
  if (!input.webhookTimestamp) {
    return { ok: false, reason: 'Missing webhook-timestamp header.' };
  }
  if (!input.webhookSignature) {
    return { ok: false, reason: 'Missing webhook-signature header.' };
  }

  const timestampSeconds = Number(input.webhookTimestamp);
  if (!Number.isFinite(timestampSeconds)) {
    return { ok: false, reason: 'webhook-timestamp is not a number.' };
  }

  const tolerance = input.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  const nowSeconds = input.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > tolerance) {
    return { ok: false, reason: 'Webhook timestamp is outside the tolerance window.' };
  }

  const body =
    typeof input.rawBody === 'string'
      ? input.rawBody
      : input.rawBody.toString('utf8');

  const signedContent = `${input.webhookId}.${input.webhookTimestamp}.${body}`;
  const expected = crypto
    .createHmac('sha256', signingKey)
    .update(signedContent)
    .digest('base64');

  const candidates = input.webhookSignature
    .split(' ')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => (entry.startsWith('v1,') ? entry.slice(3) : null))
    .filter((entry): entry is string => Boolean(entry));

  if (candidates.length === 0) {
    return { ok: false, reason: 'No v1 signature found in webhook-signature.' };
  }

  const matched = candidates.some((candidate) =>
    timingSafeStringEqual(candidate, expected)
  );
  if (!matched) {
    return { ok: false, reason: 'Signature does not match the computed HMAC.' };
  }

  return { ok: true };
}

/**
 * Convenience wrapper for Express: reads the lazily-captured `rawBody` that
 * `express.json({ verify })` stored on the request.
 */
export function verifyDodoWebhookRequest(input: {
  rawBody: Buffer | string | undefined;
  headers: Record<string, unknown>;
  secret: string;
  toleranceSeconds?: number;
}): WebhookVerificationResult {
  if (input.rawBody === undefined) {
    return {
      ok: false,
      reason:
        'Raw request body was not captured. The webhook route must mount express.json with a verify hook.',
    };
  }

  const header = (name: string): string => {
    const value = input.headers[name];
    if (Array.isArray(value)) return value[0] ?? '';
    return typeof value === 'string' ? value : '';
  };

  return verifyDodoWebhookSignature({
    rawBody: input.rawBody,
    webhookId: header('webhook-id'),
    webhookTimestamp: header('webhook-timestamp'),
    webhookSignature: header('webhook-signature'),
    secret: input.secret,
    toleranceSeconds: input.toleranceSeconds,
  });
}