/**
 * Server-side configuration for automatic Cloudflare DNS on Totalum-hosted
 * Mavly customer subdomains. The token is scoped to the Mavly zone and never
 * leaves the server.
 */

export interface CloudflareConfig {
  enabled: boolean;
  token: string;
  zoneId: string;
  zoneName: string;
  customerSubdomainSuffix: string;
  defaultProxied: boolean;
  ttl: number;
  apiBaseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  pollIntervalMs: number;
  verificationDeadlineMs: number;
  configured: boolean;
  errors: string[];
}

const DEFAULT_API = 'https://api.cloudflare.com/client/v4';
const DEFAULT_ZONE_NAME = 'mavly.xyz';
const DEFAULT_SUFFIX = 'sites.mavly.xyz';
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_POLL_MS = 5_000;
const DEFAULT_DEADLINE_MS = 120_000;

function readBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const v = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off', ''].includes(v)) return false;
  return fallback;
}

function readInt(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number
): { value: number; error: string | null } {
  if (value === undefined || value.trim() === '') return { value: fallback, error: null };
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return { value: fallback, error: `must be an integer between ${min} and ${max}` };
  }
  return { value: parsed, error: null };
}

function readDnsName(value: string | undefined, fallback: string): {
  value: string;
  error: string | null;
} {
  const raw = (value ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!raw) return { value: fallback, error: null };
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(raw)) {
    return { value: fallback, error: 'must be a bare DNS name' };
  }
  return { value: raw, error: null };
}

export function resolveCloudflareConfig(
  env: NodeJS.ProcessEnv = process.env
): CloudflareConfig {
  const errors: string[] = [];
  const enabled = readBoolean(env.CLOUDFLARE_DNS_AUTOMATION_ENABLED, false);
  const token = env.CLOUDFLARE_API_TOKEN?.trim() ?? '';
  const zoneId = env.CLOUDFLARE_ZONE_ID?.trim() ?? '';
  const zone = readDnsName(env.CLOUDFLARE_ZONE_NAME, DEFAULT_ZONE_NAME);
  if (zone.error) errors.push(`CLOUDFLARE_ZONE_NAME ${zone.error}`);
  const suffix = readDnsName(
    env.CLOUDFLARE_CUSTOMER_SUBDOMAIN_SUFFIX,
    DEFAULT_SUFFIX
  );
  if (suffix.error) errors.push(`CLOUDFLARE_CUSTOMER_SUBDOMAIN_SUFFIX ${suffix.error}`);
  if (!suffix.value.endsWith(`.${zone.value}`)) {
    errors.push('CLOUDFLARE_CUSTOMER_SUBDOMAIN_SUFFIX must be inside CLOUDFLARE_ZONE_NAME');
  }

  const timeout = readInt(env.CLOUDFLARE_API_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 2_000, 120_000);
  if (timeout.error) errors.push(`CLOUDFLARE_API_TIMEOUT_MS ${timeout.error}`);
  const retries = readInt(env.CLOUDFLARE_DNS_MAX_RETRIES, DEFAULT_MAX_RETRIES, 0, 10);
  if (retries.error) errors.push(`CLOUDFLARE_DNS_MAX_RETRIES ${retries.error}`);
  const poll = readInt(env.CLOUDFLARE_DNS_POLL_INTERVAL_MS, DEFAULT_POLL_MS, 500, 60_000);
  if (poll.error) errors.push(`CLOUDFLARE_DNS_POLL_INTERVAL_MS ${poll.error}`);
  const deadline = readInt(
    env.CLOUDFLARE_DNS_VERIFICATION_DEADLINE_MS,
    DEFAULT_DEADLINE_MS,
    5_000,
    600_000
  );
  if (deadline.error) errors.push(`CLOUDFLARE_DNS_VERIFICATION_DEADLINE_MS ${deadline.error}`);
  const ttl = readInt(env.CLOUDFLARE_DNS_TTL, 1, 1, 86_400);
  if (ttl.error) errors.push(`CLOUDFLARE_DNS_TTL ${ttl.error}`);

  if (enabled && !token) errors.push('CLOUDFLARE_API_TOKEN is required when DNS automation is enabled');
  if (enabled && !zoneId) errors.push('CLOUDFLARE_ZONE_ID is required when DNS automation is enabled');
  if (enabled && token && !/^[A-Za-z0-9_-]{20,}$/.test(token)) {
    errors.push('CLOUDFLARE_API_TOKEN does not look like a Cloudflare API token');
  }

  return {
    enabled,
    token,
    zoneId,
    zoneName: zone.value,
    customerSubdomainSuffix: suffix.value,
    defaultProxied: readBoolean(env.CLOUDFLARE_DNS_DEFAULT_PROXIED, false),
    ttl: ttl.value,
    apiBaseUrl: (env.CLOUDFLARE_API_BASE_URL?.trim() || DEFAULT_API).replace(/\/+$/, ''),
    timeoutMs: timeout.value,
    maxRetries: retries.value,
    pollIntervalMs: poll.value,
    verificationDeadlineMs: deadline.value,
    configured: Boolean(token && zoneId),
    errors,
  };
}
