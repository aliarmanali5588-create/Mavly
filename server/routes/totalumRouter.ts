import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import {
  appendProjectEvent,
  deleteOwnedAttachment,
  diffAndRecordSnapshot,
  fetchAndBuildAgentSnapshot,
  getOwnedAttachments,
  getProjectEventsSince,
  getProjectSnapshot,
  isTerminalAgentState,
  storeAttachment,
  type AgentBridgeSnapshot,
} from '../agentBridge.ts';
import {
  computeOwnershipHmac,
  isServiceRoleKey,
  isValidTotalumProjectId,
  normalizeAgentTier,
  normalizeCreditLimits,
  sanitizeExternalHttpsUrl,
  type CreditLimits,
  type ServerConfig,
} from '../config.ts';
import {
  getOwnedProjectFromDb,
  getSupabaseAdminClient,
  insertOwnedProjectToDb,
  listOwnedProjectsFromDb,
  reconcileOwnedProjectFromRemoteDb,
  updateOwnedProjectInDb,
  verifySupabaseRequestUser,
  SupabaseProjectWriteError,
  type TotalumProjectRecord,
  type VerifiedSupabaseUser,
} from '../supabaseAdmin.ts';
import {
  callTotalumApi,
  probePreviewWorkerStatus,
  type TotalumCallResult,
} from '../totalumClient.ts';
import { readAccountStatus } from '../accountStatus.ts';
import { getCreditEngine } from '../credits/creditEngine.ts';
import {
  beginGenerationBilling,
  completeGenerationSubmission,
  failGenerationSubmission,
  settleObservedGeneration,
  type BeginGenerationResult,
} from '../credits/generationBilling.ts';
import { reconcileGenerationOperations } from '../credits/generationReconciler.ts';
import { convertTotalumToMavly } from '../credits/creditMath.ts';
import type { GenerationOperation } from '../credits/creditEngine.ts';
import {
  checkLimit,
  requireEntitlement,
  type EntitledRequest,
} from '../entitlements/guards.ts';
import { loadUserEntitlements } from '../entitlements/entitlementsService.ts';
import {
  abortFixedAction,
  beginFixedAction,
  completeFixedAction,
} from '../credits/fixedActionBilling.ts';
import { VercelClient } from '../vercel/vercelClient.ts';
import {
  VercelDeploymentService,
  type DomainView,
  type ServiceFailure,
} from '../vercel/vercelDeploymentService.ts';
import { VercelRepository } from '../vercel/vercelRepository.ts';
import { createCloudflareDnsAutomation } from '../cloudflare/createCloudflareDnsAutomation.ts';
import {
  createTotalumSourceAdapter,
  loadTotalumSource,
} from '../vercel/totalumSource.ts';
import {
  createDefaultDesignSystem,
  parseDesignSystemInput,
  type ProjectDesignSystem,
} from '../../shared/designSystem.ts';
import {
  DesignSystemRepository,
  loadProjectDesignSystem,
} from '../designSystem/repository.ts';
import {
  buildPreviewPageUrl,
  injectDesignSystemIntoPreviewHtml,
  isAssetRequest,
  rewritePreviewAssetResponse,
} from '../designSystem/previewHtml.ts';
import {
  buildPreviewTargetUrl,
  isAllowedPreviewHost,
  normalizeBasePath,
  resolveProjectPreview,
} from '../preview/previewResolver.ts';
import type { SupabaseClient } from '@supabase/supabase-js';

interface AuthedRequest extends Request {
  verifiedUser?: VerifiedSupabaseUser;
  supabaseAdmin?: SupabaseClient;
  ownedProject?: TotalumProjectRecord;
  totalumProject?: Record<string, unknown>;
}

const DB_ENVS = new Set(['dev', 'live']);
const SAFE_SQL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ANALYTICS_METRICS = new Set([
  'page_views',
  'hits',
  'uniques',
  'errors',
  'bytes',
  'ttfb_p50',
  'ttfb_p95',
]);
const ANALYTICS_DIMENSIONS = new Set([
  'path',
  'referrer',
  'country',
  'device',
  'browser',
  'os',
  'status',
  'hostname',
]);

const MUTATION_WINDOW_MS = 60_000;
const MUTATION_MAX_PER_WINDOW = 30;
const mutationBuckets = new Map<string, { count: number; resetAt: number }>();

interface PreviewTokenPayload {
  pid: string;
  base: string;
  exp: number;
  /** Optional base path of the preview URL (for example /preview/demo). */
  bp?: string;
}

function signPreviewToken(payload: PreviewTokenPayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

function verifyPreviewToken(token: string, secret: string): PreviewTokenPayload | null {
  if (!token || !secret) return null;
  const [body, signature] = token.split('.');
  if (!body || !signature) return null;
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(signature, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PreviewTokenPayload;
    if (!payload || payload.exp <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function allowMutation(userId: string): boolean {
  const now = Date.now();
  const bucket = mutationBuckets.get(userId);
  if (!bucket || bucket.resetAt <= now) {
    mutationBuckets.set(userId, { count: 1, resetAt: now + MUTATION_WINDOW_MS });
    return true;
  }
  if (bucket.count >= MUTATION_MAX_PER_WINDOW) return false;
  bucket.count += 1;
  return true;
}

function readEnv(value: unknown): 'dev' | 'live' | null {
  return typeof value === 'string' && DB_ENVS.has(value)
    ? (value as 'dev' | 'live')
    : null;
}

function readTable(value: unknown): string | null {
  return typeof value === 'string' && SAFE_SQL_IDENTIFIER.test(value)
    ? value
    : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Rebuilds a Totalum database body from known fields only. */
function buildDatabaseBody(
  raw: unknown,
  options: { requireTable: boolean }
): { ok: true; body: Record<string, unknown> } | { ok: false; message: string } {
  if (!isPlainObject(raw)) return { ok: false, message: 'A JSON body is required.' };

  const env = readEnv(raw.env);
  if (!env) return { ok: false, message: 'env must be "dev" or "live".' };

  const body: Record<string, unknown> = { env };

  if (options.requireTable) {
    const table = readTable(raw.table);
    if (!table) return { ok: false, message: 'A valid table name is required.' };
    body.table = table;
  }

  if ('filter' in raw) {
    if (!isPlainObject(raw.filter)) {
      return { ok: false, message: 'filter must be an object.' };
    }
    body.filter = raw.filter;
  }

  if ('search' in raw && raw.search !== undefined) {
    if (typeof raw.search !== 'string' || raw.search.length > 200) {
      return { ok: false, message: 'search must be a string of at most 200 characters.' };
    }
    body.search = raw.search;
  }

  if ('sort' in raw && raw.sort !== undefined) {
    if (!Array.isArray(raw.sort) || raw.sort.length > 3) {
      return { ok: false, message: 'sort must be an array of at most 3 entries.' };
    }
    const sort: Array<{ column: string; dir: 'asc' | 'desc' }> = [];
    for (const entry of raw.sort) {
      if (!isPlainObject(entry)) return { ok: false, message: 'Invalid sort entry.' };
      const column = typeof entry.column === 'string' ? entry.column : '';
      const dir = entry.dir === 'desc' ? 'desc' : entry.dir === 'asc' ? 'asc' : null;
      if (!column || !dir) return { ok: false, message: 'Invalid sort entry.' };
      sort.push({ column, dir });
    }
    body.sort = sort;
  }

  if ('page' in raw) {
    if (!isPlainObject(raw.page)) return { ok: false, message: 'page must be an object.' };
    const limit = Number(raw.page.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      return { ok: false, message: 'page.limit must be between 1 and 200.' };
    }
    const page: Record<string, unknown> = { limit };
    if (typeof raw.page.after === 'string' && raw.page.after) {
      page.after = raw.page.after;
    }
    if (raw.page.offset !== undefined) {
      const offset = Number(raw.page.offset);
      if (!Number.isInteger(offset) || offset < 0 || offset > 10000) {
        return { ok: false, message: 'page.offset must be between 0 and 10000.' };
      }
      if (page.after) {
        return { ok: false, message: 'Send page.after or page.offset, not both.' };
      }
      page.offset = offset;
    }
    body.page = page;
  }

  if ('expand' in raw && raw.expand !== undefined) {
    if (
      !Array.isArray(raw.expand) ||
      raw.expand.length > 5 ||
      raw.expand.some((item) => typeof item !== 'string')
    ) {
      return { ok: false, message: 'expand must be an array of at most 5 column names.' };
    }
    body.expand = raw.expand;
  }

  if ('count' in raw && raw.count !== undefined) {
    if (typeof raw.count !== 'boolean') {
      return { ok: false, message: 'count must be a boolean.' };
    }
    body.count = raw.count;
  }

  return { ok: true, body };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/;

function readIsoDate(value: unknown): string | null {
  return typeof value === 'string' && ISO_DATE.test(value) && !Number.isNaN(Date.parse(value))
    ? value
    : null;
}

function readProjectIdFromDb(req: AuthedRequest): string {
  return req.ownedProject!.project_id;
}

function sendError(
  res: Response,
  status: number,
  errorCode: string,
  errorMessage: string,
  errorDetails?: unknown,
  retryAfterSeconds?: number | null
): void {
  if (retryAfterSeconds && retryAfterSeconds > 0) {
    res.setHeader('Retry-After', String(retryAfterSeconds));
  }
  res.status(status).json({
    errors: {
      errorCode,
      errorMessage,
      ...(errorDetails !== undefined ? { errorDetails } : {}),
    },
    data: null,
  });
}

/**
 * Structured suspension response used by every protected user endpoint.
 * The duplicated top-level fields make the contract explicit for API clients
 * while `errors` keeps compatibility with the rest of the Mavly API.
 */
function sendAccountSuspendedError(
  res: Response,
  reason: string | null
): void {
  const message = 'Your Mavly account has been suspended.';
  res.status(403).json({
    error: 'ACCOUNT_SUSPENDED',
    message,
    reason,
    errors: {
      errorCode: 'ACCOUNT_SUSPENDED',
      errorMessage: message,
      errorDetails: { reason },
    },
    data: null,
  });
}

/**
 * Maps a recognized totalum_projects write failure to its HTTP status.
 * Postgres code/message/details stay in server logs; the browser gets a
 * generic, actionable message. Returns false for unrelated errors.
 */
function sendProjectWriteFailure(
  res: Response,
  err: unknown,
  context: string
): boolean {
  if (!(err instanceof SupabaseProjectWriteError)) return false;

  console.error(`[totalum] ${context}`, {
    errorCode: err.errorCode,
    dbCode: err.dbCode,
    details: err.details,
  });
  sendError(res, err.status, err.errorCode, err.publicMessage);
  return true;
}

function forwardTotalumFailure(
  res: Response,
  result: TotalumCallResult<unknown>
): void {
  const err = result.error ?? {
    errorCode: 'TOTALUM_ERROR',
    errorMessage: 'Totalum request failed.',
  };
  sendError(
    res,
    result.status >= 400 ? result.status : 502,
    err.errorCode,
    err.errorMessage,
    err.errorDetails,
    result.retryAfterSeconds
  );
}

function sanitizeDbProjectRow(row: TotalumProjectRecord) {
  return {
    id: row.id,
    projectId: row.project_id,
    requestedProjectId: row.requested_project_id,
    ownerEmail: row.owner_email,
    label: row.label,
    description: row.description,
    defaultTier: row.default_tier,
    creditLimits: row.credit_limits,
    agentStatus: row.agent_status,
    previewUrl: sanitizeExternalHttpsUrl(row.preview_url),
    productionUrl: sanitizeCustomerProductionUrl(row.production_url),
    deploymentStatus: row.deployment_status,
    lastBuildError: row.last_build_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Maps a stored Vercel domain record to the shape the Domains panel reads. */
function toProjectDomainPayload(domain: DomainView | null) {
  if (!domain) return null;
  const active = domain.active;
  const status = active ? 'active' : 'pending';
  const sslStatus =
    domain.httpsState === 'verified' || domain.httpsState === 'active'
      ? 'active'
      : 'pending';
  const dnsRecords = domain.dnsInstructions.map((record) => ({
    type: record.type,
    name: record.name,
    value: record.value,
    purpose: record.purpose,
  }));

  return {
    hostname: domain.hostname,
    status,
    active,
    sslStatus,
    verificationState: domain.verificationState,
    certificateStatus: domain.certificateState,
    httpsStatus: domain.httpsState,
    verified: domain.verified,
    dnsInstructions: domain.dnsInstructions,
    dnsRecordsToAdd: dnsRecords,
    kind: domain.domainType === 'custom' ? 'custom' : 'mavly_subdomain',
    canonicalHost: domain.isPrimary ? domain.hostname : null,
    source: 'manual',
    hostnames: [
      {
        hostname: domain.hostname,
        role: domain.isPrimary ? 'canonical' : 'alias',
        status,
        sslStatus: status,
        dnsRecordsToAdd: dnsRecords,
        verificationErrors: domain.verified
          ? []
          : ['DNS verification is still pending.'],
      },
    ],
  };
}

function deriveDefaultLabel(prompt: string): string {
  const cleaned = prompt.trim().replace(/\s+/g, ' ');
  if (!cleaned) return 'Untitled Mavly Project';
  const words = cleaned.split(' ').slice(0, 5).join(' ');
  return words.length > 48 ? `${words.slice(0, 45)}...` : words;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Totalum's `productionProjectUrl` is a bare host (e.g. `my-app.totalum-project.com`)
 * while other URL fields include the scheme. Accept both, then apply the same
 * https/private-host guard.
 */
function normalizeTotalumUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    return sanitizeExternalHttpsUrl(trimmed);
  }
  return sanitizeExternalHttpsUrl(`https://${trimmed.replace(/^\/+/, '')}`);
}

/**
 * Totalum hosts preview/runtime only. A Totalum deployment URL is never the
 * customer's production URL; production URLs come from a Vercel deployment
 * with a verified customer domain.
 */
function isTotalumHostedUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === 'totalum-project.com' || host.endsWith('.totalum-project.com');
  } catch {
    return true;
  }
}

function sanitizeCustomerProductionUrl(value: unknown): string | null {
  const url = normalizeTotalumUrl(value);
  if (!url || isTotalumHostedUrl(url)) return null;
  return url;
}

/**
 * Launch requires a projectId. Build a spec-valid slug from the user's label or
 * prompt; Totalum appends a suffix automatically if the id is taken.
 */
function deriveLaunchProjectId(label: string, prompt: string): string {
  const source = `${label} ${prompt}`
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-');

  let slug = source.replace(/^-+|-+$/g, '').slice(0, 35).replace(/-+$/g, '');
  if (!slug || !/^[a-z]/.test(slug)) {
    slug = `app-${slug}`.replace(/^-+|-+$/g, '');
  }
  if (slug.length < 4) {
    slug = `mavly-${Date.now().toString(36)}`;
  }
  slug = slug.slice(0, 35).replace(/-+$/g, '');
  if (slug.includes('-dev-')) {
    slug = slug.split('-dev-').join('-');
  }
  return isValidTotalumProjectId(slug) ? slug : `mavly-${Date.now().toString(36)}`;
}

interface AgentLaunchSnapshot {
  started: boolean;
  status: string | null;
  runId: string | null;
  expectedMinutes: number | null;
  warnings: string[];
}

function readAgentLaunchSnapshot(payload: Record<string, unknown>): AgentLaunchSnapshot {
  const agent = asObject(payload.agent) ?? {};
  const warnings = Array.isArray(agent.warnings)
    ? agent.warnings.filter((item): item is string => typeof item === 'string')
    : [];

  return {
    started: agent.started === true,
    status: asString(agent.status),
    runId: asString(agent.runId),
    expectedMinutes: asNumber(agent.expectedMinutes),
    warnings,
  };
}

interface RealtimeConversationSummary {
  errorMessage: string | null;
  latestMessage: string | null;
  secretsNeeded: Array<{ key: string; description?: string }>;
}

const CONVERSATION_ERROR_TYPES = new Set(['error', 'limit-reached']);

function summarizeRealtimeConversation(
  raw: unknown
): RealtimeConversationSummary {
  const messages = Array.isArray(raw)
    ? raw.filter((item): item is Record<string, unknown> => Boolean(asObject(item)))
    : [];

  let errorMessage: string | null = null;
  let latestMessage: string | null = null;
  const secretsNeeded: Array<{ key: string; description?: string }> = [];
  const seenSecrets = new Set<string>();

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    const text = asString(message.message);

    if (!latestMessage && text && message.messageType !== 'starting') {
      latestMessage = text;
    }

    if (
      !errorMessage &&
      typeof message.messageType === 'string' &&
      CONVERSATION_ERROR_TYPES.has(message.messageType) &&
      text
    ) {
      errorMessage = text;
    }

    const secretMap = asObject(message.secretKeysNeeded);
    if (secretMap) {
      for (const [key, value] of Object.entries(secretMap)) {
        if (seenSecrets.has(key)) continue;
        seenSecrets.add(key);
        const details = asObject(value);
        const description = details ? asString(details.description) : null;
        secretsNeeded.push({
          key,
          ...(description ? { description } : {}),
        });
      }
    }
  }

  return { errorMessage, latestMessage, secretsNeeded };
}

function pickCreditLimit(
  limits: Record<string, unknown>,
  key: 'maxDevelopmentCreditsPerMonth' | 'maxInfrastructureCreditsPerMonth',
  fallback: number | null
): number | null {
  if (!(key in limits)) return fallback;
  const value = limits[key];
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.round(value);
  }
  return fallback;
}

function normalizeRemoteCreditLimits(
  raw: unknown,
  fallback: CreditLimits
): CreditLimits {
  const limits = asObject(raw);
  if (!limits) return fallback;
  return {
    maxDevelopmentCreditsPerMonth: pickCreditLimit(
      limits,
      'maxDevelopmentCreditsPerMonth',
      fallback.maxDevelopmentCreditsPerMonth
    ),
    maxInfrastructureCreditsPerMonth: pickCreditLimit(
      limits,
      'maxInfrastructureCreditsPerMonth',
      fallback.maxInfrastructureCreditsPerMonth
    ),
  };
}

/**
 * Resolves the development preview URL from a Get Project response.
 *
 * v2 (current engine) follows the official reference order —
 * preview.temporalLinkUrl || preview.url || temporalDevelopmentProjectUrl —
 * and NEVER falls back to a stale stored URL: Totalum rotates the temporal
 * preview URL monthly and after project activity, so a stored value is only
 * ever a fallback for legacy projects that report no URL at all.
 *
 * Legacy projects follow `developmentUrlFieldToUse`, which is a FIELD NAME,
 * not a URL: "cachedDevelopmentUrl" means read data.cachedDevelopmentUrl
 * (the static snapshot served while the sandbox is archived), otherwise read
 * data.temporalDevelopmentProjectUrl.
 */
function resolveTotalumPreviewUrl(
  raw: Record<string, unknown> | null,
  storedPreviewUrl: string | null | undefined
): { url: string | null; source: string } {
  const r = raw ?? {};
  const preview = asObject(r.preview);
  const isV2 = asString(r.engineVersion)?.toLowerCase() === 'v2';

  if (isV2) {
    const candidates: Array<[string, unknown]> = [
      ['preview.temporalLinkUrl', preview?.temporalLinkUrl],
      ['preview.url', preview?.url],
      ['temporalDevelopmentProjectUrl', r.temporalDevelopmentProjectUrl],
    ];
    for (const [source, value] of candidates) {
      const normalized = normalizeTotalumUrl(value);
      if (normalized) return { url: normalized, source };
    }
    // v2 with no URL anywhere: never serve a stale stored value.
    return { url: null, source: 'none' };
  }

  // Legacy: developmentUrlFieldToUse selects WHICH FIELD to read.
  const field = asString(r.developmentUrlFieldToUse);
  const selected: unknown =
    field === 'cachedDevelopmentUrl'
      ? r.cachedDevelopmentUrl
      : r.temporalDevelopmentProjectUrl;
  const selectedUrl = normalizeTotalumUrl(selected);
  if (selectedUrl) {
    return { url: selectedUrl, source: field === 'cachedDevelopmentUrl' ? 'cachedDevelopmentUrl' : 'temporalDevelopmentProjectUrl' };
  }
  // The selected field can be empty; fall back to the other documented one
  // before considering any stale stored value.
  const fallbackField =
    field === 'cachedDevelopmentUrl'
      ? r.temporalDevelopmentProjectUrl
      : r.cachedDevelopmentUrl;
  const fallbackUrl = normalizeTotalumUrl(fallbackField);
  if (fallbackUrl) {
    return { url: fallbackUrl, source: 'fallback-field' };
  }
  const stored = normalizeTotalumUrl(storedPreviewUrl);
  if (stored) return { url: stored, source: 'stored' };
  return { url: null, source: 'none' };
}

/** Redacted log of a preview URL: origin + pathname only, never queries. */
function redactPreviewUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '<unparseable>';
  }
}

function normalizeRemoteProjectSnapshot(
  raw: Record<string, unknown> | null,
  dbRow: TotalumProjectRecord
) {
  const r = raw ?? {};
  const preview = asObject(r.preview);
  const deployment = asObject(r.deployment);
  const lastBuildError = asObject(r.lastBuildError);

  const resolved = resolveTotalumPreviewUrl(raw, dbRow.preview_url);
  const previewUrl = resolved.url;
  if (raw) {
    // Temporary diagnostic (preview root-cause investigation): tells us, for
    // every project read, which field produced the URL and whether the stored
    // mapping was stale. Logs no secrets and no query parameters.
    console.info('[preview-diag] snapshot', {
      projectId: dbRow.project_id,
      engineVersion: asString(r.engineVersion) ?? null,
      agentProcessStatus: asString(r.agentProcessStatus) ?? null,
      agentServerStatus: asString(r.agentServerStatus) ?? null,
      previewStatus: asString(preview?.status) ?? null,
      previewDeployState: asString(preview?.deployState) ?? null,
      developmentUrlFieldToUse: asString(r.developmentUrlFieldToUse) ?? null,
      selectedField: resolved.source,
      selectedUrl: redactPreviewUrl(previewUrl),
      storedUrl: redactPreviewUrl(dbRow.preview_url),
      storedStale: Boolean(
        previewUrl &&
          dbRow.preview_url &&
          normalizeTotalumUrl(dbRow.preview_url) !== previewUrl
      ),
    });
  }
  // Only the persisted Vercel-confirmed URL can be a customer production URL.
  // Totalum's `productionProjectUrl` is preview/runtime hosting and is ignored.
  const productionUrl = sanitizeCustomerProductionUrl(dbRow.production_url);

  const agentStatus =
    asString(r.agentProcessStatus) ??
    asString(r.agentStatus) ??
    asString(r.status) ??
    dbRow.agent_status;
  const deploymentStatus =
    asString(deployment?.status) ??
    asString(r.deploymentStatus) ??
    dbRow.deployment_status;

  return {
    ...sanitizeDbProjectRow(dbRow),
    temporalDevelopmentProjectUrl: previewUrl,
    productionProjectUrl: productionUrl,
    previewUrl,
    productionUrl,
    // `agentStatus` / `deploymentStatus` stay as compatibility aliases for the
    // Mavly dashboard; the Totalum-spec fields are the source of truth.
    agentStatus,
    agentProcessStatus: agentStatus,
    agentServerStatus: asString(r.agentServerStatus),
    deploymentStatus,
    deployment,
    preview,
    previewImageUrl: normalizeTotalumUrl(r.previewImageUrl),
    state: asString(r.state),
    pausedAt: asString(r.pausedAt),
    lastBuildError:
      asString(lastBuildError?.errorMessage) ??
      asString(r.lastBuildError) ??
      dbRow.last_build_error,
    creditLimits: normalizeRemoteCreditLimits(
      r.creditLimits,
      dbRow.credit_limits
    ),
    totalCreditsSpent: asNumber(r.totalCreditsSpent),
    currentRun: asObject(r.currentRun),
    multiPrompt: asObject(r.multiPrompt),
    engineVersion: asString(r.engineVersion),
    liveHostSuffix: asString(r.liveHostSuffix),
    dataResidency: asString(r.dataResidency),
    remoteMeta: {
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : dbRow.created_at,
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : dbRow.updated_at,
    },
  };
}

type ProjectDbPatch = Partial<{
  label: string;
  description: string | null;
  agent_status: string;
  preview_url: string | null;
  production_url: string | null;
  deployment_status: string;
  last_build_error: string | null;
}>;

function buildProjectDbPatch(
  remote: Record<string, unknown> | null,
  previous: TotalumProjectRecord
): ProjectDbPatch {
  const r = remote ?? {};
  const deployment = asObject(r.deployment);
  const lastBuildError = asObject(r.lastBuildError);

  // Same resolution contract as the snapshot: v2 never re-persists a stale
  // stored URL; legacy honours developmentUrlFieldToUse.
  const previewUrl = resolveTotalumPreviewUrl(remote, previous.preview_url).url;
  const agentStatus =
    asString(r.agentProcessStatus) ?? asString(r.agentStatus);
  const deploymentStatus = asString(deployment?.status);
  const errorMessage =
    asString(lastBuildError?.errorMessage) ?? asString(r.lastBuildError);

  const patch: ProjectDbPatch = {};
  if (previewUrl) patch.preview_url = previewUrl;
  // Never overwrite the Vercel-owned production_url with Totalum's runtime URL.
  if (agentStatus) patch.agent_status = agentStatus;
  if (deploymentStatus) patch.deployment_status = deploymentStatus;
  if (agentStatus === 'done' && errorMessage === null) {
    patch.last_build_error = null;
  } else if (errorMessage !== null) {
    patch.last_build_error = errorMessage;
  }
  const remoteLabel = asString(r.label);
  if (remoteLabel && remoteLabel !== previous.label) {
    patch.label = remoteLabel;
  }
  return patch;
}

export function createTotalumRouter(config: ServerConfig): Router {
  const router = Router();
  const creditEngine = getCreditEngine(config);
  const previewSnapshots = new Map<
    string,
    {
      projectId: string;
      ownerId: string;
      design: ProjectDesignSystem;
      expiresAt: number;
    }
  >();
  const PRUNE_INTERVAL_MS = 60_000;
  let lastPruneAt = 0;
  const prunePreviewSnapshots = () => {
    const now = Date.now();
    if (now - lastPruneAt < PRUNE_INTERVAL_MS && previewSnapshots.size < 200) return;
    lastPruneAt = now;
    for (const [key, value] of previewSnapshots) {
      if (value.expiresAt <= now || previewSnapshots.size > 200) {
        previewSnapshots.delete(key);
      }
    }
  };

  /**
   * Builds the Vercel deployment service for the authenticated request. The
   * repository uses the same owner-scoped Supabase client as every other
   * project read, and the Vercel token never leaves the server.
   */
  const buildVercelService = (req: AuthedRequest): VercelDeploymentService => {
    const client = req.supabaseAdmin!;
    const vercel = new VercelClient(config.vercel);
    const repo = new VercelRepository(client);
    return new VercelDeploymentService({
      config: config.vercel,
      vercel,
      repo,
      dnsAutomation: config.cloudflare.enabled
        ? createCloudflareDnsAutomation({
            config: config.cloudflare,
            repo,
            vercel,
          })
        : undefined,
      loadSource: (totalumProjectId) =>
        loadTotalumSource(
          createTotalumSourceAdapter(config, totalumProjectId),
          {
            concurrency: config.vercel.maxConcurrentUploads,
            maxFileSizeBytes: config.vercel.maxFileSizeBytes,
          }
        ),
      loadDesignSystem: (mavlyProjectId) =>
        loadProjectDesignSystem(req.supabaseAdmin!, mavlyProjectId),
    });
  };

  const sendVercelFailure = (res: Response, failure: ServiceFailure): void => {
    console.error('[vercel] deployment operation failed:', {
      code: failure.code,
      status: failure.status,
    });
    sendError(
      res,
      failure.status,
      failure.code,
      failure.message,
      failure.details
    );
  };

  /**
   * Settles a terminal generation run from authoritative Totalum data.
   * Idempotent by (project, run) in the database. A missing creditsSpent value
   * leaves the run pending; it is never treated as zero.
   */
  const settleGenerationFromSnapshot = async (
    userId: string,
    projectId: string,
    snapshot: {
      runId: string | null;
      state: string;
      creditsSpent: number | null;
    }
  ) => {
    const outcome = await settleObservedGeneration({
      engine: creditEngine,
      userId,
      projectId,
      totalumProjectId: projectId,
      runId: snapshot.runId,
      state: snapshot.state,
      creditsSpent: snapshot.creditsSpent,
    });
    if (!outcome) return null;
    const charged = outcome.charged ?? '0.00000000';
    return {
      ok: true as const,
      charged,
      pending: Boolean(outcome.pending),
      // A repeated observation of an already-settled run charges nothing.
      duplicate: outcome.state === 'settled' && charged === '0.00000000',
      unbilled: outcome.unbilled ?? '0.00000000',
    };
  };

  const buildJobCheckpoint = (
    snapshot: AgentBridgeSnapshot,
    operation: GenerationOperation | null
  ): Record<string, unknown> => ({
    runId: snapshot.runId,
    remoteState: snapshot.state,
    stage: snapshot.stage,
    latestMessage: snapshot.latestMessage,
    steps: snapshot.steps.slice(-100),
    files: snapshot.files.slice(-100),
    realtimeConversation: snapshot.realtimeConversation.slice(-100),
    creditsSpent: snapshot.creditsSpent,
    versionId: snapshot.versionId,
    previewAt: snapshot.previewAt,
    build: snapshot.build,
    tests: snapshot.tests,
    secretsNeeded: snapshot.secretsNeeded,
    originalPrompt:
      typeof operation?.metadata?.originalPrompt === 'string'
        ? operation.metadata.originalPrompt
        : null,
    savedAt: new Date().toISOString(),
  });

  const attachBillingPause = (
    snapshot: AgentBridgeSnapshot,
    operation: GenerationOperation | null
  ): AgentBridgeSnapshot => {
    if (!operation) return snapshot;
    if (
      operation.state === 'paused_insufficient_credits' ||
      operation.state === 'resume_pending'
    ) {
      return {
        ...snapshot,
        state: operation.state,
        stage: 'paused',
        errorMessage: null,
        failure: null,
        billingPause: {
          jobId: operation.client_operation_id,
          operationId: operation.id,
          state: operation.state,
          availableCredits: operation.available_credits_at_pause ?? '0',
          requiredCredits: operation.reserved_credits,
          reason: operation.pause_reason ?? 'INSUFFICIENT_CREDITS',
          checkpointedAt: operation.checkpointed_at,
          pausedAt: operation.paused_at,
          hasCheckpoint: Object.keys(operation.checkpoint ?? {}).length > 0,
          checkpoint: operation.checkpoint,
        },
      };
    }
    if (operation.state === 'cancelled') {
      return {
        ...snapshot,
        state: 'cancelled',
        stage: 'cancelled',
        errorMessage: null,
        failure: null,
        billingPause: {
          jobId: operation.client_operation_id,
          operationId: operation.id,
          state: 'cancelled',
          availableCredits: operation.available_credits_at_pause ?? '0',
          reason: operation.pause_reason ?? 'USER_STOPPED',
          checkpointedAt: operation.checkpointed_at,
          pausedAt: operation.paused_at,
          cancelledAt: operation.cancelled_at,
          hasCheckpoint: Object.keys(operation.checkpoint ?? {}).length > 0,
          checkpoint: operation.checkpoint,
        },
      };
    }
    return snapshot;
  };

  /**
   * Checks the latest job for this project. If credits are exhausted during an
   * active run, checkpoints the current snapshot and pauses the job before the
   * response reaches the browser. Returns the snapshot the UI should display.
   */
  const applyCreditPause = async (
    userId: string,
    projectId: string,
    snapshot: AgentBridgeSnapshot
  ): Promise<AgentBridgeSnapshot> => {
    let operation = await creditEngine.getLatestGenerationOperationForProject(
      userId,
      projectId
    );
    if (!operation) return snapshot;

    if (
      operation.state === 'paused_insufficient_credits' ||
      operation.state === 'resume_pending' ||
      operation.state === 'cancelled'
    ) {
      return attachBillingPause(snapshot, operation);
    }

    const activeJob =
      snapshot.state === 'init' ||
      snapshot.state === 'queued' ||
      snapshot.state === 'provisioning' ||
      snapshot.state === 'sandbox' ||
      snapshot.state === 'starting' ||
      snapshot.state === 'thinking' ||
      snapshot.state === 'working' ||
      snapshot.state === 'running' ||
      snapshot.state === 'build' ||
      snapshot.state === 'deploy' ||
      snapshot.state === 'fixing' ||
      snapshot.state === 'wrapping-up' ||
      snapshot.state === 'entry-page' ||
      snapshot.state === 'finishing';
    if (!activeJob) return snapshot;

    if (
      operation.state !== 'submitted' &&
      operation.state !== 'running' &&
      operation.state !== 'submitting' &&
      operation.state !== 'checkpointing'
    ) {
      return snapshot;
    }

    const summaryResult = await creditEngine.readSummary(userId);
    if (!summaryResult.ok) return snapshot;
    const summary = summaryResult.summary;
    const totalAvailable = Number(summary.totalAvailableCredits);
    const reserved = Number(summary.reservedCredits);
    const totalCredits = totalAvailable + reserved;
    let liveUsage = 0;
    if (
      snapshot.creditsSpent !== null &&
      config.credits.conversionRate
    ) {
      try {
        liveUsage = Number(
          convertTotalumToMavly(snapshot.creditsSpent, config.credits.conversionRate)
        );
      } catch {
        liveUsage = 0;
      }
    }
    const remaining = totalCredits - liveUsage;
    const exhausted =
      remaining <= 0 && (liveUsage > 0 || totalCredits <= 0);
    if (!exhausted) return snapshot;

    const checkpoint = buildJobCheckpoint(snapshot, operation);
    const paused = await creditEngine.pauseGenerationForCredits({
      operationId: operation.id,
      userId,
      checkpoint,
      reason: 'INSUFFICIENT_CREDITS',
    });
    if (!paused.ok) {
      console.error('[credits] automatic pause failed:', {
        operationId: operation.id,
        code: paused.code,
        message: paused.message,
      });
      return snapshot;
    }
    operation = paused.operation;
    await updateOwnedProjectInDb(
      creditEngine.serviceClient()!,
      projectId,
      userId,
      { agent_status: 'paused_insufficient_credits', last_build_error: null }
    ).catch(() => undefined);
    appendProjectEvent(projectId, 'status_change', snapshot.runId, {
      state: 'paused_insufficient_credits',
      stage: 'paused',
      jobId: operation.client_operation_id,
      availableCredits: paused.availableCredits,
    });
    return attachBillingPause(snapshot, operation);
  };

  /**
   * Handles an idempotent replay: another attempt already submitted this
   * operation. If Totalum confirms a run, adopt it; otherwise report that the
   * previous submission is still being verified instead of submitting again.
   */
  const recoverExistingGeneration = async (
    billing: Extract<BeginGenerationResult, { ok: true }>,
    userId: string
  ): Promise<{
    runId: string | null;
    state: string | null;
    status: string | null;
  } | null> => {
    const operation = billing.operation;
    if (!operation) return null;
    if (operation.totalum_run_id) {
      return {
        runId: operation.totalum_run_id,
        state: operation.state,
        status: operation.state,
      };
    }

    const snapshot = await fetchAndBuildAgentSnapshot(
      config,
      operation.totalum_project_id
    );
    if (snapshot.ok && snapshot.snapshot?.runId) {
      const adopted = await creditEngine.adoptGenerationRun(
        operation.id,
        snapshot.snapshot.runId
      );
      if (adopted.ok) {
        return {
          runId: snapshot.snapshot.runId,
          state: snapshot.snapshot.state,
          status: snapshot.snapshot.state,
        };
      }
    }

    const refreshed = await creditEngine.getGenerationOperation(
      userId,
      operation.client_operation_id
    );
    if (refreshed?.totalum_run_id) {
      return {
        runId: refreshed.totalum_run_id,
        state: refreshed.state,
        status: refreshed.state,
      };
    }
    return null;
  };

  router.get('/health', (_req, res) => {
    res.json({
      errors: null,
      data: {
        hmacReady: Boolean(config.hmacSecret),
        totalumConfigured: Boolean(config.totalumApiKey),
        supabaseConfigured: Boolean(
          config.supabaseUrl &&
            (config.supabaseAnonKey || config.supabaseServiceRoleKey)
        ),
        // False means writes run user-scoped under RLS instead of through a
        // service-role client. Both are valid; this makes the mode visible.
        supabaseServiceRoleKeyValid: isServiceRoleKey(
          config.supabaseServiceRoleKey
        ),
        ready: Boolean(
          config.hmacSecret &&
            config.totalumApiKey &&
            config.supabaseUrl &&
            (config.supabaseAnonKey || config.supabaseServiceRoleKey)
        ),
      },
    });
  });

  const requireSupabaseAuth = async (
    req: AuthedRequest,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const auth = await verifySupabaseRequestUser(req, config);
      if (!auth.ok) {
        sendError(res, auth.status, auth.code, auth.message);
        return;
      }

      // Centralized account-status gate. It runs before every protected
      // operation (project launch, generation, publishing, management,
      // usage and credit-consuming calls) so a suspended account can never
      // reach a handler that spends credits or mutates data.
      let accountStatus;
      try {
        accountStatus = await readAccountStatus(auth.client, auth.user.id);
      } catch (statusError) {
        console.error('[totalum] account status check failed:', {
          error:
            statusError instanceof Error
              ? statusError.message
              : String(statusError),
        });
        sendError(
          res,
          503,
          'ACCOUNT_STATUS_UNAVAILABLE',
          'Your account status could not be verified. Please try again.'
        );
        return;
      }

      if (!accountStatus.available) {
        sendError(
          res,
          503,
          'ACCOUNT_STATUS_UNAVAILABLE',
          'Your account status could not be verified. Please try again.'
        );
        return;
      }

      if (accountStatus.status === 'suspended') {
        console.warn('[totalum] blocked suspended account', {
          userId: auth.user.id,
        });
        sendAccountSuspendedError(res, accountStatus.reason);
        return;
      }

      req.verifiedUser = auth.user;
      req.supabaseAdmin = auth.client;
      next();
    } catch (err) {
      console.error('[totalum] authentication check failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        500,
        'AUTH_CHECK_FAILED',
        'Authentication could not be verified. Please try again.'
      );
    }
  };

  const requireOwnedProject = async (
    req: AuthedRequest,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const rawId = req.params.projectId;
      const projectId = typeof rawId === 'string' ? rawId.trim() : '';
      if (!isValidTotalumProjectId(projectId)) {
        sendError(
          res,
          400,
          'INVALID_PROJECT_ID',
          'Invalid Totalum project ID format.'
        );
        return;
      }

      const user = req.verifiedUser;
      const client = req.supabaseAdmin;
      if (!user || !client) {
        sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
        return;
      }

      let owned = await getOwnedProjectFromDb(
        client,
        projectId,
        user.id,
        config.hmacSecret
      );

      // The ownership row can be missing while the project itself is real: a
      // launch whose insert never landed, or a project that predates the
      // mapping. Totalum is the source of truth for the project, so confirm it
      // there and backfill the row instead of rejecting a project the user
      // genuinely owns. The row is still written with the verified owner id, so
      // RLS and the ownership check are unchanged.
      if (!owned) {
        try {
          const remoteRes = await callTotalumApi<Record<string, unknown>>(
            config,
            `/projects/${encodeURIComponent(projectId)}`,
            { method: 'GET', timeoutMs: 15000 }
          );

          if (remoteRes.ok && remoteRes.data) {
            owned = await reconcileOwnedProjectFromRemoteDb(client, {
              projectId,
              ownerId: user.id,
              ownerEmail: user.email,
              remote: remoteRes.data,
              hmacSecret: config.hmacSecret,
            });
            if (owned) {
              console.warn('[totalum] backfilled missing ownership row', {
                projectId,
                ownerId: user.id,
              });
            }
          } else if (remoteRes.status === 404) {
            // Totalum has no such project either: the id genuinely is unknown.
            sendError(
              res,
              404,
              'PROJECT_NOT_FOUND',
              'Project not found or you do not have access to it.'
            );
            return;
          } else {
            console.error(
              '[totalum] ownership backfill lookup failed:',
              {
                projectId,
                status: remoteRes.status,
                error: remoteRes.error?.errorMessage ?? null,
              }
            );
          }
        } catch (reconcileErr) {
          // A storage fault must not be reported as "not your project".
          console.error('[totalum] ownership backfill failed:', {
            projectId,
            error:
              reconcileErr instanceof Error
                ? reconcileErr.message
                : String(reconcileErr),
          });
          if (sendProjectWriteFailure(res, reconcileErr, 'project ownership backfill failed')) {
            return;
          }
        }
      }

      if (!owned) {
        sendError(
          res,
          404,
          'PROJECT_NOT_FOUND',
          'Project not found or you do not have access to it.'
        );
        return;
      }

      req.ownedProject = owned;
      next();
    } catch (err) {
      console.error('[totalum] ownership verification failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        500,
        'OWNERSHIP_CHECK_FAILED',
        'Project ownership could not be verified. Please try again.'
      );
    }
  };

  // V2-only guard: legacy projects must be handled explicitly instead of
  // silently calling newer-engine endpoints that would answer ENGINE_NOT_SUPPORTED.
  const requireV2Project = async (
    req: AuthedRequest,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const projectId = readProjectIdFromDb(req);
      const projectRes = await callTotalumApi<Record<string, unknown>>(
        config,
        `/projects/${encodeURIComponent(projectId)}`,
        { method: 'GET', timeoutMs: 15000 }
      );
      if (!projectRes.ok) {
        forwardTotalumFailure(res, projectRes);
        return;
      }
      const engineVersion = asString(projectRes.data?.engineVersion)?.toLowerCase();
      if (engineVersion !== 'v2') {
        sendError(
          res,
          409,
          'ENGINE_NOT_SUPPORTED',
          'This project runs on the legacy engine. Live database, analytics, files and domain tools require a V2 project.'
        );
        return;
      }
      req.totalumProject = projectRes.data ?? {};
      next();
    } catch (err) {
      console.error('[totalum] engine guard failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        500,
        'PROJECT_CHECK_FAILED',
        'Unable to verify the project engine. Please try again.'
      );
    }
  };

  const requireMutationAllowance = (
    req: AuthedRequest,
    res: Response,
    next: NextFunction
  ) => {
    const userId = req.verifiedUser?.id;
    if (!userId || !allowMutation(userId)) {
      sendError(
        res,
        429,
        'RATE_LIMITED',
        'Too many changes. Please wait a minute and try again.'
      );
      return;
    }
    next();
  };

  // Signed same-origin preview proxy. It injects the same design tokens that
  // publishing injects, so the workspace preview reflects the real project
  // design without letting generated site scripts access Mavly's origin.
  router.get('/design-preview/:projectId', async (req: Request, res: Response) => {
    try {
      const projectId =
        typeof req.params.projectId === 'string' ? req.params.projectId.trim() : '';
      const token = typeof req.query.token === 'string' ? req.query.token : '';
      const payload = verifyPreviewToken(token, config.hmacSecret);
      if (!payload || payload.pid !== projectId || !isValidTotalumProjectId(projectId)) {
        res.status(403).type('text/plain').send('Invalid preview token.');
        return;
      }

      let baseUrl: URL;
      try {
        baseUrl = new URL(payload.base);
      } catch {
        res.status(403).type('text/plain').send('Invalid preview origin.');
        return;
      }
      if (baseUrl.protocol !== 'https:' || !isAllowedPreviewHost(baseUrl.hostname)) {
        res.status(403).type('text/plain').send('Invalid preview origin.');
        return;
      }
      const basePath = normalizeBasePath(payload.bp);

      const resolveRawPath = (): string => {
        if (typeof req.query.previewPath === 'string' && req.query.previewPath) {
          return req.query.previewPath;
        }
        if (typeof req.query.path === 'string') {
          return req.query.path || '/';
        }
        if (Array.isArray(req.query.path)) {
          const rewriteSlugA = `totalum/design-preview/${projectId}`;
          const rewriteSlugB = `totalum/design-preview/${encodeURIComponent(projectId)}`;
          const candidates = req.query.path.filter(
            (entry): entry is string =>
              typeof entry === 'string' &&
              entry !== rewriteSlugA &&
              entry !== rewriteSlugB
          );
          if (candidates.length === 0) return '/';
          if (candidates.length === 1) return candidates[0] || '/';
          return '//ambiguous-preview-path';
        }
        return '/';
      };
      const rawPath = resolveRawPath();
      if (
        !rawPath.startsWith('/') ||
        rawPath.startsWith('//') ||
        rawPath.includes('\0') ||
        rawPath.split('/').includes('..')
      ) {
        console.warn('[design-system] proxy rejected rawPath', {
          projectId,
          rawPath: rawPath.slice(0, 300),
          reason:
            !rawPath.startsWith('/')
              ? 'not-root-relative'
              : rawPath.startsWith('//')
                ? 'protocol-relative'
                : rawPath.includes('\0')
                  ? 'nul-byte'
                  : 'dot-segment',
          basePath,
          baseOrigin: baseUrl.origin,
        });
        res.status(400).type('text/plain').send('Invalid preview path.');
        return;
      }
      const targetUrl = buildPreviewTargetUrl(baseUrl.origin, basePath, rawPath);
      if (!targetUrl || targetUrl.origin !== baseUrl.origin) {
        console.warn('[design-system] proxy target build failed', {
          projectId,
          rawPath: rawPath.slice(0, 300),
          basePath,
          baseOrigin: baseUrl.origin,
        });
        res.status(400).type('text/plain').send('Invalid preview path.');
        return;
      }

      const snapshotId =
        typeof req.query.snapshot === 'string' && req.query.snapshot
          ? req.query.snapshot
          : null;
      prunePreviewSnapshots();
      let design: ProjectDesignSystem | null = null;
      if (snapshotId) {
        const snapshot = previewSnapshots.get(snapshotId);
        if (
          snapshot &&
          snapshot.projectId === projectId &&
          snapshot.expiresAt > Date.now()
        ) {
          design = snapshot.design;
        }
      }
      if (!design) {
        const { client: adminClient } = getSupabaseAdminClient(config);
        if (adminClient) {
          design = await loadProjectDesignSystem(adminClient, projectId);
        }
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 25_000);
      let upstream: globalThis.Response;
      let finalUrl = targetUrl;
      try {
        // Follow at most 3 redirects and only within the approved preview
        // origin, so an upstream redirect cannot make Mavly proxy another host.
        let currentUrl = targetUrl;
        for (let hop = 0; hop <= 3; hop += 1) {
          upstream = await fetch(currentUrl, {
            method: 'GET',
            headers: {
              accept: isAssetRequest(rawPath) ? '*/*' : 'text/html,application/xhtml+xml,*/*;q=0.8',
            },
            redirect: 'manual',
            signal: controller.signal,
          });
          if (
            upstream.status >= 300 &&
            upstream.status < 400 &&
            upstream.headers.get('location')
          ) {
            if (hop === 3) {
              res.status(502).type('text/plain').send('Preview redirect limit reached.');
              return;
            }
            let next: URL;
            try {
              next = new URL(upstream.headers.get('location')!, currentUrl);
            } catch {
              res.status(502).type('text/plain').send('Preview returned an invalid redirect.');
              return;
            }
            if (
              next.protocol !== 'https:' ||
              next.origin !== baseUrl.origin ||
              !isAllowedPreviewHost(next.hostname)
            ) {
              res
                .status(502)
                .type('text/plain')
                .send('Preview redirected to an unapproved origin.');
              return;
            }
            currentUrl = next;
            continue;
          }
          finalUrl = currentUrl;
          break;
        }
        if (!upstream!) {
          res.status(502).type('text/plain').send('Preview unavailable.');
          return;
        }
      } catch {
        if (!isAssetRequest(rawPath)) {
          res.redirect(302, targetUrl.toString());
        } else {
          res.status(404).end();
        }
        return;
      } finally {
        clearTimeout(timeoutId);
      }

      if (!upstream.ok) {
        const previewHeader = upstream.headers.get('x-totalum-preview');
        if (upstream.status === 503 && previewHeader === 'updating') {
          res.setHeader('x-totalum-preview', 'updating');
          res.status(503).type('text/plain').send('Preview is updating.');
          return;
        }
        if (!isAssetRequest(rawPath)) {
          res.redirect(302, targetUrl.toString());
        } else {
          res.status(upstream.status).end();
        }
        return;
      }
      if (!design) {
        res.redirect(302, finalUrl.toString());
        return;
      }

      const contentType =
        upstream.headers.get('content-type') ?? 'application/octet-stream';
      const proxyBaseUrl = `/api/totalum/design-preview/${encodeURIComponent(projectId)}`;

      if (contentType.includes('text/html')) {
        const html = await upstream.text();
        const body = injectDesignSystemIntoPreviewHtml({
          html,
          design,
          targetUrl: finalUrl,
          proxyBaseUrl,
          token,
          snapshotId,
          basePath,
        });
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(body);
        return;
      }

      const buffer = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', contentType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (/text\/css|javascript|ecmascript/i.test(contentType)) {
        const body = rewritePreviewAssetResponse({
          body: buffer.toString('utf8'),
          contentType,
          targetUrl: finalUrl,
          proxyBaseUrl,
          token,
          snapshotId,
          basePath,
        });
        res.send(body);
        return;
      }
      res.send(buffer);
    } catch (err) {
      console.error('[design-system] preview proxy failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
      res.status(502).type('text/plain').send('Preview unavailable.');
    }
  });

  router.use(requireSupabaseAuth);

  // List authenticated user's projects ONLY (never expose unscoped Totalum account projects)
  router.get('/projects', async (req: AuthedRequest, res) => {
    try {
      const user = req.verifiedUser!;
      const client = req.supabaseAdmin!;
      const ownedRows = await listOwnedProjectsFromDb(
        client,
        user.id,
        config.hmacSecret
      );

      if (ownedRows.length === 0) {
        res.json({ errors: null, data: { projects: [] } });
        return;
      }

      const remoteById = new Map<string, Record<string, unknown>>();
      if (config.totalumApiKey) {
        const remoteRes = await callTotalumApi<
          Record<string, unknown>[] | { projects?: Record<string, unknown>[] }
        >(config, '/projects', { method: 'GET', timeoutMs: 15000 });

        if (remoteRes.ok && remoteRes.data) {
          const list = Array.isArray(remoteRes.data)
            ? remoteRes.data
            : Array.isArray(remoteRes.data.projects)
              ? remoteRes.data.projects
              : [];

          const ownedSet = new Set(ownedRows.map((r) => r.project_id));
          for (const item of list) {
            if (
              item &&
              typeof item.projectId === 'string' &&
              ownedSet.has(item.projectId)
            ) {
              remoteById.set(item.projectId, item);
            }
          }
        }
      }

      const merged = ownedRows.map((row) =>
        normalizeRemoteProjectSnapshot(
          remoteById.get(row.project_id) ?? null,
          row
        )
      );

      res.json({ errors: null, data: { projects: merged } });
    } catch (err) {
      console.error('[totalum] project list failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        500,
        'LIST_PROJECTS_FAILED',
        'Unable to load your projects. Please try again.'
      );
    }
  });

  // Launch a new Totalum project bound to the authenticated user's Supabase ID & email
  router.post(
    '/projects/launch',
    requireEntitlement('website.generate'),
    async (req: AuthedRequest, res) => {
    try {
      const user = req.verifiedUser!;
      const client = req.supabaseAdmin!;
      const body = (req.body ?? {}) as Record<string, unknown>;

      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt) {
        sendError(
          res,
          400,
          'PROMPT_REQUIRED',
          'A prompt describing your website is required.'
        );
        return;
      }
      if (prompt.length > 40000) {
        sendError(
          res,
          400,
          'PROMPT_TOO_LONG',
          'Prompt must be 40,000 characters or fewer.'
        );
        return;
      }

      const tier = normalizeAgentTier(body.tier ?? body.modelTier);
      const creditLimits = normalizeCreditLimits(body.creditLimits);
      const rawLabel = typeof body.label === 'string' ? body.label.trim() : '';
      const label = (rawLabel || deriveDefaultLabel(prompt)).slice(0, 80);
      const description =
        typeof body.description === 'string'
          ? body.description.trim().slice(0, 500) || null
          : null;

      let requestedProjectId: string | undefined;
      if (typeof body.projectId === 'string' && body.projectId.trim()) {
        const candidate = body.projectId.trim().toLowerCase();
        if (!isValidTotalumProjectId(candidate)) {
          sendError(
            res,
            400,
            'INVALID_PROJECT_ID',
            'Custom project ID must be 4-35 lowercase letters, numbers, or hyphens and cannot contain "-dev-".'
          );
          return;
        }
        requestedProjectId = candidate;
      }

      // Launch requires a projectId: derive one when the caller did not pick it.
      const launchProjectId =
        requestedProjectId ?? deriveLaunchProjectId(label, prompt);

      const launchOperationId =
        typeof body.operationId === 'string' && body.operationId.trim()
          ? body.operationId.trim().slice(0, 120)
          : randomUUID();

      // Enforce the configured project limit before credits are reserved.
      // An unconfigured limit is not enforced and is reported in the
      // entitlement endpoint; the server never invents a quota.
      //
      // The pre-check below is advisory only. The authoritative count runs
      // inside the atomic enforce_project_limit RPC right before the project
      // row is inserted, under a per-user advisory lock, so two simultaneous
      // launches cannot both take the last slot. Nothing is billed when the
      // RPC rejects, so a limit rejection never deducts credits.
      let precheckLimit = 0;
      try {
        const limit = await checkLimit(
          req as EntitledRequest,
          'projects',
          0
        );
        if (!limit.ok) {
          sendError(res, 503, limit.code, limit.message);
          return;
        }
        if (limit.limit !== null) {
          precheckLimit = limit.limit;
        }
      } catch (limitError) {
        console.error('[totalum] project limit check failed:', {
          error:
            limitError instanceof Error
              ? limitError.message
              : String(limitError),
        });
        sendError(
          res,
          503,
          'ENTITLEMENT_UNAVAILABLE',
          'Your project limit could not be verified. Please try again.'
        );
        return;
      }

      // The launch starts the first generation run, so it is billable. The
      // operation id makes a retried submission idempotent: beginGenerationBilling
      // reserves once, claims the submission once and replays a submitted run.
      const billing = await beginGenerationBilling({
        config,
        engine: creditEngine,
        userId: user.id,
        projectId: launchProjectId,
        totalumProjectId: launchProjectId,
        operationId: launchOperationId,
        taskPrompt: prompt,
        isNewProject: true,
      });
      if (!billing.ok) {
        sendError(
          res,
          billing.status,
          billing.code,
          billing.message,
          billing.details
        );
        return;
      }

      if (!billing.shouldSubmit) {
        const recovered = await recoverExistingGeneration(billing, user.id);
        if (recovered?.runId) {
          const existing = await getOwnedProjectFromDb(
            client,
            billing.operation!.totalum_project_id,
            user.id,
            config.hmacSecret
          );
          if (!existing) {
            sendError(
              res,
              409,
              'PROJECT_NOT_PERSISTED',
              'That launch already started but its project is still being saved. Retry shortly.'
            );
            return;
          }
          res.json({
            errors: null,
            data: {
              project: normalizeRemoteProjectSnapshot(null, existing),
              projectId: existing.project_id,
              requestedProjectId,
              label: existing.label,
              agent: {
                started: true,
                status: recovered.status ?? existing.agent_status,
                runId: recovered.runId,
                expectedMinutes: null,
              },
              agentRunId: recovered.runId,
              tier,
              creditLimits: existing.credit_limits,
              idempotentReplay: true,
            },
          });
          return;
        }
        if (billing.replay) {
          sendError(
            res,
            409,
            'GENERATION_ALREADY_PROCESSED',
            'That launch was already processed. Open your projects to continue.'
          );
          return;
        }
        sendError(
          res,
          409,
          'GENERATION_SUBMISSION_PENDING',
          'A previous launch attempt is still being verified. Please wait a moment and retry.',
          { retryAfterSeconds: 10 }
        );
        return;
      }

      const launchOperation = billing.operation;

      const totalumRes = await callTotalumApi<Record<string, unknown>>(
        config,
        '/projects/launch',
        {
          method: 'POST',
          body: {
            projectId: launchProjectId,
            prompt,
            tier,
            engineVersion: 'v2',
            ownerEmail: user.email,
            label,
            ...(description ? { description } : {}),
            creditLimits,
          },
          timeoutMs: 30000,
        }
      );

      if (!totalumRes.ok || !totalumRes.data) {
        if (launchOperation) {
          const rejectedBeforeStart =
            totalumRes.status >= 400 && totalumRes.status < 500;
          await failGenerationSubmission({
            engine: creditEngine,
            operation: launchOperation,
            reason:
              totalumRes.error?.errorMessage ??
              'Project launch failed before execution',
            definitive: rejectedBeforeStart,
            config,
          });
        }
        forwardTotalumFailure(res, totalumRes);
        return;
      }

      const returnedData = totalumRes.data;
      const authorativeProjectId =
        asString(returnedData.projectId) ??
        asString(asObject(returnedData.project)?.projectId) ??
        '';

      if (!isValidTotalumProjectId(authorativeProjectId)) {
        if (launchOperation) {
          await creditEngine.markGenerationSubmissionUnknown(
            launchOperation.id,
            'Totalum launch returned an invalid project id'
          );
        }
        sendError(
          res,
          502,
          'INVALID_TOTALUM_RESPONSE',
          'Totalum did not return a valid projectId on launch.'
        );
        return;
      }

      const agentSnapshot = readAgentLaunchSnapshot(returnedData);
      const launchWarnings: string[] = [...agentSnapshot.warnings];

      // A launch can answer 200 with agent.started === false; the project exists
      // but the first prompt never began. Retry the agent once with the same prompt.
      if (!agentSnapshot.started) {
        const retry = await callTotalumApi<Record<string, unknown>>(
          config,
          `/projects/${encodeURIComponent(authorativeProjectId)}/agent/start`,
          {
            method: 'POST',
            body: { prompt, tier },
            timeoutMs: 25000,
          }
        );
        if (retry.ok && retry.data) {
          const retryData = retry.data;
          agentSnapshot.started = true;
          agentSnapshot.status = asString(retryData.status) ?? 'init';
          agentSnapshot.runId = asString(retryData.runId);
          agentSnapshot.expectedMinutes =
            asNumber(retryData.expectedMinutes) ?? agentSnapshot.expectedMinutes;
        } else {
          launchWarnings.push(
            retry.error?.errorMessage ??
              'The build agent did not start; open the project to retry.'
          );
        }
      }

      if (launchOperation) {
        await completeGenerationSubmission({
          engine: creditEngine,
          operation: launchOperation,
          runId: agentSnapshot.runId,
          totalumProjectId: authorativeProjectId,
        });
      }

      const ownershipHmac = computeOwnershipHmac(
        authorativeProjectId,
        user.id,
        config.hmacSecret
      );

      // Launch does not return the preview URL; read the project once so the
      // workspace has it (provisioning projects may still answer without one).
      const projectRes = await callTotalumApi<Record<string, unknown>>(
        config,
        `/projects/${encodeURIComponent(authorativeProjectId)}`,
        { method: 'GET', timeoutMs: 20000 }
      );
      const projectSnapshot =
        projectRes.ok && projectRes.data ? projectRes.data : null;
      const previewUrl = normalizeTotalumUrl(
        projectSnapshot?.temporalDevelopmentProjectUrl
      );

      // The project row is written by the same database call that enforces
      // the plan project limit: enforce_project_limit counts and inserts
      // under a per-user advisory lock in one transaction, so two
      // simultaneous launches cannot both take the last free slot. When no
      // limit is configured the RPC still performs the insert atomically
      // (p_record with an unenforced limit), keeping one write path.
      // owner_id and owner_email come from the verified JWT, never from the
      // request body.
      const projectRecord = {
        project_id: authorativeProjectId,
        requested_project_id:
          requestedProjectId ??
          (authorativeProjectId !== launchProjectId
            ? launchProjectId
            : null),
        owner_email: user.email,
        ownership_hmac: ownershipHmac,
        label,
        description,
        default_tier: tier,
        credit_limits: creditLimits,
        agent_status: agentSnapshot.status ?? 'init',
        preview_url: previewUrl,
        production_url: null,
        deployment_status: 'not_deployed',
        last_build_error: null,
      };
      let savedRow: TotalumProjectRecord;
      let projectAlreadyStored = false;
      try {
        const enforced = await client.rpc('enforce_project_limit', {
          p_user_id: user.id,
          p_limit: precheckLimit > 0 ? precheckLimit : null,
          p_record: projectRecord as unknown as Record<string, unknown>,
        });
        if (enforced.error) {
          throw new Error(enforced.error.message);
        }
        const outcome = enforced.data as {
          ok?: boolean;
          code?: string;
          limit?: number;
          current?: number;
          already_stored?: boolean;
        } | null;
        if (!outcome || outcome.ok !== true) {
          if (outcome?.code === 'LIMIT_REACHED') {
            // Resolve the plan name for the user-facing message; fall back to
            // the resolver's neutral label when that read fails.
            let planLabel = 'your plan';
            try {
              const ent = await loadUserEntitlements(client, user.id);
              if (ent.ok) planLabel = ent.entitlements.planName;
            } catch {
              // keep the neutral label
            }
            sendError(
              res,
              403,
              'PROJECT_LIMIT_REACHED',
              `You've reached your ${planLabel} plan limit of ${outcome.limit} projects. Upgrade your plan to create more projects.`,
              {
                current: outcome.current ?? null,
                limit: outcome.limit ?? null,
                plan: planLabel,
              }
            );
            return;
          }
          sendError(
            res,
            503,
            'PROJECT_LIMIT_CHECK_FAILED',
            'Your project limit could not be verified. Please try again.'
          );
          return;
        }
        // The row is written by the RPC above under the per-user advisory
        // lock, in the same transaction as the count check. Re-read it here
        // so the response carries the stored record (and RLS-scoped reads
        // stay in the user's context).
        const storedRow = await getOwnedProjectFromDb(
          client,
          authorativeProjectId,
          user.id,
          config.hmacSecret
        );
        if (!storedRow) {
          throw new Error(
            `enforce_project_limit reported success but no owned row exists for ${authorativeProjectId}`
          );
        }
        savedRow = storedRow;
        projectAlreadyStored = outcome.already_stored === true;
      } catch (insertErr) {
        // A duplicate submission (or a retried launch whose row already
        // exists) is safe to resolve to the caller's existing row — but only
        // if that row is owned by this user and its HMAC verifies. The
        // atomic RPC treats a same-owner re-launch of an existing
        // project_id as "already counted", so this path stays the backstop
        // for genuine id conflicts owned by someone else.
        if (
          insertErr instanceof SupabaseProjectWriteError &&
          insertErr.dbCode === '23505'
        ) {
          const existing = await getOwnedProjectFromDb(
            client,
            authorativeProjectId,
            user.id,
            config.hmacSecret
          );
          if (!existing) {
            sendError(
              res,
              409,
              'PROJECT_ID_CONFLICT',
              'That project ID is already in use. Retry with a different name.'
            );
            return;
          }
          savedRow = existing;
          projectAlreadyStored = true;
        } else {
          throw insertErr;
        }
      }

      // The launch already succeeded in Totalum. Never report success for a
      // project that was not persisted for this owner: the workspace would
      // navigate to an id its very next request cannot resolve, which is
      // exactly the "Project not found" dead end this guards against.
      if (!savedRow) {
        console.error('[totalum] launch persisted no owned row', {
          projectId: authorativeProjectId,
          ownerId: user.id,
        });
        sendError(
          res,
          503,
          'PROJECT_NOT_PERSISTED',
          'The project was created but could not be saved to your account. Please retry.'
        );
        return;
      }

      const mergedSnapshot = projectSnapshot
        ? normalizeRemoteProjectSnapshot(projectSnapshot, savedRow)
        : normalizeRemoteProjectSnapshot(null, savedRow);

      res.status(projectAlreadyStored ? 200 : 201).json({
        errors: null,
        data: {
          project: mergedSnapshot,
          projectId: authorativeProjectId,
          requestedProjectId,
          label,
          agent: {
            ...agentSnapshot,
            warnings: launchWarnings.length > 0 ? launchWarnings : undefined,
          },
          // Compatibility alias for the Mavly client.
          agentRunId: agentSnapshot.runId,
          tier,
          creditLimits,
        },
      });
    } catch (err) {
      if (sendProjectWriteFailure(res, err, 'project launch save failed')) {
        return;
      }
      console.error('[totalum] project launch failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        500,
        'LAUNCH_PROJECT_FAILED',
        'Unable to launch the project right now. Please try again.'
      );
    }
  });

  // Get single owned project metadata & sync DB record
  router.get(
    '/projects/:projectId',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      try {
        const projectId = req.ownedProject!.project_id;
        const user = req.verifiedUser!;
        const client = req.supabaseAdmin!;

        const remoteRes = await callTotalumApi<Record<string, unknown>>(
          config,
          `/projects/${encodeURIComponent(projectId)}`,
          { method: 'GET', timeoutMs: 20000 }
        );

        if (!remoteRes.ok) {
          forwardTotalumFailure(res, remoteRes);
          return;
        }

        const remoteData = remoteRes.data ?? {};
        const patch = buildProjectDbPatch(remoteData, req.ownedProject!);
        const updatedRow =
          (Object.keys(patch).length > 0
            ? await updateOwnedProjectInDb(client, projectId, user.id, patch)
            : null) ?? req.ownedProject!;

        res.json({
          errors: null,
          data: normalizeRemoteProjectSnapshot(remoteData, updatedRow),
        });
      } catch (err) {
        if (sendProjectWriteFailure(res, err, 'project read save failed')) {
          return;
        }
        console.error('[totalum] project read failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'GET_PROJECT_FAILED',
          'Unable to load the project. Please try again.'
        );
      }
    }
  );

  // Rename or update tier preference in Supabase (scoped strictly to owner_id)
  router.patch(
    '/projects/:projectId',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      try {
        const projectId = req.ownedProject!.project_id;
        const user = req.verifiedUser!;
        const client = req.supabaseAdmin!;
        const body = (req.body ?? {}) as Record<string, unknown>;

        const patch: Partial<{ label: string; default_tier: 'auto' | 'cheap' | 'normal' | 'expensive' }> = {};
        if (typeof body.label === 'string') {
          const trimmed = body.label.trim().slice(0, 80);
          if (!trimmed) {
            sendError(res, 400, 'INVALID_LABEL', 'Project name cannot be empty.');
            return;
          }
          patch.label = trimmed;
        }
        if (body.defaultTier !== undefined) {
          patch.default_tier = normalizeAgentTier(body.defaultTier);
        }

        if (Object.keys(patch).length === 0) {
          res.json({
            errors: null,
            data: sanitizeDbProjectRow(req.ownedProject!),
          });
          return;
        }

        // Keep the label in sync with Totalum; a local-only rename would drift.
        if (patch.label) {
          const remoteRes = await callTotalumApi<Record<string, unknown>>(
            config,
            `/projects/${encodeURIComponent(projectId)}`,
            {
              method: 'PATCH',
              body: { label: patch.label },
              timeoutMs: 15000,
            }
          );
          if (!remoteRes.ok) {
            forwardTotalumFailure(res, remoteRes);
            return;
          }
        }

        const updated = await updateOwnedProjectInDb(
          client,
          projectId,
          user.id,
          patch
        );
        if (!updated) {
          sendError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
          return;
        }

        res.json({ errors: null, data: sanitizeDbProjectRow(updated) });
      } catch (err) {
        if (sendProjectWriteFailure(res, err, 'project update failed')) {
          return;
        }
        console.error('[totalum] project update failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'UPDATE_PROJECT_FAILED',
          'Unable to update the project. Please try again.'
        );
      }
    }
  );

  // Per-project website design system (theme, colors, typography, layout).
  router.get(
    '/projects/:projectId/design-system',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      try {
        const projectId = req.ownedProject!.project_id;
        const repo = new DesignSystemRepository(req.supabaseAdmin!);
        const result = await repo.load(projectId, req.verifiedUser!.id);
        if (!result.ok) {
          sendError(res, result.status, result.code, result.message);
          return;
        }
        res.json({
          errors: null,
          data: {
            designSystem: result.design,
            persisted: result.exists,
            ready: result.migrated,
          },
        });
      } catch (err) {
        console.error('[design-system] read failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'DESIGN_SYSTEM_READ_FAILED', 'Unable to load the design system.');
      }
    }
  );

  router.put(
    '/projects/:projectId/design-system',
    requireOwnedProject,
    requireMutationAllowance,
    async (req: AuthedRequest, res) => {
      try {
        const projectId = req.ownedProject!.project_id;
        const body = (req.body ?? {}) as Record<string, unknown>;
        const rawDesign = body.designSystem !== undefined ? body.designSystem : body;
        const baseRevision =
          typeof body.baseRevision === 'number' && Number.isFinite(body.baseRevision)
            ? body.baseRevision
            : typeof body.revision === 'number' && Number.isFinite(body.revision)
              ? body.revision
              : undefined;
        const repo = new DesignSystemRepository(req.supabaseAdmin!);
        const saved = await repo.save({
          projectId,
          ownerId: req.verifiedUser!.id,
          rawDesign,
          baseRevision,
        });
        if (!saved.ok) {
          sendError(
            res,
            saved.status,
            saved.code,
            saved.message,
            saved.current ? { designSystem: saved.current } : undefined
          );
          return;
        }
        res.json({ errors: null, data: { designSystem: saved.design } });
      } catch (err) {
        console.error('[design-system] save failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'DESIGN_SYSTEM_SAVE_FAILED', 'Unable to save the design system.');
      }
    }
  );

  // Creates a short-lived signed preview session with the optimistic design
  // state, so the live preview updates before the debounced save completes.
  router.post(
    '/projects/:projectId/design-system/preview-session',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      try {
        const projectId = req.ownedProject!.project_id;
        const user = req.verifiedUser!;
        const resolved = await resolveProjectPreview({
          config,
          admin: req.supabaseAdmin ?? null,
          projectId,
          storedPreviewUrl: req.ownedProject!.preview_url,
        });
        if (!resolved.ok) {
          sendError(res, 409, resolved.code, resolved.message, resolved.details);
          return;
        }
        const baseUrl = new URL(resolved.origin);
        const basePath = resolved.basePath;
        const body = (req.body ?? {}) as Record<string, unknown>;
        const rawDesign = body.designSystem !== undefined ? body.designSystem : body;
        const parsed = parseDesignSystemInput(rawDesign, {
          projectId,
          revision: 0,
          fallback: createDefaultDesignSystem(projectId),
        });
        if (!parsed.ok) {
          sendError(
            res,
            400,
            'INVALID_DESIGN_SYSTEM',
            parsed.errors.slice(0, 3).join(' ')
          );
          return;
        }
        prunePreviewSnapshots();
        const snapshotId = randomUUID();
        previewSnapshots.set(snapshotId, {
          projectId,
          ownerId: user.id,
          design: parsed.value,
          expiresAt: Date.now() + 30 * 60 * 1000,
        });
        const token = signPreviewToken(
          {
            pid: projectId,
            base: baseUrl.origin,
            bp: basePath,
            exp: Date.now() + 30 * 60 * 1000,
          },
          config.hmacSecret
        );
        const url = buildPreviewPageUrl({
          projectId,
          token,
          proxyPath: '/api/totalum/design-preview',
          path: '/',
          snapshotId,
        });
        res.json({ errors: null, data: { url, snapshotId } });
      } catch (err) {
        console.error('[design-system] preview session failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'PREVIEW_SESSION_FAILED', 'Unable to prepare the live preview.');
      }
    }
  );

  // Send follow-up prompt to existing Totalum project agent
  router.post(
    '/projects/:projectId/agent/start',
    requireOwnedProject,
    requireEntitlement('website.generate'),
    async (req: AuthedRequest, res) => {
      try {
        const projectId = req.ownedProject!.project_id;
        const user = req.verifiedUser!;
        const client = req.supabaseAdmin!;
        const body = (req.body ?? {}) as Record<string, unknown>;

        const requestedMode =
          typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : 'agent';
        if (requestedMode !== 'agent') {
          sendError(
            res,
            400,
            'PLAN_MODE_UNAVAILABLE',
            'Plan-only mode is not supported by the Totalum build engine. Use Agent mode to run prompts.'
          );
          return;
        }

        const resumeRequested = body.resume === true;
        const operationId =
          typeof body.operationId === 'string' && body.operationId.trim()
            ? body.operationId.trim().slice(0, 120)
            : randomUUID();
        let prompt =
          typeof body.prompt === 'string' ? body.prompt.trim() : '';

        if (resumeRequested) {
          const existingOperation = await creditEngine.getGenerationOperation(
            user.id,
            operationId
          );
          if (!existingOperation) {
            sendError(
              res,
              404,
              'PAUSED_JOB_NOT_FOUND',
              'The saved job could not be found for this account.'
            );
            return;
          }
          const prepared = await creditEngine.prepareGenerationResume({
            operationId: existingOperation.id,
            userId: user.id,
          });
          if (!prepared.ok) {
            const insufficient = prepared.code === 'INSUFFICIENT_CREDITS';
            sendError(
              res,
              insufficient ? 402 : 409,
              prepared.code,
              insufficient
                ? 'You need more credits before this job can resume.'
                : prepared.message,
              {
                ...(prepared.details && typeof prepared.details === 'object'
                  ? (prepared.details as Record<string, unknown>)
                  : {}),
                jobId: existingOperation.client_operation_id,
                projectId,
              }
            );
            return;
          }
          const checkpoint = prepared.operation.checkpoint ?? {};
          const originalPrompt =
            asString(prepared.operation.metadata?.originalPrompt) ?? prompt;
          const lastMessage =
            asString(checkpoint.latestMessage) ??
            'the last saved checkpoint';
          prompt = [
            'Continue this Mavly task from the saved checkpoint.',
            'Do not repeat completed work and do not duplicate file operations.',
            originalPrompt ? `Original request: ${originalPrompt}` : null,
            `Last saved progress: ${lastMessage}`,
            'Continue from the next unfinished step.',
          ]
            .filter(Boolean)
            .join(' ');
        }

        if (!prompt) {
          sendError(res, 400, 'PROMPT_REQUIRED', 'Follow-up prompt is required.');
          return;
        }

        const rawAttachmentIds = Array.isArray(body.attachmentIds)
          ? body.attachmentIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          : [];
        const verifiedAttachments =
          rawAttachmentIds.length > 0
            ? getOwnedAttachments(projectId, user.id, rawAttachmentIds.slice(0, 5))
            : [];

        let effectivePrompt = prompt;
        if (verifiedAttachments.length > 0) {
          const attachmentContext = verifiedAttachments
            .map((att) => {
              const header = `[Attached file: ${att.fileName} (${att.mimeType}, ${att.size} bytes)]`;
              return att.textPreview
                ? `${header}\n\`\`\`\n${att.textPreview}\n\`\`\``
                : header;
            })
            .join('\n\n');
          effectivePrompt = `${prompt}\n\n${attachmentContext}`;
        }

        if (effectivePrompt.length > 40000) {
          sendError(
            res,
            400,
            'PROMPT_TOO_LONG',
            'Prompt (including text attachments) must be 40,000 characters or fewer.'
          );
          return;
        }

        const tier = normalizeAgentTier(
          body.tier ?? body.modelTier ?? req.ownedProject!.default_tier
        );

        // Reserve once, claim the submission once, and replay an already
        // submitted run. A retry with the same operationId can never submit
        // a second Totalum run or take a second reservation.
        const billing = await beginGenerationBilling({
          config,
          engine: creditEngine,
          userId: user.id,
          projectId,
          totalumProjectId: projectId,
          operationId,
          taskPrompt: effectivePrompt,
          isNewProject: false,
        });
        if (!billing.ok) {
          sendError(
            res,
            billing.status,
            billing.code,
            billing.message,
            billing.details
          );
          return;
        }

        if (!billing.shouldSubmit) {
          const recovered = await recoverExistingGeneration(billing, user.id);
          if (recovered?.runId) {
            res.json({
              errors: null,
              data: {
                projectId,
                status: recovered.status ?? 'init',
                runId: recovered.runId,
                tier,
                mode: 'agent',
                idempotentReplay: true,
                attachments: [],
              },
            });
            return;
          }
          if (billing.replay) {
            sendError(
              res,
              409,
              'GENERATION_ALREADY_COMPLETED',
              'That generation request was already processed. Open the project to see its result.'
            );
            return;
          }
          sendError(
            res,
            409,
            'GENERATION_SUBMISSION_PENDING',
            'A previous attempt is still being verified. Please wait a moment and retry.',
            { retryAfterSeconds: 10 }
          );
          return;
        }

        const generationOperation = billing.operation;
        if (generationOperation && !resumeRequested) {
          await creditEngine.rememberGenerationPrompt({
            operationId: generationOperation.id,
            userId: user.id,
            prompt,
          });
        }

        const remoteRes = await callTotalumApi<Record<string, unknown>>(
          config,
          `/projects/${encodeURIComponent(projectId)}/agent/start`,
          {
            method: 'POST',
            body: { prompt: effectivePrompt, tier },
            timeoutMs: 25000,
          }
        );

        if (!remoteRes.ok) {
          if (generationOperation) {
            const reason =
              remoteRes.error?.errorMessage ??
              'Agent start failed before execution';
            if (resumeRequested) {
              // A failed resume attempt returns to the safe paused checkpoint
              // instead of turning the paused job into a failure.
              await creditEngine.pauseGenerationForCredits({
                operationId: generationOperation.id,
                userId: user.id,
                checkpoint: generationOperation.checkpoint,
                reason: 'RESUME_START_FAILED',
              });
            } else {
              const rejectedBeforeStart =
                remoteRes.status >= 400 && remoteRes.status < 500;
              await failGenerationSubmission({
                engine: creditEngine,
                operation: generationOperation,
                reason,
                definitive: rejectedBeforeStart,
                config,
              });
            }
          }
          forwardTotalumFailure(res, remoteRes);
          return;
        }

        const startedData = remoteRes.data ?? {};
        const runId = asString(startedData.runId);
        const startedStatus = asString(startedData.status) ?? 'init';

        if (generationOperation) {
          await completeGenerationSubmission({
            engine: creditEngine,
            operation: generationOperation,
            runId,
            totalumProjectId: projectId,
          });
        }

        await updateOwnedProjectInDb(client, projectId, user.id, {
          default_tier: tier,
          agent_status: startedStatus,
          last_build_error: null,
        });

        appendProjectEvent(projectId, 'status_change', runId, {
          state: startedStatus,
          stage: 'queued',
          runId,
        });

        res.json({
          errors: null,
          data: {
            ...startedData,
            projectId,
            status: startedStatus,
            ...(runId ? { runId } : {}),
            tier,
            mode: 'agent',
            attachments: verifiedAttachments.map((att) => ({
              id: att.id,
              fileName: att.fileName,
              mimeType: att.mimeType,
              size: att.size,
              uploadedAt: att.uploadedAt,
            })),
          },
        });
      } catch (err) {
        if (sendProjectWriteFailure(res, err, 'agent start save failed')) {
          return;
        }
        console.error('[totalum] agent start failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'AGENT_START_FAILED',
          'Unable to start the build agent. Please try again.'
        );
      }
    }
  );

  // Manually checkpoint and pause the active job for exhausted credits.
  // The backend fetches the latest remote snapshot, so the saved progress is
  // authoritative and the modal can appear only after the checkpoint commits.
  router.post(
    '/projects/:projectId/agent/pause',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      try {
        const projectId = req.ownedProject!.project_id;
        const user = req.verifiedUser!;
        const client = req.supabaseAdmin!;
        const body = (req.body ?? {}) as Record<string, unknown>;
        const requestedJobId =
          typeof body.operationId === 'string' && body.operationId.trim()
            ? body.operationId.trim()
            : null;

        let operation = requestedJobId
          ? await creditEngine.getGenerationOperation(user.id, requestedJobId)
          : await creditEngine.getLatestGenerationOperationForProject(
              user.id,
              projectId
            );
        if (!operation) {
          sendError(
            res,
            404,
            'ACTIVE_JOB_NOT_FOUND',
            'There is no active job to pause for this project.'
          );
          return;
        }

        const snapshotResult = await fetchAndBuildAgentSnapshot(
          config,
          projectId,
          req.ownedProject!.preview_url
        );
        const snapshot = snapshotResult.ok
          ? snapshotResult.snapshot
          : getProjectSnapshot(projectId);
        const checkpoint = snapshot
          ? buildJobCheckpoint(snapshot, operation)
          : operation.checkpoint;

        const paused = await creditEngine.pauseGenerationForCredits({
          operationId: operation.id,
          userId: user.id,
          checkpoint: checkpoint ?? {},
          reason: 'INSUFFICIENT_CREDITS',
        });
        if (!paused.ok) {
          sendError(res, 409, paused.code, paused.message);
          return;
        }
        operation = paused.operation;
        await updateOwnedProjectInDb(client, projectId, user.id, {
          agent_status: 'paused_insufficient_credits',
          last_build_error: null,
        }).catch(() => undefined);
        appendProjectEvent(projectId, 'status_change', operation.totalum_run_id, {
          state: 'paused_insufficient_credits',
          stage: 'paused',
          jobId: operation.client_operation_id,
          availableCredits: paused.availableCredits,
        });
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          errors: null,
          data: {
            jobId: operation.client_operation_id,
            operationId: operation.id,
            projectId,
            state: 'paused_insufficient_credits',
            availableCredits: paused.availableCredits,
            requiredCredits: operation.reserved_credits,
            checkpointedAt: operation.checkpointed_at,
            duplicate: paused.duplicate,
          },
        });
      } catch (err) {
        if (sendProjectWriteFailure(res, err, 'agent pause save failed')) return;
        console.error('[totalum] agent pause failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'AGENT_PAUSE_FAILED',
          'Unable to save the current progress before pausing.'
        );
      }
    }
  );

  // Stops a paused or active job without deleting the project or its files.
  router.post(
    '/projects/:projectId/agent/job/stop',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      try {
        const projectId = req.ownedProject!.project_id;
        const user = req.verifiedUser!;
        const client = req.supabaseAdmin!;
        const body = (req.body ?? {}) as Record<string, unknown>;
        const requestedJobId =
          typeof body.operationId === 'string' && body.operationId.trim()
            ? body.operationId.trim()
            : null;

        const operation = requestedJobId
          ? await creditEngine.getGenerationOperation(user.id, requestedJobId)
          : await creditEngine.getLatestGenerationOperationForProject(
              user.id,
              projectId
            );
        if (!operation) {
          sendError(
            res,
            404,
            'ACTIVE_JOB_NOT_FOUND',
            'There is no job to stop for this project.'
          );
          return;
        }

        const cancelled = await creditEngine.cancelGenerationJob({
          operationId: operation.id,
          userId: user.id,
          reason: 'USER_STOPPED',
        });
        if (!cancelled.ok) {
          sendError(res, 409, cancelled.code, cancelled.message);
          return;
        }
        await updateOwnedProjectInDb(client, projectId, user.id, {
          agent_status: 'cancelled',
          last_build_error: null,
        }).catch(() => undefined);
        appendProjectEvent(projectId, 'status_change', operation.totalum_run_id, {
          state: 'cancelled',
          stage: 'cancelled',
          jobId: cancelled.operation.client_operation_id,
        });
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          errors: null,
          data: {
            jobId: cancelled.operation.client_operation_id,
            operationId: cancelled.operation.id,
            projectId,
            state: 'cancelled',
            cancelledAt: cancelled.operation.cancelled_at,
            checkpointPreserved: true,
            projectPreserved: true,
            duplicate: cancelled.duplicate,
          },
        });
      } catch (err) {
        if (sendProjectWriteFailure(res, err, 'agent stop save failed')) return;
        console.error('[totalum] agent stop failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'AGENT_STOP_FAILED',
          'Unable to stop the job safely. Please try again.'
        );
      }
    }
  );

  // Poll Totalum agent status
  router.get(
    '/projects/:projectId/agent/status',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      try {
        const projectId = req.ownedProject!.project_id;
        const user = req.verifiedUser!;
        const client = req.supabaseAdmin!;

        const remoteRes = await callTotalumApi<Record<string, unknown>>(
          config,
          `/projects/${encodeURIComponent(projectId)}/agent/status`,
          { method: 'GET', timeoutMs: 15000 }
        );

        if (!remoteRes.ok) {
          forwardTotalumFailure(res, remoteRes);
          return;
        }

        const data = remoteRes.data ?? {};
        const latestJob = await creditEngine.getLatestGenerationOperationForProject(
          user.id,
          projectId
        );
        const jobControlled =
          latestJob &&
          (latestJob.state === 'paused_insufficient_credits' ||
            latestJob.state === 'resume_pending' ||
            latestJob.state === 'cancelled')
            ? latestJob
            : null;
        let statusValue = asString(data.status);
        if (jobControlled) statusValue = jobControlled.state;
        const summary = summarizeRealtimeConversation(
          data.realtimeConversation
        );
        const isFinished = statusValue === 'done' || statusValue === 'idle';

        if (!jobControlled && (statusValue || summary.errorMessage || isFinished)) {
          await updateOwnedProjectInDb(client, projectId, user.id, {
            ...(statusValue ? { agent_status: statusValue } : {}),
            ...(summary.errorMessage
              ? { last_build_error: summary.errorMessage }
              : isFinished
                ? { last_build_error: null }
                : {}),
          });
        }

        res.json({
          errors: null,
          data: {
            ...data,
            status: statusValue ?? req.ownedProject!.agent_status,
            errorMessage: jobControlled ? null : summary.errorMessage,
            latestMessage: summary.latestMessage,
            secretsNeeded: summary.secretsNeeded,
            ...(jobControlled
              ? {
                  billingPause: {
                    jobId: jobControlled.client_operation_id,
                    operationId: jobControlled.id,
                    state: jobControlled.state,
                    availableCredits:
                      jobControlled.available_credits_at_pause ?? '0',
                    requiredCredits: jobControlled.reserved_credits,
                    reason: jobControlled.pause_reason ?? 'INSUFFICIENT_CREDITS',
                    checkpointedAt: jobControlled.checkpointed_at,
                    pausedAt: jobControlled.paused_at,
                    cancelledAt: jobControlled.cancelled_at,
                    hasCheckpoint:
                      Object.keys(jobControlled.checkpoint ?? {}).length > 0,
                  },
                }
              : {}),
          },
        });
      } catch (err) {
        if (sendProjectWriteFailure(res, err, 'agent status save failed')) {
          return;
        }
        console.error('[totalum] agent status failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'AGENT_STATUS_FAILED',
          'Unable to check the build status. Please try again.'
        );
      }
    }
  );

  // Poll Totalum live agent progress (stage, steps, changedFiles)
  router.get(
    '/projects/:projectId/agent/progress',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      try {
        const projectId = req.ownedProject!.project_id;
        const user = req.verifiedUser!;

        const remoteRes = await callTotalumApi<Record<string, unknown>>(
          config,
          `/projects/${encodeURIComponent(projectId)}/agent/progress`,
          { method: 'GET', timeoutMs: 15000 }
        );

        if (!remoteRes.ok) {
          forwardTotalumFailure(res, remoteRes);
          return;
        }

        const data = remoteRes.data ?? {};

        await settleGenerationFromSnapshot(user.id, projectId, {
          runId: asString(data.runId),
          state: asString(data.state) ?? asString(data.status) ?? '',
          creditsSpent: asNumber(data.creditsSpent),
        });

        res.json({
          errors: null,
          data: {
            ...data,
            // Compatibility alias: the spec calls the run state `state`.
            status: asString(data.state) ?? asString(data.status),
            changedFiles: Array.isArray(data.files) ? data.files : [],
          },
        });
      } catch (err) {
        console.error('[totalum] agent progress failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'AGENT_PROGRESS_FAILED',
          'Unable to check build progress. Please try again.'
        );
      }
    }
  );

  // Fetch latest snapshot + persisted event history for workspace reconnect/reload
  router.get(
    '/projects/:projectId/agent/history',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      try {
        const projectId = req.ownedProject!.project_id;
        const afterSeqRaw = Number(req.query.afterSeq ?? 0);
        const afterSeq =
          Number.isInteger(afterSeqRaw) && afterSeqRaw > 0 ? afterSeqRaw : 0;

        const result = await fetchAndBuildAgentSnapshot(
          config,
          projectId,
          req.ownedProject!.preview_url
        );

        if (!result.ok || !result.snapshot) {
          const cached = getProjectSnapshot(projectId);
          if (cached) {
            const cachedJob =
              await creditEngine.getLatestGenerationOperationForProject(
                req.verifiedUser!.id,
                projectId
              );
            res.json({
              errors: null,
              data: {
                snapshot: attachBillingPause(cached, cachedJob),
                events: getProjectEventsSince(projectId, afterSeq),
                stale: true,
              },
            });
            return;
          }
          sendError(
            res,
            result.error?.status ?? 502,
            result.error?.errorCode ?? 'AGENT_HISTORY_FAILED',
            result.error?.errorMessage ?? 'Unable to load agent history.',
            undefined,
            result.error?.retryAfterSeconds
          );
          return;
        }

        const liveSnapshot = await applyCreditPause(
          req.verifiedUser!.id,
          projectId,
          result.snapshot
        );
        diffAndRecordSnapshot(projectId, liveSnapshot);
        await settleGenerationFromSnapshot(
          req.verifiedUser!.id,
          projectId,
          liveSnapshot
        );
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          errors: null,
          data: {
            snapshot: liveSnapshot,
            events: getProjectEventsSince(projectId, afterSeq),
            stale: false,
          },
        });
      } catch (err) {
        console.error('[totalum] agent history failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'AGENT_HISTORY_FAILED',
          'Unable to load agent history.'
        );
      }
    }
  );

  // Real-time Server-Sent Events (SSE) bridge polling Totalum every 11s while active
  router.get(
    '/projects/:projectId/agent/events',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      const projectId = req.ownedProject!.project_id;
      const user = req.verifiedUser!;
      const client = req.supabaseAdmin!;
      const lastEventIdHeader = req.headers['last-event-id'];
      const afterSeqRaw = Number(
        (typeof lastEventIdHeader === 'string' ? lastEventIdHeader : undefined) ??
          req.query.afterSeq ??
          0
      );
      const afterSeq =
        Number.isInteger(afterSeqRaw) && afterSeqRaw > 0 ? afterSeqRaw : 0;

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      let closed = false;
      let pollTimer: ReturnType<typeof setTimeout> | null = null;
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

      const writeSse = (id: number | null, event: string, data: unknown) => {
        if (closed || res.writableEnded) return;
        if (id !== null) {
          res.write(`id: ${id}\n`);
        }
        res.write(`event: ${event}\n`);
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (pollTimer !== null) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
        if (heartbeatTimer !== null) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        if (!res.writableEnded) {
          res.end();
        }
      };

      req.on('close', cleanup);
      res.on('close', cleanup);

      heartbeatTimer = setInterval(() => {
        if (closed || res.writableEnded) return;
        res.write(': heartbeat\n\n');
      }, 15000);

      const syncDbState = async (
        state: string,
        errorMessage: string | null
      ) => {
        try {
          const isFinished = isTerminalAgentState(state);
          await updateOwnedProjectInDb(client, projectId, user.id, {
            agent_status: state,
            ...(errorMessage
              ? { last_build_error: errorMessage }
              : isFinished
                ? { last_build_error: null }
                : {}),
          });
        } catch {
          // Non-fatal DB sync error during SSE stream
        }
      };

      const pollOnce = async (isInitial: boolean) => {
        if (closed) return;
        const result = await fetchAndBuildAgentSnapshot(
          config,
          projectId,
          req.ownedProject!.preview_url
        );
        if (closed) return;

        if (!result.ok || !result.snapshot) {
          const errInfo = result.error;
          writeSse(null, 'error', {
            errorCode: errInfo?.errorCode ?? 'AGENT_POLL_ERROR',
            errorMessage:
              errInfo?.errorMessage ?? 'Unable to reach Totalum agent status.',
            retryAfterSeconds: errInfo?.retryAfterSeconds ?? null,
          });
          if (errInfo?.status === 401 || errInfo?.status === 403) {
            cleanup();
            return;
          }
          const delayMs =
            errInfo?.retryAfterSeconds && errInfo.retryAfterSeconds > 0
              ? errInfo.retryAfterSeconds * 1000
              : 12000;
          pollTimer = setTimeout(() => void pollOnce(false), delayMs);
          return;
        }

        const snapshot = await applyCreditPause(
          user.id,
          projectId,
          result.snapshot
        );
        const emitted = diffAndRecordSnapshot(projectId, snapshot);

        if (isInitial) {
          if (afterSeq > 0) {
            const missed = getProjectEventsSince(projectId, afterSeq);
            for (const ev of missed) {
              writeSse(ev.seq, ev.type, ev);
            }
          }
          writeSse(
            emitted[emitted.length - 1]?.seq ?? null,
            'snapshot',
            { snapshot }
          );
        } else {
          for (const ev of emitted) {
            writeSse(ev.seq, ev.type, ev);
          }
        }

        await syncDbState(snapshot.state, snapshot.errorMessage);
        if (closed) return;

        const settled = await settleGenerationFromSnapshot(
          user.id,
          projectId,
          snapshot
        );
        if (settled?.ok && !settled.pending && !settled.duplicate) {
          const summaryRes = await creditEngine.readSummary(user.id);
          if (summaryRes.ok) {
            writeSse(null, 'credit', {
              summary: summaryRes.summary,
              settled: {
                charged: settled.charged,
                pending: settled.pending,
              },
            });
          }
        }
        if (closed) return;

        if (isTerminalAgentState(snapshot.state)) {
          // Keep stream open briefly or close cleanly after emitting terminal state
          cleanup();
          return;
        }

        pollTimer = setTimeout(() => void pollOnce(false), 11000);
      };

      void pollOnce(true);
    }
  );

  const ALLOWED_ATTACHMENT_MIMES = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'image/svg+xml',
    'text/plain',
    'text/markdown',
    'text/csv',
    'text/html',
    'text/css',
    'application/json',
    'application/pdf',
  ]);
  const TEXT_ATTACHMENT_MIMES = new Set([
    'text/plain',
    'text/markdown',
    'text/csv',
    'text/html',
    'text/css',
    'application/json',
    'image/svg+xml',
  ]);
  const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;

  // Upload a validated file attachment for a prompt
  router.post(
    '/projects/:projectId/attachments',
    express.json({ limit: '6mb' }),
    requireOwnedProject,
    requireEntitlement('website.generate'),
    requireMutationAllowance,
    async (req: AuthedRequest, res) => {
      try {
        const projectId = req.ownedProject!.project_id;
        const user = req.verifiedUser!;
        const body = (req.body ?? {}) as Record<string, unknown>;

        const rawName =
          typeof body.fileName === 'string' ? body.fileName.trim() : '';
        const sanitizedName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 160);
        if (!sanitizedName || sanitizedName.startsWith('.')) {
          sendError(res, 400, 'INVALID_FILE_NAME', 'A valid file name is required.');
          return;
        }

        const mimeType =
          typeof body.mimeType === 'string'
            ? body.mimeType.trim().toLowerCase()
            : '';
        if (!ALLOWED_ATTACHMENT_MIMES.has(mimeType)) {
          sendError(
            res,
            400,
            'UNSUPPORTED_FILE_TYPE',
            'Supported file types: PNG, JPG, WebP, GIF, SVG, TXT, MD, JSON, CSV, HTML, CSS, PDF.'
          );
          return;
        }

        const contentBase64 =
          typeof body.contentBase64 === 'string'
            ? body.contentBase64.replace(/^data:[^;]+;base64,/, '').trim()
            : '';
        if (!contentBase64) {
          sendError(res, 400, 'EMPTY_FILE', 'File content is required.');
          return;
        }

        const buffer = Buffer.from(contentBase64, 'base64');
        if (buffer.length === 0 || buffer.length > MAX_ATTACHMENT_BYTES) {
          sendError(
            res,
            400,
            'FILE_TOO_LARGE',
            'Attachment must be between 1 byte and 4 MB.'
          );
          return;
        }

        let textPreview: string | undefined;
        if (TEXT_ATTACHMENT_MIMES.has(mimeType)) {
          textPreview = buffer.toString('utf8').slice(0, 12000);
        }

        const saved = storeAttachment({
          projectId,
          ownerId: user.id,
          fileName: sanitizedName,
          mimeType,
          size: buffer.length,
          textPreview,
        });

        res.status(201).json({
          errors: null,
          data: {
            id: saved.id,
            fileName: saved.fileName,
            mimeType: saved.mimeType,
            size: saved.size,
            uploadedAt: saved.uploadedAt,
          },
        });
      } catch (err) {
        console.error('[totalum] attachment upload failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'ATTACHMENT_UPLOAD_FAILED',
          'Unable to upload attachment. Please try again.'
        );
      }
    }
  );

  // Remove a previously uploaded attachment
  router.delete(
    '/projects/:projectId/attachments/:attachmentId',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      const projectId = req.ownedProject!.project_id;
      const user = req.verifiedUser!;
      const attachmentId =
        typeof req.params.attachmentId === 'string'
          ? req.params.attachmentId
          : '';
      if (!attachmentId) {
        sendError(res, 400, 'INVALID_ATTACHMENT_ID', 'Attachment ID is required.');
        return;
      }
      const deleted = deleteOwnedAttachment(projectId, user.id, attachmentId);
      res.json({
        errors: null,
        data: { deleted },
      });
    }
  );

  // Check if Totalum preview worker has finished updating (handles transient 503 x-totalum-preview: updating)
  router.get(
    '/projects/:projectId/preview-status',
    requireOwnedProject,
    requireEntitlement('website.preview'),
    async (req: AuthedRequest, res) => {
      try {
        const row = req.ownedProject!;
        const queryUrl = sanitizeExternalHttpsUrl(row.preview_url);
        if (!queryUrl) {
          res.json({
            errors: null,
            data: { status: 'unavailable', httpStatus: null },
          });
          return;
        }

        const probe = await probePreviewWorkerStatus(queryUrl);
        res.json({ errors: null, data: probe });
      } catch (err) {
        console.error('[totalum] preview status probe failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'PREVIEW_PROBE_FAILED',
          'Unable to check the preview status. Please try again.'
        );
      }
    }
  );

  // Publish the owned project to production through Vercel.
  //
  // Totalum still generates the website; this route no longer calls Totalum's
  // production deploy endpoint and no longer triggers a Totalum deployment
  // charge. The existing URL and request shape are preserved so the Workspace
  // does not need a rewrite.
  router.post(
    '/projects/:projectId/deployments/deploy',
    requireOwnedProject,
    requireEntitlement('website.publish'),
    requireMutationAllowance,
    async (req: AuthedRequest, res) => {
      try {
        const row = req.ownedProject!;
        const user = req.verifiedUser!;
        const body = (req.body ?? {}) as Record<string, unknown>;
        const operationId =
          typeof body.operationId === 'string' && body.operationId.trim()
            ? body.operationId.trim().slice(0, 120)
            : randomUUID();

        const result = await buildVercelService(req).publish({
          userId: user.id,
          mavlyProjectId: row.project_id,
          totalumProjectId: row.project_id,
          label: row.label,
          operationId,
          attachSubdomain: true,
        });

        if (!result.ok) {
          sendVercelFailure(res, result);
          return;
        }

        res.status(result.duplicate ? 200 : 202).json({
          errors: null,
          data: {
            status: result.status,
            step: result.step,
            deploymentId: result.deploymentId,
            deploymentUrl: result.deploymentUrl,
            productionProjectUrl: result.productionUrl,
            duplicate: result.duplicate,
            warnings: result.warnings,
            domain: result.domain,
          },
        });
      } catch (err) {
        if (sendProjectWriteFailure(res, err, 'deployment start save failed')) {
          return;
        }
        console.error('[vercel] publish failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'DEPLOY_START_FAILED',
          'Unable to start the deployment. Please try again.'
        );
      }
    }
  );

  // Poll the authoritative Vercel deployment status. Nothing is reported as
  // published until Vercel reports the deployment READY.
  router.get(
    '/projects/:projectId/deployments/status',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.verifiedUser!;
        const projectId = req.ownedProject!.project_id;
        const result = await buildVercelService(req).refreshStatus({
          userId: user.id,
          mavlyProjectId: projectId,
        });
        if (!result.ok) {
          sendVercelFailure(res, result);
          return;
        }

        res.json({
          errors: null,
          data: {
            status: result.status,
            step: result.step,
            isDeploying: result.isDeploying,
            deploymentId: result.deploymentId,
            deploymentUrl: result.deploymentUrl,
            productionProjectUrl: result.productionUrl,
            errorMessage: result.errorMessage,
            errorDetails: result.errorMessage
              ? { message: result.errorMessage, ...(result.errorDetails ?? {}) }
              : null,
            canRollback: result.canRollback,
            lastSuccessfulDeploymentId: result.lastSuccessfulDeploymentId,
            readyAt: result.readyAt,
          },
        });
      } catch (err) {
        if (sendProjectWriteFailure(res, err, 'deployment status save failed')) {
          return;
        }
        console.error('[vercel] deployment status failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'DEPLOY_STATUS_FAILED',
          'Unable to check the deployment status. Please try again.'
        );
      }
    }
  );

  // Deployment history stays available after later failures.
  router.get(
    '/projects/:projectId/deployments',
    requireOwnedProject,
    async (req: AuthedRequest, res) => {
      try {
        const repo = new VercelRepository(req.supabaseAdmin!);
        const rows = await repo.listRecentDeployments(
          req.ownedProject!.project_id,
          20
        );
        res.json({
          errors: null,
          data: {
            deployments: rows.map((row) => ({
              id: row.id,
              operationId: row.operation_id,
              state: row.state,
              step: row.step,
              deploymentId: row.vercel_deployment_id,
              deploymentUrl: row.vercel_deployment_url,
              framework: row.framework,
              sourceSnapshotHash: row.source_snapshot_hash,
              errorMessage: row.error_message,
              isCurrentProduction: row.is_current_production,
              createdAt: row.created_at,
              readyAt: row.ready_at,
            })),
          },
        });
      } catch (err) {
        console.error('[vercel] deployment history failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'DEPLOY_HISTORY_FAILED',
          'Unable to load deployment history.'
        );
      }
    }
  );

  router.post(
    '/projects/:projectId/deployments/:vercelDeploymentId/rollback',
    requireOwnedProject,
    requireEntitlement('website.publish'),
    requireMutationAllowance,
    async (req: AuthedRequest, res) => {
      try {
        const vercelDeploymentId =
          typeof req.params.vercelDeploymentId === 'string'
            ? req.params.vercelDeploymentId.trim()
            : '';
        if (!/^[A-Za-z0-9_-]{4,120}$/.test(vercelDeploymentId)) {
          sendError(res, 400, 'INVALID_DEPLOYMENT_ID', 'Invalid deployment id.');
          return;
        }
        const result = await buildVercelService(req).rollback({
          userId: req.verifiedUser!.id,
          mavlyProjectId: req.ownedProject!.project_id,
          vercelDeploymentId,
        });
        if (!result.ok) {
          sendVercelFailure(res, result);
          return;
        }
        res.json({
          errors: null,
          data: {
            status: result.status,
            step: result.step,
            deploymentId: result.deploymentId,
            productionProjectUrl: result.productionUrl,
          },
        });
      } catch (err) {
        console.error('[vercel] rollback failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'ROLLBACK_FAILED', 'Unable to roll back the deployment.');
      }
    }
  );
  // -------------------------------------------------------------------------
  // Live V2 project data. Every route resolves the Totalum project id from the
  // verified Supabase ownership row, never from the browser path segment.
  // -------------------------------------------------------------------------

  const totalumPath = (req: AuthedRequest, suffix: string): string =>
    `/projects/${encodeURIComponent(readProjectIdFromDb(req))}${suffix}`;

  function readProjectPath(value: unknown, required: boolean): string | null {
    if (value === undefined && !required) return '';
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return required ? null : '';
    if (trimmed.length > 500) return null;
    if (
      trimmed.startsWith('/') ||
      /^[a-zA-Z]:/.test(trimmed) ||
      trimmed.includes('\\') ||
      trimmed.includes('..') ||
      trimmed.includes('\0') ||
      /%(?:2e|2f|5c|00)/i.test(trimmed)
    ) {
      return null;
    }
    const segments = trimmed.split('/');
    if (segments.some((segment) => segment === '.')) return null;
    const normalized = segments.filter(Boolean).join('/');
    return normalized || (required ? null : '');
  }

  function readRecordId(value: unknown): string | null {
    return typeof value === 'string' && value.length > 0 && value.length <= 500
      ? value
      : null;
  }

  // Signed source archives are documented on files.totalum.app. Only that
  // host is accepted so a compromised response cannot redirect the browser to
  // an arbitrary destination.
  const SOURCE_ARCHIVE_HOST = 'files.totalum.app';

  function sanitizeSourceDownloadUrl(value: unknown): URL | null {
    if (typeof value !== 'string' || value.length > 4000) return null;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password) return null;
      if (url.hostname !== SOURCE_ARCHIVE_HOST) return null;
      return url;
    } catch {
      return null;
    }
  }

  function sourceArchiveFormat(url: URL): 'tar.gz' | 'zip' | 'archive' {
    const path = url.pathname.toLowerCase();
    if (path.endsWith('.tar.gz') || path.endsWith('.tgz')) return 'tar.gz';
    if (path.endsWith('.zip')) return 'zip';
    return 'archive';
  }

  router.get(
    '/projects/:projectId/database/schema',
    requireOwnedProject,
    requireEntitlement('explorer.database'),
    requireV2Project,
    async (req: AuthedRequest, res) => {
      try {
        const env = readEnv(req.query.env);
        if (!env) {
          sendError(res, 400, 'INVALID_ENV', 'env must be "dev" or "live".');
          return;
        }
        const result = await callTotalumApi<Record<string, unknown>>(
          config,
          totalumPath(req, `/database/schema?env=${env}`),
          { method: 'GET', timeoutMs: 20000 }
        );
        if (!result.ok || !result.data) {
          forwardTotalumFailure(res, result);
          return;
        }
        res.json({ errors: null, data: result.data });
      } catch (err) {
        console.error('[totalum] database schema failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'DATABASE_SCHEMA_FAILED', 'Unable to load the database schema.');
      }
    }
  );

  router.post(
    '/projects/:projectId/database/rows',
    requireOwnedProject,
    requireEntitlement('explorer.database'),
    requireV2Project,
    async (req: AuthedRequest, res) => {
      try {
        const built = buildDatabaseBody(req.body, { requireTable: true });
        if (!built.ok) {
          sendError(res, 400, 'INVALID_QUERY', built.message);
          return;
        }
        if (!('page' in built.body)) {
          sendError(res, 400, 'INVALID_QUERY', 'A page object is required.');
          return;
        }
        const result = await callTotalumApi<Record<string, unknown>>(
          config,
          totalumPath(req, '/database/rows'),
          { method: 'POST', body: built.body, timeoutMs: 25000 }
        );
        if (!result.ok || !result.data) {
          forwardTotalumFailure(res, result);
          return;
        }
        res.json({ errors: null, data: result.data });
      } catch (err) {
        console.error('[totalum] database rows failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'DATABASE_ROWS_FAILED', 'Unable to load database records.');
      }
    }
  );

  router.post(
    '/projects/:projectId/database/records',
    requireOwnedProject,
    requireEntitlement('explorer.database'),
    requireV2Project,
    requireMutationAllowance,
    async (req: AuthedRequest, res) => {
      try {
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const built = buildDatabaseBody(raw, { requireTable: true });
        if (!built.ok) {
          sendError(res, 400, 'INVALID_RECORD', built.message);
          return;
        }
        if (!isPlainObject(raw.data)) {
          sendError(res, 400, 'INVALID_RECORD', 'data must be an object of column values.');
          return;
        }
        const result = await callTotalumApi<Record<string, unknown>>(
          config,
          totalumPath(req, '/database/records'),
          { method: 'POST', body: { ...built.body, data: raw.data }, timeoutMs: 25000 }
        );
        if (!result.ok || !result.data) {
          forwardTotalumFailure(res, result);
          return;
        }
        res.status(201).json({ errors: null, data: result.data });
      } catch (err) {
        console.error('[totalum] record insert failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'RECORD_INSERT_FAILED', 'Unable to create the record.');
      }
    }
  );

  router.patch(
    '/projects/:projectId/database/records/:recordId',
    requireOwnedProject,
    requireEntitlement('explorer.database'),
    requireV2Project,
    requireMutationAllowance,
    async (req: AuthedRequest, res) => {
      try {
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const built = buildDatabaseBody(raw, { requireTable: true });
        if (!built.ok) {
          sendError(res, 400, 'INVALID_RECORD', built.message);
          return;
        }
        if (!isPlainObject(raw.data) || Object.keys(raw.data).length === 0) {
          sendError(res, 400, 'INVALID_RECORD', 'data must name at least one column.');
          return;
        }
        const recordId = readRecordId(req.params.recordId);
        if (!recordId) {
          sendError(res, 400, 'INVALID_RECORD_ID', 'A valid record id is required.');
          return;
        }
        const result = await callTotalumApi<Record<string, unknown>>(
          config,
          totalumPath(req, `/database/records/${encodeURIComponent(recordId)}`),
          { method: 'PATCH', body: { ...built.body, data: raw.data }, timeoutMs: 25000 }
        );
        if (!result.ok || !result.data) {
          forwardTotalumFailure(res, result);
          return;
        }
        res.json({ errors: null, data: result.data });
      } catch (err) {
        console.error('[totalum] record update failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'RECORD_UPDATE_FAILED', 'Unable to update the record.');
      }
    }
  );

  router.delete(
    '/projects/:projectId/database/records/:recordId',
    requireOwnedProject,
    requireEntitlement('explorer.database'),
    requireV2Project,
    requireMutationAllowance,
    async (req: AuthedRequest, res) => {
      try {
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const env = readEnv(raw.env);
        const table = readTable(raw.table);
        if (!env || !table) {
          sendError(res, 400, 'INVALID_RECORD', 'env and table are required.');
          return;
        }
        const recordId = readRecordId(req.params.recordId);
        if (!recordId) {
          sendError(res, 400, 'INVALID_RECORD_ID', 'A valid record id is required.');
          return;
        }
        const result = await callTotalumApi<Record<string, unknown>>(
          config,
          totalumPath(req, `/database/records/${encodeURIComponent(recordId)}`),
          { method: 'DELETE', body: { env, table }, timeoutMs: 25000 }
        );
        if (!result.ok || !result.data) {
          forwardTotalumFailure(res, result);
          return;
        }
        res.json({ errors: null, data: result.data });
      } catch (err) {
        console.error('[totalum] record delete failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'RECORD_DELETE_FAILED', 'Unable to delete the record.');
      }
    }
  );

  // Domains are now served by Vercel. The legacy `/domain` shape is kept so
  // the Domains panel keeps working without a UI rewrite.
  router.get(
    '/projects/:projectId/domain',
    requireOwnedProject,
    requireEntitlement('website.publish'),
    async (req: AuthedRequest, res) => {
      try {
        const user = req.verifiedUser!;
        const projectId = req.ownedProject!.project_id;
        const service = buildVercelService(req);
        const listed = await service.listProjectDomains({
          userId: user.id,
          mavlyProjectId: projectId,
        });
        if (!listed.ok) {
          sendVercelFailure(res, listed);
          return;
        }
        const primary =
          listed.domains.find((domain) => domain.isPrimary && domain.verified) ??
          listed.domains.find((domain) => domain.verified) ??
          listed.domains.find((domain) => domain.isPrimary) ??
          listed.domains[0] ??
          null;
        res.json({ errors: null, data: toProjectDomainPayload(primary) });
      } catch (err) {
        console.error('[vercel] domain read failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'DOMAIN_READ_FAILED', 'Unable to load the domain status.');
      }
    }
  );

  const attachCustomDomainHandler = async (req: AuthedRequest, res: Response) => {
    try {
      const raw = (req.body ?? {}) as Record<string, unknown>;
      const hostname =
        typeof raw.hostname === 'string' ? raw.hostname.trim() : '';
      if (!hostname) {
        sendError(res, 400, 'INVALID_DOMAIN', 'A domain name is required.');
        return;
      }

      const result = await buildVercelService(req).attachCustomDomain({
        userId: req.verifiedUser!.id,
        mavlyProjectId: req.ownedProject!.project_id,
        hostname,
      });
      if (!result.ok) {
        const status =
          result.code === 'HOSTNAME_TAKEN'
            ? 409
            : result.code === 'PROJECT_NOT_PUBLISHED'
              ? 409
              : result.code === 'CUSTOMER_DEPLOYMENTS_DISABLED' ||
                  result.code === 'VERCEL_UNCONFIGURED'
                ? 503
                : 400;
        sendError(res, status, result.code, result.message);
        return;
      }
      res.json({
        errors: null,
        data: { ...toProjectDomainPayload(result.domain), domain: result.domain },
      });
    } catch (err) {
      console.error('[vercel] domain attach failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(res, 500, 'DOMAIN_ATTACH_FAILED', 'Unable to connect the domain.');
    }
  };

  router.put(
    '/projects/:projectId/domain',
    requireOwnedProject,
    requireEntitlement('domain.custom'),
    requireMutationAllowance,
    attachCustomDomainHandler
  );

  router.post(
    '/projects/:projectId/domains/custom',
    requireOwnedProject,
    requireEntitlement('domain.custom'),
    requireMutationAllowance,
    attachCustomDomainHandler
  );

  // Hosting overview and all domains for the project, including real Vercel
  // verification, DNS and SSL state. Token values are never included.
  router.get(
    '/projects/:projectId/domains',
    requireOwnedProject,
    requireEntitlement('website.publish'),
    async (req: AuthedRequest, res) => {
      try {
        const result = await buildVercelService(req).getDomainsOverview({
          userId: req.verifiedUser!.id,
          mavlyProjectId: req.ownedProject!.project_id,
        });
        if (!result.ok) {
          sendVercelFailure(res, result);
          return;
        }
        res.json({
          errors: null,
          data: {
            ...result.overview,
            domains: result.overview.domains,
          },
        });
      } catch (err) {
        console.error('[vercel] domain list failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'DOMAIN_LIST_FAILED', 'Unable to load the domains.');
      }
    }
  );

  // Attach the stable Mavly subdomain for this website.
  router.post(
    '/projects/:projectId/domains/subdomain',
    requireOwnedProject,
    requireEntitlement('domain.mavly_subdomain'),
    requireMutationAllowance,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.verifiedUser!;
        const projectId = req.ownedProject!.project_id;
        const repo = new VercelRepository(req.supabaseAdmin!);
        const mapping = await repo.findProjectMapping(projectId, user.id);
        if (!mapping) {
          sendError(
            res,
            409,
            'PROJECT_NOT_PUBLISHED',
            'Publish the website before you add its subdomain.'
          );
          return;
        }
        const result = await buildVercelService(req).attachMavlySubdomain({
          userId: user.id,
          mavlyProjectId: projectId,
          mapping,
        });
        if (!result.ok) {
          const status =
            result.code === 'HOSTNAME_TAKEN'
              ? 409
              : result.code === 'CUSTOMER_DEPLOYMENTS_DISABLED' ||
                  result.code === 'VERCEL_UNCONFIGURED'
                ? 503
                : 400;
          sendError(res, status, result.code, result.message);
          return;
        }
        res.json({
          errors: null,
          data: { ...toProjectDomainPayload(result.domain), domain: result.domain },
        });
      } catch (err) {
        console.error('[vercel] subdomain attach failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'DOMAIN_ATTACH_FAILED', 'Unable to connect the subdomain.');
      }
    }
  );

  router.post(
    '/projects/:projectId/domains/:hostname/verify',
    requireOwnedProject,
    requireEntitlement('website.publish'),
    requireMutationAllowance,
    async (req: AuthedRequest, res) => {
      try {
        const hostname =
          typeof req.params.hostname === 'string'
            ? req.params.hostname.trim().toLowerCase()
            : '';
        if (!hostname) {
          sendError(res, 400, 'INVALID_DOMAIN', 'A domain name is required.');
          return;
        }
        const result = await buildVercelService(req).refreshDomain({
          userId: req.verifiedUser!.id,
          mavlyProjectId: req.ownedProject!.project_id,
          hostname,
        });
        if (!result.ok) {
          sendVercelFailure(res, result);
          return;
        }
        res.json({ errors: null, data: toProjectDomainPayload(result.domain) });
      } catch (err) {
        console.error('[vercel] domain verify failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'DOMAIN_VERIFY_FAILED', 'Unable to verify the domain.');
      }
    }
  );

  router.delete(
    '/projects/:projectId/domains/:hostname',
    requireOwnedProject,
    requireEntitlement('domain.custom'),
    requireMutationAllowance,
    async (req: AuthedRequest, res) => {
      try {
        const hostname =
          typeof req.params.hostname === 'string'
            ? req.params.hostname.trim().toLowerCase()
            : '';
        const result = await buildVercelService(req).removeDomain({
          userId: req.verifiedUser!.id,
          mavlyProjectId: req.ownedProject!.project_id,
          hostname,
        });
        if (!result.ok) {
          sendVercelFailure(res, result);
          return;
        }
        res.json({ errors: null, data: { removed: true } });
      } catch (err) {
        console.error('[vercel] domain remove failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'DOMAIN_REMOVE_FAILED', 'Unable to remove the domain.');
      }
    }
  );

  router.get(
    '/projects/:projectId/analytics',
    requireOwnedProject,
    requireV2Project,
    async (req: AuthedRequest, res) => {
      try {
        const params = new URLSearchParams();
        const metricRaw = typeof req.query.metric === 'string' ? req.query.metric : '';
        if (metricRaw) {
          const requested = metricRaw
            .split(',')
            .map((m) => m.trim())
            .filter(Boolean);
          if (requested.length > 4) {
            sendError(res, 400, 'INVALID_METRIC', 'At most 4 metrics can be requested at once.');
            return;
          }
          if (requested.length === 0 || requested.some((m) => !ANALYTICS_METRICS.has(m))) {
            sendError(res, 400, 'INVALID_METRIC', 'metric contains no supported value.');
            return;
          }
          params.set('metric', requested.join(','));
        }
        if (typeof req.query.dimension === 'string' && req.query.dimension) {
          if (!ANALYTICS_DIMENSIONS.has(req.query.dimension)) {
            sendError(res, 400, 'INVALID_DIMENSION', 'Unsupported analytics dimension.');
            return;
          }
          params.set('dimension', req.query.dimension);
        }
        if (typeof req.query.granularity === 'string' && req.query.granularity) {
          const allowed = new Set(['minute', 'hour', 'day']);
          if (!allowed.has(req.query.granularity)) {
            sendError(res, 400, 'INVALID_GRANULARITY', 'granularity must be minute, hour or day.');
            return;
          }
          params.set('granularity', req.query.granularity);
        }
        if (typeof req.query.env === 'string' && req.query.env) {
          if (req.query.env !== 'dev' && req.query.env !== 'live') {
            sendError(res, 400, 'INVALID_ENV', 'env must be dev or live.');
            return;
          }
          params.set('env', req.query.env);
        }
        for (const key of ['from', 'to'] as const) {
          const value = req.query[key];
          if (value === undefined) continue;
          const iso = readIsoDate(value);
          if (!iso) {
            sendError(res, 400, 'INVALID_DATE_RANGE', `${key} must be an ISO 8601 date.`);
            return;
          }
          params.set(key, iso);
        }
        if (typeof req.query.limit === 'string' && req.query.limit) {
          const limit = Number(req.query.limit);
          if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
            sendError(res, 400, 'INVALID_LIMIT', 'limit must be between 1 and 100.');
            return;
          }
          params.set('limit', String(limit));
        }
        if (typeof req.query.bots === 'string' && req.query.bots) {
          const allowed = new Set(['exclude', 'include', 'only']);
          if (!allowed.has(req.query.bots)) {
            sendError(res, 400, 'INVALID_BOTS_FILTER', 'bots must be exclude, include or only.');
            return;
          }
          params.set('bots', req.query.bots);
        }

        const query = params.toString();
        const result = await callTotalumApi<Record<string, unknown>>(
          config,
          totalumPath(req, `/analytics/site${query ? `?${query}` : ''}`),
          { method: 'GET', timeoutMs: 25000 }
        );
        if (!result.ok || !result.data) {
          forwardTotalumFailure(res, result);
          return;
        }
        res.json({ errors: null, data: result.data });
      } catch (err) {
        console.error('[totalum] analytics failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'ANALYTICS_FAILED', 'Unable to load site analytics.');
      }
    }
  );

  router.get(
    '/projects/:projectId/usage',
    requireOwnedProject,
    requireV2Project,
    async (req: AuthedRequest, res) => {
      try {
        const from = readIsoDate(req.query.from);
        const to = readIsoDate(req.query.to);
        if (!from || !to) {
          sendError(res, 400, 'INVALID_DATE_RANGE', 'from and to ISO 8601 dates are required.');
          return;
        }
        const params = new URLSearchParams({ from, to });
        if (typeof req.query.groupBy === 'string' && req.query.groupBy) {
          if (req.query.groupBy !== 'day' && req.query.groupBy !== 'month') {
            sendError(res, 400, 'INVALID_GROUP_BY', 'groupBy must be day or month.');
            return;
          }
          params.set('groupBy', req.query.groupBy);
        }
        if (typeof req.query.env === 'string' && req.query.env) {
          const allowed = new Set(['dev', 'live', 'all']);
          if (!allowed.has(req.query.env)) {
            sendError(res, 400, 'INVALID_ENV', 'env must be dev, live or all.');
            return;
          }
          params.set('env', req.query.env);
        }
        const result = await callTotalumApi<Record<string, unknown>>(
          config,
          totalumPath(req, `/usage?${params.toString()}`),
          { method: 'GET', timeoutMs: 25000 }
        );
        if (!result.ok || !result.data) {
          forwardTotalumFailure(res, result);
          return;
        }
        res.json({ errors: null, data: result.data });
      } catch (err) {
        console.error('[totalum] usage failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'USAGE_FAILED', 'Unable to load usage information.');
      }
    }
  );

  router.get(
    '/projects/:projectId/files/tree',
    requireOwnedProject,
    requireEntitlement('explorer.code'),
    requireV2Project,
    async (req: AuthedRequest, res) => {
      try {
        const params = new URLSearchParams();
        if (req.query.path !== undefined) {
          const path = readProjectPath(req.query.path, false);
          if (path === null) {
            sendError(res, 400, 'INVALID_PATH', 'path must be a relative project path.');
            return;
          }
          if (path) params.set('path', path);
        }
        for (const [key, max] of [['limit', 5000], ['offset', 100000]] as const) {
          if (req.query[key] === undefined) continue;
          const value = Number(req.query[key]);
          if (!Number.isInteger(value) || value < 0 || value > max) {
            sendError(res, 400, 'INVALID_PAGING', `${key} is out of range.`);
            return;
          }
          params.set(key, String(value));
        }
        const query = params.toString();
        const result = await callTotalumApi<Record<string, unknown>>(
          config,
          totalumPath(req, `/files/tree${query ? `?${query}` : ''}`),
          { method: 'GET', timeoutMs: 25000 }
        );
        if (!result.ok || !result.data) {
          forwardTotalumFailure(res, result);
          return;
        }
        res.json({ errors: null, data: result.data });
      } catch (err) {
        console.error('[totalum] file tree failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'FILE_TREE_FAILED', 'Unable to load the project files.');
      }
    }
  );

  const readFileContent = async (req: AuthedRequest, res: Response) => {
    try {
      const path = readProjectPath(req.query.path, true);
      if (!path) {
        sendError(res, 400, 'INVALID_PATH', 'A valid relative file path is required.');
        return;
      }
      const result = await callTotalumApi<Record<string, unknown>>(
        config,
        totalumPath(req, `/files/content?path=${encodeURIComponent(path)}`),
        { method: 'GET', timeoutMs: 25000 }
      );
      if (!result.ok || !result.data) {
        forwardTotalumFailure(res, result);
        return;
      }
      res.json({ errors: null, data: result.data });
    } catch (err) {
      console.error('[totalum] file read failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(res, 500, 'FILE_READ_FAILED', 'Unable to read the file.');
    }
  };

  router.get(
    '/projects/:projectId/files/content',
    requireOwnedProject,
    requireEntitlement('explorer.code'),
    requireV2Project,
    readFileContent
  );

  // Kept for older clients; both map to Totalum's /files/content endpoint.
  router.get(
    '/projects/:projectId/files/read',
    requireOwnedProject,
    requireEntitlement('explorer.code'),
    requireV2Project,
    readFileContent
  );

  router.get(
    '/projects/:projectId/source-code/download',
    requireOwnedProject,
    requireEntitlement('source_code.export'),
    requireV2Project,
    requireMutationAllowance,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.verifiedUser!;
        const projectId = req.ownedProject!.project_id;
        const fixedContext = {
          userId: user.id,
          projectId,
          totalumProjectId: projectId,
          actionKey: 'source-code-export',
          priceKeys: ['source-code-export', 'source-code', 'export', 'download'],
          operationId: randomUUID(),
        };
        const billing = await beginFixedAction(
          config,
          creditEngine,
          fixedContext
        );
        if (!billing.ok) {
          sendError(res, billing.status, billing.code, billing.message);
          return;
        }

        const result = await callTotalumApi<{
          filesCount?: unknown;
          lastCommitSha?: unknown;
          downloadUrl?: unknown;
        }>(config, totalumPath(req, '/source-code'), {
          method: 'GET',
          timeoutMs: 30000,
        });
        if (!result.ok || !result.data) {
          await abortFixedAction(creditEngine, fixedContext, billing.reservation, {
            status: result.status,
          });
          forwardTotalumFailure(res, result);
          return;
        }

        const url = sanitizeSourceDownloadUrl(result.data.downloadUrl);
        if (!url) {
          sendError(
            res,
            502,
            'INVALID_DOWNLOAD_URL',
            'Totalum did not return a valid source archive link.'
          );
          return;
        }

        await completeFixedAction(
          creditEngine,
          fixedContext,
          billing.reservation,
          result.data,
          `Source archive export of ${projectId}`
        );

        const filesCount =
          typeof result.data.filesCount === 'number' &&
          Number.isFinite(result.data.filesCount) &&
          result.data.filesCount >= 0
            ? result.data.filesCount
            : null;
        const lastCommitSha =
          typeof result.data.lastCommitSha === 'string'
            ? result.data.lastCommitSha
            : null;

        // The signed URL is handed to the browser but never stored or logged.
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          errors: null,
          data: {
            filesCount,
            lastCommitSha,
            downloadUrl: url.toString(),
            format: sourceArchiveFormat(url),
          },
        });
      } catch (err) {
        console.error('[totalum] source archive failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(
          res,
          500,
          'SOURCE_ARCHIVE_FAILED',
          'Unable to prepare the source archive.'
        );
      }
    }
  );

  router.get(
    '/projects/:projectId/settings',
    requireOwnedProject,
    requireV2Project,
    async (req: AuthedRequest, res) => {
      res.json({ errors: null, data: req.totalumProject ?? {} });
    }
  );

  router.patch(
    '/projects/:projectId/settings',
    requireOwnedProject,
    requireV2Project,
    requireMutationAllowance,
    async (req: AuthedRequest, res) => {
      try {
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const patch: Record<string, unknown> = {};
        if (raw.label !== undefined) {
          if (typeof raw.label !== 'string' || !raw.label.trim() || raw.label.trim().length > 80) {
            sendError(res, 400, 'INVALID_LABEL', 'label must be 1-80 characters.');
            return;
          }
          patch.label = raw.label.trim();
        }
        if (raw.description !== undefined) {
          if (raw.description !== null && typeof raw.description !== 'string') {
            sendError(res, 400, 'INVALID_DESCRIPTION', 'description must be a string or null.');
            return;
          }
          if (typeof raw.description === 'string' && raw.description.length > 500) {
            sendError(res, 400, 'INVALID_DESCRIPTION', 'description must be at most 500 characters.');
            return;
          }
          patch.description = raw.description;
        }
        if (Object.keys(patch).length === 0) {
          sendError(res, 400, 'NO_CHANGES', 'Provide label or description to update.');
          return;
        }
        const result = await callTotalumApi<Record<string, unknown>>(
          config,
          totalumPath(req, ''),
          { method: 'PATCH', body: patch, timeoutMs: 20000 }
        );
        if (!result.ok || !result.data) {
          forwardTotalumFailure(res, result);
          return;
        }
        const dbPatch: { label?: string; description?: string | null } = {};
        if (typeof patch.label === 'string') dbPatch.label = patch.label;
        if ('description' in patch) dbPatch.description = patch.description as string | null;
        try {
          await updateOwnedProjectInDb(
            req.supabaseAdmin!,
            readProjectIdFromDb(req),
            req.verifiedUser!.id,
            dbPatch
          );
        } catch (dbErr) {
          console.error('[totalum] settings saved remotely but local sync failed:', {
            error: dbErr instanceof Error ? dbErr.message : String(dbErr),
          });
        }
        res.json({ errors: null, data: result.data });
      } catch (err) {
        console.error('[totalum] settings update failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'SETTINGS_UPDATE_FAILED', 'Unable to save project settings.');
      }
    }
  );

  router.get(
    '/projects/:projectId/state',
    requireOwnedProject,
    requireV2Project,
    async (req: AuthedRequest, res) => {
      try {
        const result = await callTotalumApi<Record<string, unknown>>(
          config,
          totalumPath(req, '/state'),
          { method: 'GET', timeoutMs: 20000 }
        );
        if (!result.ok || !result.data) {
          forwardTotalumFailure(res, result);
          return;
        }
        res.json({ errors: null, data: result.data });
      } catch (err) {
        console.error('[totalum] project state failed:', {
          error: err instanceof Error ? err.message : String(err),
        });
        sendError(res, 500, 'PROJECT_STATE_FAILED', 'Unable to load the project state.');
      }
    }
  );

  return router;
}
