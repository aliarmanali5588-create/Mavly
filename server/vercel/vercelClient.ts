import { createHash } from 'node:crypto';
import type { VercelConfig } from './config.ts';

/**
 * Minimal, server-only Vercel REST client.
 *
 * Only documented endpoints are used:
 *   POST /v2/files                                   upload one file by SHA1
 *   POST /v13/deployments                            create a deployment
 *   GET  /v13/deployments/{idOrUrl}                  read a deployment
 *   GET  /v3/deployments/{id}/events                 read build events
 *   POST /v11/projects                               create a project
 *   GET  /v9/projects/{idOrName}                     find a project
 *   PATCH /v9/projects/{idOrName}                    update build settings
 *   GET  /v10/projects                               list/search projects
 *   POST /v10/projects/{id}/domains                 add a project domain
 *   GET  /v9/projects/{id}/domains/{domain}         read a project domain
 *   POST /v9/projects/{id}/domains/{domain}/verify  verify a project domain
 *   DELETE /v9/projects/{id}/domains/{domain}       remove a project domain
 *   GET  /v6/domains/{domain}/config                read DNS configuration
 *   POST /v1/projects/{id}/rollback/{deploymentId}  point production to an older deployment
 *   POST /v10/projects/{id}/promote/{deploymentId}  promote a deployment
 */

export interface VercelApiError {
  code: string;
  message: string;
  /** Safe diagnostic detail. Never contains the token or source contents. */
  details?: unknown;
}

export interface VercelResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  data: T | null;
  error: VercelApiError | null;
  retryAfterSeconds: number | null;
}

interface RequestOptions {
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Retry safe/idempotent calls only. Defaults to true for GET. */
  retry?: boolean;
  /** Raw body for the file upload endpoint. */
  rawBody?: Buffer;
  /** Extra query parameters. */
  query?: Record<string, string | number | undefined>;
}

export interface VercelProject {
  id: string;
  name: string;
  framework?: string | null;
  alias?: Array<{ domain?: string } | string> | null;
  latestDeployments?: Array<{ id?: string; url?: string; readyState?: string }> | null;
}

export interface VercelDeployment {
  id: string;
  url?: string | null;
  name?: string | null;
  readyState?: string | null;
  target?: string | null;
  projectId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  alias?: Array<{ domain?: string } | string> | null;
  createdAt?: number;
  ready?: number;
}

export interface VercelProjectDomain {
  name: string;
  apexName?: string;
  projectId?: string;
  verified: boolean;
  verification?: Array<{
    type?: string;
    domain?: string;
    value?: string;
    reason?: string;
  }> | null;
  redirect?: string | null;
  redirectStatusCode?: number | null;
  gitBranch?: string | null;
}

export interface VercelDomainConfig {
  configuredBy?: string | null;
  misconfigured?: boolean;
  expiresAt?: number | null;
  cnames?: string[];
  aRecords?: string[];
  /** Vercel returns a ranked list on current API versions; older plans returned a string. */
  recommendedCNAME?:
    | Array<{ rank?: number; value?: string }>
    | string
    | null;
  recommendedIPv4?: Array<{ rank?: number; value: string[] }>;
  recommendedIPv6?: Array<{ rank?: number; value: string[] }>;
  verificationRecord?: { type?: string; name?: string; value?: string } | null;
}

const MAX_ERROR_BODY = 8_000;

function parseRetryAfter(headers: Headers): number | null {
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const numeric = Number(retryAfter);
    if (Number.isFinite(numeric) && numeric >= 0) {
      return Math.min(300, Math.max(1, Math.ceil(numeric)));
    }
    const parsedDate = Date.parse(retryAfter);
    if (Number.isFinite(parsedDate)) {
      const diff = Math.ceil((parsedDate - Date.now()) / 1000);
      return Math.min(300, Math.max(1, diff));
    }
  }
  const reset = headers.get('x-ratelimit-reset');
  if (reset) {
    const numeric = Number(reset);
    if (Number.isFinite(numeric)) {
      const seconds = Math.abs(numeric) > 1e12 ? numeric / 1000 - Date.now() / 1000 : numeric;
      if (seconds > 0) return Math.min(300, Math.max(1, Math.ceil(seconds)));
    }
  }
  return null;
}

function safeErrorMessage(raw: string): string {
  const trimmed = raw.slice(0, MAX_ERROR_BODY).trim();
  if (!trimmed) return 'Vercel API request failed.';
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const nested = parsed.error;
    if (nested && typeof nested === 'object') {
      const obj = nested as Record<string, unknown>;
      const message = typeof obj.message === 'string' ? obj.message : '';
      const code = typeof obj.code === 'string' ? obj.code : '';
      if (message) return code ? `${code}: ${message}` : message;
    }
    if (typeof parsed.message === 'string') return parsed.message;
    if (typeof parsed.error === 'string') return parsed.error;
  } catch {
    // Not JSON: fall through to the truncated text.
  }
  return trimmed;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function sha1Hex(content: Buffer): string {
  return createHash('sha1').update(content).digest('hex');
}

export class VercelClient {
  private readonly config: VercelConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(config: VercelConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  get configured(): boolean {
    return this.config.configured;
  }

  private buildUrl(path: string, query?: Record<string, string | number | undefined>): string {
    const normalized = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${this.config.apiBaseUrl}${normalized}`);
    if (this.config.teamId) url.searchParams.set('teamId', this.config.teamId);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    options: RequestOptions = {}
  ): Promise<VercelResult<T>> {
    if (!this.config.token) {
      return {
        ok: false,
        status: 503,
        data: null,
        error: {
          code: 'VERCEL_UNCONFIGURED',
          message: 'VERCEL_TOKEN is not configured on the server.',
        },
        retryAfterSeconds: null,
      };
    }

    const retryable = options.retry ?? method === 'GET';
    const attempts = retryable ? Math.max(1, this.config.maxDeploymentRetries) : 1;
    let last: VercelResult<T> | null = null;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const controller = new AbortController();
      const timeoutId = setTimeout(
        () => controller.abort(),
        options.timeoutMs ?? this.config.timeoutMs
      );

      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${this.config.token}`,
          Accept: 'application/json',
          ...options.headers,
        };
        let body: BodyInit | undefined;
        if (options.rawBody) {
          body = options.rawBody as unknown as BodyInit;
        } else if (options.body !== undefined) {
          headers['Content-Type'] = 'application/json';
          body = JSON.stringify(options.body);
        }

        const response = await this.fetchImpl(this.buildUrl(path, options.query), {
          method,
          headers,
          body,
          signal: controller.signal,
        });

        const retryAfterSeconds = parseRetryAfter(response.headers);
        const text = await response.text();
        let parsed: unknown = null;
        if (text) {
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = null;
          }
        }

        if (response.ok) {
          last = {
            ok: true,
            status: response.status,
            data: (parsed as T) ?? ({} as T),
            error: null,
            retryAfterSeconds,
          };
          return last;
        }

        last = {
          ok: false,
          status: response.status,
          data: null,
          error: {
            code:
              response.status === 429
                ? 'VERCEL_RATE_LIMITED'
                : `VERCEL_HTTP_${response.status}`,
            message:
              response.status === 429
                ? 'Vercel rate limit reached. Retry later.'
                : safeErrorMessage(text),
          },
          retryAfterSeconds,
        };

        const transient = response.status === 429 || response.status >= 500;
        if (!retryable || !transient || attempt === attempts) return last;
      } catch (err) {
        const aborted = err instanceof Error && err.name === 'AbortError';
        last = {
          ok: false,
          status: aborted ? 504 : 502,
          data: null,
          error: {
            code: aborted ? 'VERCEL_TIMEOUT' : 'VERCEL_NETWORK_ERROR',
            message: aborted
              ? 'Vercel API request timed out.'
              : 'Unable to reach the Vercel API.',
          },
          retryAfterSeconds: null,
        };
        if (!retryable || attempt === attempts) return last;
      } finally {
        clearTimeout(timeoutId);
      }

      const waitMs = Math.min(
        30_000,
        (last.retryAfterSeconds ?? Math.min(8, 2 ** attempt)) * 1000
      );
      await sleep(waitMs);
    }

    return (
      last ?? {
        ok: false,
        status: 502,
        data: null,
        error: { code: 'VERCEL_REQUEST_FAILED', message: 'Vercel request failed.' },
        retryAfterSeconds: null,
      }
    );
  }

  /** Verifies the token and returns the authenticated user/team context. */
  async verifyCredentials(): Promise<VercelResult<Record<string, unknown>>> {
    return this.request<Record<string, unknown>>('GET', '/v2/user');
  }

  async uploadFile(file: {
    content: Buffer;
    sha: string;
  }): Promise<VercelResult<Record<string, unknown>>> {
    return this.request('POST', '/v2/files', {
      rawBody: file.content,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(file.content.length),
        'x-vercel-digest': file.sha,
      },
      // Uploading the same digest twice is safe and idempotent.
      retry: true,
    });
  }

  listDeployments(params: {
    projectId?: string;
    limit?: number;
  } = {}): Promise<VercelResult<{ deployments?: VercelDeployment[] }>> {
    return this.request<{ deployments?: VercelDeployment[] }>('GET', '/v6/deployments', {
      query: { projectId: params.projectId, limit: params.limit ?? 20 },
    });
  }

  createDeployment(body: Record<string, unknown>): Promise<VercelResult<VercelDeployment>> {
    return this.request<VercelDeployment>('POST', '/v13/deployments', {
      body,
      query: { forceNew: 1, skipAutoDetectionConfirmation: 1 },
      // Deployments are never retried blindly; the caller reconciles first.
      retry: false,
    });
  }

  getDeployment(idOrUrl: string): Promise<VercelResult<VercelDeployment>> {
    return this.request<VercelDeployment>(
      'GET',
      `/v13/deployments/${encodeURIComponent(idOrUrl)}`
    );
  }

  getDeploymentEvents(
    id: string,
    limit = 100
  ): Promise<VercelResult<Array<Record<string, unknown>>>> {
    return this.request<Array<Record<string, unknown>>>(
      'GET',
      `/v3/deployments/${encodeURIComponent(id)}/events`,
      { query: { limit } }
    );
  }

  createProject(body: Record<string, unknown>): Promise<VercelResult<VercelProject>> {
    return this.request<VercelProject>('POST', '/v11/projects', {
      body,
      retry: false,
    });
  }

  getProject(idOrName: string): Promise<VercelResult<VercelProject>> {
    return this.request<VercelProject>(
      'GET',
      `/v9/projects/${encodeURIComponent(idOrName)}`
    );
  }

  updateProject(
    idOrName: string,
    body: Record<string, unknown>
  ): Promise<VercelResult<VercelProject>> {
    return this.request<VercelProject>(
      'PATCH',
      `/v9/projects/${encodeURIComponent(idOrName)}`,
      { body, retry: false }
    );
  }

  listProjects(params: { search?: string; limit?: number } = {}): Promise<
    VercelResult<{ projects?: VercelProject[] }>
  > {
    return this.request<{ projects?: VercelProject[] }>('GET', '/v10/projects', {
      query: { search: params.search, limit: params.limit ?? 20 },
    });
  }

  addProjectDomain(
    projectIdOrName: string,
    body: Record<string, unknown>
  ): Promise<VercelResult<VercelProjectDomain>> {
    return this.request<VercelProjectDomain>(
      'POST',
      `/v10/projects/${encodeURIComponent(projectIdOrName)}/domains`,
      { body, retry: false }
    );
  }

  getProjectDomain(
    projectIdOrName: string,
    domain: string
  ): Promise<VercelResult<VercelProjectDomain>> {
    return this.request<VercelProjectDomain>(
      'GET',
      `/v9/projects/${encodeURIComponent(projectIdOrName)}/domains/${encodeURIComponent(domain)}`
    );
  }

  verifyProjectDomain(
    projectIdOrName: string,
    domain: string
  ): Promise<VercelResult<VercelProjectDomain>> {
    return this.request<VercelProjectDomain>(
      'POST',
      `/v9/projects/${encodeURIComponent(projectIdOrName)}/domains/${encodeURIComponent(domain)}/verify`,
      { body: {}, retry: false }
    );
  }

  removeProjectDomain(
    projectIdOrName: string,
    domain: string
  ): Promise<VercelResult<Record<string, unknown>>> {
    return this.request(
      'DELETE',
      `/v9/projects/${encodeURIComponent(projectIdOrName)}/domains/${encodeURIComponent(domain)}`,
      { retry: false }
    );
  }

  getDomainConfig(domain: string): Promise<VercelResult<VercelDomainConfig>> {
    return this.request<VercelDomainConfig>(
      'GET',
      `/v6/domains/${encodeURIComponent(domain)}/config`,
      { query: { strict: 'true' } }
    );
  }

  rollbackProject(
    projectIdOrName: string,
    deploymentId: string
  ): Promise<VercelResult<Record<string, unknown>>> {
    return this.request(
      'POST',
      `/v1/projects/${encodeURIComponent(projectIdOrName)}/rollback/${encodeURIComponent(deploymentId)}`,
      { body: {}, retry: false }
    );
  }

  promoteDeployment(
    projectIdOrName: string,
    deploymentId: string
  ): Promise<VercelResult<Record<string, unknown>>> {
    return this.request(
      'POST',
      `/v10/projects/${encodeURIComponent(projectIdOrName)}/promote/${encodeURIComponent(deploymentId)}`,
      { body: {}, retry: false }
    );
  }
}
