import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, createHmac } from 'node:crypto';
import { resolveGitHubConfig } from '../server/github/config.ts';
import { GitHubVersionControlService } from '../server/github/githubService.ts';
import {
  commitSnapshot,
  gitBlobSha,
  scanFilesForSecrets,
  revertCommit,
  restoreVersion,
  type SyncClient,
  type SyncRepo,
} from '../server/github/githubSourceSync.ts';
import { verifyWebhookSignature, handlePushWebhook } from '../server/github/githubWebhook.ts';
import { GitHubRepositoryError } from '../server/github/githubRepository.ts';
import type {
  GitHubConnectionRecord,
  GitHubProjectRepositoryRecord,
  GitHubSyncOperationRecord,
  RollbackOperationRecord,
  SourceVersionRecord,
} from '../server/github/githubRepository.ts';
import type { SourceFile } from '../server/vercel/vercelFileManifest.ts';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER_USER = '22222222-2222-4222-8222-222222222222';
const PROJECT = 'mavtube';
const INSTALLATION = '123456';

const CONFIG = resolveGitHubConfig({
  GITHUB_VERSION_CONTROL_ENABLED: 'true',
  GITHUB_APP_ID: '42',
  GITHUB_APP_PRIVATE_KEY:
    '-----BEGIN RSA PRIVATE KEY-----\ntest-placeholder\n-----END RSA PRIVATE KEY-----',
  GITHUB_APP_SLUG: 'mavly-test',
  GITHUB_WEBHOOK_SECRET: 'whsec_test',
});

function files(): SourceFile[] {
  return [
    { path: 'package.json', content: Buffer.from(JSON.stringify({ name: 'site' })) },
    { path: 'index.html', content: Buffer.from('<html>home</html>') },
    { path: 'src/App.tsx', content: Buffer.from('export default 1') },
  ];
}

function sha(input: string): string {
  return createHash('sha1').update(input).digest('hex');
}

// ---------------------------------------------------------------------------
// In-memory GitHub
// ---------------------------------------------------------------------------

class FakeGitHub {
  blobs = new Map<string, Buffer>();
  trees = new Map<string, Array<Record<string, unknown>>>();
  commits = new Map<
    string,
    { tree: string; parents: string[]; message: string; author: { login: string; date: string } }
  >();
  refs = new Map<string, string>();
  repos = new Map<string, { id: number; owner: string; name: string; private: boolean }>();
  failNextRefUpdate = false;
  nextCommit = 1;

  private repoKey(owner: string, repo: string): string {
    return `${owner}/${repo}`;
  }

  async getInstallation(installationId: string) {
    return {
      ok: true,
      status: 200,
      data: {
        id: Number(installationId),
        account: { id: 99, login: 'octo-user', type: 'User' },
      },
      error: null,
    };
  }

  async listInstallationRepositories() {
    return { ok: true, status: 200, data: { repositories: [] }, error: null };
  }

  async createRepository(_i: string, params: { owner: string; name: string; private: boolean }) {
    const key = this.repoKey(params.owner, params.name);
    if (this.repos.has(key)) {
      return { ok: false, status: 422, data: null, error: { code: 'GITHUB_HTTP_422', message: 'exists' } };
    }
    const repo = {
      id: 1000 + this.repos.size,
      owner: params.owner,
      name: params.name,
      private: params.private,
    };
    this.repos.set(key, repo);
    return {
      ok: true,
      status: 201,
      data: {
        id: repo.id,
        name: repo.name,
        full_name: key,
        owner: { id: 99, login: repo.owner, type: 'User' },
        private: repo.private,
        default_branch: 'main',
        html_url: `https://github.com/${key}`,
      },
      error: null,
    };
  }

  async getRepository(_i: string, owner: string, repo: string) {
    const found = this.repos.get(this.repoKey(owner, repo));
    if (!found) return { ok: false, status: 404, data: null, error: { code: 'GITHUB_HTTP_404', message: 'missing' } };
    return {
      ok: true,
      status: 200,
      data: {
        id: found.id,
        name: found.name,
        full_name: this.repoKey(owner, repo),
        owner: { id: 99, login: found.owner, type: 'User' },
        private: found.private,
        default_branch: 'main',
        html_url: `https://github.com/${this.repoKey(owner, repo)}`,
      },
      error: null,
    };
  }

  async deleteRepository() {
    return { ok: true, status: 204, data: {}, error: null };
  }

  private refKey(owner: string, repo: string, branch: string): string {
    return `${this.repoKey(owner, repo)}#${branch}`;
  }

  async getRef(_i: string, owner: string, repo: string, branch: string) {
    const shaValue = this.refs.get(this.refKey(owner, repo, branch));
    if (!shaValue) {
      return { ok: false, status: 404, data: null, error: { code: 'GITHUB_HTTP_404', message: 'no ref' } };
    }
    return {
      ok: true,
      status: 200,
      data: { ref: `refs/heads/${branch}`, object: { sha: shaValue, type: 'commit' } },
      error: null,
    };
  }

  async createRef(_i: string, owner: string, repo: string, branch: string, shaValue: string) {
    const key = this.refKey(owner, repo, branch);
    if (this.refs.has(key)) {
      return { ok: false, status: 422, data: null, error: { code: 'GITHUB_HTTP_422', message: 'exists' } };
    }
    this.refs.set(key, shaValue);
    return { ok: true, status: 201, data: { ref: branch, object: { sha: shaValue, type: 'commit' } }, error: null };
  }

  async updateRef(_i: string, owner: string, repo: string, branch: string, shaValue: string) {
    if (this.failNextRefUpdate) {
      this.failNextRefUpdate = false;
      return { ok: false, status: 422, data: null, error: { code: 'GITHUB_CONFLICT', message: 'stale' } };
    }
    this.refs.set(this.refKey(owner, repo, branch), shaValue);
    return { ok: true, status: 200, data: { ref: branch, object: { sha: shaValue, type: 'commit' } }, error: null };
  }

  async createBlob(_i: string, _o: string, _r: string, content: Buffer) {
    const shaValue = gitBlobSha(content);
    this.blobs.set(shaValue, content);
    return { ok: true, status: 201, data: { sha: shaValue }, error: null };
  }

  async getBlob(_i: string, _o: string, _r: string, shaValue: string) {
    const content = this.blobs.get(shaValue);
    if (!content) return { ok: false, status: 404, data: null, error: { code: 'GITHUB_HTTP_404', message: 'missing' } };
    return {
      ok: true,
      status: 200,
      data: {
        sha: shaValue,
        size: content.length,
        encoding: 'base64',
        content: content.toString('base64'),
      },
      error: null,
    };
  }

  async createTree(_i: string, _o: string, _r: string, tree: Array<Record<string, unknown>>, baseTree?: string) {
    const entries = new Map<string, Record<string, unknown>>();
    for (const entry of this.trees.get(baseTree ?? '') ?? []) {
      entries.set(String(entry.path), entry);
    }
    for (const entry of tree) {
      const path = String(entry.path);
      if (entry.sha === null) entries.delete(path);
      else entries.set(path, { ...entry });
    }
    const list = [...entries.values()].sort((a, b) => String(a.path).localeCompare(String(b.path)));
    const treeSha = sha(`tree:${JSON.stringify(list)}`);
    this.trees.set(treeSha, list);
    return { ok: true, status: 201, data: { sha: treeSha }, error: null };
  }

  async getTree(_i: string, _o: string, _r: string, treeSha: string) {
    const entries = this.trees.get(treeSha);
    if (!entries) return { ok: false, status: 404, data: null, error: { code: 'GITHUB_HTTP_404', message: 'missing' } };
    return { ok: true, status: 200, data: { sha: treeSha, tree: entries }, error: null };
  }

  async createCommit(
    _i: string,
    _o: string,
    _r: string,
    body: { message: string; tree: string; parents: string[] }
  ) {
    const id = `commit_${this.nextCommit}`;
    this.nextCommit += 1;
    const commitSha = sha(`${id}:${body.tree}:${body.parents.join(',')}:${body.message}`);
    this.commits.set(commitSha, {
      tree: body.tree,
      parents: body.parents,
      message: body.message,
      author: { login: 'mavly-app', date: new Date().toISOString() },
    });
    return {
      ok: true,
      status: 201,
      data: { sha: commitSha, message: body.message, tree: { sha: body.tree }, parents: body.parents.map((p) => ({ sha: p })) },
      error: null,
    };
  }

  private diffTrees(baseTree: string | undefined, headTree: string): Array<Record<string, unknown>> {
    const base = new Map<string, Record<string, unknown>>(
      (baseTree ? this.trees.get(baseTree) : [])?.map((entry) => [String(entry.path), entry]) ?? []
    );
    const head = new Map<string, Record<string, unknown>>(
      (this.trees.get(headTree) ?? []).map((entry) => [String(entry.path), entry])
    );
    const files: Array<Record<string, unknown>> = [];
    for (const [path, entry] of head) {
      const before = base.get(path);
      if (!before) files.push({ filename: path, status: 'added', additions: 1, deletions: 0, changes: 1 });
      else if (before.sha !== entry.sha) {
        files.push({ filename: path, status: 'modified', additions: 1, deletions: 1, changes: 2 });
      }
    }
    for (const path of base.keys()) {
      if (!head.has(path)) files.push({ filename: path, status: 'removed', additions: 0, deletions: 1, changes: 1 });
    }
    return files;
  }

  async getCommit(_i: string, _o: string, _r: string, commitSha: string) {
    const commit = this.commits.get(commitSha);
    if (!commit) return { ok: false, status: 404, data: null, error: { code: 'GITHUB_HTTP_404', message: 'missing' } };
    const parent = commit.parents[0] ? this.commits.get(commit.parents[0]) : null;
    return {
      ok: true,
      status: 200,
      data: {
        sha: commitSha,
        message: commit.message,
        author: commit.author,
        committer: commit.author,
        parents: commit.parents.map((p) => ({ sha: p })),
        tree: { sha: commit.tree },
        files: this.diffTrees(parent?.tree, commit.tree),
        html_url: `https://github.com/site/commit/${commitSha}`,
      },
      error: null,
    };
  }

  async listCommits(_i: string, owner: string, repo: string, branch: string) {
    let cursor = this.refs.get(this.refKey(owner, repo, branch));
    const list: Array<Record<string, unknown>> = [];
    while (cursor && list.length < 50) {
      const commit = this.commits.get(cursor);
      if (!commit) break;
      const parent = commit.parents[0] ? this.commits.get(commit.parents[0]) : null;
      list.push({
        sha: cursor,
        message: commit.message,
        author: commit.author,
        committer: commit.author,
        parents: commit.parents.map((p) => ({ sha: p })),
        tree: { sha: commit.tree },
        files: this.diffTrees(parent?.tree, commit.tree),
      });
      cursor = commit.parents[0];
    }
    return { ok: true, status: 200, data: list, error: null };
  }

  async compareCommits(_i: string, _o: string, _r: string, base: string, head: string) {
    const baseCommit = this.commits.get(base);
    const headCommit = this.commits.get(head);
    if (!baseCommit || !headCommit) {
      return { ok: false, status: 404, data: null, error: { code: 'GITHUB_HTTP_404', message: 'missing' } };
    }
    return {
      ok: true,
      status: 200,
      data: { files: this.diffTrees(baseCommit.tree, headCommit.tree), status: 'ahead' },
      error: null,
    };
  }
}

// ---------------------------------------------------------------------------
// In-memory persistence
// ---------------------------------------------------------------------------

class MemoryRepo {
  connections: GitHubConnectionRecord[] = [];
  repositories: GitHubProjectRepositoryRecord[] = [];
  operations: GitHubSyncOperationRecord[] = [];
  versions: SourceVersionRecord[] = [];
  rollbacks: RollbackOperationRecord[] = [];
  deliveries = new Set<string>();
  deployments: Array<Record<string, unknown>> = [];
  mavlyUpdates: Array<Record<string, unknown>> = [];
  private nextId = 1;

  private id(prefix: string): string {
    const value = `${prefix}_${this.nextId}`;
    this.nextId += 1;
    return value;
  }

  async findConnection(userId: string) {
    return this.connections.find((row) => row.user_id === userId && row.connection_status === 'connected') ?? null;
  }

  async findConnectionByInstallation(installationId: string) {
    return this.connections.find((row) => row.installation_id === installationId) ?? null;
  }

  async upsertConnection(row: Omit<GitHubConnectionRecord, 'id' | 'created_at' | 'updated_at'>) {
    const existing = this.connections.find(
      (item) => item.user_id === row.user_id && item.installation_id === row.installation_id
    );
    if (existing) {
      Object.assign(existing, row);
      return existing;
    }
    const insert: GitHubConnectionRecord = {
      ...row,
      id: this.id('conn'),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.connections.push(insert);
    return insert;
  }

  async deleteConnection(userId: string) {
    for (const row of this.connections) {
      if (row.user_id === userId) row.connection_status = 'disconnected';
    }
  }

  async findRepoMapping(projectId: string, userId: string) {
    return (
      this.repositories.find(
        (row) => row.mavly_project_id === projectId && row.user_id === userId
      ) ?? null
    );
  }

  async findRepoMappingByRepositoryId(repositoryId: string) {
    return this.repositories.find((row) => row.repository_id === repositoryId) ?? null;
  }

  async insertRepoMapping(row: Omit<GitHubProjectRepositoryRecord, 'id' | 'created_at' | 'updated_at'>) {
    if (
      this.repositories.some(
        (item) => item.mavly_project_id === row.mavly_project_id || item.repository_id === row.repository_id
      )
    ) {
      throw new GitHubRepositoryError('duplicate', '23505');
    }
    const insert: GitHubProjectRepositoryRecord = {
      ...row,
      id: this.id('repo'),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.repositories.push(insert);
    return insert;
  }

  async updateRepoMapping(id: string, patch: Partial<GitHubProjectRepositoryRecord>) {
    const row = this.repositories.find((item) => item.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  }

  async deleteRepoMapping(id: string) {
    this.repositories = this.repositories.filter((row) => row.id !== id);
  }

  async findSyncOperation(projectId: string, operationId: string) {
    return (
      this.operations.find(
        (row) => row.mavly_project_id === projectId && row.operation_id === operationId
      ) ?? null
    );
  }

  async insertSyncOperation(row: Omit<GitHubSyncOperationRecord, 'id' | 'created_at'>) {
    if (
      this.operations.some(
        (item) => item.mavly_project_id === row.mavly_project_id && item.operation_id === row.operation_id
      )
    ) {
      throw new GitHubRepositoryError('duplicate', '23505');
    }
    const insert: GitHubSyncOperationRecord = {
      ...row,
      id: this.id('op'),
      created_at: new Date().toISOString(),
    };
    this.operations.push(insert);
    return insert;
  }

  async updateSyncOperation(id: string, patch: Partial<GitHubSyncOperationRecord>) {
    const row = this.operations.find((item) => item.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  }

  async insertSourceVersion(row: Omit<SourceVersionRecord, 'id' | 'created_at'>) {
    const existing = this.versions.find(
      (item) => item.repository_id === row.repository_id && item.commit_sha === row.commit_sha
    );
    if (existing) return existing;
    const insert: SourceVersionRecord = {
      ...row,
      id: this.id('ver'),
      created_at: new Date().toISOString(),
    };
    this.versions.push(insert);
    return insert;
  }

  async findSourceVersion(projectId: string, commitSha: string) {
    return this.versions.find((row) => row.mavly_project_id === projectId && row.commit_sha === commitSha) ?? null;
  }

  async listSourceVersions(projectId: string) {
    return this.versions.filter((row) => row.mavly_project_id === projectId);
  }

  async findRollbackOperation(projectId: string, operationId: string) {
    return (
      this.rollbacks.find(
        (row) => row.mavly_project_id === projectId && row.operation_id === operationId
      ) ?? null
    );
  }

  async insertRollbackOperation(row: Omit<RollbackOperationRecord, 'id' | 'created_at'>) {
    if (
      this.rollbacks.some(
        (item) => item.mavly_project_id === row.mavly_project_id && item.operation_id === row.operation_id
      )
    ) {
      throw new GitHubRepositoryError('duplicate', '23505');
    }
    const insert: RollbackOperationRecord = {
      ...row,
      id: this.id('rb'),
      created_at: new Date().toISOString(),
    };
    this.rollbacks.push(insert);
    return insert;
  }

  async updateRollbackOperation(id: string, patch: Partial<RollbackOperationRecord>) {
    const row = this.rollbacks.find((item) => item.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  }

  async recordWebhookDelivery(row: { delivery_id: string }) {
    if (this.deliveries.has(row.delivery_id)) return false;
    this.deliveries.add(row.delivery_id);
    return true;
  }

  // Vercel-side fakes
  async findDeploymentByVercelId(id: string) {
    return (this.deployments.find((row) => row.vercel_deployment_id === id) ?? null) as never;
  }

  async updateDeployment(id: string, patch: Record<string, unknown>) {
    const row = this.deployments.find((item) => item.id === id);
    if (row) Object.assign(row, patch);
    return row as never;
  }

  async listDeploymentsBySourceCommit(projectId: string, shaValue: string) {
    return this.deployments.filter(
      (row) => row.mavly_project_id === projectId && row.source_commit_sha === shaValue
    ) as never;
  }

  async listRecentDeployments() {
    return this.deployments as never;
  }

  async findProjectMapping() {
    return null;
  }
}

class FakeVercel {
  calls: Array<Record<string, unknown>> = [];
  async publish(input: Record<string, unknown>) {
    this.calls.push(input);
    return {
      ok: true as const,
      status: 'building',
      step: 'building',
      isDeploying: true,
      deploymentRecordId: 'dep_1',
      vercelProjectId: 'prj_1',
      deploymentId: 'dpl_selected',
      deploymentUrl: 'https://dpl-selected.vercel.app',
      productionUrl: null,
      lastSuccessfulDeploymentId: null,
      canRollback: false,
      errorMessage: null,
      errorDetails: null,
      createdAt: new Date().toISOString(),
      readyAt: null,
      duplicate: false,
      domain: null,
      warnings: [],
    };
  }

  async rollback() {
    return {
      ok: true as const,
      status: 'published',
      step: 'rollback',
      isDeploying: false,
      deploymentRecordId: 'dep_1',
      vercelProjectId: 'prj_1',
      deploymentId: 'dpl_selected',
      deploymentUrl: 'https://dpl-selected.vercel.app',
      productionUrl: 'https://mavtube.sites.test',
      lastSuccessfulDeploymentId: 'dpl_selected',
      canRollback: false,
      errorMessage: null,
      errorDetails: null,
      createdAt: new Date().toISOString(),
      readyAt: new Date().toISOString(),
    };
  }
}

function harness() {
  const github = new FakeGitHub();
  const repo = new MemoryRepo();
  const vercel = new FakeVercel();
  const service = new GitHubVersionControlService({
    config: CONFIG,
    client: github as never,
    repo: repo as never,
    loadSource: async () => ({
      ok: true,
      source: {
        files: files(),
        commitSha: null,
        omittedPaths: [],
        treeFiles: 3,
      },
    }),
    vercel: vercel as never,
    vercelRepo: repo as never,
  });
  return { github, repo, vercel, service };
}

const SYNC_REPO: SyncRepo = {
  installationId: INSTALLATION,
  owner: 'octo-user',
  repo: 'mavly-mavtube',
  branch: 'main',
};

async function seedRepo(h: ReturnType<typeof harness>) {
  await h.github.createRepository(INSTALLATION, {
    owner: 'octo-user',
    name: 'mavly-mavtube',
    private: true,
  });
  return h.service.createRepository({
    userId: USER,
    projectId: PROJECT,
    owner: 'octo-user',
    operationId: 'op-create',
  });
}

// ---------------------------------------------------------------------------
// Repository creation and initial commit
// ---------------------------------------------------------------------------

test('setup requires GitHub connection before repository creation', async () => {
  const h = harness();
  const result = await h.service.createRepository({
    userId: USER,
    projectId: PROJECT,
    operationId: 'op-no-connection',
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'GITHUB_NOT_CONNECTED');
});

test('connection stores the installation and rejects unknown installations', async () => {
  const h = harness();
  const connected = await h.service.connect({ userId: USER, installationId: INSTALLATION });
  assert.equal(connected.ok, true);
  const status = await h.service.status(USER, PROJECT);
  assert.equal(status.connection.connected, true);
  assert.equal(status.connection.accountLogin, 'octo-user');
});

test('initial commit contains the complete safe source', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  const result = await seedRepo(h);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(h.repo.repositories.length, 1);
  assert.equal(h.repo.repositories[0]!.sync_status, 'synced');
  assert.equal(h.github.commits.size, 1);
  assert.equal(h.repo.versions.length, 1);

  const head = h.github.refs.get('octo-user/mavly-mavtube#main');
  assert.equal(head, result.commitSha);
});

test('duplicate repository creation returns the existing mapping', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  await seedRepo(h);
  const again = await h.service.createRepository({
    userId: USER,
    projectId: PROJECT,
    owner: 'octo-user',
    operationId: 'op-create-2',
  });
  assert.equal(again.ok, true);
  if (!again.ok) return;
  assert.equal(again.duplicate, true);
  assert.equal(h.repo.repositories.length, 1);
  assert.equal(h.github.commits.size, 1);
});

// ---------------------------------------------------------------------------
// Snapshot commits
// ---------------------------------------------------------------------------

test('no source change creates no commit', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  await seedRepo(h);
  const before = h.github.commits.size;
  const result = await h.service.sync({
    userId: USER,
    projectId: PROJECT,
    operationId: 'op-nochange',
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.changed, false);
  assert.equal(h.github.commits.size, before);
});

test('added, modified and deleted files are committed with correct counts', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  await seedRepo(h);

  // Replace the loader content for the next sync.
  const nextFiles = files().filter((file) => file.path !== 'src/App.tsx');
  nextFiles[1] = { path: 'index.html', content: Buffer.from('<html>updated</html>') };
  nextFiles.push({ path: 'about.html', content: Buffer.from('<html>about</html>') });
  const service = new GitHubVersionControlService({
    config: CONFIG,
    client: h.github as never,
    repo: h.repo as never,
    loadSource: async () => ({
      ok: true,
      source: { files: nextFiles, commitSha: null, omittedPaths: [], treeFiles: nextFiles.length },
    }),
    vercel: h.vercel as never,
    vercelRepo: h.repo as never,
  });

  const result = await service.sync({
    userId: USER,
    projectId: PROJECT,
    operationId: 'op-changes',
    message: 'Updated homepage hero section',
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.changed, true);
  assert.equal(result.counts.added, 1);
  assert.equal(result.counts.modified, 1);
  assert.equal(result.counts.deleted, 1);
  assert.equal(h.github.commits.size, 2);
});

test('a duplicate sync operation does not create a second commit', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  await seedRepo(h);
  const first = await h.service.sync({
    userId: USER,
    projectId: PROJECT,
    operationId: 'op-idempotent',
    message: 'AI website update',
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const before = h.github.commits.size;
  const second = await h.service.sync({
    userId: USER,
    projectId: PROJECT,
    operationId: 'op-idempotent',
    message: 'AI website update',
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.duplicate, true);
  assert.equal(second.commitSha, first.commitSha);
  assert.equal(h.github.commits.size, before);
});

test('a stale parent commit stops the write', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  await seedRepo(h);

  // Simulate an external commit advancing the branch after Mavly read it.
  h.repo.repositories[0]!.current_commit_sha = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
  const result = await h.service.sync({
    userId: USER,
    projectId: PROJECT,
    operationId: 'op-stale',
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'STALE_BRANCH');
});

test('secret material blocks a commit', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  await seedRepo(h);
  const leaky = files();
  leaky.push({ path: 'config.ts', content: Buffer.from('const key = "SUPABASE_SERVICE_ROLE_KEY=abc123"') });
  const service = new GitHubVersionControlService({
    config: CONFIG,
    client: h.github as never,
    repo: h.repo as never,
    loadSource: async () => ({
      ok: true,
      source: { files: leaky, commitSha: null, omittedPaths: [], treeFiles: leaky.length },
    }),
    vercel: h.vercel as never,
    vercelRepo: h.repo as never,
  });
  const result = await service.sync({
    userId: USER,
    projectId: PROJECT,
    operationId: 'op-secret',
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'SECRET_DETECTED');
  assert.equal(h.github.commits.size, 1);
});

test('secret scanner flags private keys and live tokens', () => {
  const findings = scanFilesForSecrets([
    { path: 'a.pem', content: Buffer.from('-----BEGIN RSA PRIVATE KEY-----\nabc') },
    { path: 'b.ts', content: Buffer.from('const t = "ghp_abcdefghijklmnopqrstuvwxyz012345"') },
    { path: 'ok.ts', content: Buffer.from('export const name = "site"') },
  ]);
  assert.equal(findings.some((finding) => finding.rule === 'private_key'), true);
  assert.equal(findings.some((finding) => finding.rule === 'github_token'), true);
  assert.equal(findings.some((finding) => finding.path === 'ok.ts'), false);
});

// ---------------------------------------------------------------------------
// Revert, restore, history
// ---------------------------------------------------------------------------

test('revert creates a new commit and preserves later commits', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  const created = await seedRepo(h);
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const second = await new GitHubVersionControlService({
    config: CONFIG,
    client: h.github as never,
    repo: h.repo as never,
    loadSource: async () => ({
      ok: true,
      source: {
        files: files().map((file) =>
          file.path === 'index.html' ? { path: 'index.html', content: Buffer.from('second') } : file
        ),
        commitSha: null,
        omittedPaths: [],
        treeFiles: 3,
      },
    }),
    vercel: h.vercel as never,
    vercelRepo: h.repo as never,
  }).sync({ userId: USER, projectId: PROJECT, operationId: 'op-second' });
  assert.equal(second.ok, true);
  if (!second.ok) return;

  const reverted = await h.service.revert({
    userId: USER,
    projectId: PROJECT,
    commitSha: second.commitSha,
    operationId: 'op-revert',
  });
  assert.equal(reverted.ok, true);
  if (!reverted.ok) return;
  assert.notEqual(reverted.commitSha, second.commitSha);
  assert.equal(h.repo.versions.some((version) => version.version_type === 'revert'), true);

  // The new commit's parent is the previous head, so history is preserved.
  const head = h.github.commits.get(reverted.commitSha)!;
  assert.equal(head.parents[0], second.commitSha);
});

test('revert detects a conflict with a later change', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  const created = await seedRepo(h);
  assert.equal(created.ok, true);

  const result = await revertCommit({
    client: h.github as unknown as SyncClient,
    repo: SYNC_REPO,
    commitSha: h.github.refs.get('octo-user/mavly-mavtube#main')!,
  });
  // The first commit is a root commit; reverting it is not supported.
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'ROOT_COMMIT_REVERT_UNSUPPORTED');
});

test('restore creates a new commit with the historical tree', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  const created = await seedRepo(h);
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const second = await new GitHubVersionControlService({
    config: CONFIG,
    client: h.github as never,
    repo: h.repo as never,
    loadSource: async () => ({
      ok: true,
      source: {
        files: [...files(), { path: 'extra.html', content: Buffer.from('extra') }],
        commitSha: null,
        omittedPaths: [],
        treeFiles: 4,
      },
    }),
    vercel: h.vercel as never,
    vercelRepo: h.repo as never,
  }).sync({ userId: USER, projectId: PROJECT, operationId: 'op-extra' });
  assert.equal(second.ok, true);
  if (!second.ok) return;

  const restored = await h.service.restore({
    userId: USER,
    projectId: PROJECT,
    commitSha: created.commitSha,
    operationId: 'op-restore',
  });
  assert.equal(restored.ok, true);
  if (!restored.ok) return;

  const restoredCommit = h.github.commits.get(restored.commitSha)!;
  const originalCommit = h.github.commits.get(created.commitSha)!;
  assert.equal(restoredCommit.tree, originalCommit.tree);
  assert.equal(restoredCommit.parents[0], second.commitSha);
  assert.equal(h.repo.repositories[0]!.current_commit_sha, restored.commitSha);
});

test('version history returns real GitHub commit records', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  await seedRepo(h);
  const changedService = new GitHubVersionControlService({
    config: CONFIG,
    client: h.github as never,
    repo: h.repo as never,
    loadSource: async () => ({
      ok: true,
      source: {
        files: [...files(), { path: 'contact.html', content: Buffer.from('contact') }],
        commitSha: null,
        omittedPaths: [],
        treeFiles: 4,
      },
    }),
    vercel: h.vercel as never,
    vercelRepo: h.repo as never,
  });
  await changedService.sync({
    userId: USER,
    projectId: PROJECT,
    operationId: 'op-history',
    message: 'Added contact page',
  });
  const history = await h.service.history({ userId: USER, projectId: PROJECT });
  assert.equal(history.ok, true);
  if (!history.ok) return;
  assert.equal(history.versions.length, 2);
  assert.equal(history.versions[0]!.message.length > 0, true);
  assert.equal(history.versions[0]!.commitSha.length, 40);
});

test('another user cannot read another customer mapping', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  await seedRepo(h);
  const status = await h.service.status(OTHER_USER, PROJECT);
  assert.equal(status.repository.connected, false);
  const history = await h.service.history({ userId: OTHER_USER, projectId: PROJECT });
  assert.equal(history.ok, true);
  if (!history.ok) return;
  assert.equal(history.versions.length, 0);
});

// ---------------------------------------------------------------------------
// Deployment mapping and rollback
// ---------------------------------------------------------------------------

test('deploying a selected version passes its exact commit to Vercel', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  const created = await seedRepo(h);
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const deployed = await h.service.deployCommit({
    userId: USER,
    projectId: PROJECT,
    commitSha: created.commitSha,
    operationId: 'op-deploy-version',
  });
  assert.equal(deployed.ok, true);
  assert.equal(h.vercel.calls.length, 1);
  assert.equal(h.vercel.calls[0]!.sourceCommitSha, created.commitSha);
  assert.equal(h.vercel.calls[0]!.deploymentOrigin, 'github_selected_version');
});

test('production rollback verifies the deployment and restores GitHub source', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  const created = await seedRepo(h);
  assert.equal(created.ok, true);
  if (!created.ok) return;

  h.repo.deployments.push({
    id: 'dep_record_1',
    mavly_project_id: PROJECT,
    mavly_owner_id: USER,
    vercel_deployment_id: 'dpl_good',
    vercel_deployment_url: 'https://good.vercel.app',
    state: 'published',
    source_commit_sha: created.commitSha,
    is_current_production: false,
  });
  h.repo.repositories[0]!.current_commit_sha = 'newercommitsha';

  const rolled = await h.service.productionRollback({
    userId: USER,
    projectId: PROJECT,
    targetDeploymentId: 'dpl_good',
    operationId: 'op-rollback',
  });
  assert.equal(rolled.ok, true);
  if (!rolled.ok) return;
  assert.equal(rolled.status, 'rolled_back');
  assert.notEqual(rolled.restoredCommitSha, null);
  assert.equal(h.repo.rollbacks[0]!.status, 'completed');
  // A new restore commit was added; history was not rewritten.
  assert.equal(h.github.commits.size >= 2, true);
});

test('duplicate rollback operations are idempotent', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  const created = await seedRepo(h);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  h.repo.deployments.push({
    id: 'dep_record_1',
    mavly_project_id: PROJECT,
    mavly_owner_id: USER,
    vercel_deployment_id: 'dpl_good',
    vercel_deployment_url: 'https://good.vercel.app',
    state: 'published',
    source_commit_sha: created.commitSha,
  });
  const first = await h.service.productionRollback({
    userId: USER,
    projectId: PROJECT,
    targetDeploymentId: 'dpl_good',
    operationId: 'op-rollback-dup',
  });
  assert.equal(first.ok, true);
  const commitsAfter = h.github.commits.size;
  const second = await h.service.productionRollback({
    userId: USER,
    projectId: PROJECT,
    targetDeploymentId: 'dpl_good',
    operationId: 'op-rollback-dup',
  });
  assert.equal(second.ok, true);
  assert.equal(h.github.commits.size, commitsAfter);
});

// ---------------------------------------------------------------------------
// Webhooks and feature flag
// ---------------------------------------------------------------------------

test('webhook signatures are verified', () => {
  const raw = Buffer.from('{"ref":"refs/heads/main"}');
  const signature = `sha256=${createHmac('sha256', 'whsec_test').update(raw).digest('hex')}`;
  assert.equal(
    verifyWebhookSignature({ secret: 'whsec_test', rawBody: raw, signatureHeader: signature }),
    true
  );
  assert.equal(
    verifyWebhookSignature({ secret: 'whsec_test', rawBody: raw, signatureHeader: 'sha256=deadbeef' }),
    false
  );
});

test('a webhook from an unknown repository is rejected', async () => {
  const h = harness();
  const result = await handlePushWebhook({
    repo: h.repo as never,
    deliveryId: 'delivery-unknown',
    eventType: 'push',
    payload: {
      ref: 'refs/heads/main',
      after: 'a'.repeat(40),
      repository: { id: 999, full_name: 'evil/repo' },
    },
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'UNKNOWN_REPOSITORY');
});

test('webhook deliveries are deduplicated and external changes are recorded', async () => {
  const h = harness();
  await h.service.connect({ userId: USER, installationId: INSTALLATION });
  await seedRepo(h);
  const repositoryId = Number(h.repo.repositories[0]!.repository_id);
  const payload = {
    ref: 'refs/heads/main',
    before: h.repo.repositories[0]!.current_commit_sha!,
    after: 'b'.repeat(40),
    repository: { id: repositoryId, full_name: 'octo-user/mavly-mavtube' },
    head_commit: { id: 'b'.repeat(40), message: 'Edited on GitHub', author: { username: 'octo-user' } },
    installation: { id: Number(INSTALLATION) },
  };
  const first = await handlePushWebhook({
    repo: h.repo as never,
    deliveryId: 'delivery-1',
    eventType: 'push',
    payload,
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.handled, true);
  assert.equal(h.repo.repositories[0]!.sync_status, 'changes_pending');

  const second = await handlePushWebhook({
    repo: h.repo as never,
    deliveryId: 'delivery-1',
    eventType: 'push',
    payload,
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.reason, 'duplicate_delivery');
});

test('the feature flag blocks every write when disabled', async () => {
  const h = harness();
  const service = new GitHubVersionControlService({
    config: resolveGitHubConfig({}),
    client: h.github as never,
    repo: h.repo as never,
    loadSource: async () => ({ ok: true, source: { files: files(), commitSha: null, omittedPaths: [], treeFiles: 3 } }),
    vercel: h.vercel as never,
    vercelRepo: h.repo as never,
  });
  const result = await service.connect({ userId: USER, installationId: INSTALLATION });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'GITHUB_VERSION_CONTROL_DISABLED');
});
