import type { GitHubConfig } from './config.ts';
import { createAppJwt, GitHubTokenProvider } from './githubAppAuth.ts';

/**
 * Minimal server-side GitHub REST client for App installations.
 *
 * Only documented endpoints are used. Every method takes an installation id so
 * one Mavly process can serve many installations without sharing credentials.
 */

export interface GitHubError {
  code: string;
  message: string;
}

export interface GitHubResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  data: T | null;
  error: GitHubError | null;
}

export interface GitHubRepo {
  id: number;
  name: string;
  full_name: string;
  owner: { login: string; id: number; type?: string };
  private: boolean;
  default_branch: string;
  html_url: string;
}

export interface GitHubRef {
  ref: string;
  object: { sha: string; type: string };
}

export interface GitHubTreeEntry {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number;
}

export interface GitHubTree {
  sha: string;
  tree: GitHubTreeEntry[];
  truncated?: boolean;
}

export interface GitHubCommit {
  sha: string;
  message: string;
  author: { name?: string; email?: string; date?: string; login?: string } | null;
  committer?: { name?: string; email?: string; date?: string } | null;
  parents: Array<{ sha: string }>;
  tree: { sha: string };
  html_url?: string;
}

export interface GitHubCommitDetail extends GitHubCommit {
  files?: Array<{
    filename: string;
    status: string;
    additions: number;
    deletions: number;
    changes: number;
    previous_filename?: string;
  }>;
}

interface RequestOptions {
  token: string;
  body?: unknown;
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  timeoutMs?: number;
  retry?: boolean;
}

const MAX_BODY = 8_000;

function safeMessage(text: string): string {
  const trimmed = text.slice(0, MAX_BODY);
  try {
    const parsed = JSON.parse(trimmed) as { message?: string };
    if (typeof parsed.message === 'string') return parsed.message;
  } catch {
    // Not JSON.
  }
  return trimmed || 'GitHub API request failed.';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class GitHubClient {
  private readonly config: GitHubConfig;
  private readonly tokens: GitHubTokenProvider;
  private readonly fetchImpl: typeof fetch;

  constructor(
    config: GitHubConfig,
    tokens: GitHubTokenProvider,
    fetchImpl: typeof fetch = fetch
  ) {
    this.config = config;
    this.tokens = tokens;
    this.fetchImpl = fetchImpl;
  }

  private async appRequest<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown
  ): Promise<GitHubResult<T>> {
    if (!this.config.appId || !this.config.privateKey) {
      return {
        ok: false,
        status: 503,
        data: null,
        error: { code: 'GITHUB_APP_UNCONFIGURED', message: 'GitHub App is not configured.' },
      };
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const jwt = createAppJwt(this.config.appId, this.config.privateKey);
      const response = await this.fetchImpl(`${this.config.apiBaseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${jwt}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          data: null,
          error: {
            code: `GITHUB_HTTP_${response.status}`,
            message: safeMessage(text),
          },
        };
      }
      return {
        ok: true,
        status: response.status,
        data: (text ? (JSON.parse(text) as T) : ({} as T)),
        error: null,
      };
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'AbortError';
      return {
        ok: false,
        status: aborted ? 504 : 502,
        data: null,
        error: {
          code: aborted ? 'GITHUB_TIMEOUT' : 'GITHUB_NETWORK_ERROR',
          message: aborted ? 'GitHub did not answer in time.' : 'Unable to reach GitHub.',
        },
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    options: RequestOptions
  ): Promise<GitHubResult<T>> {
    const retryable = options.retry ?? method === 'GET';
    const attempts = retryable ? 3 : 1;
    let last: GitHubResult<T> | null = null;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const controller = new AbortController();
      const timeoutId = setTimeout(
        () => controller.abort(),
        options.timeoutMs ?? this.config.timeoutMs
      );
      try {
        const response = await this.fetchImpl(`${this.config.apiBaseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${options.token}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
          signal: controller.signal,
        });
        const text = await response.text();

        if (response.ok) {
          return {
            ok: true,
            status: response.status,
            data: text ? (JSON.parse(text) as T) : ({} as T),
            error: null,
          };
        }

        const rateLimited =
          response.status === 429 ||
          (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0');
        last = {
          ok: false,
          status: response.status,
          data: null,
          error: {
            code: rateLimited
              ? 'GITHUB_RATE_LIMITED'
              : response.status === 409
                ? 'GITHUB_CONFLICT'
                : `GITHUB_HTTP_${response.status}`,
            message: rateLimited
              ? 'GitHub rate limit reached. Retry later.'
              : safeMessage(text),
          },
        };
        const transient = rateLimited || response.status >= 500;
        if (!retryable || !transient || attempt === attempts) return last;
      } catch (err) {
        const aborted = err instanceof Error && err.name === 'AbortError';
        last = {
          ok: false,
          status: aborted ? 504 : 502,
          data: null,
          error: {
            code: aborted ? 'GITHUB_TIMEOUT' : 'GITHUB_NETWORK_ERROR',
            message: aborted ? 'GitHub did not answer in time.' : 'Unable to reach GitHub.',
          },
        };
        if (!retryable || attempt === attempts) return last;
      } finally {
        clearTimeout(timeoutId);
      }
      await sleep(Math.min(8_000, 2 ** attempt * 500));
    }
    return last!;
  }

  private async tokenFor(installationId: string): Promise<
    { ok: true; token: string } | { ok: false; status: number; code: string; message: string }
  > {
    const result = await this.tokens.getInstallationToken(installationId);
    if (!result.ok) {
      return {
        ok: false,
        status: result.status ?? 401,
        code: result.code,
        message: result.message,
      };
    }
    return result;
  }

  async getInstallation(installationId: string): Promise<GitHubResult<{ id: number; account: { id: number; login: string; type: string } }>> {
    return this.appRequest('GET', `/app/installations/${encodeURIComponent(installationId)}`);
  }

  async listInstallationRepositories(
    installationId: string
  ): Promise<GitHubResult<{ repositories: GitHubRepo[] }>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request('GET', '/installation/repositories?per_page=100', { token: token.token });
  }

  async getRepository(
    installationId: string,
    owner: string,
    repo: string
  ): Promise<GitHubResult<GitHubRepo>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      { token: token.token }
    );
  }

  async createRepository(
    installationId: string,
    params: { owner: string; name: string; private: boolean; description?: string; ownerType: 'User' | 'Organization' }
  ): Promise<GitHubResult<GitHubRepo>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    const path =
      params.ownerType === 'Organization'
        ? `/orgs/${encodeURIComponent(params.owner)}/repos`
        : '/user/repos';
    return this.request('POST', path, {
      token: token.token,
      method: 'POST',
      retry: false,
      body: {
        name: params.name,
        private: params.private,
        description: params.description ?? 'Website source managed by Mavly',
        auto_init: false,
      },
    });
  }

  async deleteRepository(
    installationId: string,
    owner: string,
    repo: string
  ): Promise<GitHubResult<Record<string, unknown>>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'DELETE',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      { token: token.token, method: 'DELETE', retry: false }
    );
  }

  async getRef(
    installationId: string,
    owner: string,
    repo: string,
    branch: string
  ): Promise<GitHubResult<GitHubRef>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`,
      { token: token.token }
    );
  }

  async createRef(
    installationId: string,
    owner: string,
    repo: string,
    branch: string,
    sha: string
  ): Promise<GitHubResult<GitHubRef>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
      { token: token.token, method: 'POST', retry: false, body: { ref: `refs/heads/${branch}`, sha } }
    );
  }

  async updateRef(
    installationId: string,
    owner: string,
    repo: string,
    branch: string,
    sha: string
  ): Promise<GitHubResult<GitHubRef>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'PATCH',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(branch)}`,
      { token: token.token, method: 'PATCH', retry: false, body: { sha, force: false } }
    );
  }

  async getCommit(
    installationId: string,
    owner: string,
    repo: string,
    sha: string
  ): Promise<GitHubResult<GitHubCommitDetail>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(sha)}`,
      { token: token.token }
    );
  }

  async listCommits(
    installationId: string,
    owner: string,
    repo: string,
    branch: string,
    page = 1,
    perPage = 20
  ): Promise<GitHubResult<GitHubCommitDetail[]>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(branch)}&per_page=${perPage}&page=${page}`,
      { token: token.token }
    );
  }

  async getTree(
    installationId: string,
    owner: string,
    repo: string,
    treeSha: string
  ): Promise<GitHubResult<GitHubTree>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(treeSha)}?recursive=1`,
      { token: token.token }
    );
  }

  async createTree(
    installationId: string,
    owner: string,
    repo: string,
    tree: Array<Record<string, unknown>>,
    baseTree?: string
  ): Promise<GitHubResult<{ sha: string }>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`,
      {
        token: token.token,
        method: 'POST',
        retry: false,
        body: { tree, ...(baseTree ? { base_tree: baseTree } : {}) },
      }
    );
  }

  async createCommit(
    installationId: string,
    owner: string,
    repo: string,
    body: { message: string; tree: string; parents: string[] }
  ): Promise<GitHubResult<GitHubCommit>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`,
      { token: token.token, method: 'POST', retry: false, body }
    );
  }

  async createBlob(
    installationId: string,
    owner: string,
    repo: string,
    content: Buffer
  ): Promise<GitHubResult<{ sha: string }>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs`,
      {
        token: token.token,
        method: 'POST',
        retry: false,
        body: { content: content.toString('base64'), encoding: 'base64' },
      }
    );
  }

  async getBlob(
    installationId: string,
    owner: string,
    repo: string,
    sha: string
  ): Promise<GitHubResult<{ sha: string; size: number; encoding: string; content: string }>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(sha)}`,
      { token: token.token }
    );
  }

  async compareCommits(
    installationId: string,
    owner: string,
    repo: string,
    base: string,
    head: string
  ): Promise<GitHubResult<{ files: Array<Record<string, unknown>>; status?: string }>> {
    const token = await this.tokenFor(installationId);
    if (!token.ok) {
      return { ok: false, status: token.status, data: null, error: { code: token.code, message: token.message } };
    }
    return this.request(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
      { token: token.token }
    );
  }
}
