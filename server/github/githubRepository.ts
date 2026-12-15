import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Persistence for GitHub connections, repository mappings, sync operations,
 * source versions and rollback operations.
 *
 * Every customer read is owner-scoped. RLS grants SELECT to the owner only;
 * the trusted server performs all writes. Unique constraints are the final
 * guard against duplicate repositories, commits and rollbacks.
 */

export class GitHubRepositoryError extends Error {
  readonly code: string;
  readonly dbCode: string | null;

  constructor(message: string, dbCode: string | null = null) {
    super(message);
    this.name = 'GitHubRepositoryError';
    this.code = 'DATABASE_ERROR';
    this.dbCode = dbCode;
  }
}

function dbError(context: string, err: { message?: string; code?: string } | null): never {
  throw new GitHubRepositoryError(`${context} failed.`, err?.code ?? null);
}

export interface GitHubConnectionRecord {
  id: string;
  user_id: string;
  installation_id: string;
  account_id: string | null;
  account_login: string | null;
  account_type: string | null;
  connection_status: string;
  created_at: string;
  updated_at: string;
}

export interface GitHubProjectRepositoryRecord {
  id: string;
  mavly_project_id: string;
  user_id: string;
  installation_id: string;
  repository_id: string;
  repository_name: string;
  repository_owner: string;
  repository_url: string;
  default_branch: string;
  working_branch: string;
  current_commit_sha: string | null;
  last_synced_commit_sha: string | null;
  sync_status: string;
  created_at: string;
  updated_at: string;
}

export type SyncOperationType =
  | 'initial_commit'
  | 'generation_update'
  | 'editor_update'
  | 'revert'
  | 'restore'
  | 'external_push';

export interface GitHubSyncOperationRecord {
  id: string;
  operation_id: string;
  mavly_project_id: string;
  user_id: string;
  repository_id: string;
  branch: string;
  base_commit_sha: string | null;
  resulting_commit_sha: string | null;
  operation_type: SyncOperationType;
  generation_operation_id: string | null;
  status: string;
  error_code: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface SourceVersionRecord {
  id: string;
  mavly_project_id: string;
  repository_id: string;
  commit_sha: string;
  parent_commit_sha: string | null;
  commit_message: string;
  source_manifest_hash: string | null;
  source_branch: string;
  version_type: string;
  author_login: string | null;
  committed_at: string | null;
  created_at: string;
}

export interface RollbackOperationRecord {
  id: string;
  operation_id: string;
  user_id: string;
  mavly_project_id: string;
  target_commit_sha: string | null;
  target_deployment_id: string | null;
  previous_production_deployment_id: string | null;
  resulting_commit_sha: string | null;
  resulting_deployment_id: string | null;
  rollback_type: string;
  status: string;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface WebhookEventRecord {
  id: string;
  delivery_id: string;
  event_type: string;
  repository_id: string | null;
  status: string;
  created_at: string;
}

export class GitHubRepository {
  private readonly client: SupabaseClient;

  constructor(client: SupabaseClient) {
    this.client = client;
  }

  // Connections ------------------------------------------------------------

  async findConnection(userId: string): Promise<GitHubConnectionRecord | null> {
    const { data, error } = await this.client
      .from('github_connections')
      .select('*')
      .eq('user_id', userId)
      .eq('connection_status', 'connected')
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) dbError('GitHub connection read', error);
    return (data as GitHubConnectionRecord | null) ?? null;
  }

  async findConnectionByInstallation(
    installationId: string
  ): Promise<GitHubConnectionRecord | null> {
    const { data, error } = await this.client
      .from('github_connections')
      .select('*')
      .eq('installation_id', installationId)
      .maybeSingle();
    if (error) dbError('GitHub installation lookup', error);
    return (data as GitHubConnectionRecord | null) ?? null;
  }

  async upsertConnection(
    row: Omit<GitHubConnectionRecord, 'id' | 'created_at' | 'updated_at'>
  ): Promise<GitHubConnectionRecord> {
    const { data, error } = await this.client
      .from('github_connections')
      .upsert(row, { onConflict: 'user_id,installation_id' })
      .select('*')
      .single();
    if (error) dbError('GitHub connection save', error);
    return data as GitHubConnectionRecord;
  }

  async deleteConnection(userId: string): Promise<void> {
    const { error } = await this.client
      .from('github_connections')
      .update({ connection_status: 'disconnected', updated_at: new Date().toISOString() })
      .eq('user_id', userId);
    if (error) dbError('GitHub connection revoke', error);
  }

  /**
   * Marks every connection for one installation with a new status.
   *
   * Used by the App lifecycle webhooks: `disconnected` when the App is
   * uninstalled, `suspended` when GitHub suspends the installation. Returns
   * the rows that changed, so the caller can tell "no such installation" from
   * "already in that state".
   */
  async updateConnectionStatusByInstallation(
    installationId: string,
    status: 'disconnected' | 'suspended'
  ): Promise<GitHubConnectionRecord[]> {
    const { data, error } = await this.client
      .from('github_connections')
      .update({ connection_status: status, updated_at: new Date().toISOString() })
      .eq('installation_id', installationId)
      .select('*');
    if (error) dbError('GitHub installation status update', error);
    return (data as GitHubConnectionRecord[] | null) ?? [];
  }

  // Repository mapping -----------------------------------------------------

  async findRepoMapping(
    mavlyProjectId: string,
    userId: string
  ): Promise<GitHubProjectRepositoryRecord | null> {
    const { data, error } = await this.client
      .from('github_project_repositories')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) dbError('GitHub repository mapping read', error);
    return (data as GitHubProjectRepositoryRecord | null) ?? null;
  }

  async findRepoMappingByRepositoryId(
    repositoryId: string
  ): Promise<GitHubProjectRepositoryRecord | null> {
    const { data, error } = await this.client
      .from('github_project_repositories')
      .select('*')
      .eq('repository_id', repositoryId)
      .maybeSingle();
    if (error) dbError('GitHub repository id lookup', error);
    return (data as GitHubProjectRepositoryRecord | null) ?? null;
  }

  /**
   * Finds every mapping for a set of GitHub repository ids.
   *
   * Used by `installation_repositories` removals: one delivery can remove
   * several repositories, and each affected mapping must be marked. An empty
   * id list returns an empty result rather than an unfiltered table scan.
   */
  async findRepoMappingsByRepositoryIds(
    repositoryIds: string[]
  ): Promise<GitHubProjectRepositoryRecord[]> {
    if (repositoryIds.length === 0) return [];
    const { data, error } = await this.client
      .from('github_project_repositories')
      .select('*')
      .in('repository_id', repositoryIds);
    if (error) dbError('GitHub repository id batch lookup', error);
    return (data as GitHubProjectRepositoryRecord[] | null) ?? [];
  }

  async insertRepoMapping(
    row: Omit<GitHubProjectRepositoryRecord, 'id' | 'created_at' | 'updated_at'>
  ): Promise<GitHubProjectRepositoryRecord> {
    const { data, error } = await this.client
      .from('github_project_repositories')
      .insert(row)
      .select('*')
      .single();
    if (error) dbError('GitHub repository mapping insert', error);
    return data as GitHubProjectRepositoryRecord;
  }

  async updateRepoMapping(
    id: string,
    patch: Partial<
      Pick<
        GitHubProjectRepositoryRecord,
        | 'current_commit_sha'
        | 'last_synced_commit_sha'
        | 'sync_status'
        | 'default_branch'
        | 'working_branch'
        | 'repository_name'
        | 'repository_owner'
        | 'repository_url'
      >
    >
  ): Promise<GitHubProjectRepositoryRecord | null> {
    const { data, error } = await this.client
      .from('github_project_repositories')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) dbError('GitHub repository mapping update', error);
    return (data as GitHubProjectRepositoryRecord | null) ?? null;
  }

  async deleteRepoMapping(id: string): Promise<void> {
    const { error } = await this.client
      .from('github_project_repositories')
      .delete()
      .eq('id', id);
    if (error) dbError('GitHub repository mapping delete', error);
  }

  // Sync operations --------------------------------------------------------

  async findSyncOperation(
    mavlyProjectId: string,
    operationId: string
  ): Promise<GitHubSyncOperationRecord | null> {
    const { data, error } = await this.client
      .from('github_sync_operations')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .eq('operation_id', operationId)
      .maybeSingle();
    if (error) dbError('GitHub sync operation read', error);
    return (data as GitHubSyncOperationRecord | null) ?? null;
  }

  async insertSyncOperation(
    row: Omit<GitHubSyncOperationRecord, 'id' | 'created_at'>
  ): Promise<GitHubSyncOperationRecord> {
    const { data, error } = await this.client
      .from('github_sync_operations')
      .insert(row)
      .select('*')
      .single();
    if (error) dbError('GitHub sync operation insert', error);
    return data as GitHubSyncOperationRecord;
  }

  async updateSyncOperation(
    id: string,
    patch: Partial<
      Pick<
        GitHubSyncOperationRecord,
        | 'status'
        | 'resulting_commit_sha'
        | 'base_commit_sha'
        | 'error_code'
        | 'completed_at'
      >
    >
  ): Promise<GitHubSyncOperationRecord | null> {
    const { data, error } = await this.client
      .from('github_sync_operations')
      .update(patch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) dbError('GitHub sync operation update', error);
    return (data as GitHubSyncOperationRecord | null) ?? null;
  }

  // Source versions --------------------------------------------------------

  async insertSourceVersion(
    row: Omit<SourceVersionRecord, 'id' | 'created_at'>
  ): Promise<SourceVersionRecord> {
    const { data, error } = await this.client
      .from('mavly_source_versions')
      .insert(row)
      .select('*')
      .single();
    if (error) {
      if (error.code === '23505') {
        const existing = await this.findSourceVersion(
          row.mavly_project_id,
          row.commit_sha
        );
        if (existing) return existing;
      }
      dbError('Source version insert', error);
    }
    return data as SourceVersionRecord;
  }

  async findSourceVersion(
    mavlyProjectId: string,
    commitSha: string
  ): Promise<SourceVersionRecord | null> {
    const { data, error } = await this.client
      .from('mavly_source_versions')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .eq('commit_sha', commitSha)
      .maybeSingle();
    if (error) dbError('Source version read', error);
    return (data as SourceVersionRecord | null) ?? null;
  }

  async listSourceVersions(
    mavlyProjectId: string,
    limit = 20,
    offset = 0
  ): Promise<SourceVersionRecord[]> {
    const { data, error } = await this.client
      .from('mavly_source_versions')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .order('created_at', { ascending: false })
      .range(offset, offset + Math.min(Math.max(limit, 1), 50) - 1);
    if (error) dbError('Source version list', error);
    return (data as SourceVersionRecord[] | null) ?? [];
  }

  // Rollback operations ----------------------------------------------------

  async findRollbackOperation(
    mavlyProjectId: string,
    operationId: string
  ): Promise<RollbackOperationRecord | null> {
    const { data, error } = await this.client
      .from('mavly_rollback_operations')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .eq('operation_id', operationId)
      .maybeSingle();
    if (error) dbError('Rollback operation read', error);
    return (data as RollbackOperationRecord | null) ?? null;
  }

  async insertRollbackOperation(
    row: Omit<RollbackOperationRecord, 'id' | 'created_at'>
  ): Promise<RollbackOperationRecord> {
    const { data, error } = await this.client
      .from('mavly_rollback_operations')
      .insert(row)
      .select('*')
      .single();
    if (error) dbError('Rollback operation insert', error);
    return data as RollbackOperationRecord;
  }

  async updateRollbackOperation(
    id: string,
    patch: Partial<
      Pick<
        RollbackOperationRecord,
        'status' | 'resulting_commit_sha' | 'resulting_deployment_id' | 'error_message' | 'completed_at'
      >
    >
  ): Promise<RollbackOperationRecord | null> {
    const { data, error } = await this.client
      .from('mavly_rollback_operations')
      .update(patch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) dbError('Rollback operation update', error);
    return (data as RollbackOperationRecord | null) ?? null;
  }

  // Webhook events ---------------------------------------------------------

  /** Returns false when the delivery was already processed. */
  async recordWebhookDelivery(row: {
    delivery_id: string;
    event_type: string;
    repository_id: string | null;
    status: string;
  }): Promise<boolean> {
    const { error } = await this.client.from('github_webhook_events').insert(row);
    if (error) {
      if (error.code === '23505') return false;
      dbError('Webhook delivery insert', error);
    }
    return true;
  }

  /**
   * Releases a delivery id so a retry can re-attempt the work.
   *
   * Only called when the handler threw: the delivery was recorded but the
   * update did not land, and leaving the id spent would make GitHub's retry a
   * silent no-op.
   */
  async deleteWebhookDelivery(deliveryId: string): Promise<void> {
    const { error } = await this.client
      .from('github_webhook_events')
      .delete()
      .eq('delivery_id', deliveryId);
    if (error) dbError('Webhook delivery release', error);
  }
}
