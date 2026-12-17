import { randomUUID } from 'node:crypto';
import type { ServerConfig } from '../config.ts';
import { sanitizeExternalHttpsUrl } from '../config.ts';
import { callTotalumApi, type TotalumCallResult } from '../totalumClient.ts';
import type {
  DnsAutomation,
  DnsAutomationDomainResult,
  DnsAutomationStatusSummary,
} from '../cloudflare/dnsAutomationTypes.ts';
import { normalizeHostname } from '../cloudflare/cloudflareDnsService.ts';
import {
  isMissingHostingSchemaError,
  TotalumHostingRepository,
  TotalumHostingRepositoryError,
  type TotalumDeploymentRecord,
  type TotalumDeploymentState,
  type TotalumDomainRecord,
} from './totalumHostingRepository.ts';

export interface DnsInstruction {
  type: string;
  name: string;
  value: string;
  purpose: string;
}

export interface TotalumDomainView {
  hostname: string;
  domainType: 'custom' | 'mavly_subdomain';
  verificationState: string;
  totalumStatus: string | null;
  totalumSslStatus: string | null;
  verified: boolean;
  active: boolean;
  isPrimary: boolean;
  dnsRecords: DnsInstruction[];
  dnsInstructions: DnsInstruction[];
  requiresDns: boolean;
  cloudflareRecordId: string | null;
  dnsRecordType: string | null;
  dnsRecordContent: string | null;
  dnsProxied: boolean | null;
  dnsTtl: number | null;
  cloudflareStatus: string | null;
  certificateState: string | null;
  httpsState: string | null;
  lastVerifiedAt: string | null;
  lastProviderErrorCode: string | null;
}

export type HostingState =
  | 'not_published'
  | 'project_pending'
  | 'deployment_pending'
  | 'building'
  | 'ready'
  | 'failed'
  | 'cancelled';

export interface TotalumHostingOverview {
  provider: 'totalum';
  enabled: boolean;
  configured: boolean;
  configErrors: string[];
  oneDomainPerProject: true;
  dnsAutomation: DnsAutomationStatusSummary | null;
  project: {
    projectId: string;
    totalumProjectUrl: string | null;
    deploymentStatus: string;
    updatedAt: string | null;
  };
  deployment: {
    id: string;
    operationId: string;
    state: string;
    step: string | null;
    deploymentId: string | null;
    deploymentUrl: string | null;
    target: 'production';
    errorMessage: string | null;
    errorDetails: Record<string, unknown> | null;
    isCurrentProduction: boolean;
    createdAt: string;
    readyAt: string | null;
  } | null;
  hostingState: HostingState;
  productionUrl: string | null;
  subdomain: {
    expectedHostname: string | null;
    domain: TotalumDomainView | null;
    active: boolean;
  };
  domains: TotalumDomainView[];
}

export interface HostingServiceFailure {
  ok: false;
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface TotalumPublishSuccess {
  ok: true;
  status: string;
  step: string | null;
  deploymentId: string | null;
  deploymentUrl: string | null;
  productionUrl: string | null;
  duplicate: boolean;
  warnings: string[];
  domain: TotalumDomainView | null;
}

export interface TotalumStatusSuccess {
  ok: true;
  status: string;
  step: string | null;
  isDeploying: boolean;
  deploymentId: string | null;
  deploymentUrl: string | null;
  productionUrl: string | null;
  errorMessage: string | null;
  errorDetails: Record<string, unknown> | null;
  readyAt: string | null;
}

export interface TotalumDomainSuccess {
  ok: true;
  domain: TotalumDomainView;
  warnings: string[];
}

export type TotalumCallFn = <T = Record<string, unknown>>(
  config: ServerConfig,
  endpointPath: string,
  options?: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: unknown;
    timeoutMs?: number;
  }
) => Promise<TotalumCallResult<T>>;

export interface TotalumHostingServiceDeps {
  config: ServerConfig;
  repo: TotalumHostingRepository;
  dnsAutomation?: DnsAutomation;
  totalumCall?: TotalumCallFn;
}

const VALID_HOSTNAME_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const RESERVED_PLATFORM_HOSTS = new Set(['mavly.xyz', 'www.mavly.xyz']);

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function normalizeTotalumHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    return sanitizeExternalHttpsUrl(trimmed);
  }
  return sanitizeExternalHttpsUrl(`https://${trimmed.replace(/^\/+/, '')}`);
}

export function isValidCustomerCustomDomain(
  raw: string,
  subdomainSuffix?: string | null
): { ok: true; hostname: string } | { ok: false; code: string; message: string } {
  const hostname = normalizeHostname(raw);
  if (!hostname || !VALID_HOSTNAME_RE.test(hostname)) {
    return {
      ok: false,
      code: 'INVALID_DOMAIN',
      message: 'Enter a valid domain name such as example.com or app.example.com.',
    };
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
    return {
      ok: false,
      code: 'INVALID_DOMAIN',
      message: 'IP addresses cannot be attached as custom domains.',
    };
  }
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return {
      ok: false,
      code: 'INVALID_DOMAIN',
      message: 'Local or internal hostnames cannot be used.',
    };
  }
  if (
    hostname === 'totalum-project.com' ||
    hostname.endsWith('.totalum-project.com') ||
    hostname === 'webapp-project.com' ||
    hostname.endsWith('.webapp-project.com')
  ) {
    return {
      ok: false,
      code: 'RESERVED_TOTALUM_HOST',
      message:
        'Totalum runtime hostnames are already assigned automatically and do not need to be connected as custom domains.',
    };
  }
  if (RESERVED_PLATFORM_HOSTS.has(hostname)) {
    return {
      ok: false,
      code: 'RESERVED_PLATFORM_HOST',
      message: 'That Mavly platform domain is reserved.',
    };
  }
  if (subdomainSuffix && hostname.endsWith(`.${subdomainSuffix}`)) {
    return {
      ok: false,
      code: 'USE_SUBDOMAIN_FLOW',
      message: `Use the Mavly subdomain option for hostnames under ${subdomainSuffix}.`,
    };
  }
  return { ok: true, hostname };
}

export function buildMavlySubdomainHostname(
  projectId: string,
  suffix: string
): string | null {
  if (!suffix) return null;
  const normalizedSuffix = normalizeHostname(suffix);
  const cleanLabel = projectId
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
  if (!cleanLabel) return null;
  return `${cleanLabel}.${normalizedSuffix}`;
}

export function extractTotalumDnsInstructions(
  rawDomain: Record<string, unknown> | null,
  hostname: string
): DnsInstruction[] {
  if (!rawDomain) return [];
  const results: DnsInstruction[] = [];
  const seen = new Set<string>();

  const pushRecord = (entry: unknown, defaultPurpose: string) => {
    const obj = asObject(entry);
    if (!obj) return;
    const type = asString(obj.type)?.toUpperCase() ?? '';
    const name = asString(obj.name) ?? hostname;
    const value = asString(obj.value) ?? asString(obj.target) ?? asString(obj.content) ?? '';
    if (!type || !value) return;
    const purpose =
      asString(obj.purpose) ??
      (type === 'TXT' ? 'Domain ownership verification' : defaultPurpose);
    const key = `${type}:${name}:${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ type, name, value, purpose });
  };

  if (Array.isArray(rawDomain.dnsRecordsToAdd)) {
    for (const entry of rawDomain.dnsRecordsToAdd) {
      pushRecord(entry, 'Route traffic to Totalum hosting');
    }
  }
  if (Array.isArray(rawDomain.hostnames)) {
    for (const hostEntry of rawDomain.hostnames) {
      const hostObj = asObject(hostEntry);
      if (hostObj && Array.isArray(hostObj.dnsRecordsToAdd)) {
        for (const entry of hostObj.dnsRecordsToAdd) {
          pushRecord(entry, 'Route traffic to Totalum hosting');
        }
      }
    }
  }
  return results;
}

export function isTotalumDomainTrulyActive(
  rawDomain: Record<string, unknown> | null
): { status: string | null; sslStatus: string | null; active: boolean } {
  if (!rawDomain) {
    return { status: null, sslStatus: null, active: false };
  }
  const status = asString(rawDomain.status)?.toLowerCase() ?? null;
  const sslStatus = asString(rawDomain.sslStatus)?.toLowerCase() ?? null;
  // Totalum requires both domain routing status and SSL status to be active
  // before the custom domain is genuinely serving HTTPS traffic.
  const active = status === 'active' && sslStatus === 'active';
  return { status, sslStatus, active };
}

function mapTotalumDeployStatus(raw: Record<string, unknown>): {
  state: TotalumDeploymentState;
  step: string | null;
  isDeploying: boolean;
  errorMessage: string | null;
  errorDetails: Record<string, unknown> | null;
  productionUrl: string | null;
  deploymentId: string | null;
  developmentVersionId: string | null;
  readyAt: string | null;
} {
  const statusRaw = asString(raw.status)?.toLowerCase() ?? 'not_deployed';
  const progress = asObject(raw.progress);
  const stage = asString(progress?.stage)?.toLowerCase() ?? null;
  const errorDetailsObj = asObject(raw.errorDetails);
  const errorMessage =
    asString(errorDetailsObj?.message) ?? asString(raw.errorMessage) ?? null;

  const deploymentId =
    asString(raw.deploymentId) ?? asString(raw.versionId) ?? null;
  const developmentVersionId =
    asString(raw.developmentVersionId) ??
    asString(errorDetailsObj?.versionId) ??
    null;
  const productionUrl =
    normalizeTotalumHttpsUrl(raw.productionProjectUrl) ??
    normalizeTotalumHttpsUrl(raw.liveUrl) ??
    null;

  if (statusRaw === 'success' || statusRaw === 'ready' || statusRaw === 'published') {
    return {
      state: 'published',
      step: stage ?? 'done',
      isDeploying: false,
      errorMessage: null,
      errorDetails: null,
      productionUrl,
      deploymentId,
      developmentVersionId,
      readyAt: asString(raw.createdAt) ?? new Date().toISOString(),
    };
  }

  if (statusRaw === 'error' || statusRaw === 'failed') {
    return {
      state: 'failed',
      step: asString(progress?.failedStage)?.toLowerCase() ?? stage ?? 'failed',
      isDeploying: false,
      errorMessage: errorMessage ?? 'Totalum deployment failed.',
      errorDetails: errorDetailsObj,
      productionUrl,
      deploymentId,
      developmentVersionId,
      readyAt: null,
    };
  }

  if (statusRaw === 'cancelled' || statusRaw === 'canceled') {
    return {
      state: 'cancelled',
      step: stage,
      isDeploying: false,
      errorMessage,
      errorDetails: errorDetailsObj,
      productionUrl,
      deploymentId,
      developmentVersionId,
      readyAt: null,
    };
  }

  if (statusRaw === 'deploying' || statusRaw === 'queued' || statusRaw === 'running' || stage) {
    const activeState: TotalumDeploymentState =
      stage === 'build' || stage === 'building'
        ? 'building'
        : stage === 'migration'
          ? 'migration'
          : stage === 'upload'
            ? 'upload'
            : stage === 'probe'
              ? 'probe'
              : stage === 'fixing'
                ? 'fixing'
                : statusRaw === 'queued'
                  ? 'queued'
                  : 'deploying';

    return {
      state: activeState,
      step: stage ?? statusRaw,
      isDeploying: true,
      errorMessage: null,
      errorDetails: null,
      productionUrl,
      deploymentId,
      developmentVersionId,
      readyAt: null,
    };
  }

  return {
    state: 'queued',
    step: stage,
    isDeploying: false,
    errorMessage,
    errorDetails: errorDetailsObj,
    productionUrl,
    deploymentId,
    developmentVersionId,
    readyAt: null,
  };
}

function toDomainView(record: TotalumDomainRecord): TotalumDomainView {
  const instructions = Array.isArray(record.dns_records)
    ? (record.dns_records as DnsInstruction[])
    : [];
  const active =
    record.verification_state === 'active' ||
    (record.totalum_status === 'active' && record.totalum_ssl_status === 'active');

  return {
    hostname: record.hostname,
    domainType: record.domain_type,
    verificationState: record.verification_state,
    totalumStatus: record.totalum_status,
    totalumSslStatus: record.totalum_ssl_status,
    verified: active,
    active,
    isPrimary: record.is_primary,
    dnsRecords: instructions,
    dnsInstructions: instructions,
    requiresDns: !active && instructions.length > 0,
    cloudflareRecordId: record.cloudflare_record_id,
    dnsRecordType: record.dns_record_type,
    dnsRecordContent: record.dns_record_content,
    dnsProxied: record.dns_proxied,
    dnsTtl: record.dns_ttl,
    cloudflareStatus: record.cloudflare_status,
    certificateState: record.certificate_state,
    httpsState: record.https_state,
    lastVerifiedAt: record.last_verified_at,
    lastProviderErrorCode: record.last_provider_error_code,
  };
}

function mapTotalumErrorStatus(
  result: TotalumCallResult<unknown>
): { status: number; code: string; message: string; details?: Record<string, unknown> } {
  const code = result.error?.errorCode ?? `TOTALUM_HTTP_${result.status}`;
  const message = result.error?.errorMessage ?? 'Totalum request failed.';
  const details = asObject(result.error?.errorDetails) ?? undefined;

  if (code === 'DESTRUCTIVE_MIGRATION_NEEDS_CONFIRMATION') {
    return { status: 409, code, message, details };
  }
  if (
    code === 'AGENT_RUNNING' ||
    code === 'DEPLOYMENT_RUNNING' ||
    code === 'OPERATION_IN_PROGRESS'
  ) {
    return { status: 409, code, message, details };
  }
  if (
    code === 'PROJECT_CREDIT_LIMIT_REACHED' ||
    code === 'INSUFFICIENT_CREDITS'
  ) {
    return { status: 402, code, message, details };
  }
  return {
    status: result.status >= 400 ? result.status : 502,
    code,
    message,
    details,
  };
}

export class TotalumHostingService {
  private readonly config: ServerConfig;
  private readonly repo: TotalumHostingRepository;
  private readonly dnsAutomation?: DnsAutomation;
  private readonly totalumCall: TotalumCallFn;

  constructor(deps: TotalumHostingServiceDeps) {
    this.config = deps.config;
    this.repo = deps.repo;
    this.dnsAutomation = deps.dnsAutomation;
    this.totalumCall = deps.totalumCall ?? callTotalumApi;
  }

  private ensureConfigured(): HostingServiceFailure | null {
    if (!this.config.totalumApiKey) {
      return {
        ok: false,
        status: 503,
        code: 'TOTALUM_UNCONFIGURED',
        message: 'Totalum API integration is not configured on the server.',
      };
    }
    return null;
  }

  async publish(params: {
    userId: string;
    mavlyProjectId: string;
    operationId?: string;
    confirmDestructiveMigrations?: boolean;
  }): Promise<TotalumPublishSuccess | HostingServiceFailure> {
    const configErr = this.ensureConfigured();
    if (configErr) return configErr;

    const operationId = params.operationId?.trim() || randomUUID();
    const existingOp = await this.repo
      .findOperation(params.mavlyProjectId, params.userId, operationId)
      .catch(() => null);

    if (existingOp) {
      const domains = await this.listProjectDomains({
        userId: params.userId,
        mavlyProjectId: params.mavlyProjectId,
      });
      const primaryDomain =
        domains.find((d) => d.active) ?? domains[0] ?? null;
      return {
        ok: true,
        status: existingOp.state,
        step: existingOp.step,
        deploymentId: existingOp.totalum_deployment_id,
        deploymentUrl: existingOp.production_url,
        productionUrl: primaryDomain?.active
          ? `https://${primaryDomain.hostname}`
          : existingOp.production_url,
        duplicate: true,
        warnings: [],
        domain: primaryDomain,
      };
    }

    const deployBody: Record<string, unknown> = {};
    if (params.confirmDestructiveMigrations === true) {
      deployBody.confirmDestructiveMigrations = true;
    }

    const remoteRes = await this.totalumCall<Record<string, unknown>>(
      this.config,
      `/projects/${encodeURIComponent(params.mavlyProjectId)}/deployments/deploy`,
      {
        method: 'POST',
        body: deployBody,
        timeoutMs: 45000,
      }
    );

    if (!remoteRes.ok || !remoteRes.data) {
      const mapped = mapTotalumErrorStatus(remoteRes);
      return { ok: false, ...mapped };
    }

    const mapped = mapTotalumDeployStatus(remoteRes.data);
    const warnings: string[] = [];

    // Best-effort local deployment history persistence: a missing migration 040
    // or transient DB fault must never fail a Totalum deployment that already started.
    let savedRecord: TotalumDeploymentRecord | null = null;
    try {
      savedRecord = await this.repo.insertDeployment({
        operation_id: operationId,
        mavly_project_id: params.mavlyProjectId,
        mavly_owner_id: params.userId,
        provider: 'totalum',
        totalum_deployment_id: mapped.deploymentId,
        development_version_id: mapped.developmentVersionId,
        state: mapped.state,
        step: mapped.step,
        production_url: mapped.productionUrl,
        error_code: null,
        error_message: mapped.errorMessage,
        error_details: mapped.errorDetails,
        is_current_production: mapped.state === 'published',
        ready_at: mapped.readyAt,
      });
      if (savedRecord && mapped.state === 'published') {
        await this.repo.markOnlyProduction(
          params.mavlyProjectId,
          params.userId,
          savedRecord.id
        );
      }
    } catch (err) {
      if (
        err instanceof TotalumHostingRepositoryError &&
        err.dbCode === '23505'
      ) {
        savedRecord = await this.repo
          .findOperation(params.mavlyProjectId, params.userId, operationId)
          .catch(() => null);
      } else {
        console.warn('[totalum-hosting] non-fatal deployment audit write skipped:', {
          projectId: params.mavlyProjectId,
          code: err instanceof TotalumHostingRepositoryError ? err.dbCode : null,
          error: err instanceof Error ? err.message : String(err),
        });
        warnings.push('Deployment started on Totalum.');
      }
    }

    const domains = await this.listProjectDomains({
      userId: params.userId,
      mavlyProjectId: params.mavlyProjectId,
    });
    const activeDomain = domains.find((d) => d.active) ?? null;
    const effectiveProductionUrl = activeDomain
      ? `https://${activeDomain.hostname}`
      : mapped.productionUrl;

    await this.repo
      .updateMavlyProjectDeployment(params.mavlyProjectId, params.userId, {
        deployment_status:
          mapped.state === 'published' ? 'published' : mapped.state,
        ...(effectiveProductionUrl
          ? { production_url: effectiveProductionUrl }
          : {}),
        last_build_error: mapped.errorMessage,
      })
      .catch(() => undefined);

    return {
      ok: true,
      status: mapped.state,
      step: mapped.step,
      deploymentId: mapped.deploymentId ?? savedRecord?.id ?? operationId,
      deploymentUrl: mapped.productionUrl,
      productionUrl: effectiveProductionUrl,
      duplicate: false,
      warnings,
      domain: activeDomain ?? domains[0] ?? null,
    };
  }

  async refreshStatus(params: {
    userId: string;
    mavlyProjectId: string;
    storedProductionUrl?: string | null;
    storedDeploymentStatus?: string | null;
  }): Promise<TotalumStatusSuccess | HostingServiceFailure> {
    const configErr = this.ensureConfigured();
    if (configErr) return configErr;

    const statusRes = await this.totalumCall<Record<string, unknown>>(
      this.config,
      `/projects/${encodeURIComponent(params.mavlyProjectId)}/deployments/status`,
      { method: 'GET', timeoutMs: 25000 }
    );

    if (!statusRes.ok || !statusRes.data) {
      const mapped = mapTotalumErrorStatus(statusRes);
      return { ok: false, ...mapped };
    }

    const raw = statusRes.data;
    const rawStatus = asString(raw.status)?.toLowerCase() ?? 'not_deployed';

    if (rawStatus === 'not_deployed' || rawStatus === 'none') {
      return {
        ok: true,
        status: 'not_deployed',
        step: null,
        isDeploying: false,
        deploymentId: null,
        deploymentUrl: null,
        productionUrl: params.storedProductionUrl ?? null,
        errorMessage: null,
        errorDetails: null,
        readyAt: null,
      };
    }

    const mapped = mapTotalumDeployStatus(raw);
    let totalumLiveUrl = mapped.productionUrl;

    // Totalum's /deployments/status does not always repeat productionProjectUrl
    // after completion; read the project metadata once when published so we keep
    // totalum_projects.production_url synchronized.
    if (!totalumLiveUrl && (mapped.state === 'published' || !mapped.isDeploying)) {
      const projectRes = await this.totalumCall<Record<string, unknown>>(
        this.config,
        `/projects/${encodeURIComponent(params.mavlyProjectId)}`,
        { method: 'GET', timeoutMs: 15000 }
      ).catch(() => null);
      if (projectRes?.ok && projectRes.data) {
        totalumLiveUrl = normalizeTotalumHttpsUrl(
          projectRes.data.productionProjectUrl
        );
      }
    }

    const domains = await this.listProjectDomains({
      userId: params.userId,
      mavlyProjectId: params.mavlyProjectId,
    });
    const activeDomain = domains.find((d) => d.active) ?? null;
    const effectiveProductionUrl = activeDomain
      ? `https://${activeDomain.hostname}`
      : totalumLiveUrl ?? params.storedProductionUrl ?? null;

    try {
      const recent = await this.repo.listRecentDeployments(
        params.mavlyProjectId,
        params.userId,
        1
      );
      const latest = recent[0] ?? null;
      if (latest) {
        await this.repo.updateDeployment(latest.id, params.userId, {
          state: mapped.state,
          step: mapped.step,
          totalum_deployment_id:
            mapped.deploymentId ?? latest.totalum_deployment_id,
          development_version_id:
            mapped.developmentVersionId ?? latest.development_version_id,
          production_url: totalumLiveUrl ?? latest.production_url,
          error_message: mapped.errorMessage,
          error_details: mapped.errorDetails,
          ready_at: mapped.readyAt ?? latest.ready_at,
        });
        if (mapped.state === 'published') {
          await this.repo.markOnlyProduction(
            params.mavlyProjectId,
            params.userId,
            latest.id
          );
        }
      }
    } catch {
      // Non-fatal history sync
    }

    await this.repo
      .updateMavlyProjectDeployment(params.mavlyProjectId, params.userId, {
        deployment_status: mapped.state,
        ...(effectiveProductionUrl
          ? { production_url: effectiveProductionUrl }
          : {}),
        last_build_error: mapped.errorMessage,
      })
      .catch(() => undefined);

    return {
      ok: true,
      status: mapped.state,
      step: mapped.step,
      isDeploying: mapped.isDeploying,
      deploymentId: mapped.deploymentId,
      deploymentUrl: totalumLiveUrl,
      productionUrl: effectiveProductionUrl,
      errorMessage: mapped.errorMessage,
      errorDetails: mapped.errorDetails,
      readyAt: mapped.readyAt,
    };
  }

  async listDeployments(params: {
    userId: string;
    mavlyProjectId: string;
  }) {
    const rows = await this.repo.listRecentDeployments(
      params.mavlyProjectId,
      params.userId,
      20
    );
    return rows.map((row) => ({
      id: row.id,
      operationId: row.operation_id,
      state: row.state,
      step: row.step,
      deploymentId: row.totalum_deployment_id,
      deploymentUrl: row.production_url,
      framework: 'nextjs-totalum',
      sourceSnapshotHash: row.development_version_id,
      errorMessage: row.error_message,
      isCurrentProduction: row.is_current_production,
      createdAt: row.created_at,
      readyAt: row.ready_at,
    }));
  }

  private async fetchRemoteDomain(
    projectId: string
  ): Promise<Record<string, unknown> | null> {
    const res = await this.totalumCall<Record<string, unknown>>(
      this.config,
      `/projects/${encodeURIComponent(projectId)}/domain`,
      { method: 'GET', timeoutMs: 20000 }
    );
    if (!res.ok || !res.data) return null;
    const hostname = asString(res.data.hostname);
    return hostname ? res.data : null;
  }

  private async syncRemoteDomainToLocal(params: {
    userId: string;
    mavlyProjectId: string;
    rawDomain: Record<string, unknown>;
    domainTypeHint?: 'custom' | 'mavly_subdomain';
    dnsResult?: DnsAutomationDomainResult;
  }): Promise<TotalumDomainView> {
    const hostname = normalizeHostname(String(params.rawDomain.hostname));
    const instructions = extractTotalumDnsInstructions(
      params.rawDomain,
      hostname
    );
    const { status, sslStatus, active } = isTotalumDomainTrulyActive(
      params.rawDomain
    );
    const suffix = this.config.cloudflare.customerSubdomainSuffix;
    const inferredType: 'custom' | 'mavly_subdomain' =
      params.domainTypeHint ??
      (suffix && hostname.endsWith(`.${suffix}`)
        ? 'mavly_subdomain'
        : 'custom');

    let verificationState = active
      ? 'active'
      : status === 'error' || status === 'failed'
        ? 'failed'
        : params.dnsResult?.state ??
          (instructions.length > 0 ? 'dns_configuration_required' : 'ownership_verification_pending');

    if (!active && params.dnsResult?.status === 'conflict') {
      verificationState = 'conflict';
    } else if (!active && params.dnsResult?.status === 'failed') {
      verificationState = 'failed';
    }

    const certificateState =
      sslStatus === 'active'
        ? 'ready'
        : sslStatus === 'pending' || sslStatus === 'provisioning'
          ? 'pending'
          : sslStatus === 'error' || sslStatus === 'failed'
            ? 'failed'
            : active
              ? 'ready'
              : 'not_started';

    const httpsState =
      sslStatus === 'active'
        ? 'verified'
        : active
          ? 'verified'
          : 'pending';

    const existing = await this.repo
      .findDomain(hostname)
      .catch(() => null);

    let saved: TotalumDomainRecord | null = null;
    try {
      if (existing && existing.mavly_project_id === params.mavlyProjectId) {
        saved = await this.repo.updateDomain(existing.id, {
          verification_state: verificationState,
          totalum_status: status,
          totalum_ssl_status: sslStatus,
          is_primary: true,
          dns_records: instructions,
          certificate_state: certificateState,
          https_state: httpsState,
          last_verified_at: active ? new Date().toISOString() : existing.last_verified_at,
          last_provider_error_code: params.dnsResult?.code ?? null,
        });
      } else if (!existing) {
        saved = await this.repo.insertDomain({
          hostname,
          mavly_project_id: params.mavlyProjectId,
          mavly_owner_id: params.userId,
          provider: 'totalum',
          domain_type: inferredType,
          verification_state: verificationState,
          totalum_status: status,
          totalum_ssl_status: sslStatus,
          is_primary: true,
          dns_records: instructions,
          cloudflare_zone_id: null,
          cloudflare_record_id: params.dnsResult?.cloudflareRecordId ?? null,
          dns_record_type: instructions[0]?.type ?? null,
          dns_record_content: instructions[0]?.value ?? null,
          dns_proxied: inferredType === 'mavly_subdomain' ? false : null,
          dns_ttl: inferredType === 'mavly_subdomain' ? this.config.cloudflare.ttl : null,
          dns_ownership_marker: null,
          cloudflare_status: null,
          certificate_state: certificateState,
          https_state: httpsState,
          last_verified_at: active ? new Date().toISOString() : null,
          last_provider_error_code: params.dnsResult?.code ?? null,
        });
      }
    } catch (err) {
      if (!isMissingHostingSchemaError(err)) {
        console.warn('[totalum-hosting] domain persistence skipped:', {
          hostname,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (active) {
      await this.repo
        .updateMavlyProjectDeployment(params.mavlyProjectId, params.userId, {
          production_url: `https://${hostname}`,
        })
        .catch(() => undefined);
    }

    if (saved) return toDomainView(saved);

    return {
      hostname,
      domainType: inferredType,
      verificationState,
      totalumStatus: status,
      totalumSslStatus: sslStatus,
      verified: active,
      active,
      isPrimary: true,
      dnsRecords: instructions,
      dnsInstructions: instructions,
      requiresDns: !active && instructions.length > 0,
      cloudflareRecordId: params.dnsResult?.cloudflareRecordId ?? null,
      dnsRecordType: instructions[0]?.type ?? null,
      dnsRecordContent: instructions[0]?.value ?? null,
      dnsProxied: inferredType === 'mavly_subdomain' ? false : null,
      dnsTtl: null,
      cloudflareStatus: null,
      certificateState,
      httpsState,
      lastVerifiedAt: active ? new Date().toISOString() : null,
      lastProviderErrorCode: params.dnsResult?.code ?? null,
    };
  }

  async listProjectDomains(params: {
    userId: string;
    mavlyProjectId: string;
  }): Promise<TotalumDomainView[]> {
    const [stored, remote] = await Promise.all([
      this.repo
        .listDomains(params.mavlyProjectId, params.userId)
        .catch(() => [] as TotalumDomainRecord[]),
      this.config.totalumApiKey
        ? this.fetchRemoteDomain(params.mavlyProjectId).catch(() => null)
        : Promise.resolve(null),
    ]);

    if (remote && asString(remote.hostname)) {
      const synced = await this.syncRemoteDomainToLocal({
        userId: params.userId,
        mavlyProjectId: params.mavlyProjectId,
        rawDomain: remote,
      });
      return [synced];
    }

    return stored.map(toDomainView);
  }

  async getDomainsOverview(params: {
    userId: string;
    mavlyProjectId: string;
    storedProductionUrl?: string | null;
    storedDeploymentStatus?: string | null;
  }): Promise<{ ok: true; overview: TotalumHostingOverview } | HostingServiceFailure> {
    const configErr = this.ensureConfigured();
    if (configErr) {
      return {
        ok: true,
        overview: {
          provider: 'totalum',
          enabled: false,
          configured: false,
          configErrors: [configErr.message],
          oneDomainPerProject: true,
          dnsAutomation: this.dnsAutomation?.describe() ?? null,
          project: {
            projectId: params.mavlyProjectId,
            totalumProjectUrl: null,
            deploymentStatus: params.storedDeploymentStatus ?? 'not_deployed',
            updatedAt: null,
          },
          deployment: null,
          hostingState: 'not_published',
          productionUrl: null,
          subdomain: {
            expectedHostname: buildMavlySubdomainHostname(
              params.mavlyProjectId,
              this.config.cloudflare.customerSubdomainSuffix
            ),
            domain: null,
            active: false,
          },
          domains: [],
        },
      };
    }

    const [projectRes, recentDeployments, domains] = await Promise.all([
      this.totalumCall<Record<string, unknown>>(
        this.config,
        `/projects/${encodeURIComponent(params.mavlyProjectId)}`,
        { method: 'GET', timeoutMs: 20000 }
      ).catch(() => null),
      this.repo
        .listRecentDeployments(params.mavlyProjectId, params.userId, 1)
        .catch(() => [] as TotalumDeploymentRecord[]),
      this.listProjectDomains({
        userId: params.userId,
        mavlyProjectId: params.mavlyProjectId,
      }),
    ]);

    const remoteProject = projectRes?.ok && projectRes.data ? projectRes.data : null;
    const remoteDeployment = remoteProject ? asObject(remoteProject.deployment) : null;
    const remoteDeployStatus =
      asString(remoteDeployment?.status)?.toLowerCase() ??
      params.storedDeploymentStatus?.toLowerCase() ??
      'not_deployed';

    const totalumProjectUrl =
      normalizeTotalumHttpsUrl(remoteProject?.productionProjectUrl) ??
      normalizeTotalumHttpsUrl(params.storedProductionUrl) ??
      null;

    const latestDeployment = recentDeployments[0] ?? null;
    const latestState = latestDeployment?.state ?? remoteDeployStatus;

    let hostingState: HostingState = 'not_published';
    if (
      latestState === 'published' ||
      latestState === 'ready' ||
      remoteDeployStatus === 'success'
    ) {
      hostingState = 'ready';
    } else if (latestState === 'failed' || remoteDeployStatus === 'error') {
      hostingState = 'failed';
    } else if (latestState === 'cancelled') {
      hostingState = 'cancelled';
    } else if (latestState === 'building') {
      hostingState = 'building';
    } else if (
      latestState === 'queued' ||
      latestState === 'deploying' ||
      latestState === 'migration' ||
      latestState === 'upload' ||
      latestState === 'probe' ||
      latestState === 'fixing' ||
      remoteDeployStatus === 'deploying'
    ) {
      hostingState = 'deployment_pending';
    }

    const activeCustomOrSubdomain = domains.find((d) => d.active) ?? null;
    const productionUrl = activeCustomOrSubdomain
      ? `https://${activeCustomOrSubdomain.hostname}`
      : hostingState === 'ready'
        ? totalumProjectUrl
        : null;

    const expectedSubdomain = buildMavlySubdomainHostname(
      params.mavlyProjectId,
      this.config.cloudflare.customerSubdomainSuffix
    );
    const subdomainDomain =
      domains.find((d) => d.domainType === 'mavly_subdomain') ?? null;

    return {
      ok: true,
      overview: {
        provider: 'totalum',
        enabled: true,
        configured: true,
        configErrors: [],
        oneDomainPerProject: true,
        dnsAutomation: this.dnsAutomation?.describe() ?? null,
        project: {
          projectId: params.mavlyProjectId,
          totalumProjectUrl,
          deploymentStatus: hostingState,
          updatedAt:
            latestDeployment?.updated_at ??
            asString(remoteProject?.updatedAt) ??
            null,
        },
        deployment: latestDeployment
          ? {
              id: latestDeployment.id,
              operationId: latestDeployment.operation_id,
              state: latestDeployment.state,
              step: latestDeployment.step,
              deploymentId: latestDeployment.totalum_deployment_id,
              deploymentUrl: latestDeployment.production_url ?? totalumProjectUrl,
              target: 'production',
              errorMessage: latestDeployment.error_message,
              errorDetails: latestDeployment.error_details,
              isCurrentProduction: latestDeployment.is_current_production,
              createdAt: latestDeployment.created_at,
              readyAt: latestDeployment.ready_at,
            }
          : remoteDeployment
            ? {
                id: params.mavlyProjectId,
                operationId: params.mavlyProjectId,
                state: hostingState,
                step: null,
                deploymentId: asString(remoteDeployment.versionId),
                deploymentUrl: totalumProjectUrl,
                target: 'production',
                errorMessage: null,
                errorDetails: null,
                isCurrentProduction: hostingState === 'ready',
                createdAt:
                  asString(remoteDeployment.createdAt) ?? new Date().toISOString(),
                readyAt: hostingState === 'ready' ? asString(remoteDeployment.createdAt) : null,
              }
            : null,
        hostingState,
        productionUrl,
        subdomain: {
          expectedHostname: expectedSubdomain,
          domain: subdomainDomain,
          active: Boolean(subdomainDomain?.active),
        },
        domains,
      },
    };
  }

  private async attachDomainInternal(params: {
    userId: string;
    mavlyProjectId: string;
    hostname: string;
    domainType: 'custom' | 'mavly_subdomain';
  }): Promise<TotalumDomainSuccess | HostingServiceFailure> {
    const configErr = this.ensureConfigured();
    if (configErr) return configErr;

    const existingDomains = await this.listProjectDomains({
      userId: params.userId,
      mavlyProjectId: params.mavlyProjectId,
    });
    const conflictingExisting = existingDomains.find(
      (d) => d.hostname !== params.hostname
    );
    if (conflictingExisting) {
      return {
        ok: false,
        status: 409,
        code: 'ONE_DOMAIN_PER_PROJECT',
        message: `Totalum supports one attached domain per project (${conflictingExisting.hostname} is already attached). Remove it before connecting ${params.hostname}.`,
      };
    }

    const existingOtherProject = await this.repo
      .findDomain(params.hostname)
      .catch(() => null);
    if (
      existingOtherProject &&
      existingOtherProject.mavly_project_id !== params.mavlyProjectId
    ) {
      return {
        ok: false,
        status: 409,
        code: 'HOSTNAME_TAKEN',
        message: `${params.hostname} is already connected to another Mavly website.`,
      };
    }

    const putRes = await this.totalumCall<Record<string, unknown>>(
      this.config,
      `/projects/${encodeURIComponent(params.mavlyProjectId)}/domain`,
      {
        method: 'PUT',
        body: { hostname: params.hostname },
        timeoutMs: 30000,
      }
    );

    if (!putRes.ok || !putRes.data) {
      const mapped = mapTotalumErrorStatus(putRes);
      return { ok: false, ...mapped };
    }

    const remoteData: Record<string, unknown> = {
      ...putRes.data,
      hostname: asString(putRes.data.hostname) ?? params.hostname,
    };

    let view = await this.syncRemoteDomainToLocal({
      userId: params.userId,
      mavlyProjectId: params.mavlyProjectId,
      rawDomain: remoteData,
      domainTypeHint: params.domainType,
    });

    const warnings: string[] = [];

    if (
      params.domainType === 'mavly_subdomain' &&
      this.dnsAutomation?.enabled
    ) {
      const storedRecord = await this.repo
        .findDomain(params.hostname)
        .catch(() => null);
      if (storedRecord) {
        const dnsResult = await this.dnsAutomation.provisionDomain({
          userId: params.userId,
          mavlyProjectId: params.mavlyProjectId,
          domain: storedRecord,
          dnsInstructions: view.dnsInstructions,
        });
        const refreshedRemote = await this.fetchRemoteDomain(
          params.mavlyProjectId
        ).catch(() => null);
        view = await this.syncRemoteDomainToLocal({
          userId: params.userId,
          mavlyProjectId: params.mavlyProjectId,
          rawDomain: refreshedRemote ?? remoteData,
          domainTypeHint: 'mavly_subdomain',
          dnsResult,
        });
        if (dnsResult.message && !dnsResult.verified) {
          warnings.push(dnsResult.message);
        }
      }
    }

    return { ok: true, domain: view, warnings };
  }

  async attachCustomDomain(params: {
    userId: string;
    mavlyProjectId: string;
    hostname: string;
  }): Promise<TotalumDomainSuccess | HostingServiceFailure> {
    const check = isValidCustomerCustomDomain(
      params.hostname,
      this.config.cloudflare.customerSubdomainSuffix
    );
    if (!check.ok) {
      return {
        ok: false,
        status: 400,
        code: check.code,
        message: check.message,
      };
    }

    return this.attachDomainInternal({
      userId: params.userId,
      mavlyProjectId: params.mavlyProjectId,
      hostname: check.hostname,
      domainType: 'custom',
    });
  }

  async attachMavlySubdomain(params: {
    userId: string;
    mavlyProjectId: string;
  }): Promise<TotalumDomainSuccess | HostingServiceFailure> {
    if (!this.config.cloudflare.customerSubdomainSuffix) {
      return {
        ok: false,
        status: 503,
        code: 'SUBDOMAIN_SUFFIX_UNCONFIGURED',
        message: 'Mavly customer subdomain suffix is not configured on this server.',
      };
    }
    const hostname = buildMavlySubdomainHostname(
      params.mavlyProjectId,
      this.config.cloudflare.customerSubdomainSuffix
    );
    if (!hostname) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_SUBDOMAIN',
        message: 'Unable to derive a valid Mavly subdomain for this project.',
      };
    }

    return this.attachDomainInternal({
      userId: params.userId,
      mavlyProjectId: params.mavlyProjectId,
      hostname,
      domainType: 'mavly_subdomain',
    });
  }

  async refreshDomain(params: {
    userId: string;
    mavlyProjectId: string;
    hostname: string;
  }): Promise<TotalumDomainSuccess | HostingServiceFailure> {
    const configErr = this.ensureConfigured();
    if (configErr) return configErr;

    const cleanHost = normalizeHostname(params.hostname);
    let remote = await this.fetchRemoteDomain(params.mavlyProjectId);
    if (!remote || normalizeHostname(String(remote.hostname ?? '')) !== cleanHost) {
      return {
        ok: false,
        status: 404,
        code: 'DOMAIN_NOT_FOUND',
        message: `${cleanHost} is not currently attached to this Totalum project.`,
      };
    }

    const stored = await this.repo.findDomain(cleanHost).catch(() => null);
    let dnsResult: DnsAutomationDomainResult | undefined;
    const isSubdomain =
      stored?.domain_type === 'mavly_subdomain' ||
      Boolean(
        this.config.cloudflare.customerSubdomainSuffix &&
          cleanHost.endsWith(`.${this.config.cloudflare.customerSubdomainSuffix}`)
      );

    if (isSubdomain && this.dnsAutomation?.enabled && stored) {
      const instructions = extractTotalumDnsInstructions(remote, cleanHost);
      dnsResult = await this.dnsAutomation.provisionDomain({
        userId: params.userId,
        mavlyProjectId: params.mavlyProjectId,
        domain: stored,
        dnsInstructions: instructions,
      });
      remote = (await this.fetchRemoteDomain(params.mavlyProjectId)) ?? remote;
    }

    const view = await this.syncRemoteDomainToLocal({
      userId: params.userId,
      mavlyProjectId: params.mavlyProjectId,
      rawDomain: remote,
      domainTypeHint: isSubdomain ? 'mavly_subdomain' : 'custom',
      dnsResult,
    });

    return { ok: true, domain: view, warnings: [] };
  }

  async removeDomain(params: {
    userId: string;
    mavlyProjectId: string;
    hostname: string;
  }): Promise<{ ok: true } | HostingServiceFailure> {
    const configErr = this.ensureConfigured();
    if (configErr) return configErr;

    const cleanHost = normalizeHostname(params.hostname);
    const stored = await this.repo.findDomain(cleanHost).catch(() => null);
    if (stored && stored.mavly_project_id !== params.mavlyProjectId) {
      return {
        ok: false,
        status: 404,
        code: 'DOMAIN_NOT_FOUND',
        message: 'Domain does not belong to this project.',
      };
    }

    const delRes = await this.totalumCall<Record<string, unknown>>(
      this.config,
      `/projects/${encodeURIComponent(params.mavlyProjectId)}/domain`,
      { method: 'DELETE', timeoutMs: 25000 }
    );

    if (!delRes.ok && delRes.status !== 404) {
      const mapped = mapTotalumErrorStatus(delRes);
      return { ok: false, ...mapped };
    }

    if (
      stored &&
      stored.domain_type === 'mavly_subdomain' &&
      this.dnsAutomation?.enabled &&
      stored.cloudflare_record_id
    ) {
      const dnsRemoved = await this.dnsAutomation.removeDomain({
        userId: params.userId,
        mavlyProjectId: params.mavlyProjectId,
        domain: stored,
      });
      if (!dnsRemoved.ok) {
        return {
          ok: false,
          status: 502,
          code: dnsRemoved.code,
          message: dnsRemoved.message,
        };
      }
    }

    if (stored) {
      await this.repo.markDomainRemoved(stored.id, params.userId);
    }

    return { ok: true };
  }
}
