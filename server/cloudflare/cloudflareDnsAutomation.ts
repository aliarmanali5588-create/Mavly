import { CloudflareClient } from './cloudflareClient.ts';
import { resolveCloudflareConfig, type CloudflareConfig } from './config.ts';
import {
  findManagedRecord,
  ownershipComment,
  reconcileCnameRecord,
  validateCustomerHostname,
} from './cloudflareDnsService.ts';
import {
  defaultReadinessDeps,
  normalizeDnsTarget,
  selectTotalumCnameTarget,
  verifyDomainReadiness,
  type ReadinessDeps,
  type TotalumDomainStatusPayload,
} from './cloudflareDnsVerification.ts';
import type {
  DnsAutomation,
  DnsAutomationDomainResult,
  DnsAutomationStatusSummary,
  DnsTargetRecordInput,
} from './dnsAutomationTypes.ts';
import {
  TotalumHostingRepository,
  TotalumHostingRepositoryError,
  type TotalumDomainRecord,
} from '../totalumHosting/totalumHostingRepository.ts';

/**
 * Orchestrates Cloudflare DNS for Mavly-owned customer subdomains backed by
 * Totalum hosting.
 *
 * Every step is idempotent and persisted. A retry resumes the existing domain
 * row and DNS operation instead of creating a second provider record.
 */

function maxWaitFor(config: CloudflareConfig, requested?: number): number {
  const cap = Math.min(config.verificationDeadlineMs, 25_000);
  return Math.max(2_000, Math.min(requested ?? cap, cap));
}

export interface CloudflareDnsAutomationDeps {
  client: CloudflareClient;
  repo: TotalumHostingRepository;
  getTotalumDomainStatus?: (
    projectId: string
  ) => Promise<{ ok: boolean; status: number; data: TotalumDomainStatusPayload | null }>;
  config?: CloudflareConfig;
  readiness?: ReadinessDeps;
}

export class CloudflareDnsAutomation implements DnsAutomation {
  readonly enabled: boolean;
  private readonly config: CloudflareConfig;
  private readonly client: CloudflareClient;
  private readonly repo: TotalumHostingRepository;
  private readonly getTotalumDomainStatus: NonNullable<
    CloudflareDnsAutomationDeps['getTotalumDomainStatus']
  >;
  private readonly readiness: ReadinessDeps;
  private health: { at: number; ok: boolean; message: string | null } | null = null;

  constructor(deps: CloudflareDnsAutomationDeps) {
    this.config = deps.config ?? resolveCloudflareConfig();
    this.client = deps.client;
    this.repo = deps.repo;
    this.getTotalumDomainStatus =
      deps.getTotalumDomainStatus ??
      (async () => ({ ok: false, status: 501, data: null }));
    this.readiness = deps.readiness ?? {
      ...defaultReadinessDeps,
      getTotalumDomainStatus: this.getTotalumDomainStatus,
    };
    this.enabled = this.config.enabled && this.config.configured;
  }

  describe(): DnsAutomationStatusSummary {
    return {
      enabled: this.enabled,
      configured: this.config.configured,
      zoneName: this.config.zoneName,
      customerSubdomainSuffix: this.config.customerSubdomainSuffix,
      apiHealthy: this.health?.ok ?? null,
      lastCheckedAt: this.health ? new Date(this.health.at).toISOString() : null,
      lastError: this.health?.message ?? null,
    };
  }

  async checkHealth(): Promise<{ ok: boolean; message: string | null }> {
    if (!this.config.configured) {
      return {
        ok: false,
        message: 'Cloudflare API token or zone id is not configured.',
      };
    }
    if (this.health && Date.now() - this.health.at < 60_000) {
      return { ok: this.health.ok, message: this.health.message };
    }
    const token = await this.client.verifyToken();
    if (!token.ok) {
      this.health = {
        at: Date.now(),
        ok: false,
        message: token.error?.message ?? 'Cloudflare token check failed.',
      };
      return { ok: false, message: this.health.message };
    }
    const zone = await this.client.getZone();
    const ok = zone.ok && zone.data?.id === this.config.zoneId;
    const message = ok
      ? null
      : zone.ok
        ? 'The configured Cloudflare zone id does not match the zone returned by Cloudflare.'
        : (zone.error?.message ?? 'Cloudflare zone could not be read.');
    this.health = { at: Date.now(), ok, message };
    return { ok, message };
  }

  private async setDomain(
    id: string,
    patch: Parameters<TotalumHostingRepository['updateDomain']>[1]
  ): Promise<TotalumDomainRecord | null> {
    return this.repo.updateDomain(id, patch).catch(() => null);
  }

  private result(
    params: Partial<DnsAutomationDomainResult> & {
      status: DnsAutomationDomainResult['status'];
      state: string;
    }
  ): DnsAutomationDomainResult {
    return {
      verified: false,
      code: null,
      message: null,
      cloudflareRecordId: null,
      target: null,
      ...params,
    };
  }

  async provisionDomain(params: {
    userId: string;
    mavlyProjectId: string;
    domain: TotalumDomainRecord;
    dnsInstructions?: DnsTargetRecordInput[];
    maxWaitMs?: number;
  }): Promise<DnsAutomationDomainResult> {
    const { domain } = params;
    if (!this.enabled) {
      return this.result({
        status: 'pending',
        state: 'reserved',
        code: 'DNS_AUTOMATION_DISABLED',
        message:
          'Automatic DNS management is disabled. Totalum deployment is unaffected.',
      });
    }
    if (
      domain.mavly_project_id !== params.mavlyProjectId ||
      domain.domain_type !== 'mavly_subdomain'
    ) {
      return this.result({
        status: 'failed',
        state: 'conflict',
        code: 'DOMAIN_NOT_ELIGIBLE',
        message: 'This domain does not belong to the mapped Mavly website.',
      });
    }

    const check = validateCustomerHostname(domain.hostname, this.config);
    if (!check.ok) {
      return this.result({
        status: 'conflict',
        state: 'conflict',
        code: 'NAMESPACE_REJECTED',
        message: check.message,
      });
    }

    const health = await this.checkHealth();
    if (!health.ok) {
      await this.setDomain(domain.id, {
        verification_state: 'failed',
        cloudflare_status: 'configuration_error',
        last_provider_error_code: 'CLOUDFLARE_UNHEALTHY',
      });
      return this.result({
        status: 'failed',
        state: 'failed',
        code: 'CLOUDFLARE_UNHEALTHY',
        message: health.message ?? 'Cloudflare is not available.',
      });
    }

    let operation = await this.repo
      .findDnsOperationByHostname(check.hostname)
      .catch(() => null);
    if (!operation) {
      try {
        operation = await this.repo.insertDnsOperation({
          operation_id: `dns:${params.mavlyProjectId}:${check.hostname}`,
          hostname: check.hostname,
          mavly_project_id: params.mavlyProjectId,
          mavly_owner_id: params.userId,
          status: 'totalum_config_pending',
          action: null,
          cloudflare_record_id: null,
          dns_target: null,
          attempt_count: 0,
          last_error_code: null,
          last_error_message: null,
          last_verified_at: null,
        });
      } catch (err) {
        if (err instanceof TotalumHostingRepositoryError && err.dbCode === '23505') {
          operation = await this.repo
            .findDnsOperationByHostname(check.hostname)
            .catch(() => null);
        } else {
          operation = null;
        }
      }
    }

    const opUpdate = async (
      patch: Parameters<TotalumHostingRepository['updateDnsOperation']>[1]
    ) => {
      if (!operation) return null;
      return this.repo.updateDnsOperation(operation.id, patch).catch(() => null);
    };

    if (operation) {
      await opUpdate({
        status: 'totalum_config_pending',
        attempt_count: operation.attempt_count + 1,
        last_error_code: null,
        last_error_message: null,
      });
    }
    await this.setDomain(domain.id, {
      verification_state: 'totalum_config_pending',
      cloudflare_zone_id: this.config.zoneId,
      last_provider_error_code: null,
    });

    let instructions: DnsTargetRecordInput[] =
      params.dnsInstructions ??
      (Array.isArray(domain.dns_records)
        ? (domain.dns_records as DnsTargetRecordInput[])
        : []);

    if (instructions.length === 0) {
      const domainStatus = await this.getTotalumDomainStatus(params.mavlyProjectId);
      if (!domainStatus.ok || !domainStatus.data) {
        const code = 'TOTALUM_DNS_CONFIG_UNAVAILABLE';
        await opUpdate({
          status: 'totalum_config_pending',
          last_error_code: code,
          last_error_message: 'Totalum DNS configuration was not available yet.',
        });
        await this.setDomain(domain.id, {
          verification_state: 'totalum_config_pending',
          last_provider_error_code: code,
        });
        return this.result({
          status: 'pending',
          state: 'totalum_config_pending',
          code,
          message: 'Totalum has not published DNS records yet. Retry shortly.',
        });
      }
      instructions = domainStatus.data.dnsRecordsToAdd ?? [];
    }

    const target = selectTotalumCnameTarget(instructions, check.hostname);
    if (!target) {
      const code = 'TOTALUM_DNS_TARGET_MISSING';
      await opUpdate({
        status: 'failed',
        last_error_code: code,
        last_error_message: 'Totalum returned no CNAME DNS target.',
      });
      await this.setDomain(domain.id, {
        verification_state: 'totalum_config_pending',
        cloudflare_status: 'target_missing',
        last_provider_error_code: code,
      });
      return this.result({
        status: 'failed',
        state: 'totalum_config_pending',
        code,
        message:
          'Totalum did not return a CNAME target yet. Mavly will not guess one.',
      });
    }

    await this.setDomain(domain.id, {
      verification_state: 'dns_record_creating',
      dns_record_content: target,
      dns_ownership_marker: ownershipComment(params.mavlyProjectId),
      dns_record_type: 'CNAME',
      dns_proxied: false,
      dns_ttl: this.config.ttl,
    });

    const reconciled = await reconcileCnameRecord({
      client: this.client,
      config: this.config,
      input: {
        hostname: check.hostname,
        target,
        projectId: params.mavlyProjectId,
        storedRecordId:
          domain.cloudflare_record_id ?? operation?.cloudflare_record_id ?? null,
      },
    });

    if (!reconciled.ok) {
      const state =
        reconciled.code === 'DNS_CONFLICT_UNMANAGED' ||
        reconciled.code === 'DNS_CONFLICT_TYPE'
          ? 'conflict'
          : 'failed';
      await opUpdate({
        status: state,
        last_error_code: reconciled.code,
        last_error_message: reconciled.message,
      });
      await this.setDomain(domain.id, {
        verification_state: state,
        cloudflare_status: state,
        last_provider_error_code: reconciled.code,
      });
      return this.result({
        status: state === 'conflict' ? 'conflict' : 'failed',
        state,
        code: reconciled.code,
        message: reconciled.message,
        cloudflareRecordId: reconciled.recordId,
      });
    }

    const record = reconciled.record;
    const recordUpdate = {
      verification_state: 'dns_record_created',
      cloudflare_zone_id: this.config.zoneId,
      cloudflare_record_id: record.id,
      dns_record_type: record.type,
      dns_record_content: normalizeDnsTarget(record.content),
      dns_proxied: record.proxied,
      dns_ttl: record.ttl,
      dns_ownership_marker: ownershipComment(params.mavlyProjectId),
      cloudflare_status: reconciled.action,
      last_provider_error_code: null,
    };
    try {
      await this.repo.updateDomain(domain.id, recordUpdate);
    } catch (err) {
      if (err instanceof TotalumHostingRepositoryError && err.dbCode === '23505') {
        await opUpdate({
          status: 'conflict',
          cloudflare_record_id: record.id,
          last_error_code: 'DNS_RECORD_ID_COLLISION',
          last_error_message:
            'That Cloudflare record is already linked to another domain.',
        });
        return this.result({
          status: 'conflict',
          state: 'conflict',
          code: 'DNS_RECORD_ID_COLLISION',
          message:
            'That Cloudflare record is already linked to another Mavly domain.',
          cloudflareRecordId: record.id,
        });
      }
      throw err;
    }

    await opUpdate({
      status: 'dns_verifying',
      action: reconciled.action,
      cloudflare_record_id: record.id,
      dns_target: target,
      last_error_code: null,
      last_error_message: null,
    });

    const readiness = await verifyDomainReadiness({
      hostname: check.hostname,
      target,
      projectId: params.mavlyProjectId,
      recordId: record.id,
      client: this.client,
      deps: this.readiness,
      deadlineMs: this.config.verificationDeadlineMs,
      intervalMs: this.config.pollIntervalMs,
      maxWaitMs: maxWaitFor(this.config, params.maxWaitMs),
    });

    const now = new Date().toISOString();
    const httpsState = readiness.details.httpsOk ? 'verified' : 'pending';
    const certificateState = readiness.verified
      ? 'ready'
      : readiness.details.totalumSslActive
        ? 'ready'
        : readiness.details.totalumDomainVerified && readiness.details.dnsResolved
          ? 'pending'
          : 'not_started';

    if (readiness.state === 'active') {
      await this.setDomain(domain.id, {
        verification_state: 'active',
        cloudflare_status: 'verified',
        totalum_status: 'active',
        totalum_ssl_status: 'active',
        certificate_state: 'ready',
        https_state: httpsState,
        last_verified_at: now,
        last_provider_error_code: null,
      });
      await opUpdate({
        status: 'active',
        last_verified_at: now,
        last_error_code: null,
        last_error_message: null,
      });
      return this.result({
        status: 'active',
        state: 'active',
        verified: true,
        cloudflareRecordId: record.id,
        target,
      });
    }

    if (readiness.state === 'conflict') {
      await opUpdate({
        status: 'conflict',
        last_error_code: 'DNS_CONFLICT_VERIFICATION',
        last_error_message: readiness.details.lastError,
      });
      await this.setDomain(domain.id, {
        verification_state: 'conflict',
        cloudflare_status: 'conflict',
        certificate_state: certificateState,
        https_state: httpsState,
        last_verified_at: now,
        last_provider_error_code: 'DNS_CONFLICT_VERIFICATION',
      });
      return this.result({
        status: 'conflict',
        state: 'conflict',
        code: 'DNS_CONFLICT_VERIFICATION',
        message:
          readiness.details.lastError ?? 'A conflicting DNS record was found.',
        cloudflareRecordId: record.id,
        target,
      });
    }

    const state = readiness.state;
    await opUpdate({
      status: state,
      last_error_code: readiness.timedOut ? 'DNS_VERIFICATION_PENDING' : null,
      last_error_message: readiness.timedOut
        ? 'DNS, Totalum verification, or SSL is still pending.'
        : null,
      last_verified_at: detailsVerifiedAt(readiness),
    });
    await this.setDomain(domain.id, {
      verification_state: state,
      cloudflare_status: readiness.details.dnsResolved ? 'dns_resolved' : 'created',
      totalum_status: readiness.details.totalumDomainVerified ? 'active' : 'pending',
      totalum_ssl_status: readiness.details.totalumSslActive ? 'active' : 'pending',
      certificate_state: certificateState,
      https_state: httpsState,
      last_verified_at: detailsVerifiedAt(readiness),
      last_provider_error_code: readiness.timedOut
        ? 'DNS_VERIFICATION_PENDING'
        : null,
    });

    return this.result({
      status: 'pending',
      state,
      cloudflareRecordId: record.id,
      target,
      code: readiness.timedOut ? 'DNS_VERIFICATION_PENDING' : null,
      message: readiness.details.verificationChallenge
        ? `Totalum verification notice: ${readiness.details.verificationChallenge}`
        : 'DNS is configured. Waiting for Totalum verification and SSL.',
    });
  }

  async removeDomain(params: {
    userId: string;
    mavlyProjectId: string;
    domain: TotalumDomainRecord;
  }): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
    const { domain } = params;
    if (domain.domain_type !== 'mavly_subdomain') return { ok: true };
    if (!this.config.configured) {
      return {
        ok: false,
        code: 'CLOUDFLARE_UNCONFIGURED',
        message: 'Cloudflare is not configured, so the DNS record was not removed.',
      };
    }
    const check = validateCustomerHostname(domain.hostname, this.config);
    if (!check.ok) {
      return { ok: false, code: 'NAMESPACE_REJECTED', message: check.message };
    }

    const managed = await findManagedRecord({
      client: this.client,
      hostname: check.hostname,
      projectId: params.mavlyProjectId,
      storedRecordId: domain.cloudflare_record_id ?? null,
    });
    if (!managed.ok || !managed.record) {
      return {
        ok: false,
        code: managed.code ?? 'DNS_OWNERSHIP_UNVERIFIED',
        message:
          managed.message ?? 'The DNS record ownership could not be verified.',
      };
    }

    await this.setDomain(domain.id, {
      verification_state: 'removal_pending',
      cloudflare_status: 'removal_pending',
    });
    const deleted = await this.client.deleteRecord(managed.record.id);
    if (!deleted.ok && deleted.status !== 404) {
      await this.setDomain(domain.id, {
        verification_state: 'removal_pending',
        cloudflare_status: 'removal_failed',
        last_provider_error_code: deleted.error?.code ?? 'DNS_DELETE_FAILED',
      });
      const failedOperation = await this.repo
        .findDnsOperationByHostname(check.hostname)
        .catch(() => null);
      if (failedOperation) {
        await this.repo
          .updateDnsOperation(failedOperation.id, {
            status: 'removal_pending',
            last_error_code: deleted.error?.code ?? 'DNS_DELETE_FAILED',
            last_error_message:
              deleted.error?.message ??
              'Cloudflare could not delete the DNS record.',
          })
          .catch(() => null);
      }
      return {
        ok: false,
        code: 'DNS_DELETE_FAILED',
        message:
          deleted.error?.message ?? 'Cloudflare could not delete the DNS record.',
      };
    }

    await this.setDomain(domain.id, {
      verification_state: 'removed',
      cloudflare_status: 'removed',
      last_provider_error_code: null,
    });
    const operation = await this.repo
      .findDnsOperationByHostname(check.hostname)
      .catch(() => null);
    if (operation) {
      await this.repo
        .updateDnsOperation(operation.id, {
          status: 'removed',
          last_error_code: null,
          last_error_message: null,
        })
        .catch(() => null);
    }
    return { ok: true };
  }
}

function detailsVerifiedAt(readiness: {
  details: {
    dnsResolved: boolean;
    totalumDomainVerified: boolean;
    httpsOk: boolean;
  };
}): string | null {
  const reached =
    readiness.details.dnsResolved ||
    readiness.details.totalumDomainVerified ||
    readiness.details.httpsOk;
  return reached ? new Date().toISOString() : null;
}
