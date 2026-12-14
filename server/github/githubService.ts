import type { GitHubConfig } from './config.ts';
import type { GitHubClient } from './githubClient.ts';
import {
  GitHubRepository,
  GitHubRepositoryError,
  type GitHubProjectRepositoryRecord,
  type GitHubSyncOperationRecord,
  type SourceVersionRecord,
  type SyncOperationType,
} from './githubRepository.ts';
import {
  commitSnapshot,
  materializeCommit,
  restoreVersion,
  revertCommit,
  scanFilesForSecrets,
  type SecretFinding,
  type SyncClient,
  type SyncRepo,
} from './githubSourceSync.ts';
import type { LoadedSource } from '../vercel/totalumSource.ts';
import type { SourceFile } from '../vercel/vercelFileManifest.ts';
import { slugify, type VercelDeploymentService } from '../vercel/vercelDeploymentService.ts';
import type { VercelRepository } from '../vercel/vercelRepository.ts';

/**
 * Orchestrates GitHub source control for one customer website.
 *
 * GitHub is the source of truth for versions. Mavly authorizes every action,
 * persists mappings and operation history, and links each Vercel deployment to
 * an immutable commit SHA.
 */

export type GitHubServiceClient = Pick<
  GitHubClient,
  | 'getInstallation'
  | 'listInstallationRepositories'
  | 'getRepository'
  | 'createRepository'
  | 'deleteRepository'
  | 'getRef'
  | 'createRef'
  | 'updateRef'
  | 'getCommit'
  | 'getTree'
  | 'createTree'
  | 'createCommit'
  | 'createBlob'
  | 'getBlob'
  | 'listCommits'
  | 'compareCommits'
>;

export type GitHubServiceRepository = Pick<
  GitHubRepository,
  | 'findConnection'
  | 'findConnectionByInstallation'
  | 'upsertConnection'
  | 'deleteConnection'
  | 'findRepoMapping'
  | 'findRepoMappingByRepositoryId'
  | 'insertRepoMapping'
  | 'updateRepoMapping'
  | 'deleteRepoMapping'
  | 'findSyncOperation'
  | 'insertSyncOperation'
  | 'updateSyncOperation'
  | 'insertSourceVersion'
  | 'findSourceVersion'
  | 'listSourceVersions'
  | 'findRollbackOperation'
  | 'insertRollbackOperation'
  | 'updateRollbackOperation'
  | 'recordWebhookDelivery'
>;

export type GitHubDeploymentRepository = Pick<
  VercelRepository,
  | 'findDeploymentByVercelId'
  | 'updateDeployment'
  | 'listDeploymentsBySourceCommit'
  | 'listRecentDeployments'
  | 'findProjectMapping'
>;

export interface GitHubServiceDeps {
  config: GitHubConfig;
  client: GitHubServiceClient;
  repo: GitHubServiceRepository;
  loadSource: (totalumProjectId: string) => Promise<
    { ok: true; source: LoadedSource } | { ok: false; code: string; message: string }
  >;
  vercel: Pick<VercelDeploymentService, 'publish' | 'rollback'>;
  vercelRepo: GitHubDeploymentRepository;
  now?: () => Date;
}

export interface GitHubFailure {
  ok: false;
  status: number;
  code: string;
  message: string;
  details?: unknown;
}

export interface VersionView {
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

export interface StatusView {
  enabled: boolean;
  connection: {
    connected: boolean;
    installationId: string | null;
    accountLogin: string | null;
    accountType: string | null;
  };
  repository: {
    connected: boolean;
    owner: string | null;
    name: string | null;
    url: string | null;
    defaultBranch: string;
    currentCommitSha: string | null;
    syncStatus: string;
  };
}

export class GitHubVersionControlService {
  private readonly deps: GitHubServiceDeps;
  private readonly now: () => Date;

  constructor(deps: GitHubServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
  }

  private disabled(): GitHubFailure | null {
    if (!this.deps.config.enabled) {
      return {
        ok: false,
        status: 503,
        code: 'GITHUB_VERSION_CONTROL_DISABLED',
        message: 'GitHub version control is not enabled yet.',
      };
    }
    if (!this.deps.config.configured) {
      return {
        ok: false,
        status: 503,
        code: 'GITHUB_APP_UNCONFIGURED',
        message: 'The GitHub App is not configured on the server.',
      };
    }
    return null;
  }

  private syncRepo(mapping: GitHubProjectRepositoryRecord): SyncRepo {
    return {
      installationId: mapping.installation_id,
      owner: mapping.repository_owner,
      repo: mapping.repository_name,
      branch: mapping.default_branch || 'main',
    };
  }

  installUrl(state: string): string {
    const slug = this.deps.config.appSlug || 'mavly';
    return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new?state=${encodeURIComponent(state)}`;
  }

  async connect(params: {
    userId: string;
    installationId: string;
  }): Promise<{ ok: true; accountLogin: string; accountType: string } | GitHubFailure> {
    const disabled = this.disabled();
    if (disabled) return disabled;
    const installationId = params.installationId.trim();
    if (!/^\d{1,20}$/.test(installationId)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_INSTALLATION',
        message: 'A valid GitHub installation id is required.',
      };
    }
    const installation = await this.deps.client.getInstallation(installationId);
    if (!installation.ok || !installation.data) {
      return {
        ok: false,
        status: 403,
        code: 'GITHUB_INSTALLATION_UNAUTHORIZED',
        message: 'Mavly could not verify that GitHub installation.',
      };
    }
    const account = installation.data.account;
    const connection = await this.deps.repo.upsertConnection({
      user_id: params.userId,
      installation_id: installationId,
      account_id: String(account.id),
      account_login: account.login,
      account_type: account.type,
      connection_status: 'connected',
    });
    return {
      ok: true,
      accountLogin: connection.account_login ?? account.login,
      accountType: connection.account_type ?? account.type,
    };
  }

  async disconnect(userId: string): Promise<{ ok: true } | GitHubFailure> {
    await this.deps.repo.deleteConnection(userId);
    return { ok: true };
  }

  async status(userId: string, projectId: string): Promise<StatusView> {
    const connection = await this.deps.repo.findConnection(userId);
    const mapping = await this.deps.repo.findRepoMapping(projectId, userId);
    return {
      enabled: this.deps.config.enabled,
      connection: {
        connected: Boolean(connection),
        installationId: connection?.installation_id ?? null,
        accountLogin: connection?.account_login ?? null,
        accountType: connection?.account_type ?? null,
      },
      repository: {
        connected: Boolean(mapping),
        owner: mapping?.repository_owner ?? null,
        name: mapping?.repository_name ?? null,
        url: mapping?.repository_url ?? null,
        defaultBranch: mapping?.default_branch ?? 'main',
        currentCommitSha: mapping?.current_commit_sha ?? null,
        syncStatus: mapping?.sync_status ?? 'not_connected',
      },
    };
  }

  /**
   * Creates (or reuses) the private repository for one website and commits the
   * complete generated source as the first commit.
   */
  async createRepository(params: {
    userId: string;
    projectId: string;
    owner?: string;
    ownerType?: 'User' | 'Organization';
    repositoryName?: string;
    operationId: string;
  }): Promise<
    { ok: true; repository: GitHubProjectRepositoryRecord; commitSha: string; duplicate: boolean } | GitHubFailure
  > {
    const disabled = this.disabled();
    if (disabled) return disabled;

    const existing = await this.deps.repo.findRepoMapping(params.projectId, params.userId);
    if (existing) {
      return {
        ok: true,
        repository: existing,
        commitSha: existing.current_commit_sha ?? '',
        duplicate: true,
      };
    }

    const connection = await this.deps.repo.findConnection(params.userId);
    if (!connection) {
      return {
        ok: false,
        status: 409,
        code: 'GITHUB_NOT_CONNECTED',
        message: 'Connect GitHub before you create a repository.',
      };
    }
    const owner = (params.owner || connection.account_login || '').trim();
    if (!owner) {
      return {
        ok: false,
        status: 400,
        code: 'GITHUB_OWNER_REQUIRED',
        message: 'Choose the GitHub account or organization for the repository.',
      };
    }
    const ownerType =
      params.ownerType ??
      (connection.account_login === owner
        ? connection.account_type === 'Organization'
          ? 'Organization'
          : 'User'
        : 'Organization');

    const baseName =
      params.repositoryName?.trim() || `mavly-${slugify(params.projectId, 40) || 'site'}`;
    const repositoryName = baseName.toLowerCase().replace(/[^a-z0-9._-]/g, '-');

    const source = await this.deps.loadSource(params.projectId);
    if (!source.ok) {
      return {
        ok: false,
        status: 422,
        code: source.code,
        message: source.message,
      };
    }

    let created = await this.deps.client.createRepository(connection.installation_id, {
      owner,
      name: repositoryName,
      private: true,
      ownerType,
    });
    if (!created.ok || !created.data) {
      if (created.status === 422) {
        // A retry or name collision: reconcile before creating another repo.
        const found = await this.deps.client.getRepository(
          connection.installation_id,
          owner,
          repositoryName
        );
        if (found.ok && found.data) {
          created = found;
        } else {
          const suffix = params.operationId.replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase();
          created = await this.deps.client.createRepository(connection.installation_id, {
            owner,
            name: `${repositoryName}-${suffix}`,
            private: true,
            ownerType,
          });
        }
      }
      if (!created.ok || !created.data) {
        return {
          ok: false,
          status: 502,
          code: 'GITHUB_REPOSITORY_CREATE_FAILED',
          message: 'GitHub could not create the repository. Please retry.',
        };
      }
    }
    if (!created.data.private) {
      return {
        ok: false,
        status: 409,
        code: 'GITHUB_REPOSITORY_NOT_PRIVATE',
        message: 'The selected repository is public. Mavly only links private repositories.',
      };
    }

    const mappingRepo: SyncRepo = {
      installationId: connection.installation_id,
      owner: created.data.owner.login,
      repo: created.data.name,
      branch: 'main',
    };

    const opRecord = await this.beginOperation({
      operationId: params.operationId,
      projectId: params.projectId,
      userId: params.userId,
      repositoryId: String(created.data.id),
      branch: 'main',
      operationType: 'initial_commit',
      generationOperationId: null,
      baseCommitSha: null,
    });

    const commit = await commitSnapshot({
      client: this.deps.client as SyncClient,
      repo: mappingRepo,
      files: source.source.files,
      message: 'Initial website created with Mavly',
    });
    if (!commit.ok) {
      await this.completeOperation(opRecord.id, 'failed', null, commit.code);
      return {
        ok: false,
        status: 502,
        code: commit.code,
        message: commit.message,
        details: commit.findings ? { findings: commit.findings } : undefined,
      };
    }

    let repository: GitHubProjectRepositoryRecord;
    try {
      repository = await this.deps.repo.insertRepoMapping({
        mavly_project_id: params.projectId,
        user_id: params.userId,
        installation_id: connection.installation_id,
        repository_id: String(created.data.id),
        repository_name: created.data.name,
        repository_owner: created.data.owner.login,
        repository_url: created.data.html_url,
        default_branch: 'main',
        working_branch: 'mavly/working',
        current_commit_sha: commit.commitSha,
        last_synced_commit_sha: commit.commitSha,
        sync_status: 'synced',
      });
    } catch (err) {
      if (err instanceof GitHubRepositoryError && err.dbCode === '23505') {
        const mapped = await this.deps.repo.findRepoMapping(
          params.projectId,
          params.userId
        );
        if (mapped) {
          await this.completeOperation(opRecord.id, 'completed', commit.commitSha, null);
          return { ok: true, repository: mapped, commitSha: commit.commitSha, duplicate: true };
        }
      }
      throw err;
    }

    await this.recordVersion({
      projectId: params.projectId,
      repositoryId: repository.repository_id,
      commitSha: commit.commitSha,
      parentCommitSha: null,
      message: 'Initial website created with Mavly',
      manifestHash: commit.manifestHash,
      branch: 'main',
      versionType: 'initial',
    });
    await this.completeOperation(opRecord.id, 'completed', commit.commitSha, null);
    await this.advanceWorkingBranch(repository, commit.commitSha);

    return { ok: true, repository, commitSha: commit.commitSha, duplicate: false };
  }

  /**
   * Commits the latest complete Totalum source snapshot. No change means no
   * commit. A repeated operation never creates a second commit.
   */
  async sync(params: {
    userId: string;
    projectId: string;
    operationId: string;
    generationOperationId?: string | null;
    message?: string;
    operationType?: SyncOperationType;
  }): Promise<
    | {
        ok: true;
        commitSha: string;
        changed: boolean;
        counts: { added: number; modified: number; deleted: number };
        duplicate: boolean;
      }
    | GitHubFailure
  > {
    const disabled = this.disabled();
    if (disabled) return disabled;

    const mapping = await this.deps.repo.findRepoMapping(params.projectId, params.userId);
    if (!mapping) {
      return {
        ok: false,
        status: 409,
        code: 'GITHUB_REPOSITORY_NOT_CONNECTED',
        message: 'Connect a GitHub repository for this website first.',
      };
    }

    const existing = await this.deps.repo.findSyncOperation(
      params.projectId,
      params.operationId
    );
    if (existing?.status === 'completed' && existing.resulting_commit_sha) {
      return {
        ok: true,
        commitSha: existing.resulting_commit_sha,
        changed: true,
        counts: { added: 0, modified: 0, deleted: 0 },
        duplicate: true,
      };
    }

    const source = await this.deps.loadSource(params.projectId);
    if (!source.ok) {
      return { ok: false, status: 422, code: source.code, message: source.message };
    }

    const operation =
      existing ??
      (await this.beginOperation({
        operationId: params.operationId,
        projectId: params.projectId,
        userId: params.userId,
        repositoryId: mapping.repository_id,
        branch: mapping.default_branch,
        operationType: params.operationType ?? 'generation_update',
        generationOperationId: params.generationOperationId ?? null,
        baseCommitSha: mapping.current_commit_sha,
      }));

    const commit = await commitSnapshot({
      client: this.deps.client as SyncClient,
      repo: this.syncRepo(mapping),
      files: source.source.files,
      message: params.message?.trim() || 'AI website update',
      expectedHeadSha: mapping.current_commit_sha,
    });
    if (!commit.ok) {
      await this.completeOperation(operation.id, 'failed', null, commit.code);
      return {
        ok: false,
        status: commit.code === 'STALE_BRANCH' ? 409 : 502,
        code: commit.code,
        message: commit.message,
        details: commit.conflicts ? { conflicts: commit.conflicts } : undefined,
      };
    }

    await this.deps.repo.updateRepoMapping(mapping.id, {
      current_commit_sha: commit.commitSha,
      last_synced_commit_sha: commit.commitSha,
      sync_status: commit.changed ? 'synced' : mapping.sync_status,
    });
    if (commit.changed) {
      await this.recordVersion({
        projectId: params.projectId,
        repositoryId: mapping.repository_id,
        commitSha: commit.commitSha,
        parentCommitSha: commit.baseSha,
        message: params.message?.trim() || 'AI website update',
        manifestHash: commit.manifestHash,
        branch: mapping.default_branch,
        versionType: params.operationType ?? 'generation',
      });
      await this.advanceWorkingBranch(mapping, commit.commitSha);
    }
    await this.completeOperation(operation.id, 'completed', commit.commitSha, null);

    return {
      ok: true,
      commitSha: commit.commitSha,
      changed: commit.changed,
      counts: commit.counts,
      duplicate: false,
    };
  }

  async history(params: {
    userId: string;
    projectId: string;
    page?: number;
    perPage?: number;
  }): Promise<{ ok: true; versions: VersionView[]; repositoryUrl: string | null; branch: string } | GitHubFailure> {
    const mapping = await this.deps.repo.findRepoMapping(params.projectId, params.userId);
    if (!mapping) {
      return { ok: true, versions: [], repositoryUrl: null, branch: 'main' };
    }
    const result = await this.deps.client.listCommits(
      mapping.installation_id,
      mapping.repository_owner,
      mapping.repository_name,
      mapping.default_branch,
      Math.max(1, params.page ?? 1),
      Math.min(50, Math.max(1, params.perPage ?? 20))
    );
    if (!result.ok || !result.data) {
      return {
        ok: false,
        status: 502,
        code: 'GITHUB_HISTORY_FAILED',
        message: 'GitHub could not return the source history.',
      };
    }

    const versions: VersionView[] = [];
    for (const commit of result.data) {
      const files = commit.files ?? [];
      const deployments = await this.deps.vercelRepo.listDeploymentsBySourceCommit(
        params.projectId,
        commit.sha,
        1
      );
      versions.push({
        commitSha: commit.sha,
        parentCommitSha: commit.parents[0]?.sha ?? null,
        message: commit.message,
        authorLogin: commit.author?.login ?? null,
        committedAt: commit.author?.date ?? commit.committer?.date ?? null,
        htmlUrl: commit.html_url ?? null,
        sourceBranch: mapping.default_branch,
        filesAdded: files.filter((file) => file.status === 'added').length,
        filesModified: files.filter((file) => file.status === 'modified' || file.status === 'changed').length,
        filesDeleted: files.filter((file) => file.status === 'removed').length,
        deployment: deployments[0]
          ? {
              deploymentId: deployments[0].vercel_deployment_id,
              state: deployments[0].state,
              productionUrl: deployments[0].vercel_deployment_url,
            }
          : null,
      });
    }
    return {
      ok: true,
      versions,
      repositoryUrl: mapping.repository_url,
      branch: mapping.default_branch,
    };
  }

  async commitDetail(params: {
    userId: string;
    projectId: string;
    commitSha: string;
  }): Promise<
    | {
        ok: true;
        commitSha: string;
        message: string;
        authorLogin: string | null;
        files: Array<{ filename: string; status: string; additions: number; deletions: number }>;
      }
    | GitHubFailure
  > {
    const mapping = await this.deps.repo.findRepoMapping(params.projectId, params.userId);
    if (!mapping) {
      return {
        ok: false,
        status: 404,
        code: 'GITHUB_REPOSITORY_NOT_CONNECTED',
        message: 'Connect a GitHub repository for this website first.',
      };
    }
    const commit = await this.deps.client.getCommit(
      mapping.installation_id,
      mapping.repository_owner,
      mapping.repository_name,
      params.commitSha
    );
    if (!commit.ok || !commit.data) {
      return {
        ok: false,
        status: 404,
        code: 'COMMIT_NOT_FOUND',
        message: 'That source version was not found.',
      };
    }
    return {
      ok: true,
      commitSha: commit.data.sha,
      message: commit.data.message,
      authorLogin: commit.data.author?.login ?? null,
      files: (commit.data.files ?? []).map((file) => ({
        filename: file.filename,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
      })),
    };
  }

  async compare(params: {
    userId: string;
    projectId: string;
    base: string;
    head: string;
  }): Promise<{ ok: true; files: Array<Record<string, unknown>>; status: string | null } | GitHubFailure> {
    const mapping = await this.deps.repo.findRepoMapping(params.projectId, params.userId);
    if (!mapping) {
      return {
        ok: false,
        status: 404,
        code: 'GITHUB_REPOSITORY_NOT_CONNECTED',
        message: 'Connect a GitHub repository for this website first.',
      };
    }
    const comparison = await this.deps.client.compareCommits(
      mapping.installation_id,
      mapping.repository_owner,
      mapping.repository_name,
      params.base,
      params.head
    );
    if (!comparison.ok || !comparison.data) {
      return {
        ok: false,
        status: 502,
        code: 'GITHUB_COMPARE_FAILED',
        message: 'GitHub could not compare those versions.',
      };
    }
    return {
      ok: true,
      files: (comparison.data.files ?? []).map((file) => ({
        filename: file.filename,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        changes: file.changes,
      })),
      status: comparison.data.status ?? null,
    };
  }

  async revert(params: {
    userId: string;
    projectId: string;
    commitSha: string;
    operationId: string;
  }): Promise<{ ok: true; commitSha: string; changed: boolean; duplicate: boolean } | GitHubFailure> {
    const disabled = this.disabled();
    if (disabled) return disabled;
    const mapping = await this.deps.repo.findRepoMapping(params.projectId, params.userId);
    if (!mapping) {
      return {
        ok: false,
        status: 404,
        code: 'GITHUB_REPOSITORY_NOT_CONNECTED',
        message: 'Connect a GitHub repository for this website first.',
      };
    }
    const existing = await this.deps.repo.findSyncOperation(params.projectId, params.operationId);
    if (existing?.status === 'completed' && existing.resulting_commit_sha) {
      return {
        ok: true,
        commitSha: existing.resulting_commit_sha,
        changed: true,
        duplicate: true,
      };
    }
    const operation =
      existing ??
      (await this.beginOperation({
        operationId: params.operationId,
        projectId: params.projectId,
        userId: params.userId,
        repositoryId: mapping.repository_id,
        branch: mapping.default_branch,
        operationType: 'revert',
        generationOperationId: null,
        baseCommitSha: mapping.current_commit_sha,
      }));

    const result = await revertCommit({
      client: this.deps.client as SyncClient,
      repo: this.syncRepo(mapping),
      commitSha: params.commitSha,
    });
    if (!result.ok) {
      await this.completeOperation(operation.id, 'failed', null, result.code);
      return {
        ok: false,
        status: result.code === 'REVERT_CONFLICT' ? 409 : 502,
        code: result.code,
        message: result.message,
        details: result.conflicts ? { conflicts: result.conflicts } : undefined,
      };
    }

    await this.deps.repo.updateRepoMapping(mapping.id, {
      current_commit_sha: result.commitSha,
      last_synced_commit_sha: result.commitSha,
      sync_status: 'changes_pending',
    });
    if (result.changed) {
      await this.recordVersion({
        projectId: params.projectId,
        repositoryId: mapping.repository_id,
        commitSha: result.commitSha,
        parentCommitSha: result.baseSha,
        message: `Reverted ${params.commitSha.slice(0, 7)}`,
        manifestHash: null,
        branch: mapping.default_branch,
        versionType: 'revert',
      });
    }
    await this.completeOperation(operation.id, 'completed', result.commitSha, null);
    return {
      ok: true,
      commitSha: result.commitSha,
      changed: result.changed,
      duplicate: false,
    };
  }

  async restore(params: {
    userId: string;
    projectId: string;
    commitSha: string;
    operationId: string;
  }): Promise<{ ok: true; commitSha: string; duplicate: boolean } | GitHubFailure> {
    const disabled = this.disabled();
    if (disabled) return disabled;
    const mapping = await this.deps.repo.findRepoMapping(params.projectId, params.userId);
    if (!mapping) {
      return {
        ok: false,
        status: 404,
        code: 'GITHUB_REPOSITORY_NOT_CONNECTED',
        message: 'Connect a GitHub repository for this website first.',
      };
    }
    const existing = await this.deps.repo.findSyncOperation(params.projectId, params.operationId);
    if (existing?.status === 'completed' && existing.resulting_commit_sha) {
      return { ok: true, commitSha: existing.resulting_commit_sha, duplicate: true };
    }
    const operation =
      existing ??
      (await this.beginOperation({
        operationId: params.operationId,
        projectId: params.projectId,
        userId: params.userId,
        repositoryId: mapping.repository_id,
        branch: mapping.default_branch,
        operationType: 'restore',
        generationOperationId: null,
        baseCommitSha: mapping.current_commit_sha,
      }));

    const result = await restoreVersion({
      client: this.deps.client as SyncClient,
      repo: this.syncRepo(mapping),
      commitSha: params.commitSha,
    });
    if (!result.ok) {
      await this.completeOperation(operation.id, 'failed', null, result.code);
      return {
        ok: false,
        status: result.code === 'SECRET_DETECTED' ? 422 : 502,
        code: result.code,
        message: result.message,
        details: result.findings ? { findings: result.findings } : undefined,
      };
    }

    await this.deps.repo.updateRepoMapping(mapping.id, {
      current_commit_sha: result.commitSha,
      last_synced_commit_sha: result.commitSha,
      sync_status: 'changes_pending',
    });
    await this.recordVersion({
      projectId: params.projectId,
      repositoryId: mapping.repository_id,
      commitSha: result.commitSha,
      parentCommitSha: result.baseSha,
      message: `Restored version ${params.commitSha.slice(0, 7)}`,
      manifestHash: result.manifestHash,
      branch: mapping.default_branch,
      versionType: 'restore',
    });
    await this.completeOperation(operation.id, 'completed', result.commitSha, null);
    return { ok: true, commitSha: result.commitSha, duplicate: false };
  }

  /** Deploys one exact GitHub commit through the existing Vercel service. */
  async deployCommit(params: {
    userId: string;
    projectId: string;
    commitSha: string;
    operationId: string;
  }): Promise<
    | { ok: true; deploymentId: string | null; status: string; productionUrl: string | null }
    | GitHubFailure
  > {
    const disabled = this.disabled();
    if (disabled) return disabled;
    const mapping = await this.deps.repo.findRepoMapping(params.projectId, params.userId);
    if (!mapping) {
      return {
        ok: false,
        status: 404,
        code: 'GITHUB_REPOSITORY_NOT_CONNECTED',
        message: 'Connect a GitHub repository for this website first.',
      };
    }
    const source = await materializeCommit({
      client: this.deps.client as SyncClient,
      repo: this.syncRepo(mapping),
      commitSha: params.commitSha,
    });
    if (!source.ok) {
      return {
        ok: false,
        status: 404,
        code: source.code,
        message: source.message,
      };
    }
    const findings = scanFilesForSecrets(source.files);
    if (findings.length > 0) {
      return {
        ok: false,
        status: 422,
        code: 'SECRET_DETECTED',
        message: 'That version contains a secret and cannot be deployed.',
        details: { findings },
      };
    }

    const result = await this.deps.vercel.publish({
      userId: params.userId,
      mavlyProjectId: params.projectId,
      totalumProjectId: params.projectId,
      label: mapping.repository_name,
      operationId: params.operationId,
      attachSubdomain: false,
      sourceCommitSha: params.commitSha,
      sourceRepositoryId: mapping.repository_id,
      sourceBranch: mapping.default_branch,
      deploymentOrigin: 'github_selected_version',
    });
    if (!result.ok) {
      return {
        ok: false,
        status: result.status,
        code: result.code,
        message: result.message,
        details: result.details,
      };
    }
    const deploymentRecord = await this.deps.vercelRepo.listRecentDeployments(
      params.projectId,
      1
    );
    const record = deploymentRecord[0];
    if (record) {
      await this.deps.vercelRepo.updateDeployment(record.id, {
        source_commit_sha: params.commitSha,
        source_repository_id: mapping.repository_id,
        source_branch: mapping.default_branch,
        deployment_origin: 'github_selected_version',
      });
    }
    return {
      ok: true,
      deploymentId: result.deploymentId,
      status: result.status,
      productionUrl: result.productionUrl,
    };
  }

  /**
   * Rolls production back to a successful deployment, then restores that
   * deployment's GitHub source commit on the production branch.
   */
  async productionRollback(params: {
    userId: string;
    projectId: string;
    targetDeploymentId: string;
    operationId: string;
  }): Promise<
    | {
        ok: true;
        status: string;
        productionUrl: string | null;
        restoredCommitSha: string | null;
        rollbackType: string;
      }
    | GitHubFailure
  > {
    const disabled = this.disabled();
    if (disabled) return disabled;

    const existing = await this.deps.repo.findRollbackOperation(
      params.projectId,
      params.operationId
    );
    if (existing?.status === 'completed') {
      return {
        ok: true,
        status: 'rolled_back',
        productionUrl: null,
        restoredCommitSha: existing.resulting_commit_sha,
        rollbackType: existing.rollback_type,
      };
    }

    const mapping = await this.deps.repo.findRepoMapping(params.projectId, params.userId);
    const target = await this.deps.vercelRepo.findDeploymentByVercelId(
      params.targetDeploymentId
    );
    if (
      !target ||
      target.mavly_project_id !== params.projectId ||
      target.mavly_owner_id !== params.userId
    ) {
      return {
        ok: false,
        status: 404,
        code: 'DEPLOYMENT_NOT_FOUND',
        message: 'That production deployment was not found for this website.',
      };
    }
    if (!['published', 'deployment_ready'].includes(target.state)) {
      return {
        ok: false,
        status: 409,
        code: 'DEPLOYMENT_NOT_SUCCESSFUL',
        message: 'Only a previously successful production deployment can be restored.',
      };
    }

    const operation = await this.deps.repo.insertRollbackOperation({
      operation_id: params.operationId,
      user_id: params.userId,
      mavly_project_id: params.projectId,
      target_commit_sha: target.source_commit_sha,
      target_deployment_id: target.vercel_deployment_id,
      previous_production_deployment_id: null,
      resulting_commit_sha: null,
      resulting_deployment_id: null,
      rollback_type: 'vercel_instant',
      status: 'started',
      error_message: null,
      completed_at: null,
    });

    const result = await this.deps.vercel.rollback({
      userId: params.userId,
      mavlyProjectId: params.projectId,
      vercelDeploymentId: params.targetDeploymentId,
    });
    if (!result.ok) {
      await this.deps.repo.updateRollbackOperation(operation.id, {
        status: 'failed',
        error_message: result.message,
        completed_at: this.now().toISOString(),
      });
      return {
        ok: false,
        status: result.status,
        code: result.code,
        message: result.message,
      };
    }

    // A Vercel rollback does not move GitHub. Restore the same source version
    // as a new commit so history and production agree.
    let restoredCommitSha = target.source_commit_sha;
    if (mapping && target.source_commit_sha) {
      const restore = await restoreVersion({
        client: this.deps.client as SyncClient,
        repo: this.syncRepo(mapping),
        commitSha: target.source_commit_sha,
        message: `Production rollback to ${target.source_commit_sha.slice(0, 7)}`,
      });
      if (restore.ok && restore.changed) {
        restoredCommitSha = restore.commitSha;
        await this.deps.repo.updateRepoMapping(mapping.id, {
          current_commit_sha: restore.commitSha,
          last_synced_commit_sha: restore.commitSha,
          sync_status: 'synced',
        });
        await this.recordVersion({
          projectId: params.projectId,
          repositoryId: mapping.repository_id,
          commitSha: restore.commitSha,
          parentCommitSha: restore.baseSha,
          message: `Production rollback to ${target.source_commit_sha.slice(0, 7)}`,
          manifestHash: restore.manifestHash,
          branch: mapping.default_branch,
          versionType: 'production_rollback',
        });
      }
    }

    await this.deps.repo.updateRollbackOperation(operation.id, {
      status: 'completed',
      resulting_commit_sha: restoredCommitSha,
      resulting_deployment_id: target.vercel_deployment_id,
      completed_at: this.now().toISOString(),
    });
    if (target.id) {
      await this.deps.vercelRepo.updateDeployment(target.id, {
        deployment_origin: 'rollback',
        rollback_source_deployment_id: target.vercel_deployment_id,
      });
    }
    return {
      ok: true,
      status: 'rolled_back',
      productionUrl: result.productionUrl,
      restoredCommitSha,
      rollbackType: 'vercel_instant',
    };
  }

  // Helpers ------------------------------------------------------------------

  private async beginOperation(row: {
    operationId: string;
    projectId: string;
    userId: string;
    repositoryId: string;
    branch: string;
    operationType: SyncOperationType;
    generationOperationId: string | null;
    baseCommitSha: string | null;
  }): Promise<GitHubSyncOperationRecord> {
    try {
      return await this.deps.repo.insertSyncOperation({
        operation_id: row.operationId,
        mavly_project_id: row.projectId,
        user_id: row.userId,
        repository_id: row.repositoryId,
        branch: row.branch,
        base_commit_sha: row.baseCommitSha,
        resulting_commit_sha: null,
        operation_type: row.operationType,
        generation_operation_id: row.generationOperationId,
        status: 'started',
        error_code: null,
        completed_at: null,
      });
    } catch (err) {
      if (err instanceof GitHubRepositoryError && err.dbCode === '23505') {
        const existing = await this.deps.repo.findSyncOperation(
          row.projectId,
          row.operationId
        );
        if (existing) return existing;
      }
      throw err;
    }
  }

  private async completeOperation(
    id: string,
    status: string,
    commitSha: string | null,
    errorCode: string | null
  ): Promise<void> {
    await this.deps.repo.updateSyncOperation(id, {
      status,
      resulting_commit_sha: commitSha,
      error_code: errorCode,
      completed_at: this.now().toISOString(),
    });
  }

  private async recordVersion(row: {
    projectId: string;
    repositoryId: string;
    commitSha: string;
    parentCommitSha: string | null;
    message: string;
    manifestHash: string | null;
    branch: string;
    versionType: string;
  }): Promise<SourceVersionRecord> {
    return this.deps.repo.insertSourceVersion({
      mavly_project_id: row.projectId,
      repository_id: row.repositoryId,
      commit_sha: row.commitSha,
      parent_commit_sha: row.parentCommitSha,
      commit_message: row.message.slice(0, 500),
      source_manifest_hash: row.manifestHash,
      source_branch: row.branch,
      version_type: row.versionType,
      author_login: 'mavly-app',
      committed_at: this.now().toISOString(),
    });
  }

  private async advanceWorkingBranch(
    mapping: GitHubProjectRepositoryRecord,
    sha: string
  ): Promise<void> {
    const working = mapping.working_branch || 'mavly/working';
    const ref = await this.deps.client.getRef(
      mapping.installation_id,
      mapping.repository_owner,
      mapping.repository_name,
      working
    );
    const result = ref.ok
      ? await this.deps.client.updateRef(
          mapping.installation_id,
          mapping.repository_owner,
          mapping.repository_name,
          working,
          sha
        )
      : await this.deps.client.createRef(
          mapping.installation_id,
          mapping.repository_owner,
          mapping.repository_name,
          working,
          sha
        );
    if (!result.ok) {
      console.warn('[github] working branch update skipped', {
        projectId: mapping.mavly_project_id,
        code: result.error?.code ?? null,
      });
    }
  }
}

export type GitHubSecretFinding = SecretFinding;
export type GitHubSourceFile = SourceFile;
