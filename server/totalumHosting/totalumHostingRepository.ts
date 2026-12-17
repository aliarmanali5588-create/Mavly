import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Persistence layer for Totalum-hosted deployments, customer domains, and
 * Cloudflare DNS operations.
 *
 * Uses the server-side admin client (`service_role`) so Row Level Security
 * keeps customers read-only (`SELECT`) while trusted server mutations verify
 * ownership in both application logic and database triggers.
 */

export type TotalumDeploymentState =
  | 'queued'
  | 'building'
  | 'migration'
  | 'upload'
  | 'probe'
  | 'fixing'
  | 'deploying'
  | 'published'
  | 'ready'
  | 'failed'
  | 'cancelled';

export interface TotalumDeploymentRecord {
  id: string;
  operation_id: string;
  mavly_project_id: string;
  mavly_owner_id: string;
  provider: 'totalum';
  totalum_deployment_id: string | null;
  development_version_id: string | null;
  state: TotalumDeploymentState;
  step: string | null;
  production_url: string | null;
  error_code: string | null;
  error_message: string | null;
  error_details: Record<string, unknown> | null;
  is_current_production: boolean;
  ready_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TotalumDomainRecord {
  id: string;
  hostname: string;
  mavly_project_id: string;
  mavly_owner_id: string;
  provider: 'totalum';
  domain_type: 'custom' | 'mavly_subdomain';
  verification_state: string;
  totalum_status: string | null;
  totalum_ssl_status: string | null;
  is_primary: boolean;
  dns_records: unknown;
  cloudflare_zone_id: string | null;
  cloudflare_record_id: string | null;
  dns_record_type: string | null;
  dns_record_content: string | null;
  dns_proxied: boolean | null;
  dns_ttl: number | null;
  dns_ownership_marker: string | null;
  cloudflare_status: string | null;
  certificate_state: string | null;
  https_state: string | null;
  last_verified_at: string | null;
  last_provider_error_code: string | null;
  created_at: string;
  updated_at: string;
}

export interface HostingDnsOperationRecord {
  id: string;
  operation_id: string;
  hostname: string;
  mavly_project_id: string;
  mavly_owner_id: string;
  status: string;
  action: 'created' | 'reused' | 'updated' | null;
  cloudflare_record_id: string | null;
  dns_target: string | null;
  attempt_count: number;
  last_error_code: string | null;
  last_error_message: string | null;
  last_verified_at: string | null;
  created_at: string;
  updated_at: string;
}

export class TotalumHostingRepositoryError extends Error {
  readonly dbCode: string | null;
  readonly status: number;

  constructor(message: string, dbCode: string | null = null, status = 500) {
    super(message);
    this.name = 'TotalumHostingRepositoryError';
    this.dbCode = dbCode;
    this.status = status;
  }
}

interface PostgrestErrorShape {
  code?: string;
  message?: string;
  details?: string | null;
}

export function isMissingHostingSchemaError(err: unknown): boolean {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : err instanceof TotalumHostingRepositoryError
        ? String(err.dbCode ?? '')
        : '';
  return code === '42P01' || code === 'PGRST205' || code === '42703' || code === 'PGRST204';
}

function dbError(
  context: string,
  error: PostgrestErrorShape | null
): TotalumHostingRepositoryError {
  const code = typeof error?.code === 'string' ? error.code : null;
  console.error(`[totalum-hosting-db] ${context}`, {
    code,
    message: error?.message ?? null,
    details: error?.details ?? null,
  });
  const status = code === '23505' ? 409 : code === '42501' ? 403 : 500;
  return new TotalumHostingRepositoryError(`${context}.`, code, status);
}

export class TotalumHostingRepository {
  private readonly client: SupabaseClient | null;

  constructor(client: SupabaseClient | null) {
    this.client = client;
  }

  private requireClient(): SupabaseClient {
    if (!this.client) {
      throw new TotalumHostingRepositoryError(
        'Server database admin client is not configured.',
        'CLIENT_UNAVAILABLE',
        503
      );
    }
    return this.client;
  }

  async findOperation(
    mavlyProjectId: string,
    ownerId: string,
    operationId: string
  ): Promise<TotalumDeploymentRecord | null> {
    if (!this.client) return null;
    const { data, error } = await this.client
      .from('mavly_project_deployments')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .eq('mavly_owner_id', ownerId)
      .eq('operation_id', operationId)
      .maybeSingle();

    if (error) {
      if (isMissingHostingSchemaError(error)) return null;
      throw dbError('Deployment lookup failed', error);
    }
    return (data as TotalumDeploymentRecord | null) ?? null;
  }

  async insertDeployment(
    record: Omit<TotalumDeploymentRecord, 'id' | 'created_at' | 'updated_at'>
  ): Promise<TotalumDeploymentRecord> {
    const client = this.requireClient();
    const { data, error } = await client
      .from('mavly_project_deployments')
      .insert(record)
      .select('*')
      .single();

    if (error) {
      throw dbError('Deployment persistence failed', error);
    }
    return data as TotalumDeploymentRecord;
  }

  async updateDeployment(
    id: string,
    ownerId: string,
    patch: Partial<TotalumDeploymentRecord>
  ): Promise<TotalumDeploymentRecord | null> {
    const client = this.requireClient();
    const { data, error } = await client
      .from('mavly_project_deployments')
      .update(patch)
      .eq('id', id)
      .eq('mavly_owner_id', ownerId)
      .select('*')
      .maybeSingle();

    if (error) {
      if (isMissingHostingSchemaError(error)) return null;
      throw dbError('Deployment update failed', error);
    }
    return (data as TotalumDeploymentRecord | null) ?? null;
  }

  async listRecentDeployments(
    mavlyProjectId: string,
    ownerId: string,
    limit = 20
  ): Promise<TotalumDeploymentRecord[]> {
    if (!this.client) return [];
    const { data, error } = await this.client
      .from('mavly_project_deployments')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .eq('mavly_owner_id', ownerId)
      .order('created_at', { ascending: false })
      .limit(Math.max(1, Math.min(50, limit)));

    if (error) {
      if (isMissingHostingSchemaError(error)) return [];
      throw dbError('Deployment history read failed', error);
    }
    return (data ?? []) as TotalumDeploymentRecord[];
  }

  async markOnlyProduction(
    mavlyProjectId: string,
    ownerId: string,
    deploymentId: string
  ): Promise<void> {
    if (!this.client) return;
    const { error: clearError } = await this.client
      .from('mavly_project_deployments')
      .update({ is_current_production: false })
      .eq('mavly_project_id', mavlyProjectId)
      .eq('mavly_owner_id', ownerId)
      .eq('is_current_production', true)
      .neq('id', deploymentId);

    if (clearError && !isMissingHostingSchemaError(clearError)) {
      throw dbError('Production deployment clear failed', clearError);
    }

    const { error: setError } = await this.client
      .from('mavly_project_deployments')
      .update({ is_current_production: true })
      .eq('id', deploymentId)
      .eq('mavly_project_id', mavlyProjectId)
      .eq('mavly_owner_id', ownerId);

    if (setError && !isMissingHostingSchemaError(setError)) {
      throw dbError('Production deployment update failed', setError);
    }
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
    if (!this.client) return;
    const { error } = await this.client
      .from('totalum_projects')
      .update(patch)
      .eq('project_id', mavlyProjectId)
      .eq('owner_id', ownerId);

    if (error) {
      console.error('[totalum-hosting-db] totalum_projects update failed', {
        code: error.code ?? null,
        message: error.message ?? null,
      });
    }
  }

  async findDomain(hostname: string): Promise<TotalumDomainRecord | null> {
    if (!this.client) return null;
    const { data, error } = await this.client
      .from('mavly_project_domains')
      .select('*')
      .eq('hostname', hostname)
      .neq('verification_state', 'removed')
      .maybeSingle();

    if (error) {
      if (isMissingHostingSchemaError(error)) return null;
      throw dbError('Domain lookup failed', error);
    }
    return (data as TotalumDomainRecord | null) ?? null;
  }

  async listDomains(
    mavlyProjectId: string,
    ownerId?: string
  ): Promise<TotalumDomainRecord[]> {
    if (!this.client) return [];
    let query = this.client
      .from('mavly_project_domains')
      .select('*')
      .eq('mavly_project_id', mavlyProjectId)
      .neq('verification_state', 'removed')
      .order('created_at', { ascending: true });

    if (ownerId) {
      query = query.eq('mavly_owner_id', ownerId);
    }

    const { data, error } = await query;
    if (error) {
      if (isMissingHostingSchemaError(error)) return [];
      throw dbError('Domain list read failed', error);
    }
    return (data ?? []) as TotalumDomainRecord[];
  }

  async insertDomain(
    record: Omit<TotalumDomainRecord, 'id' | 'created_at' | 'updated_at'>
  ): Promise<TotalumDomainRecord> {
    const client = this.requireClient();
    const { data, error } = await client
      .from('mavly_project_domains')
      .insert(record)
      .select('*')
      .single();

    if (error) {
      throw dbError('Domain insert failed', error);
    }
    return data as TotalumDomainRecord;
  }

  async updateDomain(
    id: string,
    patch: Partial<TotalumDomainRecord>
  ): Promise<TotalumDomainRecord | null> {
    if (!this.client) return null;
    const { data, error } = await this.client
      .from('mavly_project_domains')
      .update(patch)
      .eq('id', id)
      .select('*')
      .maybeSingle();

    if (error) {
      if (isMissingHostingSchemaError(error)) return null;
      throw dbError('Domain update failed', error);
    }
    return (data as TotalumDomainRecord | null) ?? null;
  }

  async markDomainRemoved(
    id: string,
    ownerId: string
  ): Promise<void> {
    if (!this.client) return;
    const { error } = await this.client
      .from('mavly_project_domains')
      .update({
        verification_state: 'removed',
        is_primary: false,
        cloudflare_status: 'removed',
      })
      .eq('id', id)
      .eq('mavly_owner_id', ownerId);

    if (error && !isMissingHostingSchemaError(error)) {
      throw dbError('Domain remove failed', error);
    }
  }

  async findDnsOperationByHostname(
    hostname: string
  ): Promise<HostingDnsOperationRecord | null> {
    if (!this.client) return null;
    const { data, error } = await this.client
      .from('mavly_hosting_dns_operations')
      .select('*')
      .eq('hostname', hostname)
      .maybeSingle();

    if (error) {
      if (isMissingHostingSchemaError(error)) return null;
      throw dbError('DNS operation lookup failed', error);
    }
    return (data as HostingDnsOperationRecord | null) ?? null;
  }

  async insertDnsOperation(
    record: Omit<HostingDnsOperationRecord, 'id' | 'created_at' | 'updated_at'>
  ): Promise<HostingDnsOperationRecord> {
    const client = this.requireClient();
    const { data, error } = await client
      .from('mavly_hosting_dns_operations')
      .insert(record)
      .select('*')
      .single();

    if (error) {
      throw dbError('DNS operation insert failed', error);
    }
    return data as HostingDnsOperationRecord;
  }

  async updateDnsOperation(
    id: string,
    patch: Partial<HostingDnsOperationRecord>
  ): Promise<HostingDnsOperationRecord | null> {
    if (!this.client) return null;
    const { data, error } = await this.client
      .from('mavly_hosting_dns_operations')
      .update(patch)
      .eq('id', id)
      .select('*')
      .maybeSingle();

    if (error) {
      if (isMissingHostingSchemaError(error)) return null;
      throw dbError('DNS operation update failed', error);
    }
    return (data as HostingDnsOperationRecord | null) ?? null;
  }
}
