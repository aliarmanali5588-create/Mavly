import { Router } from 'express';
import type { ServerConfig } from '../config.ts';
import { requireMavlyAdmin, sendAdminError, type AdminRequest } from '../adminAuth.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';

/**
 * Read-only administrator visibility for Vercel customer hosting.
 *
 * Numbers come from Mavly's own deployment metadata. Vercel does not expose
 * per-project spend or traffic to this token scope through a documented
 * endpoint, so this route reports that limitation instead of inventing usage.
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

      const [
        projects,
        publishedProjects,
        activeDeployments,
        failedDeployments,
        domains,
        pendingDomains,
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
          .eq('verification_state', 'pending_dns'),
      ]);

      if (
        projects.error ||
        publishedProjects.error ||
        activeDeployments.error ||
        failedDeployments.error ||
        domains.error ||
        pendingDomains.error
      ) {
        console.error('[admin-vercel] overview read failed:', {
          projects: projects.error?.message ?? null,
          deployments: activeDeployments.error?.message ?? null,
          domains: domains.error?.message ?? null,
        });
        sendAdminError(
          res,
          503,
          'ADMIN_VERCEL_UNAVAILABLE',
          'Vercel deployment data could not be read.'
        );
        return;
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
          counts: {
            managedVercelProjects: projects.count ?? 0,
            publishedWebsites: publishedProjects.count ?? 0,
            activeDeployments: activeDeployments.count ?? 0,
            failedDeployments: failedDeployments.count ?? 0,
            domains: domains.count ?? 0,
            pendingDomains: pendingDomains.count ?? 0,
          },
          usageLimitations: {
            spend: 'Vercel spend is not available to this API token scope.',
            perProjectTraffic:
              'Bandwidth and function usage are not attributable per customer project with the configured API.',
            buildDuration: 'Build duration is not stored by Mavly yet.',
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

  return router;
}
