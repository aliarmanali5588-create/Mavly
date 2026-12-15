import { createHmac, timingSafeEqual } from 'node:crypto';
import type { GitHubRepository } from './githubRepository.ts';

/**
 * GitHub push webhook handling.
 *
 * A webhook is trusted only after its HMAC signature is verified and its exact
 * repository id matches a Mavly mapping. Deliveries are deduplicated by the
 * X-GitHub-Delivery id. Local Mavly changes are never overwritten by an
 * external push: the mapping drops to `changes_pending` for reconciliation.
 */

export function verifyWebhookSignature(params: {
  secret: string;
  rawBody: Buffer;
  signatureHeader: string | null;
}): boolean {
  if (!params.secret || !params.signatureHeader) return false;
  const expected = `sha256=${createHmac('sha256', params.secret)
    .update(params.rawBody)
    .digest('hex')}`;
  const provided = params.signatureHeader.trim();
  if (provided.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
  } catch {
    return false;
  }
}

export interface PushWebhookPayload {
  ref?: string;
  after?: string;
  before?: string;
  repository?: { id?: number; full_name?: string };
  head_commit?: {
    id?: string;
    message?: string;
    author?: { name?: string; username?: string; date?: string };
  };
  installation?: { id?: number };
}

export type WebhookResult =
  | { ok: true; handled: boolean; reason: string; projectId: string | null }
  | { ok: false; code: string; message: string };

export async function handlePushWebhook(params: {
  repo: Pick<
    GitHubRepository,
    'findRepoMappingByRepositoryId' | 'updateRepoMapping' | 'recordWebhookDelivery' | 'insertSourceVersion'
  >;
  deliveryId: string;
  eventType: string;
  payload: PushWebhookPayload;
}): Promise<WebhookResult> {
  const repositoryId = params.payload.repository?.id;
  if (!repositoryId) {
    return { ok: false, code: 'INVALID_PAYLOAD', message: 'The webhook has no repository id.' };
  }
  const mapping = await params.repo.findRepoMappingByRepositoryId(String(repositoryId));
  if (!mapping) {
    return {
      ok: false,
      code: 'UNKNOWN_REPOSITORY',
      message: 'This repository is not linked to a Mavly website.',
    };
  }
  if (
    params.payload.installation?.id &&
    String(params.payload.installation.id) !== mapping.installation_id
  ) {
    return {
      ok: false,
      code: 'INSTALLATION_MISMATCH',
      message: 'The installation does not own this repository mapping.',
    };
  }

  const firstDelivery = await params.repo.recordWebhookDelivery({
    delivery_id: params.deliveryId,
    event_type: params.eventType,
    repository_id: mapping.repository_id,
    status: 'received',
  });
  if (!firstDelivery) {
    return {
      ok: true,
      handled: false,
      reason: 'duplicate_delivery',
      projectId: mapping.mavly_project_id,
    };
  }

  const branch = (params.payload.ref ?? '').replace(/^refs\/heads\//, '');
  const after = params.payload.after ?? '';
  const trackedBranches = new Set([mapping.default_branch, mapping.working_branch]);
  if (!branch || !trackedBranches.has(branch) || !/^[0-9a-f]{40}$/i.test(after)) {
    return {
      ok: true,
      handled: false,
      reason: 'ignored_branch',
      projectId: mapping.mavly_project_id,
    };
  }

  // The push is already in the repository. Never try to move Mavly state to an
  // older commit: flag the mismatch and let the customer reconcile.
  await params.repo.updateRepoMapping(mapping.id, {
    current_commit_sha: after,
    last_synced_commit_sha: after,
    sync_status: 'changes_pending',
  });

  const message = params.payload.head_commit?.message?.trim();
  if (message && /^[0-9a-f]{40}$/i.test(after)) {
    await params.repo.insertSourceVersion({
      mavly_project_id: mapping.mavly_project_id,
      repository_id: mapping.repository_id,
      commit_sha: after,
      parent_commit_sha: params.payload.before ?? null,
      commit_message: message.slice(0, 500),
      source_manifest_hash: null,
      source_branch: branch,
      version_type: 'external',
      author_login: params.payload.head_commit?.author?.username ?? null,
      committed_at: params.payload.head_commit?.author?.date ?? new Date().toISOString(),
    });
  }

  return {
    ok: true,
    handled: true,
    reason: 'external_changes_recorded',
    projectId: mapping.mavly_project_id,
  };
}

// ---------------------------------------------------------------------------
// GitHub App lifecycle webhooks
// ---------------------------------------------------------------------------

/** `installation` event: the App was installed, suspended or removed. */
export interface InstallationWebhookPayload {
  action?: string;
  installation?: {
    id?: number;
    account?: { id?: number; login?: string; type?: string };
  };
}

/**
 * `installation_repositories` event: repositories added to or removed from an
 * installation.
 */
export interface InstallationRepositoriesWebhookPayload {
  action?: string;
  installation?: { id?: number };
  repositories_added?: Array<{ id?: number; full_name?: string }>;
  repositories_removed?: Array<{ id?: number; full_name?: string }>;
}

/** `repository` event: a repository was renamed, transferred or deleted. */
export interface RepositoryWebhookPayload {
  action?: string;
  repository?: { id?: number; full_name?: string };
  installation?: { id?: number };
}

type DeliveryRepo = Pick<
  GitHubRepository,
  'recordWebhookDelivery' | 'deleteWebhookDelivery'
>;

/**
 * Runs one delivery's work behind the delivery-id gate.
 *
 * The delivery id is recorded before the work so a concurrent duplicate cannot
 * apply twice. If the work throws, the delivery row is released again so
 * GitHub's retry can re-attempt it: a failed update must not be permanently
 * swallowed by a delivery id that is already spent.
 */
async function runDeduped(params: {
  repo: DeliveryRepo;
  deliveryId: string;
  eventType: string;
  repositoryId: string | null;
  run: () => Promise<void>;
}): Promise<'applied' | 'duplicate'> {
  const firstDelivery = await params.repo.recordWebhookDelivery({
    delivery_id: params.deliveryId,
    event_type: params.eventType,
    repository_id: params.repositoryId,
    status: 'received',
  });
  if (!firstDelivery) return 'duplicate';

  try {
    await params.run();
  } catch (err) {
    await params.repo
      .deleteWebhookDelivery(params.deliveryId)
      .catch(() => undefined);
    throw err;
  }
  return 'applied';
}

/**
 * `installation` event.
 *
 * `deleted` means the App was uninstalled from the account: the connection is
 * marked disconnected. `suspend` means GitHub suspended the installation: the
 * connection is marked suspended. Neither deletes repository mappings or
 * historical commits: the customer's history is theirs and a reinstall must
 * find it intact.
 */
export async function handleInstallationWebhook(params: {
  repo: DeliveryRepo &
    Pick<
      GitHubRepository,
      'updateConnectionStatusByInstallation'
    >;
  deliveryId: string;
  eventType: string;
  payload: InstallationWebhookPayload;
}): Promise<WebhookResult> {
  const installationId = params.payload.installation?.id;
  if (!installationId) {
    return {
      ok: false,
      code: 'INVALID_PAYLOAD',
      message: 'The webhook has no installation id.',
    };
  }

  const action = params.payload.action ?? '';
  const status =
    action === 'deleted'
      ? 'disconnected'
      : action === 'suspend'
        ? 'suspended'
        : null;

  if (!status) {
    return {
      ok: true,
      handled: false,
      reason: `ignored_action:${action || 'unknown'}`,
      projectId: null,
    };
  }

  let updated = 0;
  const outcome = await runDeduped({
    repo: params.repo,
    deliveryId: params.deliveryId,
    eventType: params.eventType,
    repositoryId: null,
    run: async () => {
      const rows = await params.repo.updateConnectionStatusByInstallation(
        String(installationId),
        status
      );
      updated = rows.length;
    },
  });

  if (outcome === 'duplicate') {
    return {
      ok: true,
      handled: false,
      reason: 'duplicate_delivery',
      projectId: null,
    };
  }
  if (updated === 0) {
    return {
      ok: true,
      handled: false,
      reason: 'unknown_installation',
      projectId: null,
    };
  }
  return {
    ok: true,
    handled: true,
    reason: `installation_${action}`,
    projectId: null,
  };
}

/**
 * `installation_repositories` event.
 *
 * `removed` marks every affected mapping `repository_removed`; the mapping row
 * and its commit history stay in place. `added` never auto-connects a
 * repository to a Mavly website: connecting is an explicit customer action, so
 * the delivery is recorded and ignored.
 */
export async function handleInstallationRepositoriesWebhook(params: {
  repo: DeliveryRepo &
    Pick<
      GitHubRepository,
      'findRepoMappingsByRepositoryIds' | 'updateRepoMapping'
    >;
  deliveryId: string;
  eventType: string;
  payload: InstallationRepositoriesWebhookPayload;
}): Promise<WebhookResult> {
  const action = params.payload.action ?? '';

  if (action === 'added') {
    await runDeduped({
      repo: params.repo,
      deliveryId: params.deliveryId,
      eventType: params.eventType,
      repositoryId: null,
      run: async () => undefined,
    });
    return {
      ok: true,
      handled: false,
      reason: 'added_not_connected',
      projectId: null,
    };
  }

  if (action !== 'removed') {
    return {
      ok: true,
      handled: false,
      reason: `ignored_action:${action || 'unknown'}`,
      projectId: null,
    };
  }

  const removedIds = (params.payload.repositories_removed ?? [])
    .map((entry) => (entry?.id ? String(entry.id) : ''))
    .filter((id) => id.length > 0);

  if (removedIds.length === 0) {
    return {
      ok: true,
      handled: false,
      reason: 'no_repositories_removed',
      projectId: null,
    };
  }

  // The event is scoped to one installation. Without its id there is no way
  // to tell whether a mapping belongs to this installation, so refuse rather
  // than update a mapping another installation owns.
  const installationId = params.payload.installation?.id;
  if (!installationId) {
    return {
      ok: false,
      code: 'INVALID_PAYLOAD',
      message: 'The webhook has no installation id.',
    };
  }

  let marked = 0;
  let skipped = 0;
  const outcome = await runDeduped({
    repo: params.repo,
    deliveryId: params.deliveryId,
    eventType: params.eventType,
    repositoryId: null,
    run: async () => {
      const mappings = await params.repo.findRepoMappingsByRepositoryIds(
        removedIds
      );
      for (const mapping of mappings) {
        if (mapping.installation_id !== String(installationId)) {
          skipped += 1;
          continue;
        }
        await params.repo.updateRepoMapping(mapping.id, {
          sync_status: 'repository_removed',
        });
        marked += 1;
      }
    },
  });

  if (outcome === 'duplicate') {
    return {
      ok: true,
      handled: false,
      reason: 'duplicate_delivery',
      projectId: null,
    };
  }
  if (marked === 0) {
    return {
      ok: true,
      handled: false,
      reason: skipped > 0 ? 'installation_mismatch' : 'no_matching_mapping',
      projectId: null,
    };
  }
  return {
    ok: true,
    handled: true,
    reason: 'repositories_removed',
    projectId: null,
  };
}

/**
 * `repository` event.
 *
 * A deleted repository marks its mapping `repository_unavailable`. The mapping
 * row, its commit history and its deployments are never deleted.
 */
export async function handleRepositoryWebhook(params: {
  repo: DeliveryRepo &
    Pick<
      GitHubRepository,
      'findRepoMappingByRepositoryId' | 'updateRepoMapping'
    >;
  deliveryId: string;
  eventType: string;
  payload: RepositoryWebhookPayload;
}): Promise<WebhookResult> {
  const action = params.payload.action ?? '';
  if (action !== 'deleted') {
    return {
      ok: true,
      handled: false,
      reason: `ignored_action:${action || 'unknown'}`,
      projectId: null,
    };
  }

  const repositoryId = params.payload.repository?.id;
  if (!repositoryId) {
    return {
      ok: false,
      code: 'INVALID_PAYLOAD',
      message: 'The webhook has no repository id.',
    };
  }

  const mapping = await params.repo.findRepoMappingByRepositoryId(
    String(repositoryId)
  );
  if (!mapping) {
    return {
      ok: true,
      handled: false,
      reason: 'unknown_repository',
      projectId: null,
    };
  }
  if (
    params.payload.installation?.id &&
    String(params.payload.installation.id) !== mapping.installation_id
  ) {
    return {
      ok: false,
      code: 'INSTALLATION_MISMATCH',
      message: 'The installation does not own this repository mapping.',
    };
  }

  const outcome = await runDeduped({
    repo: params.repo,
    deliveryId: params.deliveryId,
    eventType: params.eventType,
    repositoryId: mapping.repository_id,
    run: async () => {
      await params.repo.updateRepoMapping(mapping.id, {
        sync_status: 'repository_unavailable',
      });
    },
  });

  if (outcome === 'duplicate') {
    return {
      ok: true,
      handled: false,
      reason: 'duplicate_delivery',
      projectId: mapping.mavly_project_id,
    };
  }
  return {
    ok: true,
    handled: true,
    reason: 'repository_deleted',
    projectId: mapping.mavly_project_id,
  };
}
