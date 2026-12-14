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
