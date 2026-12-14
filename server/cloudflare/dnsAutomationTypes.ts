import type {
  VercelDomainRecord,
  VercelProjectMapping,
} from '../vercel/vercelRepository.ts';

/**
 * Contract between the Vercel deployment service and DNS automation.
 * The Vercel service depends on this shape, not on Cloudflare details.
 */

export type DnsAutomationStatus = 'active' | 'pending' | 'conflict' | 'failed';

export interface DnsAutomationDomainResult {
  status: DnsAutomationStatus;
  state: string;
  verified: boolean;
  code: string | null;
  message: string | null;
  cloudflareRecordId: string | null;
  target: string | null;
}

export interface DnsAutomationStatusSummary {
  enabled: boolean;
  configured: boolean;
  zoneName: string;
  customerSubdomainSuffix: string;
  apiHealthy: boolean | null;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface DnsAutomation {
  readonly enabled: boolean;
  describe(): DnsAutomationStatusSummary;
  checkHealth(): Promise<{ ok: boolean; message: string | null }>;
  provisionDomain(params: {
    userId: string;
    mavlyProjectId: string;
    mapping: VercelProjectMapping;
    domain: VercelDomainRecord;
    maxWaitMs?: number;
  }): Promise<DnsAutomationDomainResult>;
  finalizeProject(params: {
    userId: string;
    mavlyProjectId: string;
    mapping: VercelProjectMapping;
    maxWaitMs?: number;
  }): Promise<{ ok: boolean; results: DnsAutomationDomainResult[] }>;
  removeDomain(params: {
    userId: string;
    mavlyProjectId: string;
    domain: VercelDomainRecord;
  }): Promise<{ ok: true } | { ok: false; code: string; message: string }>;
}
