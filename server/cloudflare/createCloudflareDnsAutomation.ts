import { CloudflareClient } from './cloudflareClient.ts';
import { CloudflareDnsAutomation } from './cloudflareDnsAutomation.ts';
import type { CloudflareConfig } from './config.ts';
import type { VercelRepository } from '../vercel/vercelRepository.ts';
import type { VercelClient } from '../vercel/vercelClient.ts';

/** Build DNS automation for the trusted server only. */
export function createCloudflareDnsAutomation(params: {
  config: CloudflareConfig;
  repo: VercelRepository;
  vercel: Pick<VercelClient, 'getDomainConfig' | 'verifyProjectDomain'>;
}): CloudflareDnsAutomation {
  return new CloudflareDnsAutomation({
    config: params.config,
    client: new CloudflareClient(params.config),
    repo: params.repo,
    vercel: params.vercel,
  });
}
