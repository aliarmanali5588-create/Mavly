import {
  requestTotalumApi,
  type TotalumProjectSummary,
} from './totalumApi';
import type { ProjectDesignSystem } from '../../shared/designSystem';

export type DatabaseEnv = 'dev' | 'live';

export interface DatabaseColumn {
  name: string;
  sqlType?: string;
  kind?: string;
  label?: string;
  notNull?: boolean;
  unique?: boolean;
  default?: string | null;
  options?: string[];
  relation?: { table: string; fkColumn: string; onDelete?: string };
}

export interface DatabaseTable {
  name: string;
  label: string;
  kind: 'table' | 'junction' | 'system';
  primaryKey: string[];
  columns: DatabaseColumn[];
  indexes?: Array<{ name: string; columns: string[]; unique: boolean }>;
  foreignKeys?: Array<{
    column: string;
    table: string;
    toColumn: string;
    onDelete?: string;
  }>;
  rowCountEstimate?: number;
}

export interface DatabaseSchema {
  env: DatabaseEnv;
  tables: DatabaseTable[];
  ddlHash?: string;
  ledger?: { count: number; lastCreatedAt: string | null };
}

export interface DatabaseRowsResult {
  columns: Array<{ name: string; sqlType?: string; kind?: string }>;
  rows: Record<string, unknown>[];
  nextAfter?: string;
  total?: number;
}

export interface DatabaseQueryBody {
  env: DatabaseEnv;
  table: string;
  filter?: Record<string, unknown>;
  search?: string;
  sort?: Array<{ column: string; dir: 'asc' | 'desc' }>;
  page: { limit: number; after?: string; offset?: number };
  count?: boolean;
}

export interface ProjectDomainHostname {
  hostname: string;
  role: 'canonical' | 'alias' | 'sub';
  status: string;
  sslStatus: string;
  dnsRecordsToAdd?: Array<{ type: string; name: string; value: string }>;
  verificationErrors?: string[];
}

export interface ProjectDomain {
  hostname: string;
  status: string;
  sslStatus: string;
  verificationState?: string;
  certificateStatus?: string | null;
  httpsStatus?: string | null;
  verified?: boolean;
  domain?: string;
  kind?: string;
  canonicalHost?: string | null;
  source?: 'purchase' | 'manual';
  hostnames?: ProjectDomainHostname[];
  dnsRecordsToAdd?: Array<{ type: string; name: string; value: string }>;
  redirects?: Record<string, unknown>;
}

export interface SiteAnalytics {
  series?: Array<Record<string, number | string>>;
  top?: Array<Record<string, number | string>>;
  window?: { from?: string; to?: string; granularity?: string };
  source?: string;
  approximate?: { uniques?: boolean };
  cachedAt?: string;
}

export interface ProjectUsage {
  range?: { from: string; to: string };
  groupBy?: string;
  env?: string;
  dimensions?: Array<{
    dimension: string;
    units: number;
    unit: string;
    credits: number;
    period?: { from: string; to: string };
  }>;
  totals?: { credits: number; byDimension?: Record<string, unknown> };
  infrastructure?: {
    d1?: { rowsRead?: number; rowsWritten?: number; storageBytes?: number };
    worker?: { requests?: number; cpuMs?: number };
    storage?: { bytes?: number };
  };
  accrualPending?: number;
}

export interface ProjectFileEntry {
  path: string;
  name: string;
  type: 'file' | 'folder';
  size?: number;
  depth: number;
}

export interface ProjectFileTree {
  entries: ProjectFileEntry[];
  totalEntries: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  commitSha: string | null;
  filesCount: number;
}

export interface SourceArchive {
  filesCount: number | null;
  lastCommitSha: string | null;
  downloadUrl: string;
  format: 'tar.gz' | 'zip' | 'archive';
}

export interface ProjectFileContent {
  path: string;
  name: string;
  size: number;
  encoding: 'utf8' | 'base64';
  content: string;
  commitSha: string | null;
}

export interface ProjectSettings extends Record<string, unknown> {
  projectId?: string;
  label?: string;
  description?: string;
  engineVersion?: string;
  engineState?: string;
  lifecycle?: { state?: string; pausedAt?: string | null; resumable?: boolean };
  state?: string;
  preview?: { url?: string; status?: string; deployState?: string };
  temporalDevelopmentProjectUrl?: string;
  productionProjectUrl?: string;
  createdAt?: string;
  creditLimits?: {
    maxDevelopmentCreditsPerMonth?: number | null;
    maxInfrastructureCreditsPerMonth?: number | null;
  };
  customDomain?: ProjectDomain | null;
}

function projectPath(projectId: string, suffix: string): string {
  return `/api/totalum/projects/${encodeURIComponent(projectId)}${suffix}`;
}

export function getDatabaseSchema(
  accessToken: string,
  projectId: string,
  env: DatabaseEnv
): Promise<DatabaseSchema> {
  return requestTotalumApi<DatabaseSchema>(
    projectPath(projectId, `/database/schema?env=${env}`),
    accessToken
  );
}

export function queryDatabaseRows(
  accessToken: string,
  projectId: string,
  body: DatabaseQueryBody
): Promise<DatabaseRowsResult> {
  return requestTotalumApi<DatabaseRowsResult>(
    projectPath(projectId, '/database/rows'),
    accessToken,
    { method: 'POST', body, timeoutMs: 30000 }
  );
}

export function createDatabaseRecord(
  accessToken: string,
  projectId: string,
  body: { env: DatabaseEnv; table: string; data: Record<string, unknown> }
): Promise<{ row: Record<string, unknown> }> {
  return requestTotalumApi<{ row: Record<string, unknown> }>(
    projectPath(projectId, '/database/records'),
    accessToken,
    { method: 'POST', body, timeoutMs: 30000 }
  );
}

export function updateDatabaseRecord(
  accessToken: string,
  projectId: string,
  recordId: string,
  body: { env: DatabaseEnv; table: string; data: Record<string, unknown> }
): Promise<{ row: Record<string, unknown> }> {
  return requestTotalumApi<{ row: Record<string, unknown> }>(
    projectPath(
      projectId,
      `/database/records/${encodeURIComponent(recordId)}`
    ),
    accessToken,
    { method: 'PATCH', body, timeoutMs: 30000 }
  );
}

export function deleteDatabaseRecord(
  accessToken: string,
  projectId: string,
  recordId: string,
  body: { env: DatabaseEnv; table: string }
): Promise<{ deleted: boolean; id: unknown }> {
  return requestTotalumApi<{ deleted: boolean; id: unknown }>(
    projectPath(
      projectId,
      `/database/records/${encodeURIComponent(recordId)}`
    ),
    accessToken,
    { method: 'DELETE', body, timeoutMs: 30000 }
  );
}

export function getProjectDomain(
  accessToken: string,
  projectId: string
): Promise<ProjectDomain | null> {
  return requestTotalumApi<ProjectDomain | null>(
    projectPath(projectId, '/domain'),
    accessToken,
    { allowNull: true }
  );
}

export function setProjectDomain(
  accessToken: string,
  projectId: string,
  hostname: string
): Promise<ProjectDomain> {
  return requestTotalumApi<ProjectDomain>(
    projectPath(projectId, '/domain'),
    accessToken,
    { method: 'PUT', body: { hostname }, timeoutMs: 30000 }
  );
}

export function getSiteAnalytics(
  accessToken: string,
  projectId: string,
  params: {
    from?: string;
    to?: string;
    granularity?: 'minute' | 'hour' | 'day';
    metric?: string[];
    dimension?: string;
    limit?: number;
    env?: DatabaseEnv;
  }
): Promise<SiteAnalytics> {
  const query = new URLSearchParams();
  if (params.from) query.set('from', params.from);
  if (params.to) query.set('to', params.to);
  if (params.granularity) query.set('granularity', params.granularity);
  if (params.metric?.length) query.set('metric', params.metric.join(','));
  if (params.dimension) query.set('dimension', params.dimension);
  if (params.limit) query.set('limit', String(params.limit));
  if (params.env) query.set('env', params.env);
  const suffix = query.toString();
  return requestTotalumApi<SiteAnalytics>(
    projectPath(projectId, `/analytics${suffix ? `?${suffix}` : ''}`),
    accessToken,
    { timeoutMs: 30000 }
  );
}

export function getProjectUsage(
  accessToken: string,
  projectId: string,
  params: {
    from: string;
    to: string;
    groupBy?: 'day' | 'month';
    env?: 'dev' | 'live' | 'all';
  }
): Promise<ProjectUsage> {
  const query = new URLSearchParams({ from: params.from, to: params.to });
  if (params.groupBy) query.set('groupBy', params.groupBy);
  if (params.env) query.set('env', params.env);
  return requestTotalumApi<ProjectUsage>(
    projectPath(projectId, `/usage?${query.toString()}`),
    accessToken,
    { timeoutMs: 30000 }
  );
}

export function getProjectFileTree(
  accessToken: string,
  projectId: string,
  params: { path?: string; limit?: number; offset?: number } = {}
): Promise<ProjectFileTree> {
  const query = new URLSearchParams();
  if (params.path) query.set('path', params.path);
  if (params.limit) query.set('limit', String(params.limit));
  if (params.offset) query.set('offset', String(params.offset));
  const suffix = query.toString();
  return requestTotalumApi<ProjectFileTree>(
    projectPath(projectId, `/files/tree${suffix ? `?${suffix}` : ''}`),
    accessToken,
    { timeoutMs: 30000 }
  );
}

export function readProjectFile(
  accessToken: string,
  projectId: string,
  path: string
): Promise<ProjectFileContent> {
  return requestTotalumApi<ProjectFileContent>(
    projectPath(projectId, `/files/content?path=${encodeURIComponent(path)}`),
    accessToken,
    { timeoutMs: 30000 }
  );
}

export function downloadProjectSource(
  accessToken: string,
  projectId: string
): Promise<SourceArchive> {
  return requestTotalumApi<SourceArchive>(
    projectPath(projectId, '/source-code/download'),
    accessToken,
    { timeoutMs: 40000 }
  );
}

export function getProjectSettings(
  accessToken: string,
  projectId: string
): Promise<ProjectSettings> {
  return requestTotalumApi<ProjectSettings>(
    projectPath(projectId, '/settings'),
    accessToken,
    { timeoutMs: 30000 }
  );
}

export function updateProjectSettings(
  accessToken: string,
  projectId: string,
  patch: { label?: string; description?: string | null }
): Promise<Record<string, unknown>> {
  return requestTotalumApi<Record<string, unknown>>(
    projectPath(projectId, '/settings'),
    accessToken,
    { method: 'PATCH', body: patch, timeoutMs: 25000 }
  );
}

export function getProjectState(
  accessToken: string,
  projectId: string
): Promise<Record<string, unknown>> {
  return requestTotalumApi<Record<string, unknown>>(
    projectPath(projectId, '/state'),
    accessToken,
    { timeoutMs: 25000 }
  );
}

export interface DesignSystemResponse {
  designSystem: ProjectDesignSystem;
  persisted: boolean;
  ready: boolean;
}

export function getProjectDesignSystem(
  accessToken: string,
  projectId: string
): Promise<DesignSystemResponse> {
  return requestTotalumApi<DesignSystemResponse>(
    projectPath(projectId, '/design-system'),
    accessToken,
    { timeoutMs: 25000 }
  );
}

export function saveProjectDesignSystem(
  accessToken: string,
  projectId: string,
  designSystem: ProjectDesignSystem,
  baseRevision: number
): Promise<{ designSystem: ProjectDesignSystem }> {
  return requestTotalumApi<{ designSystem: ProjectDesignSystem }>(
    projectPath(projectId, '/design-system'),
    accessToken,
    {
      method: 'PUT',
      body: { designSystem, baseRevision },
      timeoutMs: 25000,
    }
  );
}

export function createDesignPreviewSession(
  accessToken: string,
  projectId: string,
  designSystem: ProjectDesignSystem
): Promise<{ url: string; snapshotId: string }> {
  return requestTotalumApi<{ url: string; snapshotId: string }>(
    projectPath(projectId, '/design-system/preview-session'),
    accessToken,
    {
      method: 'POST',
      body: { designSystem },
      timeoutMs: 25000,
    }
  );
}

export function generateAiDesignSystem(
  accessToken: string,
  projectId: string,
  prompt: string
): Promise<{ designSystem: ProjectDesignSystem }> {
  return requestTotalumApi<{ designSystem: ProjectDesignSystem }>(
    projectPath(projectId, '/design-system/generate'),
    accessToken,
    {
      method: 'POST',
      body: { prompt },
      timeoutMs: 60000,
    }
  );
}

export type { TotalumProjectSummary };

export interface HostingDnsInstruction {
  type: string;
  name: string;
  value: string;
  purpose: string;
}

export interface HostingDomain {
  hostname: string;
  domainType: 'mavly_subdomain' | 'custom';
  vercelProjectId: string;
  verificationState: string;
  verified: boolean;
  active: boolean;
  isPrimary: boolean;
  verification: unknown;
  dnsRecords: unknown;
  dnsInstructions: HostingDnsInstruction[];
  requiresDns: boolean;
  cloudflareRecordId: string | null;
  dnsRecordType: string | null;
  dnsRecordContent: string | null;
  dnsProxied: boolean | null;
  dnsTtl: number | null;
  cloudflareStatus: string | null;
  vercelVerificationState: string | null;
  certificateState: string | null;
  httpsState: string | null;
  lastVerifiedAt: string | null;
  lastProviderErrorCode: string | null;
}

export interface HostingOverview {
  provider: 'vercel';
  enabled: boolean;
  configured: boolean;
  configErrors: string[];
  dnsAutomation: {
    enabled: boolean;
    configured: boolean;
    zoneName: string;
    customerSubdomainSuffix: string;
    apiHealthy: boolean | null;
    lastCheckedAt: string | null;
    lastError: string | null;
  } | null;
  project: {
    vercelProjectId: string;
    vercelProjectName: string;
    vercelTeamId: string | null;
    framework: string | null;
    productionDomain: string | null;
    vercelProjectUrl: string | null;
    latestSuccessfulDeploymentId: string | null;
    deploymentStatus: string;
    createdAt: string;
    updatedAt: string;
  } | null;
  deployment: {
    id: string;
    operationId: string;
    state: string;
    step: string | null;
    deploymentId: string | null;
    deploymentUrl: string | null;
    target: string;
    errorMessage: string | null;
    errorDetails: Record<string, unknown> | null;
    isCurrentProduction: boolean;
    createdAt: string;
    readyAt: string | null;
  } | null;
  hostingState:
    | 'not_published'
    | 'project_pending'
    | 'deployment_pending'
    | 'building'
    | 'ready'
    | 'failed'
    | 'cancelled';
  productionUrl: string | null;
  subdomain: {
    expectedHostname: string;
    domain: HostingDomain | null;
    active: boolean;
  };
  domains: HostingDomain[];
}

export function getProjectHosting(
  accessToken: string,
  projectId: string
): Promise<HostingOverview> {
  return requestTotalumApi<HostingOverview>(
    projectPath(projectId, '/domains'),
    accessToken,
    { timeoutMs: 30000 }
  );
}

export function attachCustomProjectDomain(
  accessToken: string,
  projectId: string,
  hostname: string
): Promise<ProjectDomain & { domain?: HostingDomain }> {
  return requestTotalumApi<ProjectDomain & { domain?: HostingDomain }>(
    projectPath(projectId, '/domains/custom'),
    accessToken,
    {
      method: 'POST',
      body: { hostname },
      timeoutMs: 30000,
    }
  );
}

export function attachProjectSubdomain(
  accessToken: string,
  projectId: string
): Promise<ProjectDomain & { domain?: HostingDomain }> {
  return requestTotalumApi<ProjectDomain & { domain?: HostingDomain }>(
    projectPath(projectId, '/domains/subdomain'),
    accessToken,
    {
      method: 'POST',
      timeoutMs: 30000,
    }
  );
}

export function verifyProjectHostingDomain(
  accessToken: string,
  projectId: string,
  hostname: string
): Promise<ProjectDomain & { domain?: HostingDomain }> {
  return requestTotalumApi<ProjectDomain & { domain?: HostingDomain }>(
    projectPath(projectId, `/domains/${encodeURIComponent(hostname)}/verify`),
    accessToken,
    {
      method: 'POST',
      timeoutMs: 30000,
    }
  );
}

export function removeProjectHostingDomain(
  accessToken: string,
  projectId: string,
  hostname: string
): Promise<{ removed: boolean }> {
  return requestTotalumApi<{ removed: boolean }>(
    projectPath(projectId, `/domains/${encodeURIComponent(hostname)}`),
    accessToken,
    {
      method: 'DELETE',
      timeoutMs: 30000,
    }
  );
}
