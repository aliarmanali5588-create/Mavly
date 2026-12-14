import { promises as dns } from 'node:dns';
import type { CloudflareClient, CloudflareDnsRecord } from './cloudflareClient.ts';
import { isOwnedByProject } from './cloudflareDnsService.ts';

/**
 * Readiness checks for a customer hostname.
 *
 * A DNS record alone never means "live". DNS resolution, Vercel configuration,
 * domain verification and an HTTPS request must all pass. Retries are bounded
 * by a deadline; a pending result is honest and can be retried later.
 */

export type DomainReadinessState =
  | 'dns_record_created'
  | 'dns_verifying'
  | 'vercel_config_pending'
  | 'vercel_domain_verifying'
  | 'certificate_pending'
  | 'conflict'
  | 'active';

export interface ReadinessDetails {
  recordFound: boolean;
  dnsResolved: boolean;
  resolvedTargets: string[];
  vercelConfigured: boolean;
  vercelConfiguredBy: string | null;
  vercelMisconfigured: boolean | null;
  vercelDomainVerified: boolean;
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

export interface VercelDomainConfigData {
  configuredBy?: string | null;
  misconfigured?: boolean | null;
  recommendedCNAME?:
    | Array<{ rank?: number; value?: string }>
    | string
    | null;
  recommendedIPv4?: Array<{ rank?: number; value?: string[] }> | null;
}

export interface VercelDomainVerifyData {
  verified?: boolean;
  verification?: {
    type?: string;
    domain?: string;
    value?: string;
    reason?: string;
  } | null;
}

export interface ReadinessDeps {
  getDomainConfig(
    hostname: string
  ): Promise<{ ok: boolean; status: number; data: VercelDomainConfigData | null }>;
  verifyProjectDomain(
    projectId: string,
    hostname: string
  ): Promise<{ ok: boolean; status: number; data: VercelDomainVerifyData | null }>;
  resolveCname(hostname: string): Promise<string[]>;
  checkHttps(hostname: string): Promise<{ ok: boolean; status: number | null }>;
}

export const defaultReadinessDeps: ReadinessDeps = {
  async getDomainConfig(hostname) {
    const response = await fetch(
      `https://api.vercel.com/v6/domains/${encodeURIComponent(hostname)}/config`,
      {
        headers: {
          Authorization: `Bearer ${process.env.VERCEL_TOKEN ?? ''}`,
        },
      }
    );
    if (!response.ok) return { ok: false, status: response.status, data: null };
    const data = (await response.json()) as VercelDomainConfigData;
    return { ok: true, status: response.status, data };
  },
  async verifyProjectDomain() {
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
 * Pick the exact rank-1 CNAME value Vercel recommends. Never guess a target.
 */
export function selectRecommendedCname(
  config: VercelDomainConfigData | null
): string | null {
  const entries = config?.recommendedCNAME;
  if (typeof entries === 'string') {
    const single = normalizeDnsTarget(entries);
    return single || null;
  }
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const ranked = entries
    .filter((entry): entry is { rank?: number; value: string } =>
      typeof entry?.value === 'string' && entry.value.trim() !== ''
    )
    .sort((a, b) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER));
  const top = ranked.find((entry) => entry.rank === 1) ?? null;
  return top ? normalizeDnsTarget(top.value) : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function verifyDomainReadiness(params: {
  hostname: string;
  target: string;
  projectId: string;
  vercelProjectId: string;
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
    vercelConfigured: false,
    vercelConfiguredBy: null,
    vercelMisconfigured: null,
    vercelDomainVerified: false,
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
    const extra = records.filter((record) => record.id !== params.recordId && record.type !== 'TXT');
    if (details.recordFound && extra.some((record) => record.type !== 'CNAME')) {
      details.lastError = 'An unexpected DNS record shares this hostname.';
      return { state: 'conflict', verified: false, details, attempts, timedOut: false };
    }

    const config = await params.deps.getDomainConfig(params.hostname);
    if (config.ok && config.data) {
      details.vercelConfiguredBy = config.data.configuredBy ?? null;
      details.vercelMisconfigured = config.data.misconfigured ?? null;
      details.vercelConfigured =
        config.data.misconfigured !== true &&
        typeof config.data.configuredBy === 'string' &&
        config.data.configuredBy.toUpperCase() === 'CNAME';
    } else if (config.status === 404) {
      details.lastError = 'Vercel does not recognize this domain yet.';
    }

    const verify = await params.deps.verifyProjectDomain(
      params.vercelProjectId,
      params.hostname
    );
    details.vercelDomainVerified = verify.ok && verify.data?.verified === true;
    details.verificationChallenge =
      verify.data?.verification?.type && verify.data.verification.value
        ? `${verify.data.verification.type}: ${verify.data.verification.value}`
        : null;

    if (details.recordFound && details.dnsResolved && details.vercelConfigured && details.vercelDomainVerified) {
      const https = await params.deps.checkHttps(params.hostname);
      details.httpsOk = https.ok;
      details.httpsStatus = https.status;
      if (https.ok) {
        return { state: 'active', verified: true, details, attempts, timedOut: false };
      }
    }

    if (now() - started >= limit) {
      let state: DomainReadinessState = 'dns_verifying';
      if (details.recordFound && details.dnsResolved) state = 'vercel_config_pending';
      if (details.vercelConfigured && details.vercelDomainVerified) state = 'certificate_pending';
      if (details.verificationChallenge && !details.vercelDomainVerified) {
        state = 'vercel_domain_verifying';
      }
      return { state, verified: false, details, attempts, timedOut: true };
    }

    await sleep(params.intervalMs);
  }
}
