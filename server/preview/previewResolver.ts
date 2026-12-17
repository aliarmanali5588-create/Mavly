import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.ts';
import { callTotalumApi } from '../totalumClient.ts';

/**
 * Centralized preview resolver.
 *
 * Every workspace preview (existing projects and newly generated projects)
 * goes through this module:
 *   1. Use the stored Mavly preview_url when it is a valid, approved URL.
 *   2. Otherwise read the live Totalum project and refresh the mapping.
 *   3. Validate HTTPS + approved Totalum preview origin.
 *   4. Preserve any base path in the preview URL.
 *
 * It never invents a URL and never accepts an arbitrary origin.
 */

export interface ResolvedPreview {
  ok: true;
  previewUrl: string;
  origin: string;
  basePath: string;
  source: 'stored' | 'totalum';
  refreshed: boolean;
}

export interface PreviewResolutionError {
  ok: false;
  code:
    | 'PREVIEW_UNAVAILABLE'
    | 'PREVIEW_MAPPING_INVALID'
    | 'PREVIEW_ORIGIN_NOT_ALLOWED'
    | 'PREVIEW_LOOKUP_FAILED';
  message: string;
  details?: Record<string, unknown>;
}

export type PreviewResolution = ResolvedPreview | PreviewResolutionError;

/** Only Totalum-hosted preview origins are accepted. */
export function isAllowedPreviewHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  return host === 'totalum-project.com' || host.endsWith('.totalum-project.com');
}

export function sanitizeApprovedPreviewUrl(
  raw: unknown
): { url: string; origin: string; basePath: string } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (!isAllowedPreviewHost(parsed.hostname)) return null;
  if (parsed.username || parsed.password) return null;
  const pathname = parsed.pathname.replace(/\/+$/, '');
  const basePath = pathname === '/' ? '' : pathname;
  // Reject dot segments that a proxy would otherwise resolve outside the base.
  if (pathname.split('/').some((segment) => segment === '..' || segment === '.')) {
    return null;
  }
  return {
    url: `${parsed.origin}${basePath}/`,
    origin: parsed.origin,
    basePath,
  };
}

export function normalizeBasePath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith('/') || trimmed.startsWith('//')) return '';
  if (trimmed.includes('\0') || trimmed.split('/').includes('..')) return '';
  const noTrail = trimmed.replace(/\/+$/, '');
  return noTrail === '/' ? '' : noTrail;
}

/**
 * Builds the upstream target URL for a proxy path, preserving the preview
 * base path (for example /preview/demo/).
 */
export function buildPreviewTargetUrl(
  origin: string,
  basePath: string,
  rawPath: string
): URL | null {
  const prefix = normalizeBasePath(basePath);
  const path = rawPath || '/';
  if (!path.startsWith('/') || path.startsWith('//')) return null;
  const joined = prefix
    ? `${prefix}${path === '/' ? '/' : path}`
    : path;
  let target: URL;
  try {
    target = new URL(joined, origin);
  } catch {
    return null;
  }
  if (target.origin !== origin) return null;
  if (prefix && !(target.pathname === prefix || target.pathname.startsWith(`${prefix}/`))) {
    return null;
  }
  return target;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Extracts the current preview URL from a Totalum Get Project payload.
 *
 * Follows the official contract:
 * - v2 projects: preview.temporalLinkUrl || preview.url ||
 *   temporalDevelopmentProjectUrl.
 * - Legacy projects: `developmentUrlFieldToUse` is a FIELD NAME, not a URL.
 *   "cachedDevelopmentUrl" means read data.cachedDevelopmentUrl (the static
 *   snapshot served while the sandbox is archived); otherwise read
 *   data.temporalDevelopmentProjectUrl. The other documented field is used
 *   as a fallback when the selected one is empty.
 */
export function extractTotalumPreviewUrl(
  data: Record<string, unknown> | null
): string | null {
  if (!data) return null;
  const preview = asRecord(data.preview);
  const isV2 =
    typeof data.engineVersion === 'string' &&
    data.engineVersion.toLowerCase() === 'v2';

  let candidates: unknown[];
  if (isV2) {
    candidates = [
      preview?.temporalLinkUrl,
      preview?.url,
      data.temporalDevelopmentProjectUrl,
    ];
  } else {
    const useCached = data.developmentUrlFieldToUse === 'cachedDevelopmentUrl';
    candidates = useCached
      ? [
          data.cachedDevelopmentUrl,
          data.temporalDevelopmentProjectUrl,
          preview?.temporalLinkUrl,
          preview?.url,
        ]
      : [
          data.temporalDevelopmentProjectUrl,
          data.cachedDevelopmentUrl,
          preview?.temporalLinkUrl,
          preview?.url,
        ];
  }

  for (const candidate of candidates) {
    const sanitized = sanitizeApprovedPreviewUrl(candidate);
    if (sanitized) return sanitized.url;
  }
  return null;
}

export async function resolveProjectPreview(input: {
  config: ServerConfig;
  admin: SupabaseClient | null;
  projectId: string;
  storedPreviewUrl: string | null | undefined;
}): Promise<PreviewResolution> {
  const storedRaw = input.storedPreviewUrl ?? null;
  const stored = sanitizeApprovedPreviewUrl(storedRaw);
  if (stored) {
    return {
      ok: true,
      previewUrl: stored.url,
      origin: stored.origin,
      basePath: stored.basePath,
      source: 'stored',
      refreshed: false,
    };
  }

  const storedMessage = storedRaw
    ? 'The stored preview URL is invalid or uses an unapproved origin.'
    : 'This project has no stored preview URL yet.';

  const remote = await callTotalumApi<Record<string, unknown>>(
    input.config,
    `/projects/${encodeURIComponent(input.projectId)}`,
    { method: 'GET', timeoutMs: 15000 }
  );
  if (!remote.ok || !remote.data) {
    return {
      ok: false,
      code: 'PREVIEW_LOOKUP_FAILED',
      message: `${storedMessage} Live Totalum preview lookup also failed: ${
        remote.error?.errorMessage ?? `HTTP ${remote.status}`
      }`,
      details: {
        projectId: input.projectId,
        totalumStatus: remote.status,
        totalumErrorCode: remote.error?.errorCode ?? null,
      },
    };
  }

  const liveUrl = extractTotalumPreviewUrl(remote.data);
  const live = sanitizeApprovedPreviewUrl(liveUrl);
  if (!live) {
    return {
      ok: false,
      code: 'PREVIEW_MAPPING_INVALID',
      message: `${storedMessage} Totalum returned a project without a valid approved preview URL.`,
      details: { projectId: input.projectId },
    };
  }

  // Repair the Mavly->Totalum preview mapping from the live project. Only the
  // preview URL is refreshed; artifacts and status are untouched.
  let refreshed = false;
  if (input.admin) {
    const { error } = await input.admin
      .from('totalum_projects')
      .update({ preview_url: live.url })
      .eq('project_id', input.projectId);
    refreshed = !error;
    if (error) {
      console.error('[preview] preview_url mapping refresh failed:', {
        projectId: input.projectId,
        message: error.message,
      });
    }
  }

  return {
    ok: true,
    previewUrl: live.url,
    origin: live.origin,
    basePath: live.basePath,
    source: 'totalum',
    refreshed,
  };
}
