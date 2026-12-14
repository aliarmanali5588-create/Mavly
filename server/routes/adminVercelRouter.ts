import { Router } from 'express';
import type { ServerConfig } from '../config.ts';
import { requireMavlyAdmin, sendAdminError, type AdminRequest } from '../adminAuth.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';
import { VercelClient } from '../vercel/vercelClient.ts';
import { VercelRepository } from '../vercel/vercelRepository.ts';
import { createCloudflareDnsAutomation } from '../cloudflare/createCloudflareDnsAutomation.ts';

/**
 * Read-only administrator visibility for Vercel customer hosting, plus DNS
 * operations for Mavly-managed customer subdomains.
 *
 * Numbers come from Mavly's own metadata. Vercel does not expose per-project
 * spend or traffic to this token scope through a documented endpoint, so this
 * route reports that limitation instead of inventing usage.
 */
export function createAdminVercelRouter(config: ServerConfig): Router {
  const router = Router();
  router.use(requireMavlyAdmin(config));

  router.get('/overview', async (_req: AdminRequest, res) => {
    try {
      const { client } = getSupabaseAdminClient(config);
      if (!client) {
        sendAdminError(res, 503, 'ADMIN_UNAVAILABLE', 'Admin data is unavailable.');
        return;
      }

      const stuckBefore = new Date(Date.now() - 15 * 60 * 1000).toISOString();
      const pendingStates = [
        'reserved',
        'vercel_domain_attaching',
        'vercel_config_pending',
        'dns_record_creating',
        'dns_record_created',
        'dns_verifying',
        'vercel_domain_verifying',
        'certificate_pending',
      ];

      const [
        projects,
        publishedProjects,
        activeDeployments,
        failedDeployments,
        domains,
        pendingDomains,
        activeSubdomains,
        managedDnsRecords,
        pendingCertificates,
        dnsConflicts,
        failedDns,
        recentRecords,
        recentDnsErrors,
        stuckDomains,
      ] = await Promise.all([
        client
          .from('mavly_vercel_projects')
          .select('id', { count: 'exact', head: true }),
        client
          .from('mavly_vercel_projects')
          .select('id', { count: 'exact', head: true })
          .eq('deployment_status', 'published'),
        client
          .from('mavly_vercel_deployments')
          .select('id', { count: 'exact', head: true })
          .in('state', [
            'queued',
            'preparing_files',
            'creating_vercel_project',
            'uploading_files',
            'creating_deployment',
            'building',
            'domain_verifying',
          ]),
        client
          .from('mavly_vercel_deployments')
          .select('id', { count: 'exact', head: true })
          .eq('state', 'failed'),
        client
          .from('mavly_vercel_domains')
          .select('id', { count: 'exact', head: true }),
        client
          .from('mavly_vercel_domains')
          .select('id', { count: 'exact', head: true })
          .in('verification_state', pendingStates),
        client
          .from('mavly_vercel_domains')
          .select('id', { count: 'exact', head: true })
          .eq('verification_state', 'active'),
        client
          .from('mavly_vercel_domains')
          .select('id', { count: 'exact', head: true })
          .not('cloudflare_record_id', 'is', null),
        client
          .from('mavly_vercel_domains')
          .select('id', { count: 'exact', head: true })
          .eq('certificate_state', 'pending'),
        client
          .from('mavly_vercel_domains')
          .select('id', { count: 'exact', head: true })
          .eq('verification_state', 'conflict'),
        client
          .from('mavly_vercel_domains')
          .select('id', { count: 'exact', head: true })
          .eq('verification_state', 'failed')
          .eq('domain_type', 'mavly_subdomain'),
        client
          .from('mavly_vercel_domains')
          .select(
            'hostname, verification_state, cloudflare_status, cloudflare_record_id, dns_record_content, created_at'
          )
          .eq('domain_type', 'mavly_subdomain')
          .order('created_at', { ascending: false })
          .limit(10),
        client
          .from('mavly_cloudflare_dns_operations')
          .select('hostname, status, last_error_code, last_error_message, updated_at')
          .not('last_error_code', 'is', null)
          .order('updated_at', { ascending: false })
          .limit(5),
        client
          .from('mavly_vercel_domains')
          .select('id', { count: 'exact', head: true })
          .in('verification_state', pendingStates)
          .lt('updated_at', stuckBefore),
      ]);

      if (
        projects.error ||
        publishedProjects.error ||
        activeDeployments.error ||
        failedDeployments.error ||
        domains.error ||
        pendingDomains.error ||
        activeSubdomains.error ||
        managedDnsRecords.error ||
        pendingCertificates.error ||
        dnsConflicts.error ||
        failedDns.error ||
        recentRecords.error ||
        recentDnsErrors.error ||
        stuckDomains.error
      ) {
        console.error('[admin-vercel] overview read failed:', {
          projects: projects.error?.message ?? null,
          deployments: activeDeployments.error?.message ?? null,
          domains: domains.error?.message ?? null,
          dnsOperations: recentDnsErrors.error?.message ?? null,
        });
        sendAdminError(
          res,
          503,
          'ADMIN_VERCEL_UNAVAILABLE',
          'Vercel deployment or DNS data could not be read.'
        );
        return;
      }

      let cloudflareHealth: { ok: boolean; message: string | null } = {
        ok: false,
        message: 'Cloudflare automation is disabled.',
      };
      if (config.cloudflare.enabled && config.cloudflare.configured) {
        try {
          const repo = new VercelRepository(client);
          const automation = createCloudflareDnsAutomation({
            config: config.cloudflare,
            repo,
            vercel: new VercelClient(config.vercel),
          });
          cloudflareHealth = await automation.checkHealth();
        } catch (err) {
          cloudflareHealth = {
            ok: false,
            message: err instanceof Error ? err.message : 'Cloudflare health check failed.',
          };
        }
      }

      res.json({
        errors: null,
        data: {
          configuration: {
            enabled: config.vercel.enabled,
            configured: config.vercel.configured,
            teamIdSet: Boolean(config.vercel.teamId),
            domainSuffix: config.vercel.customerDomainSuffix,
            projectPrefix: config.vercel.projectPrefix,
          },
          cloudflare: {
            automationEnabled: config.cloudflare.enabled,
            configured: config.cloudflare.configured,
            zoneName: config.cloudflare.zoneName,
            customerSubdomainSuffix: config.cloudflare.customerSubdomainSuffix,
            apiHealthy: cloudflareHealth.ok,
            apiError: cloudflareHealth.message,
            tokenSet: Boolean(config.cloudflare.token),
          },
          counts: {
            managedVercelProjects: projects.count ?? 0,
            publishedWebsites: publishedProjects.count ?? 0,
            activeDeployments: activeDeployments.count ?? 0,
            failedDeployments: failedDeployments.count ?? 0,
            domains: domains.count ?? 0,
            pendingDomains: pendingDomains.count ?? 0,
            activeCustomerSubdomains: activeSubdomains.count ?? 0,
            managedDnsRecords: managedDnsRecords.count ?? 0,
            pendingCertificates: pendingCertificates.count ?? 0,
            dnsConflicts: dnsConflicts.count ?? 0,
            failedDnsOperations: failedDns.count ?? 0,
            stuckDomainOperations: stuckDomains.count ?? 0,
          },
          recentDnsRecords: recentRecords.data ?? [],
          latestDnsErrors: recentDnsErrors.data ?? [],
          usageLimitations: {
            spend: 'Vercel spend is not available to this API token scope.',
            perProjectTraffic:
              'Bandwidth and function usage are not attributable per customer project with the configured API.',
            buildDuration: 'Build duration is not stored by Mavly yet.',
            dnsTraffic: 'Cloudflare DNS does not report per-record traffic here.',
          },
        },
      });
    } catch (err) {
      console.error('[admin-vercel] overview failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendAdminError(
        res,
        500,
        'ADMIN_VERCEL_FAILED',
        'Unable to load Vercel deployment data.'
      );
    }
  });

  /**
   * Retry DNS provisioning for one known Mavly-managed hostname. This never
   * creates a new domain mapping and never touches an unmanaged record.
   */
  router.post('/dns/:hostname/retry', async (req: AdminRequest, res) => {
    try {
      const hostname = String(req.params.hostname ?? '').trim().toLowerCase();
      if (!hostname) {
        sendAdminError(res, 400, 'INVALID_HOSTNAME', 'A hostname is required.');
        return;
      }
      const { client } = getSupabaseAdminClient(config);
      if (!client) {
        sendAdminError(res, 503, 'ADMIN_UNAVAILABLE', 'Admin data is unavailable.');
        return;
      }
      if (!config.cloudflare.enabled) {
        sendAdminError(
          res,
          409,
          'DNS_AUTOMATION_DISABLED',
          'Cloudflare DNS automation is disabled.'
        );
        return;
      }
      const repo = new VercelRepository(client);
      const domain = await repo.findDomain(hostname);
      if (!domain) {
        sendAdminError(res, 404, 'DOMAIN_NOT_FOUND', 'Domain not found.');
        return;
      }
      const mapping = await repo.findProjectMapping(
        domain.mavly_project_id,
        domain.mavly_owner_id
      );
      if (!mapping) {
        sendAdminError(
          res,
          409,
          'PROJECT_NOT_MAPPED',
          'This domain has no Vercel project mapping.'
        );
        return;
      }
      const automation = createCloudflareDnsAutomation({
        config: config.cloudflare,
        repo,
        vercel: new VercelClient(config.vercel),
      });
      const result = await automation.provisionDomain({
        userId: domain.mavly_owner_id,
        mavlyProjectId: domain.mavly_project_id,
        mapping,
        domain,
      });
      console.info('[admin-vercel] DNS retry:', {
        hostname,
        status: result.status,
        code: result.code,
      });
      res.json({ errors: null, data: result });
    } catch (err) {
      console.error('[admin-vercel] DNS retry failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendAdminError(res, 500, 'ADMIN_DNS_RETRY_FAILED', 'The DNS retry failed.');
    }
  });

  return router;
}
