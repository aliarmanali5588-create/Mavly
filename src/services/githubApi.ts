import { requestTotalumApi } from './totalumApi';

export interface GitHubConnectionStatus {
  connected: boolean;
  installationId: string | null;
  accountLogin: string | null;
  accountType: string | null;
}

export interface GitHubRepositoryStatus {
  connected: boolean;
  owner: string | null;
  name: string | null;
  url: string | null;
  defaultBranch: string;
  currentCommitSha: string | null;
  syncStatus: string;
}

export interface GitHubProjectStatus {
  enabled: boolean;
  connection: GitHubConnectionStatus;
  repository: GitHubRepositoryStatus;
}

export interface GitHubVersion {
  commitSha: string;
  parentCommitSha: string | null;
  message: string;
  authorLogin: string | null;
  committedAt: string | null;
  htmlUrl: string | null;
  sourceBranch: string;
  filesAdded: number;
  filesModified: number;
  filesDeleted: number;
  deployment: {
    deploymentId: string | null;
    state: string;
    productionUrl: string | null;
  } | null;
}

export interface GitHubVersionDetail {
  commitSha: string;
  message: string;
  authorLogin: string | null;
  files: Array<{
    filename: string;
    status: string;
    additions: number;
    deletions: number;
  }>;
}

function projectPath(projectId: string, suffix: string): string {
  return `/api/github/projects/${encodeURIComponent(projectId)}${suffix}`;
}

export function getGitHubStatus(accessToken: string, projectId: string) {
  return requestTotalumApi<GitHubProjectStatus>(
    projectPath(projectId, '/status'),
    accessToken
  );
}

export function getGitHubInstallUrl(accessToken: string) {
  return requestTotalumApi<{ url: string; state: string }>(
    '/api/github/install-url',
    accessToken
  );
}

export function connectGitHub(accessToken: string, installationId: string) {
  return requestTotalumApi<{ connected: boolean; accountLogin: string }>(
    '/api/github/connect',
    accessToken,
    { method: 'POST', body: { installationId } }
  );
}

export function disconnectGitHub(accessToken: string) {
  return requestTotalumApi<{ disconnected: boolean }>(
    '/api/github/connect',
    accessToken,
    { method: 'DELETE' }
  );
}

export function createGitHubRepository(
  accessToken: string,
  projectId: string,
  options: { owner?: string; ownerType?: 'User' | 'Organization'; repositoryName?: string } = {}
) {
  return requestTotalumApi<{
    repository: {
      repositoryId: string;
      owner: string;
      name: string;
      url: string;
      defaultBranch: string;
    };
    commitSha: string;
    duplicate: boolean;
  }>(projectPath(projectId, '/repository'), accessToken, {
    method: 'POST',
    body: { ...options, operationId: `repo-${crypto.randomUUID()}` },
    timeoutMs: 58000,
  });
}

export function disconnectGitHubRepository(accessToken: string, projectId: string) {
  return requestTotalumApi<{ disconnected: boolean; repositoryKept: boolean }>(
    projectPath(projectId, '/repository'),
    accessToken,
    { method: 'DELETE' }
  );
}

export function syncGitHubSource(
  accessToken: string,
  projectId: string,
  options: { message?: string; generationOperationId?: string; operationType?: string } = {}
) {
  return requestTotalumApi<{
    commitSha: string;
    changed: boolean;
    counts: { added: number; modified: number; deleted: number };
    duplicate: boolean;
  }>(projectPath(projectId, '/sync'), accessToken, {
    method: 'POST',
    body: { ...options, operationId: `sync-${crypto.randomUUID()}` },
    timeoutMs: 58000,
  });
}

export function getGitHubVersions(
  accessToken: string,
  projectId: string,
  page = 1
) {
  return requestTotalumApi<{
    versions: GitHubVersion[];
    repositoryUrl: string | null;
    branch: string;
  }>(projectPath(projectId, `/versions?page=${page}&perPage=20`), accessToken);
}

export function getGitHubVersionDetail(
  accessToken: string,
  projectId: string,
  commitSha: string
) {
  return requestTotalumApi<GitHubVersionDetail>(
    projectPath(projectId, `/versions/${encodeURIComponent(commitSha)}`),
    accessToken
  );
}

export function compareGitHubVersions(
  accessToken: string,
  projectId: string,
  base: string,
  head: string
) {
  return requestTotalumApi<{
    files: Array<Record<string, unknown>>;
    status: string | null;
  }>(
    projectPath(
      projectId,
      `/compare?base=${encodeURIComponent(base)}&head=${encodeURIComponent(head)}`
    ),
    accessToken
  );
}

export function revertGitHubVersion(
  accessToken: string,
  projectId: string,
  commitSha: string
) {
  return requestTotalumApi<{ commitSha: string; changed: boolean }>(
    projectPath(projectId, '/revert'),
    accessToken,
    {
      method: 'POST',
      body: { commitSha, operationId: `revert-${commitSha}` },
      timeoutMs: 58000,
    }
  );
}

export function restoreGitHubVersion(
  accessToken: string,
  projectId: string,
  commitSha: string
) {
  return requestTotalumApi<{ commitSha: string }>(
    projectPath(projectId, '/restore'),
    accessToken,
    {
      method: 'POST',
      body: { commitSha, operationId: `restore-${commitSha}` },
      timeoutMs: 58000,
    }
  );
}

export function deployGitHubVersion(
  accessToken: string,
  projectId: string,
  commitSha: string
) {
  return requestTotalumApi<{
    deploymentId: string | null;
    status: string;
    productionUrl: string | null;
  }>(projectPath(projectId, '/deploy'), accessToken, {
    method: 'POST',
    body: { commitSha, operationId: `deploy-${commitSha}` },
    timeoutMs: 58000,
  });
}

export function rollbackGitHubProduction(
  accessToken: string,
  projectId: string,
  deploymentId: string
) {
  return requestTotalumApi<{
    status: string;
    productionUrl: string | null;
    restoredCommitSha: string | null;
    rollbackType: string;
  }>(projectPath(projectId, '/rollback'), accessToken, {
    method: 'POST',
    body: { deploymentId, operationId: `rollback-${deploymentId}` },
    timeoutMs: 58000,
  });
}
