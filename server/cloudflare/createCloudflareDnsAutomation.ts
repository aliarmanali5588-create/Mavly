import { CloudflareClient } from './cloudflareClient.ts';
import { CloudflareDnsAutomation } from './cloudflareDnsAutomation.ts';
import type { CloudflareConfig } from './config.ts';
import type { ServerConfig } from '../config.ts';
import { callTotalumApi } from '../totalumClient.ts';
import type { TotalumHostingRepository } from '../totalumHosting/totalumHostingRepository.ts';
import type { TotalumDomainStatusPayload } from './cloudflareDnsVerification.ts';

/** Build Cloudflare DNS automation for Totalum-hosted subdomains on the trusted server. */
export function createCloudflareDnsAutomation(params: {
  cloudflareConfig: CloudflareConfig;
  serverConfig: ServerConfig;
  repo: TotalumHostingRepository;
}): CloudflareDnsAutomation {
  return new CloudflareDnsAutomation({
    config: params.cloudflareConfig,
    client: new CloudflareClient(params.cloudflareConfig),
    repo: params.repo,
    getTotalumDomainStatus: async (projectId) => {
      const res = await callTotalumApi<TotalumDomainStatusPayload>(
        params.serverConfig,
        `/projects/${encodeURIComponent(projectId)}/domain`,
        { method: 'GET', timeoutMs: 20000 }
      );
      return { ok: res.ok, status: res.status, data: res.data ?? null };
    },
  });
}
