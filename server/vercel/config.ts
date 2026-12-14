/**
 * Server-side configuration for the Vercel customer-website deployment client.
 *
 * Vercel hosts each generated customer website as its own project. The token
 * and team id are server-only secrets: they are never sent to the browser, to
 * a generated site, or to logs.
 */

export interface VercelConfig {
  /** Master switch. Off by default until the pilot is verified. */
  enabled: boolean;
  /** Server-only API token. Never expose with a VITE_ prefix. */
  token: string;
  /** Team (or user) context every request runs in. */
  teamId: string;
  /** Public prefix for managed customer project names. */
  projectPrefix: string;
  /** Base domain for Mavly customer subdomains, e.g. sites.mavly.xyz. */
  customerDomainSuffix: string;
  apiBaseUrl: string;
  timeoutMs: number;
  maxConcurrentUploads: number;
  pollIntervalMs: number;
  maxDeploymentRetries: number;
  /** Vercel's documented per-file upload limit for the file API. */
  maxFileSizeBytes: number;
  /** True only when the token and team context are both present. */
  configured: boolean;
  errors: string[];
}

const DEFAULT_API_BASE = 'https://api.vercel.com';
const DEFAULT_PREFIX = 'mavly';
const DEFAULT_SUFFIX = 'sites.mavly.xyz';
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_UPLOAD_CONCURRENCY = 6;
const DEFAULT_POLL_MS = 5_000;
const DEFAULT_MAX_RETRIES = 3;
// Vercel documents an 8 MB digest-based upload limit per deployment file.
const MAX_FILE_SIZE_BYTES = 8 * 1024 * 1024;

function readBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off', ''].includes(normalized)) return false;
  return fallback;
}

function readInt(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number
): { value: number; error: string | null } {
  if (value === undefined || value.trim() === '') {
    return { value: fallback, error: null };
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return {
      value: fallback,
      error: `must be an integer between ${min} and ${max}`,
    };
  }
  return { value: parsed, error: null };
}

/** Normalizes a Mavly customer-site suffix and rejects anything unsafe. */
function normalizeDomainSuffix(value: string | undefined): {
  value: string;
  error: string | null;
} {
  const raw = (value ?? '').trim().toLowerCase();
  if (!raw) return { value: DEFAULT_SUFFIX, error: null };
  const cleaned = raw
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^\*\./, '')
    .replace(/\.$/, '');
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(cleaned)) {
    return {
      value: DEFAULT_SUFFIX,
      error: 'VERCEL_CUSTOMER_DOMAIN_SUFFIX must be a bare DNS name such as sites.mavly.xyz',
    };
  }
  return { value: cleaned, error: null };
}

function normalizePrefix(value: string | undefined): {
  value: string;
  error: string | null;
} {
  const raw = (value ?? '').trim().toLowerCase();
  if (!raw) return { value: DEFAULT_PREFIX, error: null };
  if (!/^[a-z][a-z0-9-]{1,20}$/.test(raw)) {
    return {
      value: DEFAULT_PREFIX,
      error: 'VERCEL_PROJECT_PREFIX must be 2-21 lowercase letters, numbers or hyphens',
    };
  }
  return { value: raw, error: null };
}

/**
 * Reads Vercel configuration from the environment. Nothing here throws at
 * import time: the caller decides whether missing configuration is fatal.
 */
export function resolveVercelConfig(
  env: NodeJS.ProcessEnv = process.env
): VercelConfig {
  const errors: string[] = [];

  const token = env.VERCEL_TOKEN?.trim() ?? '';
  const teamId = env.VERCEL_TEAM_ID?.trim() ?? '';
  const enabled = readBoolean(env.VERCEL_CUSTOMER_DEPLOYMENTS_ENABLED, false);

  const prefix = normalizePrefix(env.VERCEL_PROJECT_PREFIX);
  if (prefix.error) errors.push(prefix.error);
  const suffix = normalizeDomainSuffix(env.VERCEL_CUSTOMER_DOMAIN_SUFFIX);
  if (suffix.error) errors.push(suffix.error);

  const timeout = readInt(env.VERCEL_API_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 5_000, 120_000);
  if (timeout.error) errors.push(`VERCEL_API_TIMEOUT_MS ${timeout.error}`);
  const uploads = readInt(
    env.VERCEL_MAX_CONCURRENT_UPLOADS,
    DEFAULT_UPLOAD_CONCURRENCY,
    1,
    16
  );
  if (uploads.error) {
    errors.push(`VERCEL_MAX_CONCURRENT_UPLOADS ${uploads.error}`);
  }
  const poll = readInt(
    env.VERCEL_DEPLOYMENT_POLL_INTERVAL_MS,
    DEFAULT_POLL_MS,
    1_000,
    60_000
  );
  if (poll.error) {
    errors.push(`VERCEL_DEPLOYMENT_POLL_INTERVAL_MS ${poll.error}`);
  }
  const retries = readInt(
    env.VERCEL_MAX_DEPLOYMENT_RETRIES,
    DEFAULT_MAX_RETRIES,
    0,
    10
  );
  if (retries.error) {
    errors.push(`VERCEL_MAX_DEPLOYMENT_RETRIES ${retries.error}`);
  }

  const apiBaseUrl = (env.VERCEL_API_BASE_URL?.trim() || DEFAULT_API_BASE).replace(
    /\/+$/,
    ''
  );
  if (!/^https?:\/\//.test(apiBaseUrl)) {
    errors.push('VERCEL_API_BASE_URL must be an absolute http(s) URL');
  }

  if (enabled && !token) {
    errors.push('VERCEL_TOKEN is required when VERCEL_CUSTOMER_DEPLOYMENTS_ENABLED is true');
  }
  if (enabled && !teamId) {
    errors.push('VERCEL_TEAM_ID is required when VERCEL_CUSTOMER_DEPLOYMENTS_ENABLED is true');
  }

  return {
    enabled,
    token,
    teamId,
    projectPrefix: prefix.value,
    customerDomainSuffix: suffix.value,
    apiBaseUrl,
    timeoutMs: timeout.value,
    maxConcurrentUploads: uploads.value,
    pollIntervalMs: poll.value,
    maxDeploymentRetries: retries.value,
    maxFileSizeBytes: MAX_FILE_SIZE_BYTES,
    configured: Boolean(token && teamId),
    errors,
  };
}
