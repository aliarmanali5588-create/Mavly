import crypto from 'node:crypto';

/**
 * Verifies a signed webhook delivered by a standard webhook provider
 * (Supabase Auth hooks, Dodo Payments).
 *
 *   signed_content = `${webhook-id}.${webhook-timestamp}.${rawBody}`
 *   signature      = base64(hmac_sha256(signing_key, signed_content))
 *
 * The `webhook-signature` header holds one or more space-separated entries of
 * `v1,<base64 signature>`. The signing key is base64, either bare or behind a
 * `whsec_` / `v1,whsec_` prefix.
 *
 * Verification is timing-safe and bounded to a five-minute replay window.
 */
export function verifyStandardWebhookSignature(params: {
  secret: string;
  rawBody: Buffer;
  webhookId: string | undefined;
  webhookTimestamp: string | undefined;
  webhookSignature: string | undefined;
  now?: number;
}): boolean {
  const {
    secret,
    rawBody,
    webhookId,
    webhookTimestamp,
    webhookSignature,
  } = params;
  if (!secret || !webhookId || !webhookTimestamp || !webhookSignature) {
    return false;
  }

  const timestamp = Number(webhookTimestamp);
  const nowSeconds = Math.floor((params.now ?? Date.now()) / 1000);
  if (
    !Number.isInteger(timestamp) ||
    Math.abs(nowSeconds - timestamp) > 5 * 60
  ) {
    return false;
  }

  const encodedSecret = secret
    .trim()
    .replace(/^v1,whsec_/, '')
    .replace(/^whsec_/, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encodedSecret)) return false;
  const key = Buffer.from(encodedSecret, 'base64');
  if (key.length < 16) return false;

  const signedContent = Buffer.concat([
    Buffer.from(`${webhookId}.${timestamp}.`, 'utf8'),
    rawBody,
  ]);
  const expected = crypto
    .createHmac('sha256', key)
    .update(signedContent)
    .digest();

  return webhookSignature.split(' ').some((versionedSignature) => {
    const [version, signature] = versionedSignature.split(',', 2);
    if (version !== 'v1' || !signature) return false;
    let supplied: Buffer;
    try {
      supplied = Buffer.from(signature, 'base64');
    } catch {
      return false;
    }
    return supplied.length === expected.length &&
      crypto.timingSafeEqual(supplied, expected);
  });
}
