import { createHash } from 'node:crypto';
import type { VercelConfig } from './config.ts';
import type { VercelClient, VercelDeployment, VercelProjectDomain } from './vercelClient.ts';
import {
  VercelRepository,
  VercelRepositoryError,
  type DeploymentState,
  type VercelDeploymentRecord,
  type VercelDomainRecord,
  type VercelProjectMapping,
} from './vercelRepository.ts';
import {
  buildFileManifest,
  isSafeRelativePath,
  type FileManifest,
  type SourceFile,
} from './vercelFileManifest.ts';
import {
  detectFramework,
  spaFallbackFile,
  type FrameworkBuildConfig,
} from './vercelFramework.ts';
import type { LoadedSource } from './totalumSource.ts';
import type {
  DnsAutomation,
  DnsAutomationStatusSummary,
} from '../cloudflare/dnsAutomationTypes.ts';
import type { ProjectDesignSystem } from '../../shared/designSystem.ts';
import { applyDesignSystemToSource } from '../designSystem/sourceInjection.ts';

/**
 * Orchestrates one Mavly publish operation against Vercel.
 *
 * Vercel and Supabase cannot share a transaction, so every step is persisted
 * and every external create is reconciled before a retry. One Mavly website
 * maps to exactly one Vercel project; later publishes add deployments to that
 * same project. A failed deployment never replaces the last production one.
 */

export type DeploymentVercelClient = Pick<
  VercelClient,
  | 'getProject'
  | 'createProject'
  | 'updateProject'
  | 'listProjects'
  | 'uploadFile'
  | 'createDeployment'
  | 'getDeployment'
  | 'getDeploymentEvents'
  | 'listDeployments'
  | 'addProjectDomain'
  | 'getProjectDomain'
  | 'verifyProjectDomain'
  | 'removeProjectDomain'
  | 'getDomainConfig'
  | 'rollbackProject'
>;

export type DeploymentRepository = Pick<
  VercelRepository,
  | 'findProjectMapping'
  | 'findProjectMappingByName'
  | 'findMappingByVercelProjectId'
  | 'insertProjectMapping'
  | 'updateProjectMapping'
  | 'findOperation'
  | 'findDeploymentById'
  | 'findDeploymentByVercelId'
  | 'insertDeployment'
  | 'updateDeployment'
  | 'findLatestSuccessfulDeployment'
  | 'listRecentDeployments'
  | 'markOnlyProduction'
  | 'findDomain'
  | 'findDomainById'
  | 'listDomains'
  | 'insertDomain'
  | 'updateDomain'
  | 'deleteDomain'
  | 'clearPrimaryDomains'
  | 'updateMavlyProjectDeployment'
>;

export interface ServiceDeps {
  config: VercelConfig;
  vercel: DeploymentVercelClient;
  repo: DeploymentRepository;
  /** Optional automatic DNS for Mavly-owned customer subdomains. */
  dnsAutomation?: DnsAutomation;
  loadSource: (totalumProjectId: string) => Promise<
    { ok: true; source: LoadedSource } | { ok: false; code: string; message: string }
  >;
  /** Loads one immutable GitHub source commit for a selected-version deploy. */
  loadSourceForCommit?: (
    commitSha: string
  ) => Promise<
    { ok: true; source: LoadedSource } | { ok: false; code: string; message: string }
  >;
  /** Loads the latest persisted per-project design system for publishing. */
  loadDesignSystem?: (mavlyProjectId: string) => Promise<ProjectDesignSystem | null>;
  /** Optional HTTPS readiness probe used for custom domain verification. */
  checkHttps?: (hostname: string) => Promise<boolean>;
  now?: () => Date;
}

export interface PublishInput {
  userId: string;
  mavlyProjectId: string;
  totalumProjectId: string;
  label: string;
  operationId: string;
  attachSubdomain: boolean;
  /** Immutable GitHub commit this deployment must be built from. */
  sourceCommitSha?: string | null;
  sourceRepositoryId?: string | null;
  sourceBranch?: string | null;
  deploymentOrigin?: string | null;
}

export type ServiceFailure = {
  ok: false;
  status: number;
  code: string;
  message: string;
  details?: unknown;
};

export interface DeploymentView {
  ok: true;
  status: string;
  step: string | null;
  isDeploying: boolean;
  deploymentRecordId: string | null;
  vercelProjectId: string | null;
  deploymentId: string | null;
  deploymentUrl: string | null;
  productionUrl: string | null;
  lastSuccessfulDeploymentId: string | null;
  canRollback: boolean;
  errorMessage: string | null;
  errorDetails: Record<string, unknown> | null;
  createdAt: string | null;
  readyAt: string | null;
}

export interface PublishSuccess extends DeploymentView {
  duplicate: boolean;
  domain: DomainView | null;
  warnings: string[];
}

export interface DomainDnsInstruction {
  type: string;
  name: string;
  value: string;
  purpose: string;
}

export interface DomainView {
  hostname: string;
  domainType: 'mavly_subdomain' | 'custom';
  vercelProjectId: string;
  verificationState: string;
  verified: boolean;
  active: boolean;
  isPrimary: boolean;
  verification: unknown;
  dnsRecords: unknown;
  dnsInstructions: DomainDnsInstruction[];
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
  dnsAutomation: DnsAutomationStatusSummary | null;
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
    domain: DomainView | null;
    active: boolean;
  };
  domains: DomainView[];
}

const ACTIVE_STATES = new Set<DeploymentState>([
  'queued',
  'preparing_files',
  'creating_vercel_project',
  'uploading_files',
  'creating_deployment',
  'building',
  'domain_verifying',
]);

const ACTIVE_DEPLOYMENT_WINDOW_MS = 15 * 60 * 1000;

const RESERVED_SUBDOMAINS = new Set([
  'www',
  'api',
  'app',
  'apps',
  'dashboard',
  'admin',
  'mail',
  'email',
  'smtp',
  'imap',
  'pop',
  'ftp',
  'ns',
  'ns1',
  'ns2',
  'mx',
  'root',
  'mavly',
  'support',
  'status',
  'docs',
  'assets',
  'cdn',
  'static',
  'dev',
  'staging',
  'preview',
  'test',
  'auth',
  'login',
  'signup',
  'billing',
  'pay',
  'blog',
  'shop',
]);

const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const APEX_DOMAIN_SUFFIX = /^(?:www\.)?mavly\.xyz$/;

export function slugify(value: string, maxLength = 32): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
}

/**
 * Deterministic, collision-resistant Vercel project name:
 *   mavly-<safe-slug>-<stable-short-id>
 * The short id is derived from owner + Mavly project, so a retry finds the
 * same name and ownership is never inferred from the slug.
 */
export function buildVercelProjectName(
  prefix: string,
  label: string,
  userId: string,
  mavlyProjectId: string
): string {
  const shortId = createHash('sha256')
    .update(`${userId}:${mavlyProjectId}`)
    .digest('hex')
    .slice(0, 8);
  const slug = slugify(label, 28) || 'site';
  const raw = `${prefix}-${slug}-${shortId}`;
  return raw.slice(0, 100).replace(/-+$/g, '');
}

export function subdomainForProject(
  mavlyProjectId: string,
  suffix: string
): { ok: true; hostname: string } | { ok: false; message: string } {
  let label = slugify(mavlyProjectId, 32);
  if (!label) label = 'site';
  if (!DNS_LABEL.test(label)) {
    return {
      ok: false,
      message: 'The project id cannot be used as a subdomain.',
    };
  }
  if (RESERVED_SUBDOMAINS.has(label)) {
    label = `${label}-app`;
  }
  return { ok: true, hostname: `${label}.${suffix}` };
}

export function isValidCustomHostname(hostname: string): boolean {
  if (!HOSTNAME.test(hostname) || hostname.length > 253) return false;
  if (APEX_DOMAIN_SUFFIX.test(hostname)) return false;
  if (hostname.endsWith('.mavly.xyz')) return false;
  return true;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizedHost(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase().replace(/\.$/, '');
  return trimmed || null;
}

function normalizedRecordType(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const type = value.trim().toUpperCase();
  return ['A', 'AAAA', 'CNAME', 'TXT'].includes(type) ? type : null;
}

/**
 * Extracts the exact DNS records Vercel recommends or requires. The service
 * never guesses a target: only values returned by Vercel or a managed
 * Cloudflare record already persisted by Mavly are shown.
 */
export function buildDomainDnsInstructions(input: {
  hostname: string;
  verification?: unknown;
  dnsConfig?: unknown;
  cloudflareRecordType?: string | null;
  cloudflareRecordContent?: string | null;
}): DomainDnsInstruction[] {
  const hostname = input.hostname.trim().toLowerCase().replace(/\.$/, '');
  const out: DomainDnsInstruction[] = [];
  const add = (
    typeValue: unknown,
    nameValue: unknown,
    contentValue: unknown,
    purpose: string
  ) => {
    const type = normalizedRecordType(typeValue);
    const value = typeof contentValue === 'string' ? contentValue.trim() : '';
    if (!type || !value) return;
    const name = normalizedHost(nameValue) ?? hostname;
    if (out.some((item) => item.type === type && item.name === name && item.value === value)) {
      return;
    }
    out.push({ type, name, value, purpose });
  };

  if (input.cloudflareRecordType && input.cloudflareRecordContent) {
    add(
      input.cloudflareRecordType,
      hostname,
      input.cloudflareRecordContent,
      'Route traffic to Vercel'
    );
  }

  const config = recordOf(input.dnsConfig);
  if (config) {
    const rankOne = (value: unknown): string[] => {
      if (typeof value === 'string') return value.trim() ? [value] : [];
      const asTargets = (raw: unknown): string[] => {
        if (typeof raw === 'string') return raw.trim() ? [raw] : [];
        if (!Array.isArray(raw)) return [];
        return raw.filter(
          (item): item is string => typeof item === 'string' && item.trim() !== ''
        );
      };
      const single = recordOf(value);
      if (single) return asTargets(single.value);
      if (!Array.isArray(value)) return [];
      const entries = value
        .map((entry) => recordOf(entry))
        .filter((entry): entry is Record<string, unknown> => entry !== null)
        .sort((a, b) => Number(a.rank ?? Number.MAX_SAFE_INTEGER) - Number(b.rank ?? Number.MAX_SAFE_INTEGER));
      const chosen = entries.find((entry) => entry.rank === 1) ?? entries[0];
      return chosen ? asTargets(chosen.value) : [];
    };

    for (const target of rankOne(config.recommendedCNAME)) {
      add('CNAME', hostname, target, 'Route traffic to Vercel');
    }
    for (const target of rankOne(config.recommendedIPv4)) {
      add('A', hostname, target, 'Route traffic to Vercel');
    }
    for (const target of rankOne(config.recommendedIPv6)) {
      add('AAAA', hostname, target, 'Route traffic to Vercel');
    }

    const configuredBy = typeof config.configuredBy === 'string' ? config.configuredBy.toUpperCase() : '';
    if (out.length === 0 && config.misconfigured !== true) {
      if (configuredBy === 'CNAME' && Array.isArray(config.cnames)) {
        for (const target of config.cnames) add('CNAME', hostname, target, 'Route traffic to Vercel');
      }
      if ((configuredBy === 'A' || configuredBy === 'A_RECORD') && Array.isArray(config.aRecords)) {
        for (const target of config.aRecords) add('A', hostname, target, 'Route traffic to Vercel');
      }
    }

    const verificationRecord = recordOf(config.verificationRecord);
    if (verificationRecord) {
      add(
        verificationRecord.type,
        verificationRecord.name,
        verificationRecord.value,
        'Verify domain ownership'
      );
    }
  }

  if (Array.isArray(input.verification)) {
    for (const item of input.verification) {
      const challenge = recordOf(item);
      if (!challenge) continue;
      add(
        challenge.type,
        challenge.domain ?? challenge.name,
        challenge.value,
        typeof challenge.reason === 'string' && challenge.reason.trim()
          ? challenge.reason
          : 'Verify domain ownership'
      );
    }
  } else {
    const challenge = recordOf(input.verification);
    if (challenge) {
      add(
        challenge.type,
        challenge.domain ?? challenge.name,
        challenge.value,
        typeof challenge.reason === 'string' && challenge.reason.trim()
          ? challenge.reason
          : 'Verify domain ownership'
      );
    }
  }

  return out;
}

async function defaultCheckHttps(hostname: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`https://${hostname}/`, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
    });
    return response.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function isActiveState(state: string | null): boolean {
  return Boolean(state && ACTIVE_STATES.has(state as DeploymentState));
}

function deploymentHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** Extracts the last useful build output without credentials or source. */
export function summarizeBuildEvents(
  events: Array<Record<string, unknown>> | null
): string | null {
  if (!events || events.length === 0) return null;
  const messages: string[] = [];
  for (const event of events) {
    const type = typeof event.type === 'string' ? event.type : '';
    const payload =
      event.payload && typeof event.payload === 'object'
        ? (event.payload as Record<string, unknown>)
        : event;
    const text =
      typeof payload.text === 'string'
        ? payload.text
        : typeof payload.message === 'string'
          ? payload.message
          : null;
    if (!text) continue;
    if (type === 'stderr' || type === 'error' || type === 'fatal') {
      messages.push(text.trim());
    } else if (!type) {
      messages.push(text.trim());
    }
  }
  if (messages.length === 0) return null;
  return messages.join('\n').slice(-4000);
}

function isVerifiedState(state: string): boolean {
  return state === 'active';
}

function domainView(record: VercelDomainRecord): DomainView {
  const active = record.verification_state === 'active';
  return {
    hostname: record.hostname,
    domainType: record.domain_type,
    vercelProjectId: record.vercel_project_id,
    verificationState: record.verification_state,
    verified: active,
    active,
    isPrimary: record.is_primary,
    verification: record.verification,
    dnsRecords: record.dns_records,
    dnsInstructions: buildDomainDnsInstructions({
      hostname: record.hostname,
      verification: record.verification,
      dnsConfig: record.dns_records,
      cloudflareRecordType: record.dns_record_type ?? null,
      cloudflareRecordContent: record.dns_record_content ?? null,
    }),
    requiresDns: !active,
    cloudflareRecordId: record.cloudflare_record_id ?? null,
    dnsRecordType: record.dns_record_type ?? null,
    dnsRecordContent: record.dns_record_content ?? null,
    dnsProxied: record.dns_proxied ?? null,
    dnsTtl: record.dns_ttl ?? null,
    cloudflareStatus: record.cloudflare_status ?? null,
    vercelVerificationState: record.vercel_verification_state ?? null,
    certificateState: record.certificate_state ?? null,
    httpsState: record.https_state ?? null,
    lastVerifiedAt: record.last_verified_at ?? null,
    lastProviderErrorCode: record.last_provider_error_code ?? null,
  };
}

export class VercelDeploymentService {
  private readonly deps: ServiceDeps;
  private readonly now: () => Date;

  constructor(deps: ServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
  }

  private get config(): VercelConfig {
    return this.deps.config;
  }

  private get vercel(): DeploymentVercelClient {
    return this.deps.vercel;
  }

  private async probeHttps(hostname: string): Promise<boolean> {
    try {
      if (this.deps.checkHttps) return await this.deps.checkHttps(hostname);
      return await defaultCheckHttps(hostname);
    } catch {
      return false;
    }
  }

  /** Recomputes the single active primary domain and persists the resulting production URL. */
  private async syncPrimaryDomain(
    mavlyProjectId: string,
    mapping: VercelProjectMapping,
    preferHostname?: string
  ): Promise<string | null> {
    const domains = await this.repo.listDomains(mavlyProjectId);
    const active = domains.filter((domain) => isVerifiedState(domain.verification_state));
    const preferred =
      (preferHostname ? active.find((d) => d.hostname === preferHostname) : null) ??
      active.find((domain) => domain.is_primary) ??
      active.find((domain) => domain.domain_type === 'mavly_subdomain') ??
      active[0] ??
      null;
    await this.repo.clearPrimaryDomains(mavlyProjectId);
    if (preferred) {
      await this.repo.updateDomain(preferred.id, { is_primary: true });
    }
    const productionDomain = preferred?.hostname ?? null;
    if (mapping.production_domain !== productionDomain) {
      await this.repo.updateProjectMapping(mapping.id, {
        production_domain: productionDomain,
      });
    }
    if (mapping.latest_successful_deployment_id) {
      try {
        await this.repo.updateMavlyProjectDeployment(
          mavlyProjectId,
          mapping.mavly_owner_id,
          { production_url: productionDomain ? `https://${productionDomain}` : null }
        );
      } catch (err) {
        console.error('[vercel] primary domain production URL write failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return productionDomain;
  }

  private get repo(): DeploymentRepository {
    return this.deps.repo;
  }

  private unavailable(): ServiceFailure | null {
    if (!this.config.enabled) {
      return {
        ok: false,
        status: 503,
        code: 'CUSTOMER_DEPLOYMENTS_DISABLED',
        message:
          'Customer website publishing is not enabled yet. VERCEL_CUSTOMER_DEPLOYMENTS_ENABLED is false.',
      };
    }
    if (!this.config.configured) {
      return {
        ok: false,
        status: 503,
        code: 'VERCEL_UNCONFIGURED',
        message: 'Vercel is not configured on the server.',
      };
    }
    return null;
  }

  private teamFailure(mapping: VercelProjectMapping): ServiceFailure | null {
    if (
      mapping.vercel_team_id &&
      this.config.teamId &&
      mapping.vercel_team_id !== this.config.teamId
    ) {
      return {
        ok: false,
        status: 409,
        code: 'VERCEL_TEAM_MISMATCH',
        message:
          'This Vercel project does not belong to the configured Mavly team. No domain action was performed.',
      };
    }
    return null;
  }

  private viewFromRecord(
    record: VercelDeploymentRecord,
    mapping: VercelProjectMapping | null,
    lastSuccessfulId: string | null
  ): DeploymentView {
    // A production URL is the customer's verified domain after at least one
    // successful production deployment, never the raw Vercel deployment URL
    // and never Totalum preview hosting.
    const productionUrl =
      mapping?.production_domain && mapping.latest_successful_deployment_id
        ? `https://${mapping.production_domain}`
        : null;
    return {
      ok: true,
      status: record.state,
      step: record.step,
      isDeploying: isActiveState(record.state),
      deploymentRecordId: record.id,
      vercelProjectId: record.vercel_project_id,
      deploymentId: record.vercel_deployment_id,
      deploymentUrl: deploymentHttpUrl(record.vercel_deployment_url),
      productionUrl,
      lastSuccessfulDeploymentId: lastSuccessfulId,
      canRollback: Boolean(
        lastSuccessfulId &&
          record.vercel_deployment_id &&
          record.vercel_deployment_id !== lastSuccessfulId &&
          !isActiveState(record.state)
      ),
      errorMessage: record.error_message,
      errorDetails: record.error_details,
      createdAt: record.created_at,
      readyAt: record.ready_at,
    };
  }

  // -------------------------------------------------------------------------
  // Project mapping
  // -------------------------------------------------------------------------

  private async resolveVercelProject(
    input: PublishInput,
    operationRecordId: string
  ): Promise<
    { ok: true; mapping: VercelProjectMapping } | ServiceFailure
  > {
    const existing = await this.repo.findProjectMapping(
      input.mavlyProjectId,
      input.userId
    );
    if (existing) {
      const teamFailure = this.teamFailure(existing);
      return teamFailure ?? { ok: true, mapping: existing };
    }

    const name = buildVercelProjectName(
      this.config.projectPrefix,
      input.label,
      input.userId,
      input.mavlyProjectId
    );

    // A previous attempt may have created the project but failed to persist it.
    const byName = await this.repo.findProjectMappingByName(name, input.userId);
    if (byName && byName.mavly_project_id === input.mavlyProjectId) {
      return { ok: true, mapping: byName };
    }

    await this.repo.updateDeployment(operationRecordId, {
      state: 'creating_vercel_project',
      step: 'creating_vercel_project',
    });

    let vercelProjectId: string | null = null;
    let vercelProjectName = name;

    const found = await this.vercel.getProject(name);
    if (found.ok && found.data?.id) {
      vercelProjectId = found.data.id;
      vercelProjectName = found.data.name || name;
    } else if (found.status !== 404) {
      // An unexpected read failure must not be followed by a blind create.
      return {
        ok: false,
        status: 502,
        code: 'VERCEL_PROJECT_LOOKUP_FAILED',
        message: 'Vercel project lookup failed. Please retry.',
        details: { status: found.status, error: found.error?.code ?? null },
      };
    } else {
      const created = await this.vercel.createProject({ name });
      if (created.ok && created.data?.id) {
        vercelProjectId = created.data.id;
        vercelProjectName = created.data.name || name;
      } else {
        // Reconcile an ambiguous or conflicting create through Vercel itself.
        const reconcile = await this.vercel.getProject(name);
        if (reconcile.ok && reconcile.data?.id) {
          vercelProjectId = reconcile.data.id;
          vercelProjectName = reconcile.data.name || name;
        } else {
          return {
            ok: false,
            status: 502,
            code: 'VERCEL_PROJECT_CREATE_FAILED',
            message: 'Vercel could not create the customer project. Please retry.',
            details: {
              status: created.status,
              error: created.error?.code ?? null,
            },
          };
        }
      }
    }

    try {
      const inserted = await this.repo.insertProjectMapping({
        mavly_project_id: input.mavlyProjectId,
        mavly_owner_id: input.userId,
        vercel_project_id: vercelProjectId,
        vercel_project_name: vercelProjectName,
        vercel_team_id: this.config.teamId || null,
        framework: null,
        production_domain: null,
        vercel_project_url: null,
        latest_successful_deployment_id: null,
        deployment_status: 'not_deployed',
      });
      return { ok: true, mapping: inserted };
    } catch (err) {
      if (err instanceof VercelRepositoryError && err.dbCode === '23505') {
        const ownerMapping = await this.repo.findProjectMapping(
          input.mavlyProjectId,
          input.userId
        );
        if (ownerMapping) return { ok: true, mapping: ownerMapping };
        const byVercelId = await this.repo.findMappingByVercelProjectId(
          vercelProjectId
        );
        if (byVercelId && byVercelId.mavly_owner_id === input.userId) {
          return { ok: true, mapping: byVercelId };
        }
        return {
          ok: false,
          status: 409,
          code: 'VERCEL_PROJECT_CONFLICT',
          message: 'That Vercel project is already mapped to another Mavly website.',
        };
      }
      throw err;
    }
  }

  // -------------------------------------------------------------------------
  // Publish
  // -------------------------------------------------------------------------

  async publish(input: PublishInput): Promise<PublishSuccess | ServiceFailure> {
    const unavailable = this.unavailable();
    if (unavailable) return unavailable;

    // Idempotent replay of the exact same operation.
    const replay = await this.repo.findOperation(input.mavlyProjectId, input.operationId);
    const mapping = await this.repo.findProjectMapping(
      input.mavlyProjectId,
      input.userId
    );
    if (replay) {
      const last = await this.repo.findLatestSuccessfulDeployment(input.mavlyProjectId);
      return {
        ...this.viewFromRecord(replay, mapping, last?.vercel_deployment_id ?? null),
        duplicate: true,
        domain: null,
        warnings: ['This publish operation was already processed.'],
      };
    }

    // A repeated click while a deployment is active stays idempotent.
    const recent = await this.repo.listRecentDeployments(input.mavlyProjectId, 1);
    const active = recent[0];
    if (active && isActiveState(active.state)) {
      const age = this.now().getTime() - Date.parse(active.created_at);
      if (Number.isFinite(age) && age < ACTIVE_DEPLOYMENT_WINDOW_MS) {
        const last = await this.repo.findLatestSuccessfulDeployment(input.mavlyProjectId);
        return {
          ...this.viewFromRecord(active, mapping, last?.vercel_deployment_id ?? null),
          duplicate: true,
          domain: null,
          warnings: ['A deployment is already in progress.'],
        };
      }
    }

    const previous = await this.repo.findLatestSuccessfulDeployment(input.mavlyProjectId);

    const operationInput = {
      operation_id: input.operationId,
      mavly_project_id: input.mavlyProjectId,
      mavly_owner_id: input.userId,
      vercel_project_id: mapping?.vercel_project_id ?? '',
      vercel_deployment_id: null,
      vercel_deployment_url: null,
      deployment_target: 'production',
      source_snapshot_hash: null,
      source_commit_sha: input.sourceCommitSha ?? null,
      source_repository_id: input.sourceRepositoryId ?? null,
      source_branch: input.sourceBranch ?? null,
      deployment_origin: input.deploymentOrigin ?? 'mavly_publish',
      rollback_source_deployment_id: null,
      framework: null,
      build_config: null,
      state: 'queued',
      step: 'queued',
      error_message: null,
      error_details: null,
      previous_successful_deployment_id:
        previous?.vercel_deployment_id ??
        mapping?.latest_successful_deployment_id ??
        null,
      is_current_production: false,
      ready_at: null,
    } as const;

    let operation: VercelDeploymentRecord;
    try {
      operation = await this.repo.insertDeployment(operationInput);
    } catch (err) {
      // Two simultaneous requests for the same operation resolve to one row.
      if (err instanceof VercelRepositoryError && err.dbCode === '23505') {
        const existing = await this.repo.findOperation(
          input.mavlyProjectId,
          input.operationId
        );
        if (existing) {
          const last = await this.repo.findLatestSuccessfulDeployment(
            input.mavlyProjectId
          );
          return {
            ...this.viewFromRecord(
              existing,
              mapping,
              last?.vercel_deployment_id ?? null
            ),
            duplicate: true,
            domain: null,
            warnings: ['This publish operation was already processed.'],
          };
        }
      }
      throw err;
    }

    const fail = async (
      failure: ServiceFailure,
      details?: Record<string, unknown>
    ): Promise<ServiceFailure> => {
      await this.repo.updateDeployment(operation.id, {
        state: 'failed',
        step: failure.code,
        error_message: failure.message,
        error_details: { ...details, code: failure.code },
      });
      try {
        await this.repo.updateMavlyProjectDeployment(
          input.mavlyProjectId,
          input.userId,
          { deployment_status: 'failed', last_build_error: failure.message }
        );
      } catch (err) {
        console.error('[vercel] failed to persist deployment failure:', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return failure;
    };

    const project = await this.resolveVercelProject(input, operation.id);
    if (!project.ok) return fail(project);
    const projectMapping = project.mapping;

    await this.repo.updateDeployment(operation.id, {
      vercel_project_id: projectMapping.vercel_project_id,
      state: 'preparing_files',
      step: 'preparing_files',
    });

    const source =
      input.sourceCommitSha && this.deps.loadSourceForCommit
        ? await this.deps.loadSourceForCommit(input.sourceCommitSha)
        : await this.deps.loadSource(input.totalumProjectId);
    if (!source.ok) {
      return fail({
        ok: false,
        status: 422,
        code: source.code,
        message: source.message,
      });
    }

    const filesByName = new Map<string, Buffer>();
    for (const file of source.source.files) filesByName.set(file.path, file.content);

    const detection = detectFramework(filesByName);
    if (!detection.ok) {
      return fail({
        ok: false,
        status: 422,
        code: detection.code,
        message: detection.message,
      });
    }
    const buildConfig = detection.config;

    const baseDeployableFiles: SourceFile[] = [...source.source.files];
    if (buildConfig.needsSpaFallback && !filesByName.has('vercel.json')) {
      baseDeployableFiles.push({ path: 'vercel.json', content: spaFallbackFile() });
    }

    let deployableFiles = baseDeployableFiles;
    if (this.deps.loadDesignSystem) {
      try {
        const design = await this.deps.loadDesignSystem(input.mavlyProjectId);
        if (design) {
          deployableFiles = applyDesignSystemToSource(baseDeployableFiles, design);
        }
      } catch (err) {
        console.error('[design-system] publish injection read failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const manifestResult = buildFileManifest(deployableFiles, {
      maxFileSizeBytes: this.config.maxFileSizeBytes,
    });
    if (!manifestResult.ok) {
      return fail({
        ok: false,
        status: 422,
        code: manifestResult.code,
        message: manifestResult.message,
      });
    }
    const manifest: FileManifest = manifestResult.manifest;

    await this.repo.updateDeployment(operation.id, {
      state: 'uploading_files',
      step: 'uploading_files',
      framework: buildConfig.framework,
      source_snapshot_hash: manifest.snapshotHash,
      build_config: buildConfig as unknown as Record<string, unknown>,
    });

    const uniqueBySha = new Map<string, { sha: string; content: Buffer }>();
    for (const file of deployableFiles) {
      if (!manifest.files.some((entry) => entry.file === file.path)) continue;
      const sha = manifest.files.find((entry) => entry.file === file.path)!.sha;
      if (!uniqueBySha.has(sha)) uniqueBySha.set(sha, { sha, content: file.content });
    }

    const uploadList = [...uniqueBySha.values()];
    let uploadCursor = 0;
    let uploadError: string | null = null;
    const runners = Array.from(
      {
        length: Math.max(
          1,
          Math.min(this.config.maxConcurrentUploads, uploadList.length)
        ),
      },
      async () => {
        while (uploadCursor < uploadList.length && !uploadError) {
          const item = uploadList[uploadCursor];
          uploadCursor += 1;
          if (!item) return;
          const result = await this.vercel.uploadFile({
            content: item.content,
            sha: item.sha,
          });
          if (!result.ok) {
            uploadError = result.error?.message ?? 'A file upload failed.';
            return;
          }
        }
      }
    );
    await Promise.all(runners);

    if (uploadError) {
      return fail({
        ok: false,
        status: 502,
        code: 'FILE_UPLOAD_FAILED',
        message: 'The generated files could not be uploaded to Vercel.',
      }, { uploaded: uploadList.length });
    }

    await this.repo.updateDeployment(operation.id, {
      state: 'creating_deployment',
      step: 'creating_deployment',
    });

    // Persist framework/build settings on the project for future deployments.
    await this.vercel.updateProject(projectMapping.vercel_project_id, {
      framework: buildConfig.vercelFramework,
      installCommand: buildConfig.installCommand,
      buildCommand: buildConfig.buildCommand,
      outputDirectory: buildConfig.outputDirectory ?? undefined,
    });

    const created = await this.vercel.createDeployment({
      name: projectMapping.vercel_project_name,
      project: projectMapping.vercel_project_id,
      target: 'production',
      files: manifest.files.map((entry) => ({
        file: entry.file,
        sha: entry.sha,
        size: entry.size,
      })),
      projectSettings: {
        framework: buildConfig.vercelFramework,
        installCommand: buildConfig.installCommand,
        buildCommand: buildConfig.buildCommand ?? null,
        outputDirectory: buildConfig.outputDirectory ?? null,
      },
      meta: {
        mavlyProjectId: input.mavlyProjectId,
        mavlyDeploymentOperationId: input.operationId,
        mavlySourceSnapshot: manifest.snapshotHash,
      },
    });

    if (!created.ok || !created.data?.id) {
      // An ambiguous create is reconciled through Vercel before any retry.
      const reconciled = await this.reconcileDeployment(
        projectMapping.vercel_project_id,
        input.operationId
      );
      if (reconciled) {
        return this.afterDeploymentCreated(
          input,
          projectMapping,
          operation.id,
          buildConfig,
          reconciled,
          manifest,
          previous
        );
      }
      const ambiguous =
        created.status === 0 ||
        created.status === 408 ||
        created.status === 504 ||
        created.status >= 500;
      return fail(
        {
          ok: false,
          status: ambiguous ? 202 : 502,
          code: ambiguous
            ? 'DEPLOYMENT_OUTCOME_UNKNOWN'
            : 'DEPLOYMENT_CREATE_FAILED',
          message: ambiguous
            ? 'Vercel did not confirm the deployment. Mavly will reconcile it.'
            : 'Vercel could not create the deployment.',
        },
        { vercelStatus: created.status }
      );
    }

    return this.afterDeploymentCreated(
      input,
      projectMapping,
      operation.id,
      buildConfig,
      created.data,
      manifest,
      previous
    );
  }

  private async reconcileDeployment(
    vercelProjectId: string,
    operationId: string
  ): Promise<VercelDeployment | null> {
    const list = await this.vercel.listDeployments({
      projectId: vercelProjectId,
      limit: 10,
    });
    if (!list.ok || !list.data?.deployments) return null;
    for (const deployment of list.data.deployments) {
      const meta = (deployment as { meta?: Record<string, unknown> }).meta;
      if (meta?.mavlyDeploymentOperationId === operationId && deployment.id) {
        const detail = await this.vercel.getDeployment(deployment.id);
        return detail.ok && detail.data ? detail.data : deployment;
      }
    }
    return null;
  }

  private async afterDeploymentCreated(
    input: PublishInput,
    projectMapping: VercelProjectMapping,
    operationRecordId: string,
    buildConfig: FrameworkBuildConfig,
    deployment: VercelDeployment,
    manifest: FileManifest,
    previous: VercelDeploymentRecord | null
  ): Promise<PublishSuccess> {
    const updated = await this.repo.updateDeployment(operationRecordId, {
      vercel_deployment_id: deployment.id,
      vercel_deployment_url: deployment.url ?? null,
      state: 'building',
      step: 'building',
      is_current_production: false,
      previous_successful_deployment_id:
        previous?.vercel_deployment_id ??
        projectMapping.latest_successful_deployment_id ??
        null,
    });

    await this.repo.updateProjectMapping(projectMapping.id, {
      deployment_status: 'building',
      framework: buildConfig.framework,
    });

    try {
      await this.repo.updateMavlyProjectDeployment(
        input.mavlyProjectId,
        input.userId,
        { deployment_status: 'building' }
      );
    } catch (err) {
      console.error('[vercel] deployment status write failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    let domain: DomainView | null = null;
    const warnings: string[] = [];
    if (input.attachSubdomain) {
      const attached = await this.attachMavlySubdomain({
        userId: input.userId,
        mavlyProjectId: input.mavlyProjectId,
        mapping: projectMapping,
      });
      if (attached.ok) {
        domain = attached.domain;
        if (attached.domain.requiresDns) {
          warnings.push(
            `Add the DNS records for ${attached.domain.hostname} before the subdomain goes live.`
          );
        }
      } else {
        warnings.push(attached.message);
      }
    }

    const record = updated ?? ({
      ...({
        id: operationRecordId,
        state: 'building',
        step: 'building',
        vercel_deployment_id: deployment.id,
        vercel_deployment_url: deployment.url ?? null,
        error_message: null,
        error_details: null,
        created_at: this.now().toISOString(),
        ready_at: null,
      } as unknown as VercelDeploymentRecord),
    } as VercelDeploymentRecord);

    return {
      ...this.viewFromRecord(
        record,
        projectMapping,
        previous?.vercel_deployment_id ?? null
      ),
      duplicate: false,
      domain,
      warnings,
    };
  }

  // -------------------------------------------------------------------------
  // Status and rollback
  // -------------------------------------------------------------------------

  async refreshStatus(params: {
    userId: string;
    mavlyProjectId: string;
  }): Promise<DeploymentView | ServiceFailure> {
    const mapping = await this.repo.findProjectMapping(
      params.mavlyProjectId,
      params.userId
    );
    const records = await this.repo.listRecentDeployments(params.mavlyProjectId, 1);
    const record = records[0];

    if (!record) {
      return {
        ok: true,
        status: 'not_deployed',
        step: null,
        isDeploying: false,
        deploymentRecordId: null,
        vercelProjectId: mapping?.vercel_project_id ?? null,
        deploymentId: null,
        deploymentUrl: null,
        productionUrl:
          mapping?.production_domain && mapping.latest_successful_deployment_id
            ? `https://${mapping.production_domain}`
            : null,
        lastSuccessfulDeploymentId:
          mapping?.latest_successful_deployment_id ?? null,
        canRollback: false,
        errorMessage: null,
        errorDetails: null,
        createdAt: null,
        readyAt: null,
      };
    }

    if (!record.vercel_deployment_id) {
      return this.viewFromRecord(
        record,
        mapping,
        mapping?.latest_successful_deployment_id ?? null
      );
    }
    if (record.state === 'published' || record.state === 'cancelled') {
      return this.viewFromRecord(
        record,
        mapping,
        mapping?.latest_successful_deployment_id ?? null
      );
    }
    if (!this.config.enabled) {
      return this.viewFromRecord(
        record,
        mapping,
        mapping?.latest_successful_deployment_id ?? null
      );
    }

    const deployment = await this.vercel.getDeployment(record.vercel_deployment_id);
    if (!deployment.ok || !deployment.data) {
      return this.viewFromRecord(
        record,
        mapping,
        mapping?.latest_successful_deployment_id ?? null
      );
    }

    const readyState = (deployment.data.readyState ?? '').toUpperCase();
    if (readyState === 'READY') {
      return this.markDeploymentReady(record, mapping, deployment.data);
    }
    if (readyState === 'ERROR' || readyState === 'CANCELED') {
      return this.markDeploymentFailed(record, mapping, deployment.data, readyState);
    }

    const updated = await this.repo.updateDeployment(record.id, {
      state: 'building',
      step: readyState ? readyState.toLowerCase() : 'building',
    });
    return this.viewFromRecord(
      updated ?? record,
      mapping,
      mapping?.latest_successful_deployment_id ?? null
    );
  }

  private async markDeploymentReady(
    record: VercelDeploymentRecord,
    mapping: VercelProjectMapping | null,
    deployment: VercelDeployment
  ): Promise<DeploymentView> {
    const readyAt = this.now().toISOString();
    const previousSuccessful =
      mapping?.latest_successful_deployment_id ??
      record.previous_successful_deployment_id ??
      null;

    const updated = await this.repo.updateDeployment(record.id, {
      state: 'published',
      step: 'deployment_ready',
      vercel_deployment_url: deployment.url ?? record.vercel_deployment_url,
      error_message: null,
      error_details: null,
      ready_at: readyAt,
      previous_successful_deployment_id: previousSuccessful,
    });
    await this.repo.markOnlyProduction(record.mavly_project_id, record.id);

    // Persist the successful deployment before domain readiness checks so
    // those checks know the production deployment is READY.
    let activeMapping = mapping;
    if (mapping) {
      activeMapping =
        (await this.repo.updateProjectMapping(mapping.id, {
          latest_successful_deployment_id: deployment.id,
          vercel_project_url: deploymentHttpUrl(deployment.url ?? null),
          deployment_status: 'published',
        })) ?? mapping;
    }

    // Domains that were waiting only for the deployment can now be verified.
    if (activeMapping) {
      const pendingDomains = (await this.repo.listDomains(record.mavly_project_id)).filter(
        (domain) => domain.verification_state === 'deployment_pending'
      );
      for (const pending of pendingDomains) {
        try {
          await this.attachDomain({
            userId: record.mavly_owner_id,
            mavlyProjectId: record.mavly_project_id,
            mapping: activeMapping,
            hostname: pending.hostname,
            domainType: pending.domain_type,
          });
        } catch (err) {
          console.error('[vercel] domain activation after deployment failed:', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    // DNS automation runs only after the deployment is READY. A pending DNS
    // result does not fail the deployment; the domain keeps an honest state.
    if (activeMapping && this.deps.dnsAutomation?.enabled) {
      try {
        await this.deps.dnsAutomation.finalizeProject({
          userId: record.mavly_owner_id,
          mavlyProjectId: record.mavly_project_id,
          mapping: activeMapping,
        });
      } catch (err) {
        console.error('[cloudflare] DNS finalize after deployment failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (activeMapping) {
      try {
        await this.promoteActivePrimary(record.mavly_project_id, activeMapping);
      } catch (err) {
        console.error('[vercel] primary domain promotion failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const refreshedMapping = activeMapping
      ? (await this.repo.findProjectMapping(
          record.mavly_project_id,
          record.mavly_owner_id
        )) ?? activeMapping
      : null;
    const primary = (await this.repo.listDomains(record.mavly_project_id)).find(
      (domain) => domain.is_primary && isVerifiedState(domain.verification_state)
    );
    const productionDomain = primary?.hostname ?? null;
    const productionUrl = productionDomain
      ? `https://${productionDomain}`
      : null;

    if (refreshedMapping) {
      await this.repo.updateProjectMapping(refreshedMapping.id, {
        latest_successful_deployment_id: deployment.id,
        production_domain: productionDomain,
        vercel_project_url: deploymentHttpUrl(deployment.url ?? null),
        deployment_status: 'published',
      });
    }
    try {
      await this.repo.updateMavlyProjectDeployment(
        record.mavly_project_id,
        record.mavly_owner_id,
        {
          deployment_status: 'published',
          production_url: productionUrl,
          last_build_error: null,
        }
      );
    } catch (err) {
      console.error('[vercel] published state write failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return this.viewFromRecord(
      updated ?? record,
      refreshedMapping,
      deployment.id
    );
  }

  /** Promote the first truly active domain to primary after DNS verification. */
  private async promoteActivePrimary(
    mavlyProjectId: string,
    mapping: VercelProjectMapping
  ): Promise<string | null> {
    const domains = await this.repo.listDomains(mavlyProjectId);
    const active = domains.filter((domain) => isVerifiedState(domain.verification_state));
    if (active.length === 0) return null;
    const preferred =
      active.find((domain) => domain.is_primary) ??
      active.find((domain) => domain.domain_type === 'mavly_subdomain') ??
      active[0];
    if (!preferred.is_primary) {
      await this.repo.clearPrimaryDomains(mavlyProjectId);
      await this.repo.updateDomain(preferred.id, { is_primary: true });
    }
    if (preferred.hostname !== mapping.production_domain) {
      await this.repo.updateProjectMapping(mapping.id, {
        production_domain: preferred.hostname,
      });
      if (mapping.deployment_status === 'published') {
        try {
          await this.repo.updateMavlyProjectDeployment(
            mapping.mavly_project_id,
            mapping.mavly_owner_id,
            { production_url: `https://${preferred.hostname}` }
          );
        } catch (err) {
          console.error('[vercel] verified domain persist failed:', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
    return preferred.hostname;
  }

  private async markDeploymentFailed(
    record: VercelDeploymentRecord,
    mapping: VercelProjectMapping | null,
    deployment: VercelDeployment,
    readyState: string
  ): Promise<DeploymentView> {
    let buildLog: string | null = null;
    try {
      const events = await this.vercel.getDeploymentEvents(deployment.id, 100);
      if (events.ok) buildLog = summarizeBuildEvents(events.data);
    } catch {
      buildLog = null;
    }
    const message =
      deployment.errorMessage ??
      buildLog ??
      (readyState === 'CANCELED'
        ? 'The deployment was cancelled.'
        : 'The Vercel build failed.');

    const updated = await this.repo.updateDeployment(record.id, {
      state: readyState === 'CANCELED' ? 'cancelled' : 'failed',
      step: readyState.toLowerCase(),
      error_message: message,
      error_details: {
        vercelReadyState: readyState,
        errorCode: deployment.errorCode ?? null,
        buildLog,
      },
    });

    if (mapping) {
      await this.repo.updateProjectMapping(mapping.id, {
        deployment_status: 'failed',
      });
    }
    try {
      // The previous production deployment and its URL stay untouched.
      await this.repo.updateMavlyProjectDeployment(
        record.mavly_project_id,
        record.mavly_owner_id,
        { deployment_status: 'failed', last_build_error: message }
      );
    } catch (err) {
      console.error('[vercel] failure state write failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return this.viewFromRecord(
      updated ?? record,
      mapping,
      mapping?.latest_successful_deployment_id ?? null
    );
  }

  async rollback(params: {
    userId: string;
    mavlyProjectId: string;
    vercelDeploymentId: string;
  }): Promise<DeploymentView | ServiceFailure> {
    const unavailable = this.unavailable();
    if (unavailable) return unavailable;

    const record = await this.repo.findDeploymentByVercelId(
      params.vercelDeploymentId
    );
    if (
      !record ||
      record.mavly_project_id !== params.mavlyProjectId ||
      record.mavly_owner_id !== params.userId
    ) {
      return {
        ok: false,
        status: 404,
        code: 'DEPLOYMENT_NOT_FOUND',
        message: 'Deployment not found.',
      };
    }
    if (
      !record.vercel_deployment_id ||
      !['published', 'deployment_ready'].includes(record.state)
    ) {
      return {
        ok: false,
        status: 409,
        code: 'DEPLOYMENT_NOT_ROLLBACK_READY',
        message: 'Only a successful deployment can be restored.',
      };
    }

    const mapping = await this.repo.findProjectMapping(
      params.mavlyProjectId,
      params.userId
    );
    if (!mapping) {
      return {
        ok: false,
        status: 404,
        code: 'PROJECT_NOT_MAPPED',
        message: 'This website has no Vercel project yet.',
      };
    }

    const result = await this.vercel.rollbackProject(
      mapping.vercel_project_id,
      record.vercel_deployment_id
    );
    if (!result.ok) {
      return {
        ok: false,
        status: 502,
        code: 'ROLLBACK_FAILED',
        message: 'Vercel could not restore that deployment. Please retry.',
      };
    }

    await this.repo.markOnlyProduction(params.mavlyProjectId, record.id);
    const productionUrl = mapping.production_domain
      ? `https://${mapping.production_domain}`
      : null;
    await this.repo.updateProjectMapping(mapping.id, {
      latest_successful_deployment_id: record.vercel_deployment_id,
      deployment_status: 'published',
    });
    await this.repo.updateMavlyProjectDeployment(
      params.mavlyProjectId,
      params.userId,
      {
        deployment_status: 'published',
        production_url: productionUrl,
        last_build_error: null,
      }
    );

    const updated = await this.repo.updateDeployment(record.id, {
      state: 'published',
      step: 'rollback',
      error_message: null,
    });
    return this.viewFromRecord(updated ?? record, mapping, record.vercel_deployment_id);
  }

  // -------------------------------------------------------------------------
  // Domains
  // -------------------------------------------------------------------------

  async attachMavlySubdomain(params: {
    userId: string;
    mavlyProjectId: string;
    mapping: VercelProjectMapping;
  }): Promise<
    { ok: true; domain: DomainView } | { ok: false; code: string; message: string }
  > {
    const unavailable = this.unavailable();
    if (unavailable) {
      return { ok: false, code: unavailable.code, message: unavailable.message };
    }
    const teamFailure = this.teamFailure(params.mapping);
    if (teamFailure) {
      return { ok: false, code: teamFailure.code, message: teamFailure.message };
    }
    const subdomain = subdomainForProject(
      params.mavlyProjectId,
      this.config.customerDomainSuffix
    );
    if (!subdomain.ok) {
      return { ok: false, code: 'INVALID_SUBDOMAIN', message: subdomain.message };
    }
    return this.attachDomain({
      ...params,
      hostname: subdomain.hostname,
      domainType: 'mavly_subdomain',
    });
  }

  async attachCustomDomain(params: {
    userId: string;
    mavlyProjectId: string;
    hostname: string;
  }): Promise<
    { ok: true; domain: DomainView } | { ok: false; code: string; message: string }
  > {
    const unavailable = this.unavailable();
    if (unavailable) {
      return { ok: false, code: unavailable.code, message: unavailable.message };
    }
    const hostname = params.hostname.trim().toLowerCase().replace(/\.$/, '');
    if (!isValidCustomHostname(hostname)) {
      return {
        ok: false,
        code: 'INVALID_DOMAIN',
        message:
          'Enter a valid custom domain such as app.example.com. Mavly-owned domains are not accepted.',
      };
    }
    const existing = await this.repo.findDomain(hostname);
    if (existing && existing.mavly_owner_id !== params.userId) {
      return {
        ok: false,
        code: 'HOSTNAME_TAKEN',
        message: 'That hostname is already connected to another Mavly website.',
      };
    }
    if (
      hostname === this.config.customerDomainSuffix ||
      hostname.endsWith(`.${this.config.customerDomainSuffix}`)
    ) {
      if (existing && existing.mavly_project_id === params.mavlyProjectId) {
        return { ok: true, domain: domainView(existing) };
      }
      return {
        ok: false,
        code: existing ? 'HOSTNAME_TAKEN' : 'INVALID_DOMAIN',
        message:
          existing
            ? 'That hostname is already connected to another Mavly website.'
            : 'Enter a valid custom domain such as app.example.com. Mavly-owned domains are not accepted.',
      };
    }
    const mapping = await this.repo.findProjectMapping(
      params.mavlyProjectId,
      params.userId
    );
    if (!mapping) {
      return {
        ok: false,
        code: 'PROJECT_NOT_PUBLISHED',
        message: 'Publish the website before you connect a custom domain.',
      };
    }
    const teamFailure = this.teamFailure(mapping);
    if (teamFailure) {
      return { ok: false, code: teamFailure.code, message: teamFailure.message };
    }
    if (hostname === mapping.production_domain) {
      const existing = await this.repo.findDomain(hostname);
      if (existing && existing.mavly_project_id === params.mavlyProjectId) {
        return { ok: true, domain: domainView(existing) };
      }
    }
    return this.attachDomain({
      userId: params.userId,
      mavlyProjectId: params.mavlyProjectId,
      mapping,
      hostname,
      domainType: 'custom',
    });
  }

  private async attachDomain(params: {
    userId: string;
    mavlyProjectId: string;
    mapping: VercelProjectMapping;
    hostname: string;
    domainType: 'mavly_subdomain' | 'custom';
  }): Promise<
    { ok: true; domain: DomainView } | { ok: false; code: string; message: string }
  > {
    const existing = await this.repo.findDomain(params.hostname);
    if (existing) {
      if (
        existing.mavly_project_id !== params.mavlyProjectId ||
        existing.mavly_owner_id !== params.userId
      ) {
        return {
          ok: false,
          code: 'HOSTNAME_TAKEN',
          message: 'That hostname is already connected to another Mavly website.',
        };
      }
      if (existing.vercel_project_id !== params.mapping.vercel_project_id) {
        return {
          ok: false,
          code: 'DOMAIN_MISMATCH',
          message: 'That domain is mapped to a different Vercel project.',
        };
      }
    }

    let domainRecord: VercelProjectDomain | null = null;
    const read = await this.vercel.getProjectDomain(
      params.mapping.vercel_project_id,
      params.hostname
    );
    if (read.ok && read.data) {
      domainRecord = read.data;
    } else if (read.status === 404) {
      const added = await this.vercel.addProjectDomain(
        params.mapping.vercel_project_id,
        { name: params.hostname }
      );
      if (!added.ok || !added.data) {
        return {
          ok: false,
          code: 'DOMAIN_ATTACH_FAILED',
          message:
            added.status === 409
              ? 'That domain is already in use on Vercel.'
              : 'Vercel could not attach the domain. Please retry.',
        };
      }
      domainRecord = added.data;
    } else {
      return {
        ok: false,
        code: 'DOMAIN_LOOKUP_FAILED',
        message: 'The domain state could not be read from Vercel.',
      };
    }

    let verified = domainRecord.verified === true;
    if (!verified) {
      const verify = await this.vercel.verifyProjectDomain(
        params.mapping.vercel_project_id,
        params.hostname
      );
      if (verify.ok && verify.data) {
        domainRecord = { ...domainRecord, ...verify.data };
        verified = verify.data.verified === true;
      }
    }

    const dns = await this.vercel.getDomainConfig(params.hostname);
    const dnsConfig = dns.ok ? dns.data : null;
    const verificationChallenges = Array.isArray(domainRecord.verification)
      ? domainRecord.verification
      : [];
    // With DNS automation, the subdomain is not live until Cloudflare, Vercel
    // verification and HTTPS all pass. That runs after the deployment is READY.
    const dnsManaged =
      params.domainType === 'mavly_subdomain' &&
      this.deps.dnsAutomation?.enabled === true;
    const configPresent = Boolean(
      dnsConfig &&
        dnsConfig.misconfigured !== true &&
        typeof dnsConfig.configuredBy === 'string' &&
        dnsConfig.configuredBy.trim().length > 0
    );

    let verificationState: string;
    let certificateState: string | null = null;
    let httpsState: string | null = null;
    let lastProviderErrorCode: string | null = null;
    let lastVerifiedAt: string | null = null;

    if (dnsManaged) {
      verificationState = 'vercel_config_pending';
      certificateState = 'pending';
      httpsState = 'pending';
    } else if (!verified) {
      verificationState =
        verificationChallenges.length > 0
          ? 'ownership_verification_pending'
          : 'dns_configuration_required';
      lastProviderErrorCode =
        verificationChallenges.length > 0
          ? 'DOMAIN_OWNERSHIP_VERIFICATION_REQUIRED'
          : 'DNS_CONFIGURATION_REQUIRED';
    } else if (!configPresent) {
      verificationState = 'dns_configuration_required';
      lastProviderErrorCode = 'DNS_CONFIGURATION_REQUIRED';
    } else if (
      params.mapping.deployment_status !== 'published' &&
      !params.mapping.latest_successful_deployment_id
    ) {
      // DNS may already resolve, but a domain never becomes active before the
      // production deployment is READY. Refresh after READY activates it.
      verificationState = 'deployment_pending';
      lastProviderErrorCode = 'DEPLOYMENT_NOT_READY';
    } else {
      const httpsOk = await this.probeHttps(params.hostname);
      if (httpsOk) {
        verificationState = 'active';
        certificateState = 'ready';
        httpsState = 'verified';
        lastVerifiedAt = new Date().toISOString();
      } else {
        verificationState = 'ssl_provisioning';
        certificateState = 'pending';
        httpsState = 'pending';
        lastProviderErrorCode = 'SSL_CERTIFICATE_PENDING';
      }
    }

    const providerPatch = {
      verification_state: verificationState,
      verification: domainRecord.verification ?? null,
      dns_records: dnsConfig,
      vercel_verification_state: verified ? 'verified' : 'pending',
      certificate_state: certificateState,
      https_state: httpsState,
      last_verified_at: lastVerifiedAt,
      last_provider_error_code: lastProviderErrorCode,
    };

    let record = existing;
    if (!record) {
      try {
        record = await this.repo.insertDomain({
          hostname: params.hostname,
          mavly_project_id: params.mavlyProjectId,
          mavly_owner_id: params.userId,
          vercel_project_id: params.mapping.vercel_project_id,
          domain_type: params.domainType,
          is_primary: false,
          ...providerPatch,
        });
      } catch (err) {
        if (err instanceof VercelRepositoryError && err.dbCode === '23505') {
          const raced = await this.repo.findDomain(params.hostname);
          if (!raced || raced.mavly_project_id !== params.mavlyProjectId) {
            return {
              ok: false,
              code: 'HOSTNAME_TAKEN',
              message: 'That hostname is already connected to another Mavly website.',
            };
          }
          record = raced;
        } else {
          throw err;
        }
      }
    } else {
      record = (await this.repo.updateDomain(record.id, providerPatch)) ?? record;
    }

    if (!record) {
      return {
        ok: false,
        code: 'DOMAIN_PERSIST_FAILED',
        message: 'The domain was attached but could not be saved.',
      };
    }

    await this.syncPrimaryDomain(
      params.mavlyProjectId,
      params.mapping,
      verificationState === 'active' && params.domainType === 'custom'
        ? params.hostname
        : undefined
    );
    const fresh = await this.repo.findDomain(params.hostname);
    return { ok: true, domain: domainView(fresh ?? record) };
  }

  async refreshDomain(params: {
    userId: string;
    mavlyProjectId: string;
    hostname: string;
  }): Promise<{ ok: true; domain: DomainView } | ServiceFailure> {
    const unavailable = this.unavailable();
    if (unavailable) return unavailable;
    const record = await this.repo.findDomain(params.hostname.trim().toLowerCase());
    if (
      !record ||
      record.mavly_project_id !== params.mavlyProjectId ||
      record.mavly_owner_id !== params.userId
    ) {
      return {
        ok: false,
        status: 404,
        code: 'DOMAIN_NOT_FOUND',
        message: 'Domain not found.',
      };
    }
    const mapping = await this.repo.findProjectMapping(
      params.mavlyProjectId,
      params.userId
    );
    if (!mapping) {
      return {
        ok: false,
        status: 404,
        code: 'PROJECT_NOT_MAPPED',
        message: 'This website has no Vercel project yet.',
      };
    }
    const teamFailure = this.teamFailure(mapping);
    if (teamFailure) return teamFailure;
    const result = await this.attachDomain({
      userId: params.userId,
      mavlyProjectId: params.mavlyProjectId,
      mapping,
      hostname: record.hostname,
      domainType: record.domain_type,
    });
    if (!result.ok) {
      return {
        ok: false,
        status: 502,
        code: result.code,
        message: result.message,
      };
    }
    if (
      this.deps.dnsAutomation?.enabled &&
      record.domain_type === 'mavly_subdomain'
    ) {
      try {
        await this.deps.dnsAutomation.finalizeProject({
          userId: params.userId,
          mavlyProjectId: params.mavlyProjectId,
          mapping,
        });
        await this.promoteActivePrimary(params.mavlyProjectId, mapping);
      } catch (err) {
        console.error('[cloudflare] DNS verification retry failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      const fresh = await this.repo.findDomainById(record.id);
      if (fresh) return { ok: true, domain: domainView(fresh) };
    }
    return result;
  }

  async listProjectDomains(params: {
    userId: string;
    mavlyProjectId: string;
  }): Promise<{ ok: true; domains: DomainView[] } | ServiceFailure> {
    const mapping = await this.repo.findProjectMapping(
      params.mavlyProjectId,
      params.userId
    );
    if (!mapping) return { ok: true, domains: [] };
    const teamFailure = this.teamFailure(mapping);
    if (teamFailure) return teamFailure;
    const domains = await this.repo.listDomains(params.mavlyProjectId);
    return { ok: true, domains: domains.map(domainView) };
  }

  async getDomainsOverview(params: {
    userId: string;
    mavlyProjectId: string;
  }): Promise<{ ok: true; overview: HostingOverview } | ServiceFailure> {
    const mapping = await this.repo.findProjectMapping(
      params.mavlyProjectId,
      params.userId
    );
    if (mapping) {
      const teamFailure = this.teamFailure(mapping);
      if (teamFailure) return teamFailure;
    }
    const domains = mapping
      ? await this.repo.listDomains(params.mavlyProjectId)
      : [];
    const domainViews = domains.map(domainView);
    const deployments = mapping
      ? await this.repo.listRecentDeployments(params.mavlyProjectId, 5)
      : [];
    const latest = deployments[0] ?? null;

    let hostingState: HostingOverview['hostingState'];
    if (!mapping) {
      hostingState = 'not_published';
    } else if (!latest) {
      hostingState = mapping.deployment_status === 'failed' ? 'failed' : 'project_pending';
    } else if (latest.state === 'published' || latest.state === 'deployment_ready') {
      hostingState = 'ready';
    } else if (latest.state === 'building') {
      hostingState = 'building';
    } else if (['queued', 'preparing_files', 'creating_vercel_project', 'uploading_files', 'creating_deployment', 'domain_verifying'].includes(latest.state)) {
      hostingState = 'deployment_pending';
    } else if (latest.state === 'cancelled') {
      hostingState = 'cancelled';
    } else {
      hostingState = 'failed';
    }

    const expectedSubdomain = subdomainForProject(
      params.mavlyProjectId,
      this.config.customerDomainSuffix
    );
    const expectedHostname = expectedSubdomain.ok ? expectedSubdomain.hostname : '';
    const activeDomains = domainViews.filter((domain) => domain.active);
    const primaryActive =
      activeDomains.find((domain) => domain.isPrimary) ??
      activeDomains.find((domain) => domain.domainType === 'mavly_subdomain') ??
      activeDomains[0] ??
      null;
    const productionUrl =
      mapping?.latest_successful_deployment_id && primaryActive
        ? `https://${primaryActive.hostname}`
        : null;
    const subdomainView =
      domainViews.find(
        (domain) =>
          domain.domainType === 'mavly_subdomain' &&
          domain.hostname === expectedHostname
      ) ?? null;

    return {
      ok: true,
      overview: {
        provider: 'vercel',
        enabled: this.config.enabled,
        configured: this.config.configured,
        configErrors: [...this.config.errors].slice(0, 10),
        dnsAutomation: this.deps.dnsAutomation?.describe() ?? null,
        project: mapping
          ? {
              vercelProjectId: mapping.vercel_project_id,
              vercelProjectName: mapping.vercel_project_name,
              vercelTeamId: mapping.vercel_team_id,
              framework: mapping.framework,
              productionDomain: mapping.production_domain,
              vercelProjectUrl: mapping.vercel_project_url,
              latestSuccessfulDeploymentId: mapping.latest_successful_deployment_id,
              deploymentStatus: mapping.deployment_status,
              createdAt: mapping.created_at,
              updatedAt: mapping.updated_at,
            }
          : null,
        deployment: latest
          ? {
              id: latest.id,
              operationId: latest.operation_id,
              state: latest.state,
              step: latest.step,
              deploymentId: latest.vercel_deployment_id,
              deploymentUrl: latest.vercel_deployment_url,
              target: latest.deployment_target,
              errorMessage: latest.error_message,
              errorDetails: latest.error_details,
              isCurrentProduction: latest.is_current_production,
              createdAt: latest.created_at,
              readyAt: latest.ready_at,
            }
          : null,
        hostingState,
        productionUrl,
        subdomain: {
          expectedHostname,
          domain: subdomainView,
          active: Boolean(subdomainView?.active),
        },
        domains: domainViews,
      },
    };
  }

  async removeDomain(params: {
    userId: string;
    mavlyProjectId: string;
    hostname: string;
  }): Promise<{ ok: true } | ServiceFailure> {
    const unavailable = this.unavailable();
    if (unavailable) return unavailable;
    const hostname = params.hostname.trim().toLowerCase();
    const record = await this.repo.findDomain(hostname);
    if (
      !record ||
      record.mavly_project_id !== params.mavlyProjectId ||
      record.mavly_owner_id !== params.userId
    ) {
      return {
        ok: false,
        status: 404,
        code: 'DOMAIN_NOT_FOUND',
        message: 'Domain not found.',
      };
    }
    const mapping = await this.repo.findProjectMapping(
      params.mavlyProjectId,
      params.userId
    );
    if (mapping) {
      const teamFailure = this.teamFailure(mapping);
      if (teamFailure) return teamFailure;
    }
    // The managed Mavly subdomain is the fallback production address. A custom
    // domain can be removed even when it is currently primary; Mavly promotes
    // the next active domain afterwards.
    if (record.is_primary && record.domain_type === 'mavly_subdomain') {
      return {
        ok: false,
        status: 409,
        code: 'PRIMARY_DOMAIN',
        message: 'The managed Mavly subdomain cannot be removed.',
      };
    }

    const removed = await this.vercel.removeProjectDomain(
      record.vercel_project_id,
      hostname
    );
    if (!removed.ok && removed.status !== 404) {
      return {
        ok: false,
        status: 502,
        code: 'DOMAIN_REMOVE_FAILED',
        message: 'Vercel could not remove the domain. Please retry.',
      };
    }
    if (
      this.deps.dnsAutomation?.enabled &&
      record.domain_type === 'mavly_subdomain'
    ) {
      const cleanup = await this.deps.dnsAutomation.removeDomain({
        userId: params.userId,
        mavlyProjectId: params.mavlyProjectId,
        domain: record,
      });
      if (!cleanup.ok) {
        return {
          ok: false,
          status: 502,
          code: cleanup.code,
          message: `${cleanup.message} The domain is removed from Vercel; the DNS cleanup was saved for a retry.`,
        };
      }
    }
    await this.repo.deleteDomain(record.id);
    if (mapping) {
      await this.syncPrimaryDomain(params.mavlyProjectId, mapping);
    }
    return { ok: true };
  }
}
