import crypto from 'node:crypto';
import { isIP } from 'node:net';
import type { Request, Response } from 'express';
import type { ServerConfig } from './config.ts';
import { getSupabaseAdminClient } from './supabaseAdmin.ts';

export const DEVICE_COOKIE_NAME = 'mavly_dev_id';
export const DEFAULT_MAX_ACCOUNTS_PER_DEVICE = 2;
export const SIGNUP_CHALLENGE_DIFFICULTY_BITS = 16;
export const SIGNUP_CHALLENGE_TTL_SECONDS = 5 * 60;

export type IpIntelligenceCategory =
  | 'vpn'
  | 'proxy'
  | 'tor'
  | 'datacenter';

export interface IpIntelligenceResult {
  provider: 'ipinfo';
  categories: IpIntelligenceCategory[];
}

export class IpIntelligenceUnavailableError extends Error {
  constructor(message = 'IP intelligence is temporarily unavailable.') {
    super(message);
    this.name = 'IpIntelligenceUnavailableError';
  }
}

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  '10minutemail.com',
  '10minutemail.net',
  'burnermail.io',
  'dispostable.com',
  'emailondeck.com',
  'fakeinbox.com',
  'getairmail.com',
  'getnada.com',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.info',
  'guerrillamail.net',
  'guerrillamail.org',
  'harakirimail.com',
  'inboxbear.com',
  'mailcatch.com',
  'maildrop.cc',
  'mailinator.com',
  'mailinator.net',
  'mailnesia.com',
  'mintemail.com',
  'mohmal.com',
  'mytemp.email',
  'sharklasers.com',
  'spam4.me',
  'spamgourmet.com',
  'temp-mail.io',
  'temp-mail.org',
  'tempmail.com',
  'tempmail.net',
  'tempmailo.com',
  'throwawaymail.com',
  'trashmail.com',
  'trashmail.net',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
]);

export interface DeviceSignalPayload {
  screen?: string;
  timezone?: string;
  platform?: string;
  language?: string;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  touchPoints?: number;
  canvasHash?: string;
  webglRenderer?: string;
  clientStorageId?: string;
}

export interface DeviceSecurityDecision {
  allowed: boolean;
  reason: string;
  deviceId: string | null;
  reservationId: string | null;
  accountCount: number;
  maxAccounts: number;
  riskScore: number;
  riskFlags: string[];
  isFlagged: boolean;
}

export class DeviceSecurityUnavailableError extends Error {
  constructor(message = 'Persistent device security storage is unavailable.') {
    super(message);
    this.name = 'DeviceSecurityUnavailableError';
  }
}

export function hmacHash(secret: string, value: string): string {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

export async function lookupIpIntelligence(
  ip: string,
  token: string,
  fetcher: typeof fetch = fetch
): Promise<IpIntelligenceResult> {
  if (!isIP(ip) || !token.trim()) {
    throw new IpIntelligenceUnavailableError();
  }

  let response: globalThis.Response;
  try {
    response = await fetcher(
      `https://ipinfo.io/${encodeURIComponent(ip)}/privacy?token=${encodeURIComponent(token.trim())}`,
      { signal: AbortSignal.timeout(2500), headers: { Accept: 'application/json' } }
    );
  } catch {
    throw new IpIntelligenceUnavailableError();
  }
  if (!response.ok) throw new IpIntelligenceUnavailableError();

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new IpIntelligenceUnavailableError();
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new IpIntelligenceUnavailableError();
  }

  const record = payload as Record<string, unknown>;
  const privacy = record;
  if (
    !['vpn', 'proxy', 'tor', 'relay', 'hosting'].some(
      (key) => typeof privacy[key] === 'boolean'
    )
  ) {
    throw new IpIntelligenceUnavailableError();
  }
  const categories: IpIntelligenceCategory[] = [];
  if (privacy?.vpn === true) categories.push('vpn');
  if (privacy?.proxy === true || privacy?.relay === true) {
    categories.push('proxy');
  }
  if (privacy?.tor === true) categories.push('tor');
  if (privacy.hosting === true) categories.push('datacenter');

  return { provider: 'ipinfo', categories };
}

export function scoreIpIntelligenceCategories(
  categories: readonly IpIntelligenceCategory[]
): number {
  return categories.reduce((score, category) => {
    if (category === 'vpn') return score + 10;
    if (category === 'proxy') return score + 25;
    if (category === 'tor') return score + 35;
    return score + 20;
  }, 0);
}

export function verifySignupChallengeProof(
  nonce: string,
  counter: number,
  difficultyBits = SIGNUP_CHALLENGE_DIFFICULTY_BITS
): boolean {
  if (
    !/^[a-f0-9]{64}$/i.test(nonce) ||
    !Number.isSafeInteger(counter) ||
    counter < 0 ||
    difficultyBits < 1 ||
    difficultyBits > 24
  ) {
    return false;
  }

  const digest = crypto
    .createHash('sha256')
    .update(`${nonce}:${counter}`)
    .digest();
  const fullBytes = Math.floor(difficultyBits / 8);
  const remainingBits = difficultyBits % 8;
  for (let index = 0; index < fullBytes; index += 1) {
    if (digest[index] !== 0) return false;
  }
  return (
    remainingBits === 0 ||
    (digest[fullBytes]! >>> (8 - remainingBits)) === 0
  );
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;

  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!name || !value) continue;
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }

  return out;
}

function signDeviceToken(tokenId: string, secret: string): string {
  return `${tokenId}.${hmacHash(secret, `devtok:${tokenId}`)}`;
}

function verifyDeviceToken(raw: string, secret: string): string | null {
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [tokenId, signature] = parts;
  if (!tokenId || !signature || !/^[a-f0-9-]{16,64}$/i.test(tokenId)) {
    return null;
  }

  const expected = hmacHash(secret, `devtok:${tokenId}`);
  const actualBytes = Buffer.from(signature, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  if (actualBytes.length !== expectedBytes.length) return null;
  return crypto.timingSafeEqual(actualBytes, expectedBytes) ? tokenId : null;
}

export function resolveOrIssueDeviceToken(
  req: Request,
  res: Response,
  config: ServerConfig
): { tokenId: string; tokenHash: string; isNewCookie: boolean } {
  const rawCookie = parseCookies(req.headers.cookie)[DEVICE_COOKIE_NAME];
  const verified = rawCookie
    ? verifyDeviceToken(rawCookie, config.hmacSecret)
    : null;

  if (verified) {
    return {
      tokenId: verified,
      tokenHash: hmacHash(config.hmacSecret, `token:${verified}`),
      isNewCookie: false,
    };
  }

  const tokenId = crypto.randomUUID();
  res.cookie(DEVICE_COOKIE_NAME, signDeviceToken(tokenId, config.hmacSecret), {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    maxAge: 365 * 24 * 60 * 60 * 1000,
    path: '/',
  });

  return {
    tokenId,
    tokenHash: hmacHash(config.hmacSecret, `token:${tokenId}`),
    isNewCookie: true,
  };
}

export function getClientIpHash(
  req: Request,
  config: ServerConfig
): string | null {
  const ip = req.ip || req.socket.remoteAddress || '';
  return ip && isIP(ip) ? hmacHash(config.hmacSecret, `ip:${ip}`) : null;
}

export function getClientIpAddress(req: Request): string | null {
  const ip = req.ip || req.socket.remoteAddress || '';
  return ip && isIP(ip) ? ip : null;
}

export function hashAuthHookIp(
  ipAddress: unknown,
  config: ServerConfig
): string | null {
  if (typeof ipAddress !== 'string' || !isIP(ipAddress)) return null;
  return hmacHash(config.hmacSecret, `ip:${ipAddress}`);
}

export function getUserAgentFamily(req: Request): string {
  const ua = (req.headers['user-agent'] ?? '').toString();
  let browser = 'Other';
  if (ua.includes('Edg/')) browser = 'Edge';
  else if (ua.includes('Chrome/') && !ua.includes('Chromium')) browser = 'Chrome';
  else if (ua.includes('Firefox/')) browser = 'Firefox';
  else if (ua.includes('Safari/') && !ua.includes('Chrome/')) browser = 'Safari';

  let os = 'Other';
  if (ua.includes('Mac OS X') || ua.includes('Macintosh')) os = 'macOS';
  else if (ua.includes('Windows')) os = 'Windows';
  else if (ua.includes('Android')) os = 'Android';
  else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';
  else if (ua.includes('Linux')) os = 'Linux';

  return `${browser}/${os}`;
}

export function normalizeDeviceSignals(
  raw: unknown,
  config: Pick<ServerConfig, 'hmacSecret'>
): { fingerprintHash: string | null; crossBrowserHash: string | null } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { fingerprintHash: null, crossBrowserHash: null };
  }

  const signals = raw as DeviceSignalPayload;
  const cleanString = (value: unknown, max = 128) =>
    typeof value === 'string' ? value.trim().slice(0, max) : '';
  const cleanNumber = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) : '';

  const stableParts = [
    cleanString(signals.screen, 32),
    cleanString(signals.timezone, 64),
    cleanString(signals.platform, 48),
    cleanString(signals.language, 24),
    cleanNumber(signals.hardwareConcurrency),
    cleanNumber(signals.deviceMemory),
    cleanNumber(signals.touchPoints),
    cleanString(signals.canvasHash, 128),
    cleanString(signals.webglRenderer, 128),
  ];
  const stableSignalCount = stableParts.filter(Boolean).length;
  const hasGraphicsSignal =
    Boolean(cleanString(signals.canvasHash, 128)) ||
    Boolean(cleanString(signals.webglRenderer, 128));
  const crossBrowserHash =
    stableSignalCount >= 6 && hasGraphicsSignal
      ? hmacHash(config.hmacSecret, `cross:${stableParts.join('|')}`)
      : null;

  const strictParts = [
    ...stableParts,
    cleanString(signals.clientStorageId, 128),
  ];
  const fingerprintHash =
    strictParts.some(Boolean) && hasGraphicsSignal
      ? hmacHash(config.hmacSecret, `fp:${strictParts.join('|')}`)
      : null;

  return { fingerprintHash, crossBrowserHash };
}

export function assessRiskSignals(params: {
  email?: string | null;
  ipHash: string | null;
  isNewCookie: boolean;
  fingerprintPresent: boolean;
  config: Pick<ServerConfig, 'hmacSecret'>;
}): {
  riskScore: number;
  riskFlags: string[];
  emailHash: string | null;
  emailDomain: string | null;
  isDisposableEmail: boolean;
} {
  let riskScore = 0;
  const riskFlags: string[] = [];
  const normalizedEmail = params.email?.trim().toLowerCase() ?? '';
  const emailDomain = normalizedEmail.includes('@')
    ? normalizedEmail.split('@').at(-1) || null
    : null;
  const isDisposableEmail =
    emailDomain !== null && DISPOSABLE_EMAIL_DOMAINS.has(emailDomain);

  if (isDisposableEmail) {
    riskScore += 35;
    riskFlags.push('DISPOSABLE_EMAIL');
  }
  if (params.isNewCookie && params.fingerprintPresent) {
    riskScore += 10;
    riskFlags.push('NEW_DEVICE_TOKEN');
  }

  return {
    riskScore: Math.min(100, riskScore),
    riskFlags,
    emailHash: normalizedEmail
      ? hmacHash(params.config.hmacSecret, `email:${normalizedEmail}`)
      : null,
    emailDomain,
    isDisposableEmail,
  };
}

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

function normalizeRpcDecision(value: unknown): DeviceSecurityDecision {
  const result = Array.isArray(value) ? value[0] : value;
  if (!result || typeof result !== 'object') {
    throw new Error('Device security RPC returned an invalid response.');
  }

  const row = result as Record<string, unknown>;
  if (typeof row.allowed !== 'boolean' || typeof row.reason !== 'string') {
    throw new Error('Device security RPC returned an incomplete response.');
  }

  return {
    allowed: row.allowed,
    reason: row.reason,
    deviceId: typeof row.device_id === 'string' ? row.device_id : null,
    reservationId:
      typeof row.reservation_id === 'string' ? row.reservation_id : null,
    accountCount:
      typeof row.account_count === 'number' ? row.account_count : 0,
    maxAccounts:
      typeof row.max_accounts === 'number'
        ? row.max_accounts
        : DEFAULT_MAX_ACCOUNTS_PER_DEVICE,
    riskScore: typeof row.risk_score === 'number' ? row.risk_score : 0,
    riskFlags: Array.isArray(row.risk_flags)
      ? row.risk_flags.filter((flag): flag is string => typeof flag === 'string')
      : [],
    isFlagged: row.is_flagged === true,
  };
}

export async function reserveDeviceSignup(params: {
  config: ServerConfig;
  tokenHash: string;
  fingerprintHash: string | null;
  crossBrowserHash: string | null;
  userAgentFamily: string;
  ipHash: string | null;
  email?: string | null;
  authProvider: string;
  isNewCookie: boolean;
}): Promise<DeviceSecurityDecision> {
  const admin = getSupabaseAdminClient(params.config);
  if (!admin.client) {
    throw new DeviceSecurityUnavailableError(
      'Persistent device security storage is not configured.'
    );
  }
  if (!params.ipHash) {
    throw new DeviceSecurityUnavailableError(
      'A trusted network address is unavailable for device verification.'
    );
  }

  const risk = assessRiskSignals({
    email: params.email,
    ipHash: params.ipHash,
    isNewCookie: params.isNewCookie,
    fingerprintPresent: Boolean(params.fingerprintHash),
    config: params.config,
  });
  const { data, error } = await admin.client.rpc('reserve_mavly_device_signup', {
    p_device_token_hash: params.tokenHash,
    p_fingerprint_hash: params.fingerprintHash,
    p_cross_browser_hash: params.crossBrowserHash,
    p_user_agent_family: params.userAgentFamily,
    p_ip_hash: params.ipHash,
    p_email_hash: risk.emailHash,
    p_email_domain: risk.emailDomain,
    p_auth_provider: params.authProvider,
    p_risk_score: risk.riskScore,
    p_risk_flags: risk.riskFlags,
  });

  if (error) {
    console.error('[device-security] reservation RPC failed:', {
      code: error.code,
      message: error.message,
    });
    throw new DeviceSecurityUnavailableError();
  }
  return normalizeRpcDecision(data);
}

export async function recordDeviceIpIntelligence(params: {
  config: ServerConfig;
  deviceId: string;
  reservationId: string;
  tokenHash: string;
  ipHash: string;
  status: 'available' | 'unavailable';
  categories: IpIntelligenceCategory[];
  challengeHash: string | null;
}): Promise<{
  challengeRequired: boolean;
  challengePassed: boolean;
  riskScore: number;
}> {
  const admin = getSupabaseAdminClient(params.config);
  if (!admin.client) {
    throw new DeviceSecurityUnavailableError(
      'Persistent device security storage is not configured.'
    );
  }
  const { data, error } = await admin.client.rpc(
    'record_mavly_device_ip_intelligence',
    {
      p_device_id: params.deviceId,
      p_reservation_id: params.reservationId,
      p_device_token_hash: params.tokenHash,
      p_ip_hash: params.ipHash,
      p_status: params.status,
      p_provider: 'ipinfo',
      p_categories: params.categories,
      p_challenge_hash: params.challengeHash,
    }
  );
  if (error) {
    console.error('[device-security] IP intelligence RPC failed:', {
      code: error.code,
      message: error.message,
    });
    throw new DeviceSecurityUnavailableError();
  }

  const result = Array.isArray(data) ? data[0] : data;
  if (!result || typeof result !== 'object') {
    throw new Error('IP intelligence RPC returned an invalid response.');
  }
  const row = result as Record<string, unknown>;
  if (row.ip_changed === true) {
    console.info('[device-security] device IP address changed.', {
      deviceId: params.deviceId,
    });
  }
  return {
    challengeRequired: row.challenge_required === true,
    challengePassed: row.challenge_passed === true,
    riskScore: typeof row.risk_score === 'number' ? row.risk_score : 0,
  };
}

export async function recordUserIpIntelligence(params: {
  config: ServerConfig;
  userId: string;
  tokenHash: string;
  ipHash: string;
  status: 'available' | 'unavailable';
  categories: IpIntelligenceCategory[];
}): Promise<void> {
  const admin = getSupabaseAdminClient(params.config);
  if (!admin.client) {
    throw new DeviceSecurityUnavailableError(
      'Persistent device security storage is not configured.'
    );
  }
  const { error } = await admin.client.rpc(
    'record_mavly_user_ip_intelligence',
    {
      p_user_id: params.userId,
      p_device_token_hash: params.tokenHash,
      p_ip_hash: params.ipHash,
      p_status: params.status,
      p_provider: 'ipinfo',
      p_categories: params.categories,
    }
  );
  if (error) {
    console.error('[device-security] session IP intelligence RPC failed:', {
      code: error.code,
      message: error.message,
    });
    throw new DeviceSecurityUnavailableError();
  }
}

export async function completeDeviceSignupChallenge(params: {
  config: ServerConfig;
  reservationId: string;
  tokenHash: string;
  ipHash: string;
  challengeHash: string;
}): Promise<boolean> {
  const admin = getSupabaseAdminClient(params.config);
  if (!admin.client) {
    throw new DeviceSecurityUnavailableError(
      'Persistent device security storage is not configured.'
    );
  }
  const { data, error } = await admin.client.rpc(
    'complete_mavly_device_signup_challenge',
    {
      p_reservation_id: params.reservationId,
      p_device_token_hash: params.tokenHash,
      p_ip_hash: params.ipHash,
      p_challenge_hash: params.challengeHash,
    }
  );
  if (error) {
    console.error('[device-security] signup challenge RPC failed:', {
      code: error.code,
      message: error.message,
    });
    throw new DeviceSecurityUnavailableError();
  }
  return data === true;
}

export async function recordFailedDeviceSignupChallenge(params: {
  config: ServerConfig;
  reservationId: string;
  tokenHash: string;
  ipHash: string;
}): Promise<number> {
  const admin = getSupabaseAdminClient(params.config);
  if (!admin.client) {
    throw new DeviceSecurityUnavailableError(
      'Persistent device security storage is not configured.'
    );
  }
  const { data, error } = await admin.client.rpc(
    'record_mavly_failed_signup_challenge',
    {
      p_reservation_id: params.reservationId,
      p_device_token_hash: params.tokenHash,
      p_ip_hash: params.ipHash,
    }
  );
  if (error) {
    console.error('[device-security] challenge failure logging failed:', {
      code: error.code,
      message: error.message,
    });
    throw new DeviceSecurityUnavailableError();
  }
  return typeof data === 'number' ? data : 0;
}

export async function recordDeviceLogin(params: {
  config: ServerConfig;
  tokenHash: string;
  fingerprintHash: string | null;
  crossBrowserHash: string | null;
  userAgentFamily: string;
  ipHash: string | null;
  userId: string;
  email?: string | null;
  authProvider: string;
  isNewCookie: boolean;
}): Promise<DeviceSecurityDecision> {
  const admin = getSupabaseAdminClient(params.config);
  if (!admin.client) {
    throw new DeviceSecurityUnavailableError(
      'Persistent device security storage is not configured.'
    );
  }
  const risk = assessRiskSignals({
    email: params.email,
    ipHash: params.ipHash,
    isNewCookie: params.isNewCookie,
    fingerprintPresent: Boolean(params.fingerprintHash),
    config: params.config,
  });
  const { data, error } = await admin.client.rpc('record_mavly_device_login', {
    p_device_token_hash: params.tokenHash,
    p_fingerprint_hash: params.fingerprintHash,
    p_cross_browser_hash: params.crossBrowserHash,
    p_user_agent_family: params.userAgentFamily,
    p_ip_hash: params.ipHash,
    p_user_id: params.userId,
    p_auth_provider: params.authProvider,
    p_email_hash: risk.emailHash,
    p_email_domain: risk.emailDomain,
    p_risk_score: risk.riskScore,
    p_risk_flags: risk.riskFlags,
  });

  if (error) {
    console.error('[device-security] login record RPC failed:', {
      code: error.code,
      message: error.message,
    });
    throw new DeviceSecurityUnavailableError();
  }
  return normalizeRpcDecision(data);
}

export async function claimDeviceSignup(params: {
  config: ServerConfig;
  ipHash: string | null;
  email: string | null;
  authProvider: string;
  userId: string;
}): Promise<DeviceSecurityDecision> {
  const admin = getSupabaseAdminClient(params.config);
  if (!admin.client) {
    throw new DeviceSecurityUnavailableError(
      'Persistent device security storage is not configured.'
    );
  }
  if (!params.ipHash) {
    throw new DeviceSecurityUnavailableError(
      'The trusted signup network address is unavailable.'
    );
  }

  const risk = assessRiskSignals({
    email: params.email,
    ipHash: params.ipHash,
    isNewCookie: false,
    fingerprintPresent: false,
    config: params.config,
  });
  const { data, error } = await admin.client.rpc('claim_mavly_device_signup', {
    p_ip_hash: params.ipHash,
    p_email_hash: risk.emailHash,
    p_email_domain: risk.emailDomain,
    p_auth_provider: params.authProvider,
    p_user_id: params.userId,
  });

  if (error) {
    console.error('[device-security] signup claim RPC failed:', {
      code: error.code,
      message: error.message,
    });
    throw new DeviceSecurityUnavailableError();
  }
  return normalizeRpcDecision(data);
}

export async function releaseDeviceSignup(params: {
  config: ServerConfig;
  reservationId: string;
  tokenHash: string;
  ipHash: string | null;
}): Promise<void> {
  const admin = getSupabaseAdminClient(params.config);
  if (!admin.client || !params.ipHash) {
    throw new DeviceSecurityUnavailableError(
      'Persistent device security storage is unavailable.'
    );
  }

  const { error } = await admin.client.rpc('release_mavly_device_signup', {
    p_reservation_id: params.reservationId,
    p_device_token_hash: params.tokenHash,
    p_ip_hash: params.ipHash,
  });
  if (error) {
    console.error('[device-security] reservation release RPC failed:', {
      code: error.code,
      message: error.message,
    });
    throw new DeviceSecurityUnavailableError();
  }
}
