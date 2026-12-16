import { Router, type NextFunction, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getOwnedProjectFromDb,
  getSupabaseAdminClient,
  verifySupabaseRequestUser,
  type TotalumProjectRecord,
  type VerifiedSupabaseUser,
} from '../supabaseAdmin.ts';
import type { ServerConfig } from '../config.ts';
import { isValidTotalumProjectId } from '../config.ts';
import { createTotalumSourceAdapter, loadTotalumSource } from '../vercel/totalumSource.ts';
import { VercelClient } from '../vercel/vercelClient.ts';
import { VercelRepository } from '../vercel/vercelRepository.ts';
import { VercelDeploymentService } from '../vercel/vercelDeploymentService.ts';
import { GitHubClient } from '../github/githubClient.ts';
import { GitHubTokenProvider } from '../github/githubAppAuth.ts';
import { GitHubRepository } from '../github/githubRepository.ts';
import {
  GitHubVersionControlService,
  type GitHubServiceDeps,
} from '../github/githubService.ts';
import { materializeCommit, type SyncClient } from '../github/githubSourceSync.ts';
import { requireEntitlement } from '../entitlements/guards.ts';
import { createHmac, timingSafeEqual } from 'node:crypto';

interface GitHubRequest extends Request {
  verifiedUser?: VerifiedSupabaseUser;
  supabaseAdmin?: SupabaseClient;
  ownedProject?: TotalumProjectRecord;
}

const MUTATION_WINDOW_MS = 60_000;
const MUTATION_MAX = 30;
const buckets = new Map<string, { count: number; resetAt: number }>();

function allowMutation(userId: string): boolean {
  const now = Date.now();
  const bucket = buckets.get(userId);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(userId, { count: 1, resetAt: now + MUTATION_WINDOW_MS });
    return true;
  }
  if (bucket.count >= MUTATION_MAX) return false;
  bucket.count += 1;
  return true;
}

function sendError(
  res: Response,
  status: number,
  errorCode: string,
  errorMessage: string,
  errorDetails?: unknown
): void {
  res.status(status).json({
    errors: {
      errorCode,
      errorMessage,
      ...(errorDetails !== undefined ? { errorDetails } : {}),
    },
    data: null,
  });
}

/** Signed state ties the GitHub install callback to one Mavly user. */
function createOAuthState(userId: string, secret: string): string {
  const issuedAt = Date.now().toString(36);
  const payload = `${userId}.${issuedAt}`;
  const signature = createHmac('sha256', secret).update(payload).digest('hex');
  return Buffer.from(`${payload}.${signature}`).toString('base64url');
}

function verifyOAuthState(
  state: string,
  secret: string
): { userId: string } | null {
  try {
    const decoded = Buffer.from(state, 'base64url').toString('utf8');
    const [userId, issuedAt, signature] = decoded.split('.');
    if (!userId || !issuedAt || !signature) return null;
    const expected = createHmac('sha256', secret)
      .update(`${userId}.${issuedAt}`)
      .digest('hex');
    if (
      signature.length !== expected.length ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    ) {
      return null;
    }
    const age = Date.now() - parseInt(issuedAt, 36);
    if (!Number.isFinite(age) || age < 0 || age > 15 * 60_000) {
      return null;
    }
    return { userId };
  } catch {
    return null;
  }
}

export function createGitHubRouter(config: ServerConfig): Router {
  const router = Router();
  const tokens = new GitHubTokenProvider(config.github);

  const githubRepoFor = (client: SupabaseClient) => new GitHubRepository(client);

  const buildServiceFor = (
    supabase: SupabaseClient,
    userId: string,
    projectId: string
  ): {
    service: GitHubVersionControlService;
    githubRepo: GitHubRepository;
    vercelRepo: VercelRepository;
    vercelService: VercelDeploymentService;
  } => {
    const githubRepo = githubRepoFor(supabase);
    const vercelRepo = new VercelRepository(supabase);
    const githubClient = new GitHubClient(config.github, tokens);

    const vercelService = new VercelDeploymentService({
      config: config.vercel,
      vercel: new VercelClient(config.vercel),
      repo: vercelRepo,
      loadSource: (totalumProjectId) =>
        loadTotalumSource(createTotalumSourceAdapter(config, totalumProjectId), {
          concurrency: config.vercel.maxConcurrentUploads,
          maxFileSizeBytes: config.vercel.maxFileSizeBytes,
        }),
      loadSourceForCommit: async (commitSha) => {
        const mapping = await githubRepo.findRepoMapping(projectId, userId);
        if (!mapping) {
          return {
            ok: false,
            code: 'GITHUB_REPOSITORY_NOT_CONNECTED',
            message: 'Connect a GitHub repository for this website first.',
          };
        }
        const materialized = await materializeCommit({
          client: githubClient as unknown as SyncClient,
          repo: {
            installationId: mapping.installation_id,
            owner: mapping.repository_owner,
            repo: mapping.repository_name,
            branch: mapping.default_branch,
          },
          commitSha,
        });
        if (!materialized.ok) {
          return { ok: false, code: materialized.code, message: materialized.message };
        }
        return {
          ok: true,
          source: {
            files: materialized.files,
            commitSha,
            omittedPaths: [],
            treeFiles: materialized.files.length,
          },
        };
      },
    });

    const deps: GitHubServiceDeps = {
      config: config.github,
      client: githubClient,
      repo: githubRepo,
      loadSource: (totalumProjectId) =>
        loadTotalumSource(createTotalumSourceAdapter(config, totalumProjectId), {
          concurrency: config.vercel.maxConcurrentUploads,
          maxFileSizeBytes: config.vercel.maxFileSizeBytes,
        }),
      vercel: vercelService,
      vercelRepo,
    };

    return {
      service: new GitHubVersionControlService(deps),
      githubRepo,
      vercelRepo,
      vercelService,
    };
  };

  const buildService = (req: GitHubRequest, projectId: string) =>
    buildServiceFor(req.supabaseAdmin!, req.verifiedUser!.id, projectId);

  const requireSupabaseAuth = async (
    req: GitHubRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }
    req.verifiedUser = auth.user;
    req.supabaseAdmin = auth.client;
    next();
  };

  const requireOwnedProject = async (
    req: GitHubRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    const rawId = req.params.projectId;
    const projectId = typeof rawId === 'string' ? rawId.trim() : '';
    if (!isValidTotalumProjectId(projectId)) {
      sendError(res, 400, 'INVALID_PROJECT_ID', 'Invalid project id.');
      return;
    }
    const owned = await getOwnedProjectFromDb(
      req.supabaseAdmin!,
      projectId,
      req.verifiedUser!.id,
      config.hmacSecret
    );
    if (!owned) {
      sendError(
        res,
        404,
        'PROJECT_NOT_FOUND',
        'Project not found or you do not have access to it.'
      );
      return;
    }
    req.ownedProject = owned;
    next();
  };

  const requireMutation = (
    req: GitHubRequest,
    res: Response,
    next: NextFunction
  ): void => {
    if (!allowMutation(req.verifiedUser!.id)) {
      sendError(res, 429, 'RATE_LIMITED', 'Too many changes. Try again in a minute.');
      return;
    }
    next();
  };

  /**
   * GitHub redirects the browser here after installation. The request has no
   * Mavly Authorization header, so the short-lived signed state identifies the
   * user and a service-role client performs the write.
   */
  router.get('/callback', async (req: GitHubRequest, res) => {
    const installationId =
      typeof req.query.installation_id === 'string'
        ? req.query.installation_id
        : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const verifiedState = verifyOAuthState(state, config.hmacSecret);
    if (!verifiedState) {
      sendError(res, 400, 'INVALID_GITHUB_STATE', 'The GitHub connection request expired.');
      return;
    }
    if (!installationId) {
      sendError(res, 400, 'INVALID_INSTALLATION', 'GitHub returned no installation.');
      return;
    }
    const { client } = getSupabaseAdminClient(config);
    if (!client) {
      sendError(res, 503, 'GITHUB_UNAVAILABLE', 'GitHub connection could not be stored.');
      return;
    }
    const { service } = buildServiceFor(client, verifiedState.userId, '');
    const result = await service.connect({
      userId: verifiedState.userId,
      installationId,
    });
    if (!result.ok) {
      sendError(res, result.status, result.code, result.message);
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(
      '<!doctype html><html><body style="font-family:system-ui;padding:40px">' +
        '<h1>GitHub connected</h1><p>You can close this window and return to Mavly.</p>' +
        '</body></html>'
    );
  });

  router.use(requireSupabaseAuth);
  router.use(requireEntitlement('github.integration'));

  // The install URL carries a signed state that binds the callback to this user.
  router.get('/install-url', (req: GitHubRequest, res) => {
    if (!config.github.enabled) {
      sendError(
        res,
        503,
        'GITHUB_VERSION_CONTROL_DISABLED',
        'GitHub version control is not enabled yet.'
      );
      return;
    }
    const state = createOAuthState(req.verifiedUser!.id, config.hmacSecret);
    res.json({
      errors: null,
      data: {
        url: `https://github.com/apps/${encodeURIComponent(
          config.github.appSlug || 'mavly'
        )}/installations/new?state=${encodeURIComponent(state)}`,
        state,
      },
    });
  });

  router.post('/connect', requireMutation, async (req: GitHubRequest, res) => {
    const installationId =
      typeof (req.body ?? {}).installationId === 'string'
        ? (req.body as Record<string, unknown>).installationId as string
        : '';
    const { service } = buildService(req, '');
    const result = await service.connect({
      userId: req.verifiedUser!.id,
      installationId,
    });
    if (!result.ok) {
      sendError(res, result.status, result.code, result.message, result.details);
      return;
    }
    res.json({
      errors: null,
      data: {
        connected: true,
        accountLogin: result.accountLogin,
        accountType: result.accountType,
      },
    });
  });

  router.delete('/connect', async (req: GitHubRequest, res) => {
    const { service } = buildService(req, '');
    const result = await service.disconnect(req.verifiedUser!.id);
    if (!result.ok) {
      sendError(res, result.status, result.code, result.message);
      return;
    }
    res.json({ errors: null, data: { disconnected: true } });
  });

  router.get('/projects/:projectId/status', requireOwnedProject, async (req: GitHubRequest, res) => {
    const { service } = buildService(req, req.ownedProject!.project_id);
    const status = await service.status(
      req.verifiedUser!.id,
      req.ownedProject!.project_id
    );
    res.json({ errors: null, data: status });
  });

  router.post(
    '/projects/:projectId/repository',
    requireOwnedProject,
    requireMutation,
    async (req: GitHubRequest, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const projectId = req.ownedProject!.project_id;
      const { service } = buildService(req, projectId);
      const result = await service.createRepository({
        userId: req.verifiedUser!.id,
        projectId,
        owner: typeof body.owner === 'string' ? body.owner : undefined,
        ownerType:
          body.ownerType === 'Organization' || body.ownerType === 'User'
            ? body.ownerType
            : undefined,
        repositoryName:
          typeof body.repositoryName === 'string' ? body.repositoryName : undefined,
        operationId:
          typeof body.operationId === 'string' && body.operationId.trim()
            ? body.operationId.trim().slice(0, 120)
            : `repo-${projectId}`,
      });
      if (!result.ok) {
        sendError(res, result.status, result.code, result.message, result.details);
        return;
      }
      res.status(result.duplicate ? 200 : 201).json({
        errors: null,
        data: {
          repository: {
            repositoryId: result.repository.repository_id,
            owner: result.repository.repository_owner,
            name: result.repository.repository_name,
            url: result.repository.repository_url,
            defaultBranch: result.repository.default_branch,
          },
          commitSha: result.commitSha,
          duplicate: result.duplicate,
        },
      });
    }
  );

  router.delete(
    '/projects/:projectId/repository',
    requireOwnedProject,
    requireMutation,
    async (req: GitHubRequest, res) => {
      const projectId = req.ownedProject!.project_id;
      const { service, githubRepo } = buildService(req, projectId);
      void service;
      const mapping = await githubRepo.findRepoMapping(projectId, req.verifiedUser!.id);
      if (!mapping) {
        sendError(res, 404, 'GITHUB_REPOSITORY_NOT_CONNECTED', 'No repository is connected.');
        return;
      }
      // Only the Mavly mapping is removed. The customer's repository is kept.
      await githubRepo.deleteRepoMapping(mapping.id);
      res.json({ errors: null, data: { disconnected: true, repositoryKept: true } });
    }
  );

  router.post(
    '/projects/:projectId/sync',
    requireOwnedProject,
    requireMutation,
    async (req: GitHubRequest, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const projectId = req.ownedProject!.project_id;
      const { service } = buildService(req, projectId);
      const result = await service.sync({
        userId: req.verifiedUser!.id,
        projectId,
        operationId:
          typeof body.operationId === 'string' && body.operationId.trim()
            ? body.operationId.trim().slice(0, 120)
            : `sync-${Date.now()}`,
        generationOperationId:
          typeof body.generationOperationId === 'string'
            ? body.generationOperationId
            : null,
        message: typeof body.message === 'string' ? body.message : undefined,
        operationType:
          body.operationType === 'editor_update' ? 'editor_update' : 'generation_update',
      });
      if (!result.ok) {
        sendError(res, result.status, result.code, result.message, result.details);
        return;
      }
      res.json({ errors: null, data: result });
    }
  );

  router.get(
    '/projects/:projectId/versions',
    requireOwnedProject,
    async (req: GitHubRequest, res) => {
      const page = Number(req.query.page ?? 1);
      const perPage = Number(req.query.perPage ?? 20);
      const { service } = buildService(req, req.ownedProject!.project_id);
      const result = await service.history({
        userId: req.verifiedUser!.id,
        projectId: req.ownedProject!.project_id,
        page: Number.isInteger(page) ? page : 1,
        perPage: Number.isInteger(perPage) ? perPage : 20,
      });
      if (!result.ok) {
        sendError(res, result.status, result.code, result.message);
        return;
      }
      res.json({ errors: null, data: result });
    }
  );

  router.get(
    '/projects/:projectId/versions/:commitSha',
    requireOwnedProject,
    async (req: GitHubRequest, res) => {
      const commitSha = typeof req.params.commitSha === 'string' ? req.params.commitSha : '';
      if (!/^[0-9a-f]{7,40}$/i.test(commitSha)) {
        sendError(res, 400, 'INVALID_COMMIT', 'Invalid commit id.');
        return;
      }
      const { service } = buildService(req, req.ownedProject!.project_id);
      const result = await service.commitDetail({
        userId: req.verifiedUser!.id,
        projectId: req.ownedProject!.project_id,
        commitSha,
      });
      if (!result.ok) {
        sendError(res, result.status, result.code, result.message);
        return;
      }
      res.json({ errors: null, data: result });
    }
  );

  router.get(
    '/projects/:projectId/compare',
    requireOwnedProject,
    async (req: GitHubRequest, res) => {
      const base = typeof req.query.base === 'string' ? req.query.base : '';
      const head = typeof req.query.head === 'string' ? req.query.head : '';
      if (!/^[0-9a-f]{7,40}$/i.test(base) || !/^[0-9a-f]{7,40}$/i.test(head)) {
        sendError(res, 400, 'INVALID_COMMIT', 'Two valid commit ids are required.');
        return;
      }
      const { service } = buildService(req, req.ownedProject!.project_id);
      const result = await service.compare({
        userId: req.verifiedUser!.id,
        projectId: req.ownedProject!.project_id,
        base,
        head,
      });
      if (!result.ok) {
        sendError(res, result.status, result.code, result.message);
        return;
      }
      res.json({ errors: null, data: result });
    }
  );

  router.post(
    '/projects/:projectId/revert',
    requireOwnedProject,
    requireMutation,
    async (req: GitHubRequest, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const commitSha = typeof body.commitSha === 'string' ? body.commitSha : '';
      if (!/^[0-9a-f]{7,40}$/i.test(commitSha)) {
        sendError(res, 400, 'INVALID_COMMIT', 'Invalid commit id.');
        return;
      }
      const { service } = buildService(req, req.ownedProject!.project_id);
      const result = await service.revert({
        userId: req.verifiedUser!.id,
        projectId: req.ownedProject!.project_id,
        commitSha,
        operationId:
          typeof body.operationId === 'string' && body.operationId.trim()
            ? body.operationId.trim().slice(0, 120)
            : `revert-${commitSha}`,
      });
      if (!result.ok) {
        sendError(res, result.status, result.code, result.message, result.details);
        return;
      }
      res.json({ errors: null, data: result });
    }
  );

  router.post(
    '/projects/:projectId/restore',
    requireOwnedProject,
    requireMutation,
    async (req: GitHubRequest, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const commitSha = typeof body.commitSha === 'string' ? body.commitSha : '';
      if (!/^[0-9a-f]{7,40}$/i.test(commitSha)) {
        sendError(res, 400, 'INVALID_COMMIT', 'Invalid commit id.');
        return;
      }
      const { service } = buildService(req, req.ownedProject!.project_id);
      const result = await service.restore({
        userId: req.verifiedUser!.id,
        projectId: req.ownedProject!.project_id,
        commitSha,
        operationId:
          typeof body.operationId === 'string' && body.operationId.trim()
            ? body.operationId.trim().slice(0, 120)
            : `restore-${commitSha}`,
      });
      if (!result.ok) {
        sendError(res, result.status, result.code, result.message, result.details);
        return;
      }
      res.json({ errors: null, data: result });
    }
  );

  router.post(
    '/projects/:projectId/deploy',
    requireOwnedProject,
    requireMutation,
    async (req: GitHubRequest, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const commitSha = typeof body.commitSha === 'string' ? body.commitSha : '';
      if (!/^[0-9a-f]{7,40}$/i.test(commitSha)) {
        sendError(res, 400, 'INVALID_COMMIT', 'Invalid commit id.');
        return;
      }
      const { service } = buildService(req, req.ownedProject!.project_id);
      const result = await service.deployCommit({
        userId: req.verifiedUser!.id,
        projectId: req.ownedProject!.project_id,
        commitSha,
        operationId:
          typeof body.operationId === 'string' && body.operationId.trim()
            ? body.operationId.trim().slice(0, 120)
            : `deploy-${commitSha}`,
      });
      if (!result.ok) {
        sendError(res, result.status, result.code, result.message, result.details);
        return;
      }
      res.status(202).json({ errors: null, data: result });
    }
  );

  router.post(
    '/projects/:projectId/rollback',
    requireOwnedProject,
    requireMutation,
    async (req: GitHubRequest, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const deploymentId =
        typeof body.deploymentId === 'string' ? body.deploymentId.trim() : '';
      if (!/^[A-Za-z0-9_-]{4,120}$/.test(deploymentId)) {
        sendError(res, 400, 'INVALID_DEPLOYMENT_ID', 'Invalid deployment id.');
        return;
      }
      const { service } = buildService(req, req.ownedProject!.project_id);
      const result = await service.productionRollback({
        userId: req.verifiedUser!.id,
        projectId: req.ownedProject!.project_id,
        targetDeploymentId: deploymentId,
        operationId:
          typeof body.operationId === 'string' && body.operationId.trim()
            ? body.operationId.trim().slice(0, 120)
            : `rollback-${deploymentId}`,
      });
      if (!result.ok) {
        sendError(res, result.status, result.code, result.message);
        return;
      }
      res.json({ errors: null, data: result });
    }
  );

  return router;
}
