import type { TotalumDomainRecord } from '../totalumHosting/totalumHostingRepository.ts';

/**
 * Contract between Totalum hosting orchestration and Cloudflare DNS automation.
 * Decoupled from any legacy hosting provider.
 */

export type DnsAutomationStatus = 'active' | 'pending' | 'conflict' | 'failed';

export interface DnsTargetRecordInput {
  type: string;
  name: string;
  value: string;
  purpose?: string;
}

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
    domain: TotalumDomainRecord;
    dnsInstructions?: DnsTargetRecordInput[];
    maxWaitMs?: number;
  }): Promise<DnsAutomationDomainResult>;
  removeDomain(params: {
    userId: string;
    mavlyProjectId: string;
    domain: TotalumDomainRecord;
  }): Promise<{ ok: true } | { ok: false; code: string; message: string }>;
}
