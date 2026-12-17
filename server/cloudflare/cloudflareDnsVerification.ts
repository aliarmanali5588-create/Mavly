import { promises as dns } from 'node:dns';
import type { CloudflareClient, CloudflareDnsRecord } from './cloudflareClient.ts';
import { isOwnedByProject, normalizeHostname } from './cloudflareDnsService.ts';
import type { DnsTargetRecordInput } from './dnsAutomationTypes.ts';

/**
 * Readiness checks for a Totalum-backed customer hostname.
 *
 * A DNS record alone never means "live". DNS resolution, Totalum domain
 * verification, SSL certificate readiness, and an HTTPS request must all pass.
 * Retries are bounded by a deadline; pending results are honest and retryable.
 */

export type DomainReadinessState =
  | 'dns_record_created'
  | 'dns_verifying'
  | 'totalum_config_pending'
  | 'totalum_domain_verifying'
  | 'certificate_pending'
  | 'conflict'
  | 'active';

export interface ReadinessDetails {
  recordFound: boolean;
  dnsResolved: boolean;
  resolvedTargets: string[];
  totalumConfigured: boolean;
  totalumDomainVerified: boolean;
  totalumSslActive: boolean;
  verificationChallenge: string | null;
  httpsOk: boolean;
  httpsStatus: number | null;
  lastError: string | null;
}

export interface ReadinessResult {
  state: DomainReadinessState;
  verified: boolean;
  details: ReadinessDetails;
  attempts: number;
  timedOut: boolean;
}

export interface TotalumDomainStatusPayload {
  hostname?: string | null;
  status?: string | null;
  sslStatus?: string | null;
  dnsRecordsToAdd?: DnsTargetRecordInput[] | null;
  verificationErrors?: string[] | null;
}

export interface ReadinessDeps {
  getTotalumDomainStatus(
    projectId: string
  ): Promise<{ ok: boolean; status: number; data: TotalumDomainStatusPayload | null }>;
  resolveCname(hostname: string): Promise<string[]>;
  checkHttps(hostname: string): Promise<{ ok: boolean; status: number | null }>;
}

export const defaultReadinessDeps: ReadinessDeps = {
  async getTotalumDomainStatus() {
    return { ok: false, status: 501, data: null };
  },
  async resolveCname(hostname) {
    try {
      return await dns.resolveCname(hostname);
    } catch {
      return [];
    }
  },
  async checkHttps(hostname) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(`https://${hostname}/`, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
      });
      return { ok: response.status < 500, status: response.status };
    } catch {
      return { ok: false, status: null };
    } finally {
      clearTimeout(timer);
    }
  },
};

export function normalizeDnsTarget(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, '');
}

/**
 * Selects the exact CNAME target returned by Totalum for a hostname.
 * Never invents or guesses a DNS target.
 */
export function selectTotalumCnameTarget(
  records: readonly DnsTargetRecordInput[] | null | undefined,
  hostname: string
): string | null {
  if (!Array.isArray(records) || records.length === 0) return null;
  const normalizedHost = normalizeHostname(hostname);

  const cnameRecords = records.filter(
    (entry) =>
      typeof entry?.type === 'string' &&
      entry.type.trim().toUpperCase() === 'CNAME' &&
      typeof entry?.value === 'string' &&
      entry.value.trim() !== ''
  );

  const exactMatch =
    cnameRecords.find(
      (entry) => normalizeHostname(entry.name || '') === normalizedHost
    ) ?? cnameRecords[0];

  if (!exactMatch) return null;
  const target = normalizeDnsTarget(exactMatch.value);
  return target || null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function verifyDomainReadiness(params: {
  hostname: string;
  target: string;
  projectId: string;
  recordId: string | null;
  client: CloudflareClient;
  deps: ReadinessDeps;
  deadlineMs: number;
  intervalMs: number;
  maxWaitMs?: number;
  now?: () => number;
}): Promise<ReadinessResult> {
  const now = params.now ?? (() => Date.now());
  const started = now();
  const limit = Math.min(params.deadlineMs, params.maxWaitMs ?? params.deadlineMs);
  const target = normalizeDnsTarget(params.target);
  let attempts = 0;
  let details: ReadinessDetails = {
    recordFound: false,
    dnsResolved: false,
    resolvedTargets: [],
    totalumConfigured: false,
    totalumDomainVerified: false,
    totalumSslActive: false,
    verificationChallenge: null,
    httpsOk: false,
    httpsStatus: null,
    lastError: null,
  };

  while (true) {
    attempts += 1;
    details = { ...details, lastError: null };

    const listed = await params.client.listRecords({ name: params.hostname });
    if (!listed.ok) {
      details.lastError = listed.error?.message ?? 'Cloudflare DNS lookup failed.';
      if (now() - started >= limit) {
        return { state: 'dns_verifying', verified: false, details, attempts, timedOut: true };
      }
      await sleep(params.intervalMs);
      continue;
    }

    const records = listed.data ?? [];
    const conflicting = records.filter(
      (record: CloudflareDnsRecord) =>
        record.type === 'A' || record.type === 'AAAA' || record.type === 'CNAME'
    );
    const ours =
      records.find(
        (record) =>
          record.type === 'CNAME' &&
          record.id === params.recordId &&
          isOwnedByProject(record, params.projectId)
      ) ?? null;

    if (!ours) {
      details.recordFound = false;
      const foreign = conflicting.find((record) => record.id !== params.recordId);
      if (foreign) {
        details.lastError = 'A different DNS record uses this hostname.';
        return { state: 'conflict', verified: false, details, attempts, timedOut: false };
      }
    } else {
      details.recordFound = true;
    }

    const resolved = await params.deps.resolveCname(params.hostname);
    details.resolvedTargets = resolved.map(normalizeDnsTarget);
    details.dnsResolved = details.resolvedTargets.includes(target);

    // Extra A/AAAA records next to our CNAME are a conflict, never ours.
    const extra = records.filter(
      (record) => record.id !== params.recordId && record.type !== 'TXT'
    );
    if (details.recordFound && extra.some((record) => record.type !== 'CNAME')) {
      details.lastError = 'An unexpected DNS record shares this hostname.';
      return { state: 'conflict', verified: false, details, attempts, timedOut: false };
    }

    const domainStatus = await params.deps.getTotalumDomainStatus(params.projectId);
    if (domainStatus.ok && domainStatus.data) {
      const remoteStatus = (domainStatus.data.status ?? '').toLowerCase();
      const remoteSsl = (domainStatus.data.sslStatus ?? '').toLowerCase();
      details.totalumConfigured = Boolean(domainStatus.data.hostname);
      details.totalumDomainVerified = remoteStatus === 'active';
      details.totalumSslActive = remoteSsl === 'active';
      const firstErr = Array.isArray(domainStatus.data.verificationErrors)
        ? domainStatus.data.verificationErrors.find((e) => typeof e === 'string' && e.trim())
        : null;
      details.verificationChallenge = firstErr ?? null;
    } else if (domainStatus.status === 404) {
      details.lastError = 'Totalum does not recognize this domain yet.';
    }

    if (
      details.recordFound &&
      details.dnsResolved &&
      details.totalumDomainVerified &&
      details.totalumSslActive
    ) {
      const https = await params.deps.checkHttps(params.hostname);
      details.httpsOk = https.ok;
      details.httpsStatus = https.status;
      if (https.ok) {
        return { state: 'active', verified: true, details, attempts, timedOut: false };
      }
    }

    if (now() - started >= limit) {
      let state: DomainReadinessState = 'dns_verifying';
      if (details.recordFound && details.dnsResolved) {
        state = 'totalum_domain_verifying';
      }
      if (details.totalumDomainVerified && !details.totalumSslActive) {
        state = 'certificate_pending';
      }
      if (details.verificationChallenge && !details.totalumDomainVerified) {
        state = 'totalum_domain_verifying';
      }
      return { state, verified: false, details, attempts, timedOut: true };
    }

    await sleep(params.intervalMs);
  }
}
