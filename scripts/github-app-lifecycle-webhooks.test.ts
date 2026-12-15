import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import {
  handleInstallationRepositoriesWebhook,
  handleInstallationWebhook,
  handlePushWebhook,
  handleRepositoryWebhook,
  verifyWebhookSignature,
} from '../server/github/githubWebhook.ts';
import type {
  GitHubConnectionRecord,
  GitHubProjectRepositoryRecord,
} from '../server/github/githubRepository.ts';

const USER = '11111111-1111-4111-8111-111111111111';
const INSTALLATION = '123456';

// ---------------------------------------------------------------------------
// In-memory repository stub
// ---------------------------------------------------------------------------

class StubRepo {
  connections: GitHubConnectionRecord[] = [];
  repositories: GitHubProjectRepositoryRecord[] = [];
  deliveries = new Set<string>();
  failUpdate = false;
  private nextId = 1;

  private id(prefix: string): string {
    const value = `${prefix}_${this.nextId}`;
    this.nextId += 1;
    return value;
  }

  seedConnection(installationId = INSTALLATION, status = 'connected'): GitHubConnectionRecord {
    const row: GitHubConnectionRecord = {
      id: this.id('conn'),
      user_id: USER,
      installation_id: installationId,
      account_id: '99',
      account_login: 'octo-user',
      account_type: 'User',
      connection_status: status,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.connections.push(row);
    return row;
  }

  seedMapping(
    repositoryId: string,
    projectId: string,
    installationId = INSTALLATION
  ): GitHubProjectRepositoryRecord {
    const row: GitHubProjectRepositoryRecord = {
      id: this.id('repo'),
      mavly_project_id: projectId,
      user_id: USER,
      installation_id: installationId,
      repository_id: repositoryId,
      repository_name: `repo-${repositoryId}`,
      repository_owner: 'octo-user',
      repository_url: `https://github.com/octo-user/repo-${repositoryId}`,
      default_branch: 'main',
      working_branch: 'mavly/working',
      current_commit_sha: 'a'.repeat(40),
      last_synced_commit_sha: 'a'.repeat(40),
      sync_status: 'synced',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.repositories.push(row);
    return row;
  }

  async recordWebhookDelivery(row: { delivery_id: string }): Promise<boolean> {
    if (this.deliveries.has(row.delivery_id)) return false;
    this.deliveries.add(row.delivery_id);
    return true;
  }

  async deleteWebhookDelivery(deliveryId: string): Promise<void> {
    this.deliveries.delete(deliveryId);
  }

  async updateConnectionStatusByInstallation(
    installationId: string,
    status: 'disconnected' | 'suspended'
  ): Promise<GitHubConnectionRecord[]> {
    const changed: GitHubConnectionRecord[] = [];
    for (const row of this.connections) {
      if (row.installation_id !== installationId) continue;
      row.connection_status = status;
      row.updated_at = new Date().toISOString();
      changed.push(row);
    }
    return changed;
  }

  async findRepoMappingByRepositoryId(
    repositoryId: string
  ): Promise<GitHubProjectRepositoryRecord | null> {
    return this.repositories.find((row) => row.repository_id === repositoryId) ?? null;
  }

  async findRepoMappingsByRepositoryIds(
    repositoryIds: string[]
  ): Promise<GitHubProjectRepositoryRecord[]> {
    return this.repositories.filter((row) => repositoryIds.includes(row.repository_id));
  }

  async updateRepoMapping(
    id: string,
    patch: Partial<GitHubProjectRepositoryRecord>
  ): Promise<GitHubProjectRepositoryRecord | null> {
    if (this.failUpdate) throw new Error('simulated write failure');
    const row = this.repositories.find((item) => item.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  }

  async insertSourceVersion(row: Record<string, unknown>): Promise<unknown> {
    return row;
  }
}

// ---------------------------------------------------------------------------
// installation events
// ---------------------------------------------------------------------------

test('installation.deleted marks the connection disconnected and keeps mappings', async () => {
  const repo = new StubRepo();
  const connection = repo.seedConnection();
  const mapping = repo.seedMapping('501', 'mavtube');

  const result = await handleInstallationWebhook({
    repo: repo as never,
    deliveryId: 'd-install-deleted',
    eventType: 'installation',
    payload: { action: 'deleted', installation: { id: Number(INSTALLATION) } },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.handled, true);
  assert.equal(result.reason, 'installation_deleted');
  assert.equal(connection.connection_status, 'disconnected');
  // Historical data survives: the mapping row is still there.
  assert.equal(repo.repositories.length, 1);
  assert.equal(repo.repositories[0]!.id, mapping.id);
});

test('installation.suspend marks the connection suspended', async () => {
  const repo = new StubRepo();
  const connection = repo.seedConnection();

  const result = await handleInstallationWebhook({
    repo: repo as never,
    deliveryId: 'd-install-suspend',
    eventType: 'installation',
    payload: { action: 'suspend', installation: { id: Number(INSTALLATION) } },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.handled, true);
  assert.equal(result.reason, 'installation_suspend');
  assert.equal(connection.connection_status, 'suspended');
});

test('installation with an unhandled action is ignored, not failed', async () => {
  const repo = new StubRepo();
  repo.seedConnection();

  const result = await handleInstallationWebhook({
    repo: repo as never,
    deliveryId: 'd-install-created',
    eventType: 'installation',
    payload: { action: 'created', installation: { id: Number(INSTALLATION) } },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.handled, false);
  assert.equal(result.reason, 'ignored_action:created');
});

test('installation for an unknown installation reports unknown_installation', async () => {
  const repo = new StubRepo();

  const result = await handleInstallationWebhook({
    repo: repo as never,
    deliveryId: 'd-install-unknown',
    eventType: 'installation',
    payload: { action: 'deleted', installation: { id: 999999 } },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.handled, false);
  assert.equal(result.reason, 'unknown_installation');
});

test('a duplicate installation delivery is a no-op', async () => {
  const repo = new StubRepo();
  const connection = repo.seedConnection();

  await handleInstallationWebhook({
    repo: repo as never,
    deliveryId: 'd-install-dup',
    eventType: 'installation',
    payload: { action: 'deleted', installation: { id: Number(INSTALLATION) } },
  });
  assert.equal(connection.connection_status, 'disconnected');

  // Reinstall, then replay the same delivery id: it must not re-apply.
  connection.connection_status = 'connected';
  const second = await handleInstallationWebhook({
    repo: repo as never,
    deliveryId: 'd-install-dup',
    eventType: 'installation',
    payload: { action: 'deleted', installation: { id: Number(INSTALLATION) } },
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.reason, 'duplicate_delivery');
  assert.equal(connection.connection_status, 'connected');
});

// ---------------------------------------------------------------------------
// installation_repositories events
// ---------------------------------------------------------------------------

test('installation_repositories.removed marks every affected mapping repository_removed', async () => {
  const repo = new StubRepo();
  const first = repo.seedMapping('501', 'mavtube');
  const second = repo.seedMapping('502', 'mavtube-two');
  const untouched = repo.seedMapping('503', 'mavtube-three');

  const result = await handleInstallationRepositoriesWebhook({
    repo: repo as never,
    deliveryId: 'd-repos-removed',
    eventType: 'installation_repositories',
    payload: {
      action: 'removed',
      installation: { id: Number(INSTALLATION) },
      repositories_removed: [{ id: 501 }, { id: 502 }],
    },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.handled, true);
  assert.equal(result.reason, 'repositories_removed');
  assert.equal(first.sync_status, 'repository_removed');
  assert.equal(second.sync_status, 'repository_removed');
  assert.equal(untouched.sync_status, 'synced');
  // Nothing deleted.
  assert.equal(repo.repositories.length, 3);
});

test('installation_repositories.removed refuses a mapping owned by another installation', async () => {
  const repo = new StubRepo();
  const foreign = repo.seedMapping('501', 'mavtube-foreign', '999999');
  const own = repo.seedMapping('502', 'mavtube-own', INSTALLATION);

  const result = await handleInstallationRepositoriesWebhook({
    repo: repo as never,
    deliveryId: 'd-repos-foreign',
    eventType: 'installation_repositories',
    payload: {
      action: 'removed',
      installation: { id: Number(INSTALLATION) },
      repositories_removed: [{ id: 501 }, { id: 502 }],
    },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.handled, true);
  // Only the mapping this installation owns is touched.
  assert.equal(foreign.sync_status, 'synced');
  assert.equal(own.sync_status, 'repository_removed');
});

test('installation_repositories.removed with only foreign mappings reports installation_mismatch', async () => {
  const repo = new StubRepo();
  const foreign = repo.seedMapping('501', 'mavtube-foreign', '999999');

  const result = await handleInstallationRepositoriesWebhook({
    repo: repo as never,
    deliveryId: 'd-repos-foreign-only',
    eventType: 'installation_repositories',
    payload: {
      action: 'removed',
      installation: { id: Number(INSTALLATION) },
      repositories_removed: [{ id: 501 }],
    },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.handled, false);
  assert.equal(result.reason, 'installation_mismatch');
  assert.equal(foreign.sync_status, 'synced');
});

test('installation_repositories.removed without an installation id is rejected', async () => {
  const repo = new StubRepo();
  const mapping = repo.seedMapping('501', 'mavtube');

  const result = await handleInstallationRepositoriesWebhook({
    repo: repo as never,
    deliveryId: 'd-repos-no-install',
    eventType: 'installation_repositories',
    payload: {
      action: 'removed',
      repositories_removed: [{ id: 501 }],
    },
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'INVALID_PAYLOAD');
  assert.equal(mapping.sync_status, 'synced');
});

test('installation_repositories.added never auto-connects a repository', async () => {
  const repo = new StubRepo();

  const result = await handleInstallationRepositoriesWebhook({
    repo: repo as never,
    deliveryId: 'd-repos-added',
    eventType: 'installation_repositories',
    payload: {
      action: 'added',
      installation: { id: Number(INSTALLATION) },
      repositories_added: [{ id: 601, full_name: 'octo-user/new-repo' }],
    },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.handled, false);
  assert.equal(result.reason, 'added_not_connected');
  assert.equal(repo.repositories.length, 0);
});

test('installation_repositories.removed with no matching mapping is ignored', async () => {
  const repo = new StubRepo();

  const result = await handleInstallationRepositoriesWebhook({
    repo: repo as never,
    deliveryId: 'd-repos-nomatch',
    eventType: 'installation_repositories',
    payload: {
      action: 'removed',
      installation: { id: Number(INSTALLATION) },
      repositories_removed: [{ id: 777 }],
    },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.handled, false);
  assert.equal(result.reason, 'no_matching_mapping');
});

// ---------------------------------------------------------------------------
// repository events
// ---------------------------------------------------------------------------

test('repository.deleted marks the mapping repository_unavailable', async () => {
  const repo = new StubRepo();
  const mapping = repo.seedMapping('501', 'mavtube');

  const result = await handleRepositoryWebhook({
    repo: repo as never,
    deliveryId: 'd-repo-deleted',
    eventType: 'repository',
    payload: {
      action: 'deleted',
      repository: { id: 501, full_name: 'octo-user/repo-501' },
      installation: { id: Number(INSTALLATION) },
    },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.handled, true);
  assert.equal(result.reason, 'repository_deleted');
  assert.equal(result.projectId, 'mavtube');
  assert.equal(mapping.sync_status, 'repository_unavailable');
  // The mapping row is kept so history stays readable.
  assert.equal(repo.repositories.length, 1);
});

test('repository events for other actions are ignored', async () => {
  const repo = new StubRepo();
  repo.seedMapping('501', 'mavtube');

  const result = await handleRepositoryWebhook({
    repo: repo as never,
    deliveryId: 'd-repo-renamed',
    eventType: 'repository',
    payload: { action: 'renamed', repository: { id: 501 } },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.handled, false);
  assert.equal(result.reason, 'ignored_action:renamed');
});

test('repository.deleted for an unmapped repository is ignored', async () => {
  const repo = new StubRepo();

  const result = await handleRepositoryWebhook({
    repo: repo as never,
    deliveryId: 'd-repo-unmapped',
    eventType: 'repository',
    payload: { action: 'deleted', repository: { id: 999 } },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.handled, false);
  assert.equal(result.reason, 'unknown_repository');
});

test('repository.deleted from a different installation is rejected', async () => {
  const repo = new StubRepo();
  repo.seedMapping('501', 'mavtube', INSTALLATION);

  const result = await handleRepositoryWebhook({
    repo: repo as never,
    deliveryId: 'd-repo-mismatch',
    eventType: 'repository',
    payload: {
      action: 'deleted',
      repository: { id: 501 },
      installation: { id: 999999 },
    },
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'INSTALLATION_MISMATCH');
});

// ---------------------------------------------------------------------------
// retries and duplicates
// ---------------------------------------------------------------------------

test('a failed lifecycle update releases the delivery id so a retry re-runs', async () => {
  const repo = new StubRepo();
  const mapping = repo.seedMapping('501', 'mavtube');
  repo.failUpdate = true;

  await assert.rejects(
    handleRepositoryWebhook({
      repo: repo as never,
      deliveryId: 'd-retry',
      eventType: 'repository',
      payload: { action: 'deleted', repository: { id: 501 } },
    })
  );
  // The delivery id was released, so GitHub's retry is not a silent no-op.
  assert.equal(repo.deliveries.has('d-retry'), false);
  assert.equal(mapping.sync_status, 'synced');

  repo.failUpdate = false;
  const retry = await handleRepositoryWebhook({
    repo: repo as never,
    deliveryId: 'd-retry',
    eventType: 'repository',
    payload: { action: 'deleted', repository: { id: 501 } },
  });
  assert.equal(retry.ok, true);
  if (!retry.ok) return;
  assert.equal(retry.handled, true);
  assert.equal(mapping.sync_status, 'repository_unavailable');
});

test('a replayed repository deletion does not re-apply', async () => {
  const repo = new StubRepo();
  const mapping = repo.seedMapping('501', 'mavtube');

  await handleRepositoryWebhook({
    repo: repo as never,
    deliveryId: 'd-replay',
    eventType: 'repository',
    payload: { action: 'deleted', repository: { id: 501 } },
  });
  assert.equal(mapping.sync_status, 'repository_unavailable');

  mapping.sync_status = 'synced';
  const second = await handleRepositoryWebhook({
    repo: repo as never,
    deliveryId: 'd-replay',
    eventType: 'repository',
    payload: { action: 'deleted', repository: { id: 501 } },
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.reason, 'duplicate_delivery');
  assert.equal(mapping.sync_status, 'synced');
});

// ---------------------------------------------------------------------------
// push behaviour is preserved
// ---------------------------------------------------------------------------

test('push webhooks still record external changes and deduplicate', async () => {
  const repo = new StubRepo();
  const mapping = repo.seedMapping('501', 'mavtube');

  const payload = {
    ref: 'refs/heads/main',
    before: 'a'.repeat(40),
    after: 'b'.repeat(40),
    repository: { id: 501, full_name: 'octo-user/repo-501' },
    head_commit: { id: 'b'.repeat(40), message: 'Edited on GitHub', author: { username: 'octo-user' } },
    installation: { id: Number(INSTALLATION) },
  };

  const first = await handlePushWebhook({
    repo: repo as never,
    deliveryId: 'd-push-1',
    eventType: 'push',
    payload,
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.handled, true);
  assert.equal(mapping.sync_status, 'changes_pending');

  const second = await handlePushWebhook({
    repo: repo as never,
    deliveryId: 'd-push-1',
    eventType: 'push',
    payload,
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.reason, 'duplicate_delivery');
});

test('webhook signatures are still verified over the exact bytes', () => {
  const raw = Buffer.from('{"action":"deleted"}');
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

// ---------------------------------------------------------------------------
// Router: signature enforcement and failure status codes
// ---------------------------------------------------------------------------

test('the webhook route rejects an invalid signature with 401 and accepts a valid one', async () => {
  const { createApiApp } = await import('../server/app.ts');
  const { resolveGitHubConfig } = await import('../server/github/config.ts');
  const { resolveDodoConfig } = await import('../server/config.ts');
  const { resolveVercelConfig } = await import('../server/vercel/config.ts');
  const { resolveCloudflareConfig } = await import('../server/cloudflare/config.ts');
  const { resolveCreditEngineSettings } = await import('../server/credits/config.ts');
  const { resolveReferralConfig } = await import('../server/referrals/config.ts');

  const secret = 'whsec_router_test_secret';
  const config = {
    port: 0,
    isProd: false,
    hmacSecret: 'test-hmac-secret-that-is-long-enough-32',
    totalumApiKey: '',
    totalumBaseUrl: '',
    supabaseUrl: 'https://stub.supabase.co',
    supabaseAnonKey: 'stub-anon-key',
    supabaseServiceRoleKey: '',
    supabaseAuthHookSecret: '',
    ipInfoToken: '',
    dodo: resolveDodoConfig(false),
    vercel: resolveVercelConfig({}),
    github: resolveGitHubConfig({
      GITHUB_VERSION_CONTROL_ENABLED: 'true',
      GITHUB_APP_ID: '42',
      GITHUB_APP_PRIVATE_KEY: '-----BEGIN RSA PRIVATE KEY-----\nx\n-----END RSA PRIVATE KEY-----',
      GITHUB_APP_SLUG: 'mavly-test',
      GITHUB_WEBHOOK_SECRET: secret,
    }),
    cloudflare: resolveCloudflareConfig({}),
    credits: resolveCreditEngineSettings({} as NodeJS.ProcessEnv),
    referrals: resolveReferralConfig(false),
  } as never;

  const app = createApiApp(config);
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;

  try {
    const body = JSON.stringify({ action: 'deleted', repository: { id: 501 } });

    const bad = await fetch(`${base}/api/github/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'repository',
        'x-github-delivery': 'd-router-bad',
        'x-hub-signature-256': 'sha256=deadbeef',
      },
      body,
    });
    assert.equal(bad.status, 401);

    const good = await fetch(`${base}/api/github/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'repository',
        'x-github-delivery': 'd-router-good',
        'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
      },
      body,
    });
    // No storage configured in this test: the route must not 500 on a valid
    // signature, it reports storage_unavailable.
    assert.ok(good.status === 202 || good.status === 503, `unexpected ${good.status}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
