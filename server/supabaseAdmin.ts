import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Request } from 'express';
import {
  computeOwnershipHmac,
  DEFAULT_CONSERVATIVE_CREDIT_LIMITS,
  isServiceRoleKey,
  sanitizeExternalHttpsUrl,
  verifyOwnershipHmac,
  type AgentTier,
  type CreditLimits,
  type ServerConfig,
} from './config.ts';

export interface VerifiedSupabaseUser {
  id: string;
  email: string;
}

export interface TotalumProjectRecord {
  id: string;
  project_id: string;
  requested_project_id: string | null;
  owner_id: string;
  owner_email: string;
  ownership_hmac: string;
  label: string;
  description: string | null;
  default_tier: AgentTier;
  credit_limits: CreditLimits;
  agent_status: string;
  preview_url: string | null;
  production_url: string | null;
  deployment_status: string;
  last_build_error: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * A recognized PostgREST/Postgres failure on a totalum_projects write.
 * `publicMessage` is safe to return to the browser; the Postgres message,
 * details and hint stay in server logs.
 */
export class SupabaseProjectWriteError extends Error {
  readonly dbCode: string | null;
  readonly status: number;
  readonly errorCode: string;
  readonly publicMessage: string;
  readonly details: string | null;

  constructor(options: {
    dbCode: string | null;
    status: number;
    errorCode: string;
    publicMessage: string;
    details: string | null;
  }) {
    super(`totalum_projects write failed (${options.errorCode})`);
    this.name = 'SupabaseProjectWriteError';
    this.dbCode = options.dbCode;
    this.status = options.status;
    this.errorCode = options.errorCode;
    this.publicMessage = options.publicMessage;
    this.details = options.details;
  }
}

interface PostgrestLikeError {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

/**
 * Totalum's `productionProjectUrl` is a bare host while other URL fields carry
 * the scheme. Accept both, then apply the https/private-host guard.
 */
function normalizeRemoteUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return sanitizeExternalHttpsUrl(trimmed);
  return sanitizeExternalHttpsUrl(`https://${trimmed.replace(/^\/+/, '')}`);
}

function normalizeRemotePreviewUrl(
  remote: Record<string, unknown>
): string | null {
  const preview =
    remote.preview && typeof remote.preview === 'object'
      ? (remote.preview as Record<string, unknown>)
      : null;
  return (
    normalizeRemoteUrl(remote.temporalDevelopmentProjectUrl) ??
    normalizeRemoteUrl(preview?.url)
  );
}

function normalizeRemoteProductionUrl(
  remote: Record<string, unknown>
): string | null {
  return normalizeRemoteUrl(remote.productionProjectUrl);
}

function clientOptions(accessToken?: string) {
  return {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    ...(accessToken
      ? { global: { headers: { Authorization: `Bearer ${accessToken}` } } }
      : {}),
  };
}

let cachedAdminClient: SupabaseClient | null = null;
let cachedAdminSignature = '';

let cachedAuthClient: SupabaseClient | null = null;
let cachedAuthSignature = '';

let cachedPublicClient: SupabaseClient | null = null;
let cachedPublicSignature = '';

/**
 * Service-role client: bypasses RLS, so every query that uses it must filter
 * by owner_id explicitly. It is only created when the configured key really is
 * a service-role/secret key — an anon key here would silently downgrade every
 * write to the `anon` role and RLS would reject it.
 */
export function getSupabaseAdminClient(config: ServerConfig): {
  client: SupabaseClient | null;
  missing: string[];
} {
  const missing: string[] = [];
  if (!config.supabaseUrl) missing.push('SUPABASE_URL');
  if (!isServiceRoleKey(config.supabaseServiceRoleKey)) {
    missing.push('SUPABASE_SERVICE_ROLE_KEY');
  }

  if (missing.length > 0) {
    return { client: null, missing };
  }

  const nextSig = `${config.supabaseUrl}::${config.supabaseServiceRoleKey}`;
  if (!cachedAdminClient || cachedAdminSignature !== nextSig) {
    cachedAdminClient = createClient(
      config.supabaseUrl,
      config.supabaseServiceRoleKey,
      clientOptions()
    );
    cachedAdminSignature = nextSig;
  }

  return { client: cachedAdminClient, missing: [] };
}

/**
 * Plain key-only client used to validate a bearer token. `auth.getUser(token)`
 * is a GoTrue call and does not touch RLS, so the public anon key is enough —
 * and it keeps session verification working when only the anon key is
 * configured server-side.
 */
export function getSupabaseAuthClient(config: ServerConfig): SupabaseClient | null {
  const key = config.supabaseAnonKey || config.supabaseServiceRoleKey;
  if (!config.supabaseUrl || !key) return null;

  const nextSig = `${config.supabaseUrl}::${key}`;
  if (!cachedAuthClient || cachedAuthSignature !== nextSig) {
    cachedAuthClient = createClient(config.supabaseUrl, key, clientOptions());
    cachedAuthSignature = nextSig;
  }

  return cachedAuthClient;
}

/**
 * Anonymous client for public, unauthenticated RPCs (for example referral
 * click tracking). No user token is attached, so `auth.uid()` is null and RLS
 * runs as `anon`. Only security-definer functions explicitly granted to
 * `anon` are reachable.
 */
export function getSupabasePublicClient(
  config: ServerConfig
): SupabaseClient | null {
  const key = config.supabaseAnonKey || config.supabaseServiceRoleKey;
  if (!config.supabaseUrl || !key) return null;

  const nextSig = `${config.supabaseUrl}::${key}`;
  if (!cachedPublicClient || cachedPublicSignature !== nextSig) {
    cachedPublicClient = createClient(config.supabaseUrl, key, clientOptions());
    cachedPublicSignature = nextSig;
  }

  return cachedPublicClient;
}

/**
 * User-scoped client: forwards the verified access token so PostgREST executes
 * as the authenticated role and `auth.uid()` resolves to this user. This is
 * what makes `with check (auth.uid() = owner_id)` succeed for the row owner and
 * fail for anyone else, without trusting a user id from the request body.
 */
export function getSupabaseUserClient(
  config: ServerConfig,
  accessToken: string
): SupabaseClient | null {
  const key = config.supabaseAnonKey || config.supabaseServiceRoleKey;
  if (!config.supabaseUrl || !key || !accessToken) return null;
  return createClient(config.supabaseUrl, key, clientOptions(accessToken));
}

function classifyProjectWriteError(
  error: PostgrestLikeError,
  operation: 'insert' | 'update'
): SupabaseProjectWriteError {
  const dbCode = typeof error.code === 'string' ? error.code : null;
  const details = error.details ?? null;

  // Server-side diagnostics only; never returned to the browser.
  console.error(`[supabase] totalum_projects ${operation} failed`, {
    code: dbCode,
    message: error.message ?? null,
    details,
    hint: error.hint ?? null,
  });

  switch (dbCode) {
    case '23505':
      return new SupabaseProjectWriteError({
        dbCode,
        status: 409,
        errorCode: 'PROJECT_ID_CONFLICT',
        publicMessage: 'A project with that ID already exists.',
        details,
      });
    case '42501':
      // RLS rejected the row (or the role lacks the table privilege).
      return new SupabaseProjectWriteError({
        dbCode,
        status: 403,
        errorCode: 'PROJECT_WRITE_FORBIDDEN',
        publicMessage:
          'Your account is not permitted to save this project. Please sign in again and retry.',
        details,
      });
    case '23503':
      return new SupabaseProjectWriteError({
        dbCode,
        status: 403,
        errorCode: 'PROJECT_OWNER_INVALID',
        publicMessage:
          'Your account could not be linked to this project. Please sign in again.',
        details,
      });
    case '23514':
    case '22001':
    case '22P02':
      return new SupabaseProjectWriteError({
        dbCode,
        status: 400,
        errorCode: 'INVALID_PROJECT_DATA',
        publicMessage: 'The project details were rejected as invalid.',
        details,
      });
    default:
      return new SupabaseProjectWriteError({
        dbCode,
        status: 500,
        errorCode: 'PROJECT_STORAGE_FAILED',
        publicMessage: 'The project could not be saved. Please try again.',
        details,
      });
  }
}

export async function verifySupabaseRequestUser(
  req: Request,
  config: ServerConfig
): Promise<
  | {
      ok: true;
      user: VerifiedSupabaseUser;
      /** RLS-scoped client when the user token is forwarded, else admin. */
      client: SupabaseClient;
      accessToken: string;
      userScoped: boolean;
    }
  | { ok: false; status: number; code: string; message: string }
> {
  const authClient = getSupabaseAuthClient(config);
  if (!authClient) {
    const missing: string[] = [];
    if (!config.supabaseUrl) missing.push('SUPABASE_URL');
    if (!config.supabaseAnonKey && !config.supabaseServiceRoleKey) {
      missing.push('SUPABASE_ANON_KEY or SUPABASE_SERVICE_ROLE_KEY');
    }
    return {
      ok: false,
      status: 503,
      code: 'SUPABASE_UNCONFIGURED',
      message: `Server authentication is not configured (missing ${missing.join(
        ', '
      )}).`,
    };
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Sign in with your Mavly account to access live projects.',
    };
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Authentication token is empty.',
    };
  }

  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data?.user) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_SESSION',
      message: 'Your session is invalid or expired. Please sign in again.',
    };
  }

  const email = data.user.email?.trim() ?? '';
  if (!email) {
    return {
      ok: false,
      status: 403,
      code: 'EMAIL_REQUIRED',
      message:
        'An account email address is required to launch and own Totalum projects.',
    };
  }

  // Prefer the user-scoped client so the database — not this process — decides
  // whether the row belongs to the caller. The service-role client remains the
  // fallback for deployments that only configure a (valid) secret key.
  const userClient = getSupabaseUserClient(config, token);
  const { client: adminClient } = getSupabaseAdminClient(config);
  const client = userClient ?? adminClient;
  if (!client) {
    return {
      ok: false,
      status: 503,
      code: 'SUPABASE_UNCONFIGURED',
      message: 'Server database access is not configured.',
    };
  }

  return {
    ok: true,
    user: { id: data.user.id, email },
    client,
    accessToken: token,
    userScoped: Boolean(userClient),
  };
}

/**
 * Explicitly filter every query by owner_id as defense in depth: this is
 * required for the service-role fallback and harmless (RLS already restricts
 * them) for the user-scoped client.
 */
export async function listOwnedProjectsFromDb(
  client: SupabaseClient,
  ownerId: string,
  hmacSecret: string
): Promise<TotalumProjectRecord[]> {
  const { data, error } = await client
    .from('totalum_projects')
    .select('*')
    .eq('owner_id', ownerId)
    .order('updated_at', { ascending: false });

  if (error) {
    // A missing table used to look exactly like "this user owns nothing", so
    // every project answered PROJECT_NOT_FOUND. Surface the database fault
    // instead of reporting an empty account.
    throw new Error(
      `Supabase project list failed: ${error.message ?? 'unknown error'}${
        error.code ? ` (${error.code})` : ''
      }`
    );
  }

  const rows = (data ?? []) as TotalumProjectRecord[];
  return rows.filter((row) =>
    verifyOwnershipHmac(
      row.project_id,
      ownerId,
      row.ownership_hmac,
      hmacSecret
    )
  );
}

/**
 * Explicit owner_id lookup + HMAC verification for single-project operations.
 */
export async function getOwnedProjectFromDb(
  client: SupabaseClient,
  projectId: string,
  ownerId: string,
  hmacSecret: string
): Promise<TotalumProjectRecord | null> {
  const { data, error } = await client
    .from('totalum_projects')
    .select('*')
    .eq('project_id', projectId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (error) {
    throw new Error(`Supabase ownership lookup failed: ${error.message}`);
  }

  if (!data) return null;

  const row = data as TotalumProjectRecord;
  if (
    !verifyOwnershipHmac(
      row.project_id,
      ownerId,
      row.ownership_hmac,
      hmacSecret
    )
  ) {
    return null;
  }

  return row;
}

/**
 * Durable backfill for a project that exists in Totalum but has no
 * `totalum_projects` row yet.
 *
 * Why this exists: Totalum is the source of truth for the project itself, while
 * `totalum_projects` is Mavly's ownership mapping. When that row is missing —
 * a launch whose insert never landed, or a project created before the mapping
 * existed — every read answered PROJECT_NOT_FOUND for a project the user
 * really owned, and the workspace stayed on "Building your application...".
 *
 * This runs only after `getOwnedProjectFromDb` found nothing, and it never
 * invents ownership:
 *   * the project id must already be the one in the requested URL;
 *   * the remote project must exist and belong to the caller's Totalum account;
 *   * the row is written with owner_id from the verified JWT, never from the
 *     request, so RLS still decides whether the insert is allowed;
 *   * the HMAC is computed over that same verified owner id.
 */
export async function reconcileOwnedProjectFromRemoteDb(
  client: SupabaseClient,
  input: {
    projectId: string;
    ownerId: string;
    ownerEmail: string;
    remote: Record<string, unknown>;
    hmacSecret: string;
  }
): Promise<TotalumProjectRecord | null> {
  const label =
    typeof input.remote.label === 'string' && input.remote.label.trim()
      ? input.remote.label.trim().slice(0, 80)
      : input.projectId;
  const description =
    typeof input.remote.description === 'string' && input.remote.description.trim()
      ? input.remote.description.trim().slice(0, 500)
      : null;

  const ownershipHmac = computeOwnershipHmac(
    input.projectId,
    input.ownerId,
    input.hmacSecret
  );

  try {
    return await insertOwnedProjectToDb(client, {
      project_id: input.projectId,
      // The URL id is authoritative here; nothing was "requested" instead.
      requested_project_id: null,
      owner_id: input.ownerId,
      owner_email: input.ownerEmail,
      ownership_hmac: ownershipHmac,
      label,
      description,
      default_tier: 'auto',
      credit_limits: { ...DEFAULT_CONSERVATIVE_CREDIT_LIMITS },
      agent_status:
        typeof input.remote.agentProcessStatus === 'string'
          ? input.remote.agentProcessStatus
          : 'queued',
      preview_url: normalizeRemotePreviewUrl(input.remote),
      production_url: normalizeRemoteProductionUrl(input.remote),
      deployment_status: 'not_deployed',
      last_build_error: null,
    });
  } catch (insertErr) {
    // A concurrent request won the insert: resolve to the stored row, but only
    // when it is owned by this caller and its HMAC verifies.
    if (
      insertErr instanceof SupabaseProjectWriteError &&
      insertErr.dbCode === '23505'
    ) {
      return getOwnedProjectFromDb(
        client,
        input.projectId,
        input.ownerId,
        input.hmacSecret
      );
    }
    throw insertErr;
  }
}

export async function insertOwnedProjectToDb(
  client: SupabaseClient,
  record: {
    project_id: string;
    requested_project_id: string | null;
    owner_id: string;
    owner_email: string;
    ownership_hmac: string;
    label: string;
    description: string | null;
    default_tier: AgentTier;
    credit_limits: CreditLimits;
    agent_status: string;
    preview_url: string | null;
    production_url: string | null;
    deployment_status: string;
    last_build_error: string | null;
  }
): Promise<TotalumProjectRecord> {
  const { data, error } = await client
    .from('totalum_projects')
    .insert(record)
    .select('*')
    .single();

  if (error) {
    throw classifyProjectWriteError(error, 'insert');
  }

  return data as TotalumProjectRecord;
}

export async function updateOwnedProjectInDb(
  client: SupabaseClient,
  projectId: string,
  ownerId: string,
  patch: Partial<{
    label: string;
    description: string | null;
    default_tier: AgentTier;
    agent_status: string;
    preview_url: string | null;
    production_url: string | null;
    deployment_status: string;
    last_build_error: string | null;
  }>
): Promise<TotalumProjectRecord | null> {
  const { data, error } = await client
    .from('totalum_projects')
    .update(patch)
    .eq('project_id', projectId)
    .eq('owner_id', ownerId)
    .select('*')
    .maybeSingle();

  if (error) {
    throw classifyProjectWriteError(error, 'update');
  }

  return (data as TotalumProjectRecord | null) ?? null;
}
