import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createApiApp } from '../server/app.ts';
import { resolveCloudflareConfig } from '../server/cloudflare/config.ts';
import {
  resolveDodoConfig,
  type ServerConfig,
} from '../server/config.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';
import { resolveCreditEngineV2Settings } from '../server/credits/v2/config.ts';
import { resolveGitHubConfig } from '../server/github/config.ts';
import { resolveReferralConfig } from '../server/referrals/config.ts';
import { createTotalumRouter } from '../server/routes/totalumRouter.ts';
import { resolveVercelConfig } from '../server/vercel/config.ts';
import type { VercelResult } from '../server/vercel/vercelClient.ts';
import {
  VercelDeploymentService,
  type DeploymentRepository,
  type DeploymentVercelClient,
} from '../server/vercel/vercelDeploymentService.ts';
import type {
  VercelDeploymentRecord,
  VercelDomainRecord,
  VercelProjectMapping,
} from '../server/vercel/vercelRepository.ts';

function rootPath(rel: string): string {
  return path.resolve(process.cwd(), rel);
}

test('style-removal: all Style Customization exclusive files are deleted', () => {
  const deletedFiles = [
    'src/components/workspace/WorkspaceStylePanel.tsx',
    'src/components/workspace/designSystemView.ts',
    'shared/designEngine.ts',
    'shared/designSystem.ts',
    'server/designSystem/repository.ts',
    'server/designSystem/sourceInjection.ts',
    'server/designSystem/previewHtml.ts',
    'scripts/design-system.test.ts',
    'scripts/preview-proxy.test.ts',
  ];

  for (const file of deletedFiles) {
    assert.equal(
      fs.existsSync(rootPath(file)),
      false,
      `Expected deleted Style Customization file to not exist: ${file}`
    );
  }
});

test('style-removal: workspace UI files contain zero Style Customization hooks or buttons', () => {
  const header = fs.readFileSync(
    rootPath('src/components/workspace/WorkspaceHeader.tsx'),
    'utf8'
  );
  assert.doesNotMatch(header, /\bPalette\b/);
  assert.doesNotMatch(header, /onOpenStylePanel/);
  assert.doesNotMatch(header, /isStyleOpen/);
  assert.doesNotMatch(header, />\s*Style\s*</);

  const workspacePage = fs.readFileSync(
    rootPath('src/components/workspace/ProjectWorkspacePage.tsx'),
    'utf8'
  );
  assert.doesNotMatch(workspacePage, /WorkspaceStylePanel/);
  assert.doesNotMatch(workspacePage, /designPreviewUrl/);
  assert.doesNotMatch(workspacePage, /designSystem/);
  assert.doesNotMatch(workspacePage, /leftView/);
  assert.doesNotMatch(workspacePage, /styleSubScreen/);

  const previewPane = fs.readFileSync(
    rootPath('src/components/workspace/WorkspacePreviewPane.tsx'),
    'utf8'
  );
  assert.doesNotMatch(previewPane, /\/api\/totalum\/design-preview/);
  assert.doesNotMatch(previewPane, /isSignedDesignPreview/);

  const workspaceApi = fs.readFileSync(
    rootPath('src/services/totalumWorkspaceApi.ts'),
    'utf8'
  );
  assert.doesNotMatch(workspaceApi, /getProjectDesignSystem/);
  assert.doesNotMatch(workspaceApi, /saveProjectDesignSystem/);
  assert.doesNotMatch(workspaceApi, /createDesignPreviewSession/);
  assert.doesNotMatch(workspaceApi, /designSystem/);
});

test('style-removal: totalumRouter registers no design-system or design-preview routes', () => {
  const config: ServerConfig = {
    port: 0,
    isProd: false,
    hmacSecret: 'test-hmac-secret-that-is-long-enough-32',
    totalumApiKey: '',
    totalumBaseUrl: '',
    supabaseUrl: 'https://stub.supabase.co',
    supabaseAnonKey: 'stub-anon-key',
    supabaseServiceRoleKey: 'sb_secret_test_service_role_key_stub',
    supabaseAuthHookSecret: '',
    dodo: resolveDodoConfig(false),
    vercel: resolveVercelConfig({}),
    github: resolveGitHubConfig({}),
    cloudflare: resolveCloudflareConfig({}),
    credits: resolveCreditEngineSettings({} as NodeJS.ProcessEnv),
    creditsV2: resolveCreditEngineV2Settings({} as NodeJS.ProcessEnv),
    referrals: resolveReferralConfig(false),
  };

  const router = createTotalumRouter(config);
  const routePaths = (router.stack ?? [])
    .map((layer) => layer.route?.path)
    .filter((p): p is string => typeof p === 'string');

  for (const routePath of routePaths) {
    assert.doesNotMatch(
      routePath,
      /design-system|design-preview/,
      `Unexpected residual style route registered: ${routePath}`
    );
  }
});

test('style-removal: decommissioned HTTP style endpoints return 404 NOT_FOUND', async () => {
  const config: ServerConfig = {
    port: 0,
    isProd: false,
    hmacSecret: 'test-hmac-secret-that-is-long-enough-32',
    totalumApiKey: '',
    totalumBaseUrl: '',
    supabaseUrl: 'https://stub.supabase.co',
    supabaseAnonKey: 'stub-anon-key',
    supabaseServiceRoleKey: 'sb_secret_test_service_role_key_stub',
    supabaseAuthHookSecret: '',
    dodo: resolveDodoConfig(false),
    vercel: resolveVercelConfig({}),
    github: resolveGitHubConfig({}),
    cloudflare: resolveCloudflareConfig({}),
    credits: resolveCreditEngineSettings({} as NodeJS.ProcessEnv),
    creditsV2: resolveCreditEngineV2Settings({} as NodeJS.ProcessEnv),
    referrals: resolveReferralConfig(false),
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url.startsWith('https://stub.supabase.co/auth/v1/user')) {
      return new Response(
        JSON.stringify({
          id: '11111111-1111-4111-8111-111111111111',
          email: 'smoke@example.com',
          aud: 'authenticated',
          role: 'authenticated',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith('https://stub.supabase.co/rest/v1/mavly_account_status')) {
      return new Response(
        JSON.stringify({
          account_status: 'active',
          suspension_reason: null,
          suspended_at: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const app = createApiApp(config);
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;

  try {
    const checks: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/totalum/projects/proj_test/design-system' },
      { method: 'PUT', path: '/api/totalum/projects/proj_test/design-system' },
      {
        method: 'POST',
        path: '/api/totalum/projects/proj_test/design-system/preview-session',
      },
      { method: 'GET', path: '/api/totalum/design-preview/proj_test' },
    ];

    for (const check of checks) {
      const res = await originalFetch(`${base}${check.path}`, {
        method: check.method,
        headers: {
          Authorization: 'Bearer test-access-token',
          'Content-Type': 'application/json',
        },
        body:
          check.method === 'PUT' || check.method === 'POST'
            ? JSON.stringify({})
            : undefined,
      });
      assert.equal(
        res.status,
        404,
        `Expected 404 for ${check.method} ${check.path}, got ${res.status}`
      );
      const json = (await res.json()) as {
        errors?: { errorCode?: string } | null;
      };
      assert.equal(json.errors?.errorCode, 'NOT_FOUND');
    }
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('style-removal: VercelDeploymentService deploys native source files with no injected design tokens', async () => {
  const uploadedContents = new Map<string, string>();
  let deployedPaths: string[] = [];

  const fakeVercel = {
    async getProject(): Promise<VercelResult<{ id: string; name: string }>> {
      return {
        ok: false,
        status: 404,
        data: null,
        error: { code: 'NOT_FOUND', message: 'not found' },
        retryAfterSeconds: null,
      };
    },
    async createProject(
      body: Record<string, unknown>
    ): Promise<VercelResult<{ id: string; name: string }>> {
      return {
        ok: true,
        status: 200,
        data: { id: 'prj_clean', name: String(body.name) },
        error: null,
        retryAfterSeconds: null,
      };
    },
    async updateProject(): Promise<VercelResult<Record<string, unknown>>> {
      return { ok: true, status: 200, data: {}, error: null, retryAfterSeconds: null };
    },
    async listProjects() {
      return {
        ok: true,
        status: 200,
        data: { projects: [] },
        error: null,
        retryAfterSeconds: null,
      };
    },
    async uploadFile(file: { content: Buffer; sha: string }) {
      uploadedContents.set(file.sha, file.content.toString('utf8'));
      return { ok: true, status: 200, data: {}, error: null, retryAfterSeconds: null };
    },
    async createDeployment(body: Record<string, unknown>) {
      const files = Array.isArray(body.files)
        ? (body.files as Array<{ file: string }>)
        : [];
      deployedPaths = files.map((f) => f.file);
      return {
        ok: true,
        status: 201,
        data: {
          id: 'dpl_clean',
          url: 'clean-site.vercel.app',
          readyState: 'READY',
        },
        error: null,
        retryAfterSeconds: null,
      };
    },
    async getDeployment() {
      return {
        ok: true,
        status: 200,
        data: {
          id: 'dpl_clean',
          url: 'clean-site.vercel.app',
          readyState: 'READY',
        },
        error: null,
        retryAfterSeconds: null,
      };
    },
    async getDeploymentEvents() {
      return { ok: true, status: 200, data: [], error: null, retryAfterSeconds: null };
    },
    async listDeployments() {
      return { ok: true, status: 200, data: { deployments: [] }, error: null, retryAfterSeconds: null };
    },
    async addProjectDomain(_projectId: string, body: Record<string, unknown>) {
      return {
        ok: true,
        status: 200,
        data: { name: String(body.name), verified: true, verification: [] },
        error: null,
        retryAfterSeconds: null,
      };
    },
    async getProjectDomain(_projectId: string, domain: string) {
      return {
        ok: true,
        status: 200,
        data: { name: domain, verified: true, verification: [] },
        error: null,
        retryAfterSeconds: null,
      };
    },
    async verifyProjectDomain(_projectId: string, domain: string) {
      return {
        ok: true,
        status: 200,
        data: { name: domain, verified: true, verification: [] },
        error: null,
        retryAfterSeconds: null,
      };
    },
    async removeProjectDomain() {
      return { ok: true, status: 200, data: {}, error: null, retryAfterSeconds: null };
    },
    async getDomainConfig() {
      return {
        ok: true,
        status: 200,
        data: { misconfigured: false },
        error: null,
        retryAfterSeconds: null,
      };
    },
    async rollbackProject() {
      return { ok: true, status: 200, data: {}, error: null, retryAfterSeconds: null };
    },
  } as unknown as DeploymentVercelClient;

  const mappings: VercelProjectMapping[] = [];
  const deployments: VercelDeploymentRecord[] = [];
  const domains: VercelDomainRecord[] = [];
  let seq = 1;
  const fakeRepo = {
    async findProjectMapping(mavlyProjectId: string, ownerId: string) {
      return (
        mappings.find(
          (m) => m.mavly_project_id === mavlyProjectId && m.mavly_owner_id === ownerId
        ) ?? null
      );
    },
    async findProjectMappingByName(name: string, ownerId: string) {
      return (
        mappings.find(
          (m) => m.vercel_project_name === name && m.mavly_owner_id === ownerId
        ) ?? null
      );
    },
    async findMappingByVercelProjectId(id: string) {
      return mappings.find((m) => m.vercel_project_id === id) ?? null;
    },
    async insertProjectMapping(
      row: Omit<VercelProjectMapping, 'id' | 'created_at' | 'updated_at'>
    ) {
      const item: VercelProjectMapping = {
        ...row,
        id: `map_${seq++}`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      mappings.push(item);
      return item;
    },
    async updateProjectMapping(id: string, patch: Partial<VercelProjectMapping>) {
      const item = mappings.find((m) => m.id === id) ?? null;
      if (item) Object.assign(item, patch);
      return item;
    },
    async findOperation(mavlyProjectId: string, operationId: string) {
      return (
        deployments.find(
          (d) => d.mavly_project_id === mavlyProjectId && d.operation_id === operationId
        ) ?? null
      );
    },
    async findDeploymentById(id: string) {
      return deployments.find((d) => d.id === id) ?? null;
    },
    async findDeploymentByVercelId(id: string) {
      return deployments.find((d) => d.vercel_deployment_id === id) ?? null;
    },
    async insertDeployment(
      row: Omit<VercelDeploymentRecord, 'id' | 'created_at' | 'updated_at'>
    ) {
      const item: VercelDeploymentRecord = {
        ...row,
        id: `dep_${seq++}`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      deployments.push(item);
      return item;
    },
    async updateDeployment(id: string, patch: Partial<VercelDeploymentRecord>) {
      const item = deployments.find((d) => d.id === id) ?? null;
      if (item) Object.assign(item, patch);
      return item;
    },
    async findLatestSuccessfulDeployment() {
      return null;
    },
    async listRecentDeployments(mavlyProjectId: string) {
      return deployments.filter((d) => d.mavly_project_id === mavlyProjectId);
    },
    async markOnlyProduction() {},
    async findDomain(hostname: string) {
      return domains.find((d) => d.hostname === hostname) ?? null;
    },
    async listDomains(mavlyProjectId: string) {
      return domains.filter((d) => d.mavly_project_id === mavlyProjectId);
    },
    async insertDomain(
      row: Omit<VercelDomainRecord, 'id' | 'created_at' | 'updated_at'>
    ) {
      const item: VercelDomainRecord = {
        ...row,
        id: `dom_${seq++}`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      domains.push(item);
      return item;
    },
    async updateDomain() {
      return null;
    },
    async deleteDomain() {},
    async clearPrimaryDomains() {},
    async updateMavlyProjectDeployment() {},
  } as unknown as DeploymentRepository;

  const originalHtml =
    '<!doctype html><html><head></head><body><h1>Native</h1></body></html>';
  const service = new VercelDeploymentService({
    config: resolveVercelConfig({
      VERCEL_TOKEN: 'test-token',
      VERCEL_TEAM_ID: 'team_test',
      VERCEL_CUSTOMER_DEPLOYMENTS_ENABLED: 'true',
      VERCEL_CUSTOMER_DOMAIN_SUFFIX: 'sites.test',
    }),
    vercel: fakeVercel,
    repo: fakeRepo,
    loadSource: async () => ({
      ok: true,
      source: {
        commitSha: 'sha_native',
        omittedPaths: [],
        treeFiles: 3,
        files: [
          {
            path: 'package.json',
            content: Buffer.from(
              JSON.stringify({
                name: 'native-site',
                scripts: { build: 'vite build' },
                dependencies: { react: '^19.0.0' },
                devDependencies: { vite: '^8.0.0' },
              })
            ),
          },
          { path: 'index.html', content: Buffer.from(originalHtml) },
          {
            path: 'src/main.tsx',
            content: Buffer.from('console.log("native");'),
          },
        ],
      },
    }),
    checkHttps: async () => true,
  });

  const result = await service.publish({
    userId: '11111111-1111-4111-8111-111111111111',
    mavlyProjectId: 'proj_native',
    totalumProjectId: 'proj_native',
    label: 'Native Site',
    operationId: 'op_clean_1',
    attachSubdomain: true,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(deployedPaths.sort(), [
    'index.html',
    'package.json',
    'src/main.tsx',
    'vercel.json',
  ]);
  for (const content of uploadedContents.values()) {
    assert.doesNotMatch(content, /mavly-design-system/);
  }
  assert.ok([...uploadedContents.values()].includes(originalHtml));
});

test('style-removal: vercel.json API rewrite does not collide with req.query.path', () => {
  const vercelJson = JSON.parse(
    fs.readFileSync(rootPath('vercel.json'), 'utf8')
  ) as { rewrites?: Array<{ source?: string; destination?: string }> };
  const apiRewrite = vercelJson.rewrites?.find((r) => r.destination === '/api');
  assert.ok(apiRewrite, 'Expected /api rewrite in vercel.json');
  assert.equal(apiRewrite.source, '/api/:apiRoute*');
});
