import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveVercelConfig } from '../server/vercel/config.ts';
import {
  VercelDeploymentService,
  buildVercelProjectName,
  subdomainForProject,
  type DeploymentRepository,
  type DeploymentVercelClient,
} from '../server/vercel/vercelDeploymentService.ts';
import {
  VercelRepositoryError,
  type VercelDeploymentRecord,
  type VercelDomainRecord,
  type VercelProjectMapping,
} from '../server/vercel/vercelRepository.ts';
import type { VercelResult } from '../server/vercel/vercelClient.ts';
import {
  buildFileManifest,
  omissionReason,
} from '../server/vercel/vercelFileManifest.ts';
import { detectFramework } from '../server/vercel/vercelFramework.ts';
import type { LoadedSource } from '../server/vercel/totalumSource.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER_USER = '22222222-2222-4222-8222-222222222222';
const PROJECT = 'mavtube';
const OTHER_PROJECT = 'leadflow';

const VERCEL_CONFIG = resolveVercelConfig({
  VERCEL_TOKEN: 'test-token',
  VERCEL_TEAM_ID: 'team_test',
  VERCEL_CUSTOMER_DEPLOYMENTS_ENABLED: 'true',
  VERCEL_CUSTOMER_DOMAIN_SUFFIX: 'sites.test',
  VERCEL_PROJECT_PREFIX: 'mavly',
  VERCEL_MAX_CONCURRENT_UPLOADS: '2',
});

const SOURCE: LoadedSource = {
  commitSha: 'abc123',
  omittedPaths: ['.env'],
  treeFiles: 4,
  files: [
    {
      path: 'package.json',
      content: Buffer.from(
        JSON.stringify({
          name: 'generated-site',
          scripts: { build: 'vite build' },
          dependencies: { react: '^19.0.0' },
          devDependencies: { vite: '^8.0.0' },
        })
      ),
    },
    { path: 'index.html', content: Buffer.from('<!doctype html><div id="root"></div>') },
    { path: 'src/main.tsx', content: Buffer.from('console.log("site")') },
    { path: 'src/App.tsx', content: Buffer.from('export default function App(){return null}') },
  ],
};

function ok<T>(data: T, status = 200): VercelResult<T> {
  return { ok: true, status, data, error: null, retryAfterSeconds: null };
}

function fail<T>(status: number, code = 'VERCEL_HTTP_ERROR'): VercelResult<T> {
  return {
    ok: false,
    status,
    data: null,
    error: { code, message: 'Vercel request failed.' },
    retryAfterSeconds: null,
  };
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class FakeVercel {
  projects = new Map<string, { id: string; name: string }>();
  deployments = new Map<string, Record<string, unknown>>();
  uploads: Array<{ sha: string; size: number }> = [];
  domains = new Map<string, { projectId: string; verified: boolean }>();
  rollbacks: Array<{ projectId: string; deploymentId: string }> = [];
  readyState = 'BUILDING';
  domainVerified = true;
  domainVerification: Array<Record<string, unknown>> = [];
  domainConfig: Record<string, unknown> | null = null;
  private nextId = 1;
  materializeOnCreate = false;
  failUploadSha: string | null = null;

  private next(): number {
    const id = this.nextId;
    this.nextId += 1;
    return id;
  }

  async getProject(name: string): Promise<VercelResult<{ id: string; name: string }>> {
    const project = this.projects.get(name);
    if (!project) return fail(404);
    return ok(project);
  }

  async createProject(body: Record<string, unknown>): Promise<VercelResult<{ id: string; name: string }>> {
    const name = String(body.name);
    const project = { id: `prj_${name}`, name };
    if (this.materializeOnCreate) {
      // Vercel created it but Mavly lost the response.
      this.projects.set(name, project);
      return fail(500, 'VERCEL_TIMEOUT');
    }
    this.projects.set(name, project);
    return ok(project);
  }

  async updateProject(): Promise<VercelResult<Record<string, unknown>>> {
    return ok({});
  }

  async listProjects(): Promise<VercelResult<{ projects?: Array<{ id: string; name: string }> }>> {
    return ok({ projects: [...this.projects.values()] });
  }

  async uploadFile(file: { content: Buffer; sha: string }): Promise<VercelResult<Record<string, unknown>>> {
    if (file.sha === this.failUploadSha) return fail(500);
    this.uploads.push({ sha: file.sha, size: file.content.length });
    return ok({});
  }

  async createDeployment(body: Record<string, unknown>): Promise<VercelResult<Record<string, unknown>>> {
    const id = `dpl_${this.next()}`;
    const files = Array.isArray(body.files) ? body.files : [];
    const deployment = {
      id,
      name: body.name,
      projectId: body.project,
      url: `${body.name}-${id}.vercel.app`,
      readyState: 'BUILDING',
      meta: body.meta ?? {},
      filesCount: files.length,
    };
    this.deployments.set(id, deployment);
    return ok(deployment, 201);
  }

  async getDeployment(id: string): Promise<VercelResult<Record<string, unknown>>> {
    const deployment = this.deployments.get(id);
    if (!deployment) return fail(404);
    return ok({ ...deployment, readyState: this.readyState });
  }

  async getDeploymentEvents(): Promise<VercelResult<Array<Record<string, unknown>>>> {
    return ok([{ type: 'stderr', payload: { text: 'Build failed: syntax error' } }]);
  }

  async listDeployments(): Promise<VercelResult<{ deployments?: Array<Record<string, unknown>> }>> {
    return ok({ deployments: [...this.deployments.values()] });
  }

  async addProjectDomain(projectId: string, body: Record<string, unknown>): Promise<VercelResult<Record<string, unknown>>> {
    const name = String(body.name);
    this.domains.set(name, { projectId, verified: this.domainVerified });
    return ok({
      name,
      projectId,
      verified: this.domainVerified,
      verification: this.domainVerification,
    });
  }

  async getProjectDomain(projectId: string, domain: string): Promise<VercelResult<Record<string, unknown>>> {
    const record = this.domains.get(domain);
    if (!record || record.projectId !== projectId) return fail(404);
    return ok({ name: domain, projectId, verified: record.verified, verification: [] });
  }

  async verifyProjectDomain(projectId: string, domain: string): Promise<VercelResult<Record<string, unknown>>> {
    return ok({
      name: domain,
      projectId,
      verified: this.domainVerified,
      verification: this.domainVerification,
    });
  }

  async removeProjectDomain(): Promise<VercelResult<Record<string, unknown>>> {
    return ok({});
  }

  async getDomainConfig(): Promise<VercelResult<Record<string, unknown>>> {
    return ok(
      this.domainConfig ?? {
        cnames: ['cname.vercel-dns.com'],
        configuredBy: 'CNAME',
        misconfigured: false,
        recommendedCNAME: [{ rank: 1, value: 'cname.vercel-dns.com' }],
      }
    );
  }

  async rollbackProject(
    projectId: string,
    deploymentId: string
  ): Promise<VercelResult<Record<string, unknown>>> {
    this.rollbacks.push({ projectId, deploymentId });
    return ok({});
  }
}

class MemoryRepo {
  mappings: VercelProjectMapping[] = [];
  deployments: VercelDeploymentRecord[] = [];
  domains: VercelDomainRecord[] = [];
  mavlyUpdates: Array<Record<string, unknown>> = [];
  private nextId = 1;

  private id(prefix: string): string {
    const id = `${prefix}_${this.nextId}`;
    this.nextId += 1;
    return id;
  }

  private now(): string {
    return new Date(Date.now() + this.nextId).toISOString();
  }

  async findProjectMapping(mavlyProjectId: string, ownerId: string) {
    return (
      this.mappings.find(
        (row) => row.mavly_project_id === mavlyProjectId && row.mavly_owner_id === ownerId
      ) ?? null
    );
  }

  async findProjectMappingByName(name: string, ownerId: string) {
    return (
      this.mappings.find(
        (row) => row.vercel_project_name === name && row.mavly_owner_id === ownerId
      ) ?? null
    );
  }

  async findMappingByVercelProjectId(vercelProjectId: string) {
    return this.mappings.find((row) => row.vercel_project_id === vercelProjectId) ?? null;
  }

  async insertProjectMapping(
    row: Omit<VercelProjectMapping, 'id' | 'created_at' | 'updated_at'>
  ): Promise<VercelProjectMapping> {
    if (
      this.mappings.some(
        (item) =>
          item.mavly_project_id === row.mavly_project_id ||
          item.vercel_project_id === row.vercel_project_id ||
          item.vercel_project_name === row.vercel_project_name
      )
    ) {
      throw new VercelRepositoryError('duplicate', 'DATABASE_ERROR', '23505');
    }
    const insert: VercelProjectMapping = {
      ...row,
      id: this.id('map'),
      created_at: this.now(),
      updated_at: this.now(),
    };
    this.mappings.push(insert);
    return insert;
  }

  async updateProjectMapping(id: string, patch: Partial<VercelProjectMapping>) {
    const row = this.mappings.find((item) => item.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  }

  async findOperation(mavlyProjectId: string, operationId: string) {
    return (
      this.deployments.find(
        (row) => row.mavly_project_id === mavlyProjectId && row.operation_id === operationId
      ) ?? null
    );
  }

  async findDeploymentById(id: string) {
    return this.deployments.find((row) => row.id === id) ?? null;
  }

  async findDeploymentByVercelId(id: string) {
    return this.deployments.find((row) => row.vercel_deployment_id === id) ?? null;
  }

  async insertDeployment(
    row: Omit<VercelDeploymentRecord, 'id' | 'created_at' | 'updated_at'>
  ): Promise<VercelDeploymentRecord> {
    if (
      this.deployments.some(
        (item) =>
          item.mavly_project_id === row.mavly_project_id &&
          item.operation_id === row.operation_id
      )
    ) {
      throw new VercelRepositoryError('duplicate', 'DATABASE_ERROR', '23505');
    }
    const insert: VercelDeploymentRecord = {
      ...row,
      id: this.id('dep'),
      created_at: this.now(),
      updated_at: this.now(),
    };
    this.deployments.push(insert);
    return insert;
  }

  async updateDeployment(id: string, patch: Partial<VercelDeploymentRecord>) {
    const row = this.deployments.find((item) => item.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  }

  async findLatestSuccessfulDeployment(mavlyProjectId: string) {
    return (
      this.deployments
        .filter(
          (row) =>
            row.mavly_project_id === mavlyProjectId &&
            ['published', 'deployment_ready'].includes(row.state) &&
            row.vercel_deployment_id
        )
        .sort((a, b) => String(b.ready_at).localeCompare(String(a.ready_at)))[0] ?? null
    );
  }

  async listRecentDeployments(mavlyProjectId: string, limit = 20) {
    return this.deployments
      .filter((row) => row.mavly_project_id === mavlyProjectId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit);
  }

  async markOnlyProduction(mavlyProjectId: string, deploymentId: string) {
    for (const row of this.deployments) {
      if (row.mavly_project_id === mavlyProjectId) {
        row.is_current_production = row.id === deploymentId;
      }
    }
  }

  async findDomain(hostname: string) {
    return this.domains.find((row) => row.hostname === hostname) ?? null;
  }

  async listDomains(mavlyProjectId: string) {
    return this.domains.filter((row) => row.mavly_project_id === mavlyProjectId);
  }

  async insertDomain(
    row: Omit<VercelDomainRecord, 'id' | 'created_at' | 'updated_at'>
  ): Promise<VercelDomainRecord> {
    if (this.domains.some((item) => item.hostname === row.hostname)) {
      throw new VercelRepositoryError('duplicate', 'DATABASE_ERROR', '23505');
    }
    const insert: VercelDomainRecord = {
      ...row,
      id: this.id('dom'),
      created_at: this.now(),
      updated_at: this.now(),
    };
    this.domains.push(insert);
    return insert;
  }

  async updateDomain(id: string, patch: Partial<VercelDomainRecord>) {
    const row = this.domains.find((item) => item.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  }

  async deleteDomain(id: string) {
    this.domains = this.domains.filter((row) => row.id !== id);
  }

  async clearPrimaryDomains(mavlyProjectId: string) {
    for (const row of this.domains) {
      if (row.mavly_project_id === mavlyProjectId) row.is_primary = false;
    }
  }

  async updateMavlyProjectDeployment(
    mavlyProjectId: string,
    ownerId: string,
    patch: Record<string, unknown>
  ) {
    this.mavlyUpdates.push({ mavlyProjectId, ownerId, ...patch });
  }
}

function createHarness(
  options: {
    source?: LoadedSource;
    checkHttps?: (hostname: string) => Promise<boolean>;
  } = {}
) {
  const vercel = new FakeVercel();
  const repo = new MemoryRepo();
  let sourceCalls = 0;
  const service = new VercelDeploymentService({
    config: VERCEL_CONFIG,
    vercel: vercel as unknown as DeploymentVercelClient,
    repo: repo as unknown as DeploymentRepository,
    loadSource: async () => {
      sourceCalls += 1;
      const source = options.source ?? SOURCE;
      return { ok: true, source };
    },
    checkHttps: options.checkHttps ?? (async () => true),
  });
  return { vercel, repo, service, sourceCalls: () => sourceCalls };
}

function publish(service: VercelDeploymentService, operationId: string, project = PROJECT) {
  return service.publish({
    userId: USER,
    mavlyProjectId: project,
    totalumProjectId: project,
    label: 'MavTube video site',
    operationId,
    attachSubdomain: true,
  });
}

// ---------------------------------------------------------------------------
// Project lifecycle
// ---------------------------------------------------------------------------

test('first publish creates exactly one Vercel project and one deployment', async () => {
  const h = createHarness();
  const result = await publish(h.service, 'op-1');
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.status, 'building');
  assert.equal(result.duplicate, false);
  assert.equal(h.vercel.projects.size, 1);
  assert.equal(h.repo.mappings.length, 1);
  assert.equal(h.repo.deployments.length, 1);
  assert.equal(h.repo.deployments[0]!.state, 'building');

  const expectedName = buildVercelProjectName('mavly', 'MavTube video site', USER, PROJECT);
  assert.equal(h.repo.mappings[0]!.vercel_project_name, expectedName);
  assert.equal(h.vercel.projects.has(expectedName), true);
});

test('repeating the same publish operation is idempotent', async () => {
  const h = createHarness();
  await publish(h.service, 'op-1');
  const replay = await publish(h.service, 'op-1');
  assert.equal(replay.ok, true);
  if (!replay.ok) return;
  assert.equal(replay.duplicate, true);
  assert.equal(h.repo.deployments.length, 1);
  assert.equal(h.sourceCalls(), 1);
});

test('a repeated click while a deployment is active does not create another deployment', async () => {
  const h = createHarness();
  await publish(h.service, 'op-1');
  const second = await publish(h.service, 'op-2');
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.duplicate, true);
  assert.equal(h.repo.deployments.length, 1);
});

test('two websites from one user get two different Vercel projects', async () => {
  const h = createHarness();
  const first = await publish(h.service, 'op-a', PROJECT);
  assert.equal(first.ok, true);
  if (first.ok) await h.service.refreshStatus({ userId: USER, mavlyProjectId: PROJECT });
  h.vercel.readyState = 'READY';

  const second = await publish(h.service, 'op-b', OTHER_PROJECT);
  assert.equal(second.ok, true);
  assert.equal(h.vercel.projects.size, 2);
  const ids = h.repo.mappings.map((row) => row.vercel_project_id);
  assert.equal(new Set(ids).size, 2);
});

test('an ambiguous project-create outcome is reconciled instead of duplicated', async () => {
  const h = createHarness();
  h.vercel.materializeOnCreate = true;
  const result = await publish(h.service, 'op-reconcile');
  assert.equal(result.ok, true);
  assert.equal(h.vercel.projects.size, 1);
  assert.equal(h.repo.mappings.length, 1);
});

test('an existing project mapping is reused for later publishes', async () => {
  const h = createHarness();
  await publish(h.service, 'op-1');
  h.vercel.readyState = 'READY';
  const ready = await h.service.refreshStatus({ userId: USER, mavlyProjectId: PROJECT });
  assert.equal(ready.ok && ready.status, 'published');

  h.vercel.readyState = 'BUILDING';
  const next = await publish(h.service, 'op-2');
  assert.equal(next.ok, true);
  assert.equal(h.vercel.projects.size, 1);
  assert.equal(h.repo.mappings.length, 1);
  assert.equal(h.repo.deployments.length, 2);
});

test('another owner cannot claim an existing customer hostname', async () => {
  const h = createHarness();
  await publish(h.service, 'op-1', PROJECT);
  const ownDomain = h.repo.domains[0]!;

  // Simulate a second owner's project, then try to take the first hostname.
  await h.repo.insertProjectMapping({
    mavly_project_id: OTHER_PROJECT,
    mavly_owner_id: OTHER_USER,
    vercel_project_id: 'prj_other',
    vercel_project_name: 'mavly-other',
    vercel_team_id: 'team_test',
    framework: null,
    production_domain: null,
    vercel_project_url: null,
    latest_successful_deployment_id: null,
    deployment_status: 'not_published',
  });

  const stolen = await h.service.attachCustomDomain({
    userId: OTHER_USER,
    mavlyProjectId: OTHER_PROJECT,
    hostname: ownDomain.hostname,
  });
  assert.equal(stolen.ok, false);
  if (stolen.ok) return;
  assert.equal(stolen.code, 'HOSTNAME_TAKEN');
});

// ---------------------------------------------------------------------------
// File deployment
// ---------------------------------------------------------------------------

test('file digests are SHA1 and secrets are excluded', () => {
  const files = [
    { path: 'index.html', content: Buffer.from('hello') },
    { path: '.env', content: Buffer.from('SECRET=1') },
    { path: '.env.local', content: Buffer.from('SECRET=2') },
    { path: 'certs/key.pem', content: Buffer.from('PRIVATE') },
  ];
  const result = buildFileManifest(files, { maxFileSizeBytes: 1024 });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(
    result.manifest.files.map((file) => file.file),
    ['index.html']
  );
  assert.equal(
    result.manifest.files[0]!.sha,
    'aaf4c61ddcc5e8a2dabede0f3b482cd9aea9434d'
  );
  assert.equal(result.manifest.files[0]!.size, 5);
  assert.deepEqual(result.manifest.omitted.sort(), ['.env', '.env.local', 'certs/key.pem']);
});

test('unsafe and duplicate paths fail the manifest', () => {
  const unsafe = buildFileManifest(
    [{ path: '../secret', content: Buffer.from('x') }],
    { maxFileSizeBytes: 1024 }
  );
  assert.equal(unsafe.ok, false);

  const duplicate = buildFileManifest(
    [
      { path: 'a.txt', content: Buffer.from('a') },
      { path: 'a.txt', content: Buffer.from('b') },
    ],
    { maxFileSizeBytes: 1024 }
  );
  assert.equal(duplicate.ok, false);
});

test('partial uploads never produce a successful deployment', async () => {
  const h = createHarness();
  const sha = await import('node:crypto');
  h.vercel.failUploadSha = sha
    .createHash('sha1')
    .update(SOURCE.files[2]!.content)
    .digest('hex');

  const result = await publish(h.service, 'op-upload-fail');
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'FILE_UPLOAD_FAILED');
  assert.equal(h.repo.deployments[0]!.state, 'failed');
  assert.equal(h.vercel.deployments.size, 0);
});

test('incomplete file synchronization prevents deployment', async () => {
  const vercel = new FakeVercel();
  const repo = new MemoryRepo();
  const service = new VercelDeploymentService({
    config: VERCEL_CONFIG,
    vercel: vercel as unknown as DeploymentVercelClient,
    repo: repo as unknown as DeploymentRepository,
    loadSource: async () => ({
      ok: false,
      code: 'FILES_INCOMPLETE',
      message: 'The generated file tree is incomplete.',
    }),
  });
  const result = await publish(service, 'op-incomplete');
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'FILES_INCOMPLETE');
  assert.equal(vercel.deployments.size, 0);
});

test('framework detection selects correct build settings', () => {
  const vite = detectFramework(
    new Map([
      ['package.json', SOURCE.files[0]!.content],
      ['index.html', SOURCE.files[1]!.content],
    ])
  );
  assert.equal(vite.ok, true);
  if (!vite.ok) return;
  assert.equal(vite.config.framework, 'vite');
  assert.equal(vite.config.outputDirectory, 'dist');
  assert.equal(vite.config.buildCommand, 'npm run build');

  const next = detectFramework(
    new Map([
      [
        'package.json',
        Buffer.from(JSON.stringify({ dependencies: { next: '^15' }, scripts: { build: 'next build' } })),
      ],
    ])
  );
  assert.equal(next.ok, true);
  if (!next.ok) return;
  assert.equal(next.config.framework, 'nextjs');
  assert.equal(next.config.outputDirectory, '.next');
});

test('an unsupported framework fails clearly', () => {
  const result = detectFramework(
    new Map([
      [
        'package.json',
        Buffer.from(JSON.stringify({ dependencies: { gatsby: '^5' }, scripts: { build: 'gatsby build' } })),
      ],
    ])
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'UNSUPPORTED_FRAMEWORK');
});

// ---------------------------------------------------------------------------
// Deployment lifecycle
// ---------------------------------------------------------------------------

test('a READY deployment becomes published with a production URL', async () => {
  const h = createHarness();
  await publish(h.service, 'op-1');
  h.vercel.readyState = 'READY';
  const status = await h.service.refreshStatus({ userId: USER, mavlyProjectId: PROJECT });
  assert.equal(status.ok, true);
  if (!status.ok) return;
  assert.equal(status.status, 'published');
  assert.equal(status.productionUrl, `https://${PROJECT}.sites.test`);
  assert.equal(h.repo.deployments[0]!.is_current_production, true);
  assert.equal(h.repo.mappings[0]!.deployment_status, 'published');
});

test('a failed deployment preserves the previous production version', async () => {
  const h = createHarness();
  await publish(h.service, 'op-1');
  h.vercel.readyState = 'READY';
  await h.service.refreshStatus({ userId: USER, mavlyProjectId: PROJECT });
  const firstDeploymentId = h.repo.deployments[0]!.vercel_deployment_id;

  h.vercel.readyState = 'BUILDING';
  await publish(h.service, 'op-2');
  h.vercel.readyState = 'ERROR';
  const failed = await h.service.refreshStatus({ userId: USER, mavlyProjectId: PROJECT });
  assert.equal(failed.ok, true);
  if (!failed.ok) return;
  assert.equal(failed.status, 'failed');
  assert.equal(failed.productionUrl, `https://${PROJECT}.sites.test`);
  assert.equal(h.repo.mappings[0]!.latest_successful_deployment_id, firstDeploymentId);
  const last = h.repo.mavlyUpdates[h.repo.mavlyUpdates.length - 1]!;
  assert.equal(last.last_build_error !== null, true);
});

test('rollback returns to a verified successful deployment', async () => {
  const h = createHarness();
  await publish(h.service, 'op-1');
  h.vercel.readyState = 'READY';
  await h.service.refreshStatus({ userId: USER, mavlyProjectId: PROJECT });
  const firstDeploymentId = h.repo.deployments[0]!.vercel_deployment_id!;

  h.vercel.readyState = 'BUILDING';
  await publish(h.service, 'op-2');
  h.vercel.readyState = 'READY';
  await h.service.refreshStatus({ userId: USER, mavlyProjectId: PROJECT });

  const rollback = await h.service.rollback({
    userId: USER,
    mavlyProjectId: PROJECT,
    vercelDeploymentId: firstDeploymentId,
  });
  assert.equal(rollback.ok, true);
  assert.equal(h.vercel.rollbacks.length, 1);
  assert.equal(h.vercel.rollbacks[0]!.deploymentId, firstDeploymentId);
  assert.equal(h.repo.mappings[0]!.latest_successful_deployment_id, firstDeploymentId);
});

// ---------------------------------------------------------------------------
// Domains
// ---------------------------------------------------------------------------

test('the Mavly subdomain maps to the correct project and activates after READY', async () => {
  const h = createHarness();
  await publish(h.service, 'op-1');
  const subdomain = subdomainForProject(PROJECT, 'sites.test');
  assert.equal(subdomain.ok && subdomain.hostname, 'mavtube.sites.test');
  const pending = h.repo.domains[0]!;
  assert.equal(pending.vercel_project_id, h.repo.mappings[0]!.vercel_project_id);
  assert.equal(pending.verification_state, 'deployment_pending');
  h.vercel.readyState = 'READY';
  await h.service.refreshStatus({ userId: USER, mavlyProjectId: PROJECT });
  const domain = h.repo.domains[0]!;
  assert.equal(domain.hostname, 'mavtube.sites.test');
  assert.equal(domain.vercel_project_id, h.repo.mappings[0]!.vercel_project_id);
  assert.equal(domain.verification_state, 'active');
});

test('a duplicate hostname is rejected for another website', async () => {
  const h = createHarness();
  await publish(h.service, 'op-1', PROJECT);
  h.vercel.readyState = 'READY';
  await h.service.refreshStatus({ userId: USER, mavlyProjectId: PROJECT });
  await publish(h.service, 'op-2', OTHER_PROJECT);
  h.vercel.readyState = 'READY';
  await h.service.refreshStatus({ userId: USER, mavlyProjectId: OTHER_PROJECT });

  const stolen = await h.service.attachCustomDomain({
    userId: USER,
    mavlyProjectId: OTHER_PROJECT,
    hostname: 'shared.example.com',
  });
  assert.equal(stolen.ok, true);

  const conflict = await h.service.attachCustomDomain({
    userId: USER,
    mavlyProjectId: PROJECT,
    hostname: 'shared.example.com',
  });
  assert.equal(conflict.ok, false);
  if (conflict.ok) return;
  assert.equal(conflict.code, 'HOSTNAME_TAKEN');
});

test('a custom domain cannot be a Mavly-owned hostname', async () => {
  const h = createHarness();
  const result = await h.service.attachCustomDomain({
    userId: USER,
    mavlyProjectId: PROJECT,
    hostname: 'www.mavly.xyz',
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'INVALID_DOMAIN');
});

// ---------------------------------------------------------------------------
// Safe defaults
// ---------------------------------------------------------------------------

test('publishing is blocked while the feature flag is off', async () => {
  const vercel = new FakeVercel();
  const repo = new MemoryRepo();
  const service = new VercelDeploymentService({
    config: resolveVercelConfig({}),
    vercel: vercel as unknown as DeploymentVercelClient,
    repo: repo as unknown as DeploymentRepository,
    loadSource: async () => ({ ok: true, source: SOURCE }),
  });
  const result = await publish(service, 'op-disabled');
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'CUSTOMER_DEPLOYMENTS_DISABLED');
  assert.equal(vercel.projects.size, 0);
});

test('publish does not call any Totalum production deploy endpoint', async () => {
  // The service has no Totalum dependency at all: generation runs through the
  // injected source loader, and every production action goes to Vercel.
  const h = createHarness();
  const result = await publish(h.service, 'op-no-totalum');
  assert.equal(result.ok, true);
  assert.equal(h.sourceCalls(), 1);
  assert.equal(h.vercel.deployments.size, 1);
});

test('omission rules keep local and credential files out of deployments', () => {
  for (const path of [
    '.env',
    '.env.production',
    'id_rsa',
    'deploy.key',
    'node_modules/react/index.js',
    'dist/index.html',
    '.git/config',
  ]) {
    assert.notEqual(omissionReason(path), null, `${path} must be omitted`);
  }
  assert.equal(omissionReason('src/App.tsx'), null);
  assert.equal(omissionReason('.env.example'), null);
});

test('a custom domain shows exact Vercel DNS records and is active only after verification and SSL', async () => {
  const h = createHarness();
  await publish(h.service, 'op-1');
  h.vercel.readyState = 'READY';
  await h.service.refreshStatus({ userId: USER, mavlyProjectId: PROJECT });

  h.vercel.domainVerified = false;
  h.vercel.domainVerification = [
    {
      type: 'TXT',
      domain: '_vercel.www.viralagent.one',
      value: 'vc-domain-verify=abc123',
      reason: 'Domain ownership verification',
    },
  ];
  h.vercel.domainConfig = {
    cnames: ['old-target.example'],
    misconfigured: true,
    recommendedCNAME: [{ rank: 1, value: 'custom.vercel-dns.com' }],
  };
  const attached = await h.service.attachCustomDomain({
    userId: USER,
    mavlyProjectId: PROJECT,
    hostname: 'www.viralagent.one',
  });
  assert.equal(attached.ok, true);
  if (!attached.ok) return;
  assert.equal(attached.domain.active, false);
  assert.equal(attached.domain.verificationState, 'ownership_verification_pending');
  assert.deepEqual(
    attached.domain.dnsInstructions.map((item) => [item.type, item.name, item.value]),
    [
      ['CNAME', 'www.viralagent.one', 'custom.vercel-dns.com'],
      ['TXT', '_vercel.www.viralagent.one', 'vc-domain-verify=abc123'],
    ]
  );

  const pendingOverview = await h.service.getDomainsOverview({
    userId: USER,
    mavlyProjectId: PROJECT,
  });
  assert.equal(pendingOverview.ok, true);
  if (!pendingOverview.ok) return;
  assert.equal(pendingOverview.overview.productionUrl, `https://${PROJECT}.sites.test`);
  const pendingCustom = pendingOverview.overview.domains.find(
    (domain) => domain.hostname === 'www.viralagent.one'
  );
  assert.equal(pendingCustom?.active, false);

  h.vercel.domainVerified = true;
  h.vercel.domainConfig = {
    cnames: ['custom.vercel-dns.com'],
    configuredBy: 'CNAME',
    misconfigured: false,
    recommendedCNAME: [{ rank: 1, value: 'custom.vercel-dns.com' }],
  };
  const verified = await h.service.refreshDomain({
    userId: USER,
    mavlyProjectId: PROJECT,
    hostname: 'www.viralagent.one',
  });
  assert.equal(verified.ok, true);
  if (!verified.ok) return;
  assert.equal(verified.domain.active, true);
  assert.equal(verified.domain.verificationState, 'active');
  assert.equal(verified.domain.isPrimary, true);
  const activeOverview = await h.service.getDomainsOverview({
    userId: USER,
    mavlyProjectId: PROJECT,
  });
  assert.equal(activeOverview.ok, true);
  if (!activeOverview.ok) return;
  assert.equal(activeOverview.overview.productionUrl, 'https://www.viralagent.one');
  const lastUpdate = h.repo.mavlyUpdates[h.repo.mavlyUpdates.length - 1]!;
  assert.equal(lastUpdate.production_url, 'https://www.viralagent.one');
});

test('https pending keeps a custom domain in SSL provisioning, not active', async () => {
  let httpsReady = false;
  const h = createHarness({ checkHttps: async () => httpsReady });
  await publish(h.service, 'op-1');
  h.vercel.readyState = 'READY';
  await h.service.refreshStatus({ userId: USER, mavlyProjectId: PROJECT });

  const attached = await h.service.attachCustomDomain({
    userId: USER,
    mavlyProjectId: PROJECT,
    hostname: 'viralagent.one',
  });
  assert.equal(attached.ok, true);
  if (!attached.ok) return;
  assert.equal(attached.domain.verificationState, 'ssl_provisioning');
  assert.equal(attached.domain.active, false);
  assert.equal(attached.domain.isPrimary, false);

  httpsReady = true;
  const verified = await h.service.refreshDomain({
    userId: USER,
    mavlyProjectId: PROJECT,
    hostname: 'viralagent.one',
  });
  assert.equal(verified.ok, true);
  if (!verified.ok) return;
  assert.equal(verified.domain.verificationState, 'active');
  assert.equal(verified.domain.active, true);
  assert.equal(verified.domain.isPrimary, true);
});

test('removing an active custom domain promotes the Mavly subdomain again', async () => {
  const h = createHarness();
  await publish(h.service, 'op-1');
  h.vercel.readyState = 'READY';
  await h.service.refreshStatus({ userId: USER, mavlyProjectId: PROJECT });
  const attached = await h.service.attachCustomDomain({
    userId: USER,
    mavlyProjectId: PROJECT,
    hostname: 'app.viralagent.one',
  });
  assert.equal(attached.ok, true);
  if (!attached.ok) return;
  assert.equal(attached.domain.isPrimary, true);

  const removed = await h.service.removeDomain({
    userId: USER,
    mavlyProjectId: PROJECT,
    hostname: 'app.viralagent.one',
  });
  assert.equal(removed.ok, true);
  const overview = await h.service.getDomainsOverview({
    userId: USER,
    mavlyProjectId: PROJECT,
  });
  assert.equal(overview.ok, true);
  if (!overview.ok) return;
  assert.equal(overview.overview.productionUrl, `https://${PROJECT}.sites.test`);
  const subdomain = overview.overview.domains.find(
    (domain) => domain.domainType === 'mavly_subdomain'
  );
  assert.equal(subdomain?.isPrimary, true);
});

test('overview hides production URL before READY and disabled flag never calls providers', async () => {
  const h = createHarness();
  await publish(h.service, 'op-1');
  const buildingOverview = await h.service.getDomainsOverview({
    userId: USER,
    mavlyProjectId: PROJECT,
  });
  assert.equal(buildingOverview.ok, true);
  if (!buildingOverview.ok) return;
  assert.equal(buildingOverview.overview.hostingState, 'building');
  assert.equal(buildingOverview.overview.productionUrl, null);

  const disabled = new VercelDeploymentService({
    config: resolveVercelConfig({
      VERCEL_TOKEN: 'test-token',
      VERCEL_TEAM_ID: 'team_test',
      VERCEL_CUSTOMER_DEPLOYMENTS_ENABLED: 'false',
    }),
    vercel: h.vercel as unknown as DeploymentVercelClient,
    repo: h.repo as unknown as DeploymentRepository,
    loadSource: async () => ({
      ok: false,
      code: 'DISABLED',
      message: 'Disabled in this test.',
    }),
  });
  const disabledOverview = await disabled.getDomainsOverview({
    userId: USER,
    mavlyProjectId: PROJECT,
  });
  assert.equal(disabledOverview.ok, true);
  if (!disabledOverview.ok) return;
  assert.equal(disabledOverview.overview.enabled, false);
  const blocked = await disabled.attachCustomDomain({
    userId: USER,
    mavlyProjectId: PROJECT,
    hostname: 'blocked.example.com',
  });
  assert.equal(blocked.ok, false);
  if (blocked.ok) return;
  assert.equal(blocked.code, 'CUSTOMER_DEPLOYMENTS_DISABLED');
});
