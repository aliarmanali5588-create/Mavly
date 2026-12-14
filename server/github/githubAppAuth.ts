import { createSign } from 'node:crypto';
import type { GitHubConfig } from './config.ts';

/**
 * GitHub App authentication.
 *
 * A short-lived RS256 JWT authenticates the App itself. That JWT is exchanged
 * for a one-hour installation access token, which is cached in memory only.
 * Installation tokens are never stored in Supabase, logged or sent to a client.
 */

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function createAppJwt(
  appId: string,
  privateKey: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): string {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  // 60 seconds of clock skew, well under GitHub's 10-minute maximum.
  const payload = base64url(
    JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: appId })
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKey);
  return `${signingInput}.${base64url(signature)}`;
}

export interface InstallationToken {
  token: string;
  expiresAt: number;
}

interface CacheEntry extends InstallationToken {
  installationId: string;
}

export class GitHubTokenProvider {
  private readonly config: GitHubConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(config: GitHubConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  /** Returns a valid installation token, refreshing it before it expires. */
  async getInstallationToken(
    installationId: string
  ): Promise<{ ok: true; token: string } | { ok: false; code: string; message: string; status?: number }> {
    const cached = this.cache.get(installationId);
    const now = Date.now();
    if (cached && cached.expiresAt - now > 120_000) {
      return { ok: true, token: cached.token };
    }

    if (!this.config.appId || !this.config.privateKey) {
      return {
        ok: false,
        code: 'GITHUB_APP_UNCONFIGURED',
        message: 'The GitHub App is not configured on the server.',
      };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const jwt = createAppJwt(this.config.appId, this.config.privateKey);
      const response = await this.fetchImpl(
        `${this.config.apiBaseUrl}/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${jwt}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
          },
          signal: controller.signal,
        }
      );
      const text = await response.text();
      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          code:
            response.status === 401 || response.status === 404
              ? 'GITHUB_INSTALLATION_UNAUTHORIZED'
              : 'GITHUB_TOKEN_FAILED',
          message:
            response.status === 401 || response.status === 404
              ? 'The GitHub installation is not authorized for this App.'
              : 'GitHub could not issue an installation token.',
        };
      }
      const parsed = JSON.parse(text) as { token?: string; expires_at?: string };
      if (!parsed.token) {
        return {
          ok: false,
          code: 'GITHUB_TOKEN_INVALID_RESPONSE',
          message: 'GitHub returned no installation token.',
        };
      }
      const expiresAt = parsed.expires_at
        ? Date.parse(parsed.expires_at)
        : now + 3_600_000;
      this.cache.set(installationId, {
        installationId,
        token: parsed.token,
        expiresAt: Number.isFinite(expiresAt) ? expiresAt : now + 3_600_000,
      });
      return { ok: true, token: parsed.token };
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'AbortError';
      return {
        ok: false,
        code: aborted ? 'GITHUB_TIMEOUT' : 'GITHUB_NETWORK_ERROR',
        message: aborted
          ? 'GitHub did not answer in time.'
          : 'Unable to reach the GitHub API.',
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  invalidate(installationId: string): void {
    this.cache.delete(installationId);
  }
}
