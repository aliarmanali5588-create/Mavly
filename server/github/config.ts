/**
 * Server-side configuration for the GitHub App source-control integration.
 *
 * GitHub stores customer source history. Mavly orchestrates it. The App private
 * key never leaves the server and is never written to Supabase or the browser.
 */

export interface GitHubConfig {
  enabled: boolean;
  appId: string;
  privateKey: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  /** Optional single installation for the documented pilot flow. */
  defaultInstallationId: string;
  /** Public GitHub App slug, used to build the install URL. */
  appSlug: string;
  apiBaseUrl: string;
  timeoutMs: number;
  configured: boolean;
  errors: string[];
}

const DEFAULT_API_BASE = 'https://api.github.com';
const DEFAULT_TIMEOUT_MS = 20_000;

function normalizePrivateKey(value: string): string {
  // Environment variables commonly store newlines as literal "\n".
  return value.replace(/\\n/g, '\n').trim();
}

function readBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off', ''].includes(normalized)) return false;
  return fallback;
}

export function resolveGitHubConfig(
  env: NodeJS.ProcessEnv = process.env
): GitHubConfig {
  const errors: string[] = [];
  const enabled = readBoolean(env.GITHUB_VERSION_CONTROL_ENABLED, false);
  const appId = env.GITHUB_APP_ID?.trim() ?? '';
  const privateKey = normalizePrivateKey(env.GITHUB_APP_PRIVATE_KEY ?? '');
  const clientId = env.GITHUB_APP_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.GITHUB_APP_CLIENT_SECRET?.trim() ?? '';
  const webhookSecret = env.GITHUB_WEBHOOK_SECRET?.trim() ?? '';
  const defaultInstallationId = env.GITHUB_APP_INSTALLATION_ID?.trim() ?? '';
  const appSlug = env.GITHUB_APP_SLUG?.trim().toLowerCase() ?? '';

  if (!/^https?:\/\//.test(env.GITHUB_API_BASE_URL?.trim() ?? DEFAULT_API_BASE)) {
    errors.push('GITHUB_API_BASE_URL must be an absolute http(s) URL');
  }

  const hasPrivateKey =
    privateKey.includes('BEGIN RSA PRIVATE KEY') ||
    privateKey.includes('BEGIN PRIVATE KEY');
  if (privateKey && !hasPrivateKey) {
    errors.push('GITHUB_APP_PRIVATE_KEY is not a PEM private key');
  }
  if (enabled && !appId) errors.push('GITHUB_APP_ID is required when version control is enabled');
  if (enabled && !hasPrivateKey) {
    errors.push('GITHUB_APP_PRIVATE_KEY is required when version control is enabled');
  }
  if (enabled && !appSlug) {
    errors.push('GITHUB_APP_SLUG is required to build the GitHub install URL');
  }
  if (enabled && !webhookSecret) {
    errors.push('GITHUB_WEBHOOK_SECRET is required to verify GitHub webhooks');
  }

  return {
    enabled,
    appId,
    privateKey,
    clientId,
    clientSecret,
    webhookSecret,
    defaultInstallationId,
    appSlug,
    apiBaseUrl: (env.GITHUB_API_BASE_URL?.trim() || DEFAULT_API_BASE).replace(/\/+$/, ''),
    timeoutMs: DEFAULT_TIMEOUT_MS,
    configured: Boolean(appId && hasPrivateKey),
    errors,
  };
}
