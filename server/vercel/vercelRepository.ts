import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Persistence for Vercel customer projects, deployments and domains.
 *
 * Every read is scoped by owner. The browser never writes these tables: RLS
 * grants SELECT to the owner only, and all writes run through the trusted
 * server client. A unique constraint on each mapping is the final guard
 * against duplicate projects and duplicate hostnames, even across retries or
 * multiple server instances.
 */

export class VercelRepositoryError extends Error {
  readonly code: string;
  readonly dbCode: string | null;

  constructor(message: string, code: string, dbCode: string | null = null) {
    super(message);
    this.name = 'VercelRepositoryError';
    this.code = code;
    this.dbCode = dbCode;
  }
}

export type DeploymentState =
  | 'queued'
  | 'preparing_files'
  | 'creating_vercel_project'
  | 'uploading_files'
  | 'creating_deployment'
  | 'building'
  | 'deployment_ready'
  | 'domain_verifying'
  | 'published'
  | 'failed'
  | 'cancelled'
  | 'reconciliation_required';

export interface VercelProjectMapping {
  id: string;
  mavly_project_id: string;
  mavly_owner_id: string;
  vercel_project_id: string;
  vercel_project_name: string;
  vercel_team_id: string | null;
  framework: string | null;
  production_domain: string | null;
  vercel_project_url: string | null;
  latest_successful_deployment_id: string | null;
  deployment_status: string;
  created_at: string;
  updated_at: string;
}

export interface VercelDeploymentRecord {
  id: string;
  operation_id: string;
  mavly_project_id: string;
  mavly_owner_id: string;
  vercel_project_id: string;
  vercel_deployment_id: string | null;
  vercel_deployment_url: string | null;
  deployment_target: string;
  source_snapshot_hash: string | null;
  source_commit_sha: string | null;
  source_repository_id: string | null;
  source_branch: string | null;
  deployment_origin: string;
  rollback_source_deployment_id: string | null;
  framework: string | null;
  build_config: Record<string, unknown> | null;
  state: DeploymentState;
  step: string | null;
  error_message: string | null;
  error_details: Record<string, unknown> | null;
  previous_successful_deployment_id: string | null;
  is_current_production: boolean;
  created_at: string;
  ready_at: string | null;
  updated_at: string;
}

export interface VercelDomainRecord {
  id: string;
  hostname: string;
  mavly_project_id: string;
  mavly_owner_id: string;
  vercel_project_id: string;
  domain_type: 'mavly_subdomain' | 'custom';
  verification_state: string;
  is_primary: boolean;
  verification: unknown;
  dns_records: unknown;
  cloudflare_zone_id?: string | null;
  cloudflare_record_id?: string | null;
  dns_record_type?: string | null;
  dns_record_content?: string | null;
  dns_proxied?: boolean | null;
  dns_ttl?: number | null;
  dns_ownership_marker?: string | null;
  cloudflare_status?: string | null;
  vercel_verification_state?: string | null;
  certificate_state?: string | null;
  https_state?: string | null;
  last_verified_at?: string | null;
  last_provider_error_code?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DnsOperationRecord {
  id: string;
  operation_id: string;
  hostname: string;
  mavly_project_id: string;
  mavly_owner_id: string;
  status: string;
  action: string | null;
  cloudflare_record_id: string | null;
  dns_target: string | null;
  attempt_count: number;
  last_error_code: string | null;
  last_error_message: string | null;
  last_verified_at: string | null;
  created_at: string;
  updated_at: string;
}

function dbError(context: string, err: { message?: string; code?: string } | null): never {
  throw new VercelRepositoryError(
    `${context} failed.`,
    'DATABASE_ERROR',
    err?.code ?? null
  );
}

export class VercelRepository {
  private readonly client: SupabaseClient;

  constructor(client: SupabaseClient) {
    this.client = client;
  }

  async findProjectMapping(
    mavlyProjectId: string,
    ownerId: string
  ): Promise<VercelProjectMapping | null> {
    const { data, error } = await this.client
      .from('mavly_vercel_projects')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .eq('mavly_owner_id', ownerId)
      .maybeSingle();
    if (error) dbError('Vercel project mapping read', error);
    return (data as VercelProjectMapping | null) ?? null;
  }

  async findProjectMappingByName(
    vercelProjectName: string,
    ownerId: string
  ): Promise<VercelProjectMapping | null> {
    const { data, error } = await this.client
      .from('mavly_vercel_projects')
      .select('*')
      .eq('vercel_project_name', vercelProjectName)
      .eq('mavly_owner_id', ownerId)
      .maybeSingle();
    if (error) dbError('Vercel project name lookup', error);
    return (data as VercelProjectMapping | null) ?? null;
  }

  async findMappingByVercelProjectId(
    vercelProjectId: string
  ): Promise<VercelProjectMapping | null> {
    const { data, error } = await this.client
      .from('mavly_vercel_projects')
      .select('*')
      .eq('vercel_project_id', vercelProjectId)
      .maybeSingle();
    if (error) dbError('Vercel project id lookup', error);
    return (data as VercelProjectMapping | null) ?? null;
  }

  async insertProjectMapping(
    row: Omit<VercelProjectMapping, 'id' | 'created_at' | 'updated_at'>
  ): Promise<VercelProjectMapping> {
    const { data, error } = await this.client
      .from('mavly_vercel_projects')
      .insert(row)
      .select('*')
      .single();
    if (error) dbError('Vercel project mapping insert', error);
    return data as VercelProjectMapping;
  }

  async updateProjectMapping(
    id: string,
    patch: Partial<
      Pick<
        VercelProjectMapping,
        | 'framework'
        | 'production_domain'
        | 'vercel_project_url'
        | 'latest_successful_deployment_id'
        | 'deployment_status'
        | 'vercel_team_id'
        | 'vercel_project_name'
      >
    >
  ): Promise<VercelProjectMapping | null> {
    const { data, error } = await this.client
      .from('mavly_vercel_projects')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) dbError('Vercel project mapping update', error);
    return (data as VercelProjectMapping | null) ?? null;
  }

  async findOperation(
    mavlyProjectId: string,
    operationId: string
  ): Promise<VercelDeploymentRecord | null> {
    const { data, error } = await this.client
      .from('mavly_vercel_deployments')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .eq('operation_id', operationId)
      .maybeSingle();
    if (error) dbError('Deployment operation read', error);
    return (data as VercelDeploymentRecord | null) ?? null;
  }

  async findDeploymentById(id: string): Promise<VercelDeploymentRecord | null> {
    const { data, error } = await this.client
      .from('mavly_vercel_deployments')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) dbError('Deployment read', error);
    return (data as VercelDeploymentRecord | null) ?? null;
  }

  async findDeploymentByVercelId(
    vercelDeploymentId: string
  ): Promise<VercelDeploymentRecord | null> {
    const { data, error } = await this.client
      .from('mavly_vercel_deployments')
      .select('*')
      .eq('vercel_deployment_id', vercelDeploymentId)
      .maybeSingle();
    if (error) dbError('Deployment id lookup', error);
    return (data as VercelDeploymentRecord | null) ?? null;
  }

  async insertDeployment(
    row: Omit<VercelDeploymentRecord, 'id' | 'created_at' | 'updated_at'>
  ): Promise<VercelDeploymentRecord> {
    const { data, error } = await this.client
      .from('mavly_vercel_deployments')
      .insert(row)
      .select('*')
      .single();
    if (error) dbError('Deployment insert', error);
    return data as VercelDeploymentRecord;
  }

  async updateDeployment(
    id: string,
    patch: Partial<
      Omit<VercelDeploymentRecord, 'id' | 'created_at' | 'updated_at' | 'operation_id'>
    >
  ): Promise<VercelDeploymentRecord | null> {
    const { data, error } = await this.client
      .from('mavly_vercel_deployments')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) dbError('Deployment update', error);
    return (data as VercelDeploymentRecord | null) ?? null;
  }

  async findLatestSuccessfulDeployment(
    mavlyProjectId: string
  ): Promise<VercelDeploymentRecord | null> {
    const { data, error } = await this.client
      .from('mavly_vercel_deployments')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .in('state', ['published', 'deployment_ready'])
      .not('vercel_deployment_id', 'is', null)
      .order('ready_at', { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle();
    if (error) dbError('Latest successful deployment read', error);
    return (data as VercelDeploymentRecord | null) ?? null;
  }

  async listDeploymentsBySourceCommit(
    mavlyProjectId: string,
    commitSha: string,
    limit = 5
  ): Promise<VercelDeploymentRecord[]> {
    const { data, error } = await this.client
      .from('mavly_vercel_deployments')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .eq('source_commit_sha', commitSha)
      .order('created_at', { ascending: false })
      .limit(Math.min(Math.max(limit, 1), 20));
    if (error) dbError('Deployments by commit read', error);
    return (data as VercelDeploymentRecord[] | null) ?? [];
  }

  async listRecentDeployments(
    mavlyProjectId: string,
    limit = 20
  ): Promise<VercelDeploymentRecord[]> {
    const { data, error } = await this.client
      .from('mavly_vercel_deployments')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .order('created_at', { ascending: false })
      .limit(Math.min(Math.max(limit, 1), 50));
    if (error) dbError('Deployment list read', error);
    return (data as VercelDeploymentRecord[] | null) ?? [];
  }

  async markOnlyProduction(mavlyProjectId: string, deploymentId: string): Promise<void> {
    const clear = await this.client
      .from('mavly_vercel_deployments')
      .update({ is_current_production: false })
      .eq('mavly_project_id', mavlyProjectId)
      .eq('is_current_production', true);
    if (clear.error) dbError('Production flag reset', clear.error);

    const set = await this.client
      .from('mavly_vercel_deployments')
      .update({ is_current_production: true })
      .eq('id', deploymentId);
    if (set.error) dbError('Production flag set', set.error);
  }

  async findDomain(hostname: string): Promise<VercelDomainRecord | null> {
    const { data, error } = await this.client
      .from('mavly_vercel_domains')
      .select('*')
      .eq('hostname', hostname)
      .maybeSingle();
    if (error) dbError('Domain lookup', error);
    return (data as VercelDomainRecord | null) ?? null;
  }

  async listDomains(mavlyProjectId: string): Promise<VercelDomainRecord[]> {
    const { data, error } = await this.client
      .from('mavly_vercel_domains')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .order('created_at', { ascending: true });
    if (error) dbError('Domain list read', error);
    return (data as VercelDomainRecord[] | null) ?? [];
  }

  async insertDomain(
    row: Omit<VercelDomainRecord, 'id' | 'created_at' | 'updated_at'>
  ): Promise<VercelDomainRecord> {
    const { data, error } = await this.client
      .from('mavly_vercel_domains')
      .insert(row)
      .select('*')
      .single();
    if (error) dbError('Domain insert', error);
    return data as VercelDomainRecord;
  }

  async findDomainById(id: string): Promise<VercelDomainRecord | null> {
    const { data, error } = await this.client
      .from('mavly_vercel_domains')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) dbError('Domain lookup by id', error);
    return (data as VercelDomainRecord | null) ?? null;
  }

  async updateDomain(
    id: string,
    patch: Partial<
      Pick<
        VercelDomainRecord,
        | 'verification_state'
        | 'is_primary'
        | 'verification'
        | 'dns_records'
        | 'cloudflare_zone_id'
        | 'cloudflare_record_id'
        | 'dns_record_type'
        | 'dns_record_content'
        | 'dns_proxied'
        | 'dns_ttl'
        | 'dns_ownership_marker'
        | 'cloudflare_status'
        | 'vercel_verification_state'
        | 'certificate_state'
        | 'https_state'
        | 'last_verified_at'
        | 'last_provider_error_code'
      >
    >
  ): Promise<VercelDomainRecord | null> {
    const { data, error } = await this.client
      .from('mavly_vercel_domains')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) dbError('Domain update', error);
    return (data as VercelDomainRecord | null) ?? null;
  }

  async findDnsOperationByHostname(
    hostname: string
  ): Promise<DnsOperationRecord | null> {
    const { data, error } = await this.client
      .from('mavly_cloudflare_dns_operations')
      .select('*')
      .eq('hostname', hostname)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) dbError('DNS operation lookup', error);
    return (data as DnsOperationRecord | null) ?? null;
  }

  async insertDnsOperation(
    row: Omit<DnsOperationRecord, 'id' | 'created_at' | 'updated_at'>
  ): Promise<DnsOperationRecord> {
    const { data, error } = await this.client
      .from('mavly_cloudflare_dns_operations')
      .insert(row)
      .select('*')
      .single();
    if (error) dbError('DNS operation insert', error);
    return data as DnsOperationRecord;
  }

  async updateDnsOperation(
    id: string,
    patch: Partial<
      Pick<
        DnsOperationRecord,
        | 'status'
        | 'action'
        | 'cloudflare_record_id'
        | 'dns_target'
        | 'attempt_count'
        | 'last_error_code'
        | 'last_error_message'
        | 'last_verified_at'
      >
    >
  ): Promise<DnsOperationRecord | null> {
    const { data, error } = await this.client
      .from('mavly_cloudflare_dns_operations')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) dbError('DNS operation update', error);
    return (data as DnsOperationRecord | null) ?? null;
  }

  async listDnsOperations(mavlyProjectId: string): Promise<DnsOperationRecord[]> {
    const { data, error } = await this.client
      .from('mavly_cloudflare_dns_operations')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .order('created_at', { ascending: false });
    if (error) dbError('DNS operation list', error);
    return (data as DnsOperationRecord[] | null) ?? [];
  }

  async deleteDomain(id: string): Promise<void> {
    const { error } = await this.client
      .from('mavly_vercel_domains')
      .delete()
      .eq('id', id);
    if (error) dbError('Domain delete', error);
  }

  async clearPrimaryDomains(mavlyProjectId: string): Promise<void> {
    const { error } = await this.client
      .from('mavly_vercel_domains')
      .update({ is_primary: false })
      .eq('mavly_project_id', mavlyProjectId)
      .eq('is_primary', true);
    if (error) dbError('Primary domain reset', error);
  }

  async updateMavlyProjectDeployment(
    mavlyProjectId: string,
    ownerId: string,
    patch: {
      deployment_status?: string;
      production_url?: string | null;
      last_build_error?: string | null;
    }
  ): Promise<void> {
    const { error } = await this.client
      .from('totalum_projects')
      .update(patch)
      .eq('project_id', mavlyProjectId)
      .eq('owner_id', ownerId);
    if (error) dbError('Mavly project deployment state update', error);
  }
}
