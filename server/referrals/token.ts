import crypto from 'node:crypto';
import type { Request, Response } from 'express';

/**
 * Signed, HttpOnly first-touch referral attribution token.
 *
 * The browser never receives a referrer user id. The token contains only the
 * permanent referral id, the click id and the issue time, and it is signed with
 * the server's HMAC secret. A forged cookie fails verification and is ignored.
 */

export interface ReferralAttributionToken {
  v: 1;
  referralId: string;
  clickId: string;
  issuedAt: number;
}

const TOKEN_VERSION = 'v1';

function signPayload(payload: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${TOKEN_VERSION}.${payload}`)
    .digest('base64url');
}

export function signReferralAttributionToken(
  input: {
    referralId: string;
    clickId: string;
    issuedAt?: number;
  },
  secret: string
): string {
  const payload = JSON.stringify({
    v: 1,
    referralId: input.referralId,
    clickId: input.clickId,
    issuedAt: input.issuedAt ?? Math.floor(Date.now() / 1000),
  } satisfies ReferralAttributionToken);
  const encoded = Buffer.from(payload, 'utf8').toString('base64url');
  const signature = signPayload(encoded, secret);
  return `${TOKEN_VERSION}.${encoded}.${signature}`;
}

export interface VerifiedAttributionToken {
  ok: true;
  token: ReferralAttributionToken;
  /** Unix seconds. */
  issuedAt: number;
}

export type AttributionTokenResult =
  | VerifiedAttributionToken
  | { ok: false; reason: string };

export function verifyReferralAttributionToken(
  raw: string | null | undefined,
  secret: string,
  options: { maxAgeSeconds?: number; now?: number } = {}
): AttributionTokenResult {
  if (!raw) return { ok: false, reason: 'missing_token' };

  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) {
    return { ok: false, reason: 'malformed_token' };
  }

  const [, encoded, signature] = parts as [string, string, string];
  const expected = signPayload(encoded, secret);
  const actualBuffer = Buffer.from(signature, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  if (
    actualBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(actualBuffer, expectedBuffer)
  ) {
    return { ok: false, reason: 'invalid_signature' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed_payload' };
  }

  const row =
    parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : null;
  if (
    !row ||
    row.v !== 1 ||
    typeof row.referralId !== 'string' ||
    typeof row.clickId !== 'string' ||
    typeof row.issuedAt !== 'number' ||
    !Number.isFinite(row.issuedAt)
  ) {
    return { ok: false, reason: 'malformed_payload' };
  }

  const now = options.now ?? Math.floor(Date.now() / 1000);
  const maxAge = options.maxAgeSeconds ?? 60 * 60 * 24 * 30;
  if (row.issuedAt > now + 120) {
    return { ok: false, reason: 'issued_in_future' };
  }
  if (now - row.issuedAt > maxAge) {
    return { ok: false, reason: 'expired' };
  }

  return {
    ok: true,
    issuedAt: row.issuedAt,
    token: {
      v: 1,
      referralId: row.referralId,
      clickId: row.clickId,
      issuedAt: row.issuedAt,
    },
  };
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(value);
    } catch {
      result[name] = value;
    }
  }
  return result;
}

export interface CookieOptions {
  maxAgeSeconds: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Lax' | 'Strict' | 'None';
  path?: string;
}

export function serializeCookie(
  name: string,
  value: string,
  options: CookieOptions
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path ?? '/'}`,
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
    `SameSite=${options.sameSite ?? 'Lax'}`,
  ];
  if (options.httpOnly !== false) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

export function appendSetCookie(res: Response, cookie: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookie);
    return;
  }
  const list = Array.isArray(existing)
    ? existing.map(String)
    : [String(existing)];
  res.setHeader('Set-Cookie', [...list, cookie]);
}

export function setAttributionCookie(
  res: Response,
  token: string,
  options: {
    name: string;
    maxAgeSeconds: number;
    secure: boolean;
  }
): void {
  appendSetCookie(
    res,
    serializeCookie(options.name, token, {
      maxAgeSeconds: options.maxAgeSeconds,
      httpOnly: true,
      secure: options.secure,
      sameSite: 'Lax',
    })
  );
}

export function clearAttributionCookie(
  res: Response,
  options: { name: string; secure: boolean }
): void {
  appendSetCookie(
    res,
    serializeCookie(options.name, '', {
      maxAgeSeconds: 0,
      httpOnly: true,
      secure: options.secure,
      sameSite: 'Lax',
    })
  );
}

export function readAttributionCookie(
  req: Request,
  name: string
): string | null {
  return parseCookies(req.headers.cookie)[name] ?? null;
}

const VISITOR_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

/**
 * Returns a stable random per-browser visitor id. It is not a fingerprint: the
 * only source is the HttpOnly first-party cookie, so people sharing an IP
 * address or device family are not merged into one visitor.
 */
export function getOrCreateVisitorId(
  req: Request,
  res: Response,
  options: { name: string; secure: boolean }
): string {
  const cookies = parseCookies(req.headers.cookie);
  const existing = cookies[options.name];
  if (existing && /^[a-f0-9]{32}$/.test(existing)) {
    return existing;
  }

  const visitorId = crypto.randomBytes(16).toString('hex');
  appendSetCookie(
    res,
    serializeCookie(options.name, visitorId, {
      maxAgeSeconds: VISITOR_COOKIE_MAX_AGE_SECONDS,
      httpOnly: true,
      secure: options.secure,
      sameSite: 'Lax',
    })
  );
  return visitorId;
}

/** One-way, secret-keyed visitor hash. No raw IP address or user agent is stored. */
export function hashVisitorId(secret: string, visitorId: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`referral-visitor:${visitorId}`)
    .digest('hex');
}
