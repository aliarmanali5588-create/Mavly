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
import { resolveReferralConfig } from '../server/referrals/config.ts';
import { createTotalumRouter } from '../server/routes/totalumRouter.ts';
import { TotalumHostingRepository } from '../server/totalumHosting/totalumHostingRepository.ts';
import { TotalumHostingService } from '../server/totalumHosting/totalumHostingService.ts';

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

test('style-removal: TotalumHostingService publishes natively with no injected design tokens', async () => {
  const sentBodies: unknown[] = [];
  const config: ServerConfig = {
    port: 0,
    isProd: false,
    hmacSecret: 'test-hmac-secret-that-is-long-enough-32',
    totalumApiKey: 'tlm_test_key',
    totalumBaseUrl: 'https://totalum.test/api/v1/vcaas',
    supabaseUrl: 'https://stub.supabase.co',
    supabaseAnonKey: 'stub-anon-key',
    supabaseServiceRoleKey: 'sb_secret_test_service_role_key_stub',
    supabaseAuthHookSecret: '',
    dodo: resolveDodoConfig(false),
    cloudflare: resolveCloudflareConfig({}),
    credits: resolveCreditEngineSettings({} as NodeJS.ProcessEnv),
    creditsV2: resolveCreditEngineV2Settings({} as NodeJS.ProcessEnv),
    referrals: resolveReferralConfig(false),
  };

  const repo = new TotalumHostingRepository(null);
  const service = new TotalumHostingService({
    config,
    repo,
    totalumCall: async (_cfg, endpointPath, options) => {
      sentBodies.push({ endpointPath, body: options?.body ?? null });
      return {
        ok: true,
        status: 200,
        data: {
          status: 'success',
          deploymentId: 'dep_clean_1',
          productionProjectUrl: 'https://native-site.totalum-project.com',
        } as never,
        error: null,
        rawText: '{}',
        retryAfterSeconds: null,
      };
    },
  });

  const result = await service.publish({
    userId: '11111111-1111-4111-8111-111111111111',
    mavlyProjectId: 'proj_native',
    operationId: 'op_clean_1',
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.productionUrl, 'https://native-site.totalum-project.com/');
  }
  assert.doesNotMatch(JSON.stringify(sentBodies), /mavly-design-system|designSystem/);
});

test('style-removal: vercel.json API rewrite does not collide with req.query.path', () => {
  const vercelJson = JSON.parse(
    fs.readFileSync(rootPath('vercel.json'), 'utf8')
  ) as { rewrites?: Array<{ source?: string; destination?: string }> };
  const apiRewrite = vercelJson.rewrites?.find((r) => r.destination === '/api');
  assert.ok(apiRewrite, 'Expected /api rewrite in vercel.json');
  assert.equal(apiRewrite.source, '/api/:apiRoute*');
});
