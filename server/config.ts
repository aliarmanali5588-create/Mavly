import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

export const VALID_AGENT_TIERS = [
  'auto',
  'cheap',
  'normal',
  'expensive',
] as const;

export type AgentTier = (typeof VALID_AGENT_TIERS)[number];

export interface CreditLimits {
  maxDevelopmentCreditsPerMonth: number | null;
  maxInfrastructureCreditsPerMonth: number | null;
}

export const DEFAULT_CONSERVATIVE_CREDIT_LIMITS: CreditLimits = {
  maxDevelopmentCreditsPerMonth: 250,
  maxInfrastructureCreditsPerMonth: 50,
};

/** Totalum refuses 0 and negative caps; null means "no cap". */
const MAX_CREDIT_LIMIT = 1_000_000;

export interface ServerConfig {
  port: number;
  isProd: boolean;
  hmacSecret: string;
  totalumApiKey: string;
  totalumBaseUrl: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  supabaseAuthHookSecret: string;
  ipInfoToken: string;
}

let envLoaded = false;

export function loadEnvFiles(): void {
  if (envLoaded) return;
  envLoaded = true;

  const cwd = process.cwd();
  const envLocalPath = path.resolve(cwd, '.env.local');
  const envPath = path.resolve(cwd, '.env');

  if (fs.existsSync(envLocalPath)) {
    dotenv.config({ path: envLocalPath });
  }
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
  }
}

const JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * Legacy service-role keys are JWTs whose payload role is `service_role`;
 * newer secret keys are prefixed `sb_secret_`. An anon/publishable key must
 * never be used as an admin client: with RLS enabled every write would execute
 * as `anon` and be rejected by the owner-only policies.
 */
export function isServiceRoleKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('sb_secret_')) return true;
  if (trimmed.startsWith('sb_publishable_')) return false;
  if (!JWT_PATTERN.test(trimmed)) return false;

  try {
    const payload = JSON.parse(
      Buffer.from(trimmed.split('.')[1]!, 'base64url').toString('utf8')
    ) as { role?: unknown };
    return payload.role === 'service_role';
  } catch {
    return false;
  }
}

export function assertServerConfig(): ServerConfig {
  loadEnvFiles();

  const isProd = process.env.NODE_ENV === 'production';
  let hmacSecret = process.env.HMAC_SECRET?.trim() ?? '';

  if (!hmacSecret) {
    if (isProd) {
      throw new Error(
        '[mavly-server] FATAL: Mandatory environment variable HMAC_SECRET is missing or empty in production. ' +
          'Refusing to generate a random runtime fallback. Configure a stable HMAC_SECRET before starting the server.'
      );
    } else {
      hmacSecret = 'mavly-local-development-stable-hmac-secret-32-chars-minimum';
      console.warn(
        '[mavly-server] NOTICE: HMAC_SECRET is not set in development. Using a stable development fallback secret. Set HMAC_SECRET in .env for production.'
      );
    }
  }

  if (hmacSecret.length < 32) {
    console.warn(
      '[mavly-server] WARNING: HMAC_SECRET is shorter than 32 characters. Use at least 32 random characters in production.'
    );
  }

  const parsedPort = Number(process.env.PORT);
  const port =
    Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000;

  const totalumBaseRaw =
    process.env.TOTALUM_API_BASE_URL?.trim() ||
    'https://builder-api.totalum.app/api/v1/vcaas';

  const supabaseUrl =
    process.env.SUPABASE_URL?.trim() ||
    process.env.VITE_SUPABASE_URL?.trim() ||
    '';
  const supabaseAnonKey =
    process.env.SUPABASE_ANON_KEY?.trim() ||
    process.env.VITE_SUPABASE_ANON_KEY?.trim() ||
    '';
  const supabaseServiceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  const supabaseAuthHookSecret =
    process.env.SUPABASE_AUTH_HOOK_SECRET?.trim() ?? '';
  const ipInfoToken = process.env.IPINFO_TOKEN?.trim() ?? '';

  // A publishable/anon key is not an admin client. The server still verifies
  // sessions and writes through the user's JWT, so RLS stays in charge; warn
  // without ever printing the key so the misconfiguration stays visible.
  if (supabaseServiceRoleKey && !isServiceRoleKey(supabaseServiceRoleKey)) {
    console.warn(
      '[mavly-server] WARNING: SUPABASE_SERVICE_ROLE_KEY is not a service-role/secret key. ' +
        'Database access will be user-scoped so RLS authorizes every write.'
    );
  }

  return {
    port,
    isProd,
    hmacSecret,
    totalumApiKey: process.env.TOTALUM_API_KEY?.trim() ?? '',
    totalumBaseUrl: totalumBaseRaw.replace(/\/+$/, ''),
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    supabaseAuthHookSecret,
    ipInfoToken,
  };
}

export function normalizeAgentTier(input: unknown): AgentTier {
  if (
    typeof input === 'string' &&
    (VALID_AGENT_TIERS as readonly string[]).includes(input)
  ) {
    return input as AgentTier;
  }
  return 'auto';
}

function normalizeCreditLimit(
  value: unknown,
  fallback: number | null
): number | null {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.min(MAX_CREDIT_LIMIT, Math.max(1, Math.round(value)));
  }
  return fallback;
}

/**
 * Mirrors the Totalum contract: a cap is a positive number or null (no cap).
 * Invalid input falls back to Mavly's conservative defaults rather than
 * silently raising the cap.
 */
export function normalizeCreditLimits(input: unknown): CreditLimits {
  if (!input || typeof input !== 'object') {
    return { ...DEFAULT_CONSERVATIVE_CREDIT_LIMITS };
  }

  const raw = input as Record<string, unknown>;
  return {
    maxDevelopmentCreditsPerMonth: normalizeCreditLimit(
      raw.maxDevelopmentCreditsPerMonth,
      DEFAULT_CONSERVATIVE_CREDIT_LIMITS.maxDevelopmentCreditsPerMonth
    ),
    maxInfrastructureCreditsPerMonth: normalizeCreditLimit(
      raw.maxInfrastructureCreditsPerMonth,
      DEFAULT_CONSERVATIVE_CREDIT_LIMITS.maxInfrastructureCreditsPerMonth
    ),
  };
}

// 4-35 chars, lowercase letters/digits, single hyphens, starts with a letter.
const TOTALUM_PROJECT_ID_REGEX = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export function isValidTotalumProjectId(projectId: string): boolean {
  if (projectId.length < 4 || projectId.length > 35) return false;
  if (!TOTALUM_PROJECT_ID_REGEX.test(projectId)) return false;
  if (projectId.includes('-dev-')) return false;
  return true;
}

function isDisallowedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80:')
  ) {
    return true;
  }
  const ipv4Match = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

export function sanitizeExternalHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (isDisallowedHost(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function computeOwnershipHmac(
  projectId: string,
  ownerId: string,
  hmacSecret: string
): string {
  return crypto
    .createHmac('sha256', hmacSecret)
    .update(`${projectId}:${ownerId}`)
    .digest('hex');
}

export function verifyOwnershipHmac(
  projectId: string,
  ownerId: string,
  storedHmac: string,
  hmacSecret: string
): boolean {
  if (!storedHmac || typeof storedHmac !== 'string') return false;
  const expectedHex = computeOwnershipHmac(projectId, ownerId, hmacSecret);
  const actualBuf = Buffer.from(storedHmac, 'utf8');
  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}
