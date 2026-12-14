import type { CloudflareConfig } from './config.ts';

/**
 * Server-side Cloudflare DNS client.
 *
 * Only zone DNS operations are implemented. The token is scoped to one zone
 * and never appears in a response, log or client bundle.
 */

export interface CloudflareError {
  code: string;
  message: string;
}

export interface CloudflareResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error: CloudflareError | null;
  retryAfterSeconds: number | null;
}

export interface CloudflareDnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  proxied: boolean;
  ttl: number;
  comment?: string | null;
}

export interface DnsRecordInput {
  type: 'CNAME' | 'TXT';
  name: string;
  content: string;
  proxied: boolean;
  ttl: number;
  comment?: string;
}

interface Envelope<T> {
  success?: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: T;
  result_info?: {
    page?: number;
    per_page?: number;
    total_pages?: number;
    count?: number;
  };
}

const MAX_BODY = 8_000;

function parseRetryAfter(headers: Headers): number | null {
  const raw = headers.get('retry-after');
  if (!raw) return null;
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.min(300, Math.max(1, Math.ceil(numeric)));
  }
  return null;
}

function safeMessage(errors: Array<{ code?: number; message?: string }> | undefined): string {
  if (!errors || errors.length === 0) return 'Cloudflare request failed.';
  return errors
    .map((error) => (error.message ? String(error.message) : `code ${error.code ?? 'unknown'}`))
    .join('; ')
    .slice(0, MAX_BODY);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CloudflareClient {
  private readonly config: CloudflareConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(config: CloudflareConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    options: { body?: unknown; retry?: boolean; query?: Record<string, string | number | undefined> } = {}
  ): Promise<CloudflareResult<T>> {
    if (!this.config.token) {
      return {
        ok: false,
        status: 503,
        data: null,
        error: {
          code: 'CLOUDFLARE_UNCONFIGURED',
          message: 'CLOUDFLARE_API_TOKEN is not configured on the server.',
        },
        retryAfterSeconds: null,
      };
    }

    const url = new URL(`${this.config.apiBaseUrl}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
    }

    const retryable = options.retry ?? method === 'GET';
    const attempts = retryable ? Math.max(1, this.config.maxRetries) : 1;
    let last: CloudflareResult<T> | null = null;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.config.timeoutMs);
      try {
        const response = await this.fetchImpl(url.toString(), {
          method,
          headers: {
            Authorization: `Bearer ${this.config.token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
          signal: controller.signal,
        });
        const retryAfterSeconds = parseRetryAfter(response.headers);
        const text = await response.text();
        let parsed: Envelope<T> | null = null;
        try {
          parsed = text ? (JSON.parse(text) as Envelope<T>) : null;
        } catch {
          parsed = null;
        }

        if (response.ok && parsed?.success !== false) {
          return {
            ok: true,
            status: response.status,
            data: (parsed?.result ?? null) as T | null,
            error: null,
            retryAfterSeconds,
          };
        }

        const code =
          response.status === 401 || response.status === 403
            ? 'CLOUDFLARE_UNAUTHORIZED'
            : response.status === 429
              ? 'CLOUDFLARE_RATE_LIMITED'
              : `CLOUDFLARE_HTTP_${response.status}`;
        last = {
          ok: false,
          status: response.status,
          data: null,
          error: {
            code,
            message:
              code === 'CLOUDFLARE_UNAUTHORIZED'
                ? 'The Cloudflare token is invalid or lacks DNS permission for this zone.'
                : code === 'CLOUDFLARE_RATE_LIMITED'
                  ? 'Cloudflare rate limit reached. Retry later.'
                  : safeMessage(parsed?.errors),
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
            code: aborted ? 'CLOUDFLARE_TIMEOUT' : 'CLOUDFLARE_NETWORK_ERROR',
            message: aborted
              ? 'Cloudflare did not answer in time.'
              : 'Unable to reach the Cloudflare API.',
          },
          retryAfterSeconds: null,
        };
        if (!retryable || attempt === attempts) return last;
      } finally {
        clearTimeout(timeoutId);
      }
      await sleep(Math.min(10_000, 2 ** attempt * 500));
    }

    return last!;
  }

  async verifyToken(): Promise<CloudflareResult<{ status?: string }>> {
    return this.request('GET', '/user/tokens/verify');
  }

  async getZone(): Promise<CloudflareResult<{ id: string; name: string }>> {
    return this.request('GET', `/zones/${encodeURIComponent(this.config.zoneId)}`);
  }

  async listRecords(params: {
    name: string;
    type?: string;
  }): Promise<CloudflareResult<CloudflareDnsRecord[]>> {
    return this.request('GET', `/zones/${encodeURIComponent(this.config.zoneId)}/dns_records`, {
      query: { name: params.name, type: params.type, per_page: 100 },
    });
  }

  async createRecord(
    input: DnsRecordInput
  ): Promise<CloudflareResult<CloudflareDnsRecord>> {
    return this.request(
      'POST',
      `/zones/${encodeURIComponent(this.config.zoneId)}/dns_records`,
      { body: input, retry: false }
    );
  }

  async updateRecord(
    recordId: string,
    input: DnsRecordInput
  ): Promise<CloudflareResult<CloudflareDnsRecord>> {
    return this.request(
      'PATCH',
      `/zones/${encodeURIComponent(this.config.zoneId)}/dns_records/${encodeURIComponent(recordId)}`,
      { body: input, retry: false }
    );
  }

  async deleteRecord(recordId: string): Promise<CloudflareResult<{ id: string }>> {
    return this.request(
      'DELETE',
      `/zones/${encodeURIComponent(this.config.zoneId)}/dns_records/${encodeURIComponent(recordId)}`,
      { retry: false }
    );
  }
}
