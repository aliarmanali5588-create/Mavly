import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Platform announcement data access.
 *
 * Reads for end users go through active_platform_announcements(), which decides
 * placement, publication, active state, schedule and per-user dismissal inside
 * the database. Admin writes go through SECURITY DEFINER functions that
 * re-verify public.is_mavly_admin(); this module never trusts a client flag.
 */

export type AnnouncementType =
  | 'Informational'
  | 'Warning'
  | 'Maintenance'
  | 'Critical';
export type AnnouncementPlacement =
  | 'Both'
  | 'Homepage'
  | 'Dashboard'
  | 'Workspace';
export type AnnouncementStatus =
  | 'Draft'
  | 'Scheduled'
  | 'Active'
  | 'Inactive'
  | 'Expired';
export type AnnouncementSurface = 'homepage' | 'dashboard' | 'workspace';

export const ANNOUNCEMENT_TYPES: readonly AnnouncementType[] = [
  'Informational',
  'Warning',
  'Maintenance',
  'Critical',
];

export const ANNOUNCEMENT_PLACEMENTS: readonly AnnouncementPlacement[] = [
  'Both',
  'Homepage',
  'Dashboard',
  'Workspace',
];

export const ANNOUNCEMENT_SURFACES: readonly AnnouncementSurface[] = [
  'homepage',
  'dashboard',
  'workspace',
];

const STATUSES: readonly AnnouncementStatus[] = [
  'Draft',
  'Scheduled',
  'Active',
  'Inactive',
  'Expired',
];

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ActivePlatformAnnouncement {
  id: string;
  heading: string;
  message: string;
  bannerType: AnnouncementType;
  placement: AnnouncementPlacement;
  startsAt: string | null;
  endsAt: string | null;
  publishedAt: string | null;
}

export interface AdminPlatformAnnouncement extends ActivePlatformAnnouncement {
  isActive: boolean;
  status: AnnouncementStatus;
  revision: number;
  createdBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AnnouncementInput {
  heading: string;
  message: string;
  bannerType: AnnouncementType;
  placement: AnnouncementPlacement;
  startsAt: string | null;
  endsAt: string | null;
  isActive: boolean;
}

export interface AnnouncementUpdateInput extends AnnouncementInput {
  expectedRevision: number | null;
}

export class AnnouncementsForbiddenError extends Error {}

export class AnnouncementsUnavailableError extends Error {}

export class AnnouncementNotFoundError extends Error {}

export class AnnouncementInvalidError extends Error {}

export class AnnouncementConflictError extends Error {}

interface PostgrestErrorLike {
  code?: string | null;
  message?: string | null;
}

function isMissingRelation(error: PostgrestErrorLike): boolean {
  const code = error.code ?? '';
  const message = (error.message ?? '').toLowerCase();
  return (
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    code === '42883' ||
    code === '42P01' ||
    message.includes('could not find the function') ||
    message.includes('could not find the table') ||
    message.includes('does not exist')
  );
}

function translateRpcError(error: PostgrestErrorLike): Error {
  const message = error.message ?? '';
  if (error.code === '42501' || /not authorized/i.test(message)) {
    return new AnnouncementsForbiddenError(
      'The database rejected admin announcement access.'
    );
  }
  if (error.code === 'P0002') {
    return new AnnouncementNotFoundError('That announcement was not found.');
  }
  if (error.code === '40001') {
    return new AnnouncementConflictError(
      'This announcement changed in another session. Reload and try again.'
    );
  }
  if (error.code === '22023') {
    return new AnnouncementInvalidError(message || 'The announcement is invalid.');
  }
  if (isMissingRelation(error)) {
    return new AnnouncementsUnavailableError(
      'The announcements data source is not installed. Apply supabase/migrations/007_platform_announcements.sql.'
    );
  }
  return new AnnouncementsUnavailableError(
    'The announcement service could not complete the request.'
  );
}

async function callAnnouncementRpc<T>(
  client: SupabaseClient,
  functionName: string,
  args: Record<string, unknown>
): Promise<T> {
  const { data, error } = await client.rpc(functionName, args);
  if (error) {
    console.error('[announcements] RPC failed', {
      functionName,
      code: error.code ?? null,
      message: error.message,
    });
    throw translateRpcError(error);
  }
  return data as T;
}

/* -------------------------------------------------------------------------- */
/* Normalization                                                              */
/* -------------------------------------------------------------------------- */

function asText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asType(value: unknown): AnnouncementType {
  const text = asText(value);
  const match = ANNOUNCEMENT_TYPES.find((candidate) => candidate === text);
  return match ?? 'Informational';
}

function asPlacement(value: unknown): AnnouncementPlacement {
  const text = asText(value);
  const match = ANNOUNCEMENT_PLACEMENTS.find((candidate) => candidate === text);
  return match ?? 'Both';
}

function asStatus(value: unknown): AnnouncementStatus {
  const text = asText(value);
  const match = STATUSES.find((candidate) => candidate === text);
  return match ?? 'Draft';
}

function asRevision(value: unknown): number {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < 1) return 1;
  return Math.round(numeric);
}

function normalizeAnnouncement(raw: unknown): AdminPlatformAnnouncement {
  if (!raw || typeof raw !== 'object') {
    throw new AnnouncementsUnavailableError(
      'The announcements service returned an invalid record.'
    );
  }

  const row = raw as Record<string, unknown>;
  const id = asText(row.id);
  const heading = asText(row.heading);
  const message = asText(row.message);
  if (!id || !heading || !message) {
    throw new AnnouncementsUnavailableError(
      'The announcements service returned an incomplete record.'
    );
  }

  return {
    id,
    heading,
    message,
    bannerType: asType(row.bannerType),
    placement: asPlacement(row.placement),
    startsAt: asText(row.startsAt),
    endsAt: asText(row.endsAt),
    publishedAt: asText(row.publishedAt),
    isActive: row.isActive === true,
    status: asStatus(row.status),
    revision: asRevision(row.revision),
    createdBy: asText(row.createdBy),
    createdAt: asText(row.createdAt),
    updatedAt: asText(row.updatedAt),
  };
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

function parseTimestamp(value: unknown, label: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') {
    throw new AnnouncementInvalidError(`${label} must be an ISO timestamp.`);
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new AnnouncementInvalidError(`${label} must be a valid date.`);
  }
  return new Date(parsed).toISOString();
}

export function parseAnnouncementInput(
  body: unknown
): { ok: true; input: AnnouncementInput } | { ok: false; message: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, message: 'A JSON announcement body is required.' };
  }

  const raw = body as Record<string, unknown>;
  const heading = typeof raw.heading === 'string' ? raw.heading.trim() : '';
  const message = typeof raw.message === 'string' ? raw.message.trim() : '';

  if (heading.length < 1 || heading.length > 160) {
    return {
      ok: false,
      message: 'Heading must be between 1 and 160 characters.',
    };
  }
  if (message.length < 1 || message.length > 2000) {
    return {
      ok: false,
      message: 'Message must be between 1 and 2000 characters.',
    };
  }

  const bannerType = asText(raw.bannerType) as AnnouncementType | null;
  if (!bannerType || !ANNOUNCEMENT_TYPES.includes(bannerType)) {
    return {
      ok: false,
      message:
        'Banner type must be Informational, Warning, Maintenance or Critical.',
    };
  }

  const placement = asText(raw.placement) as AnnouncementPlacement | null;
  if (!placement || !ANNOUNCEMENT_PLACEMENTS.includes(placement)) {
    return {
      ok: false,
      message: 'Placement must be Both, Homepage, Dashboard or Workspace.',
    };
  }

  let startsAt: string | null;
  let endsAt: string | null;
  try {
    startsAt = parseTimestamp(raw.startsAt, 'Start date');
    endsAt = parseTimestamp(raw.endsAt, 'End date');
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof Error ? err.message : 'The schedule is invalid.',
    };
  }

  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    return { ok: false, message: 'End date must be after the start date.' };
  }

  if (typeof raw.isActive !== 'boolean') {
    return { ok: false, message: 'isActive must be a boolean.' };
  }

  return {
    ok: true,
    input: {
      heading,
      message,
      bannerType,
      placement,
      startsAt,
      endsAt,
      isActive: raw.isActive,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Public reads                                                               */
/* -------------------------------------------------------------------------- */

export async function fetchActivePlatformAnnouncement(
  client: SupabaseClient,
  surface: AnnouncementSurface
): Promise<ActivePlatformAnnouncement | null> {
  const data = await callAnnouncementRpc<unknown>(
    client,
    'active_platform_announcements',
    { p_placement: surface }
  );

  if (!Array.isArray(data) || data.length === 0) return null;

  const row =
    data[0] && typeof data[0] === 'object'
      ? (data[0] as Record<string, unknown>)
      : null;
  if (!row) return null;

  const id = asText(row.id);
  const heading = asText(row.heading);
  const message = asText(row.message);
  if (!id || !heading || !message) return null;

  return {
    id,
    heading,
    message,
    bannerType: asType(row.bannerType),
    placement: asPlacement(row.placement),
    startsAt: asText(row.startsAt),
    endsAt: asText(row.endsAt),
    publishedAt: asText(row.publishedAt),
  };
}

export async function dismissPlatformAnnouncement(
  client: SupabaseClient,
  announcementId: string
): Promise<void> {
  await callAnnouncementRpc<boolean>(
    client,
    'dismiss_platform_announcement',
    { p_announcement_id: announcementId }
  );
}

/* -------------------------------------------------------------------------- */
/* Admin reads and writes                                                     */
/* -------------------------------------------------------------------------- */

export async function listPlatformAnnouncements(
  client: SupabaseClient
): Promise<AdminPlatformAnnouncement[]> {
  const data = await callAnnouncementRpc<unknown>(
    client,
    'admin_list_platform_announcements',
    {}
  );
  if (!Array.isArray(data)) {
    throw new AnnouncementsUnavailableError(
      'The announcements service returned an invalid list.'
    );
  }
  return data.map(normalizeAnnouncement);
}

export async function getPlatformAnnouncement(
  client: SupabaseClient,
  announcementId: string
): Promise<AdminPlatformAnnouncement | null> {
  const data = await callAnnouncementRpc<unknown>(
    client,
    'admin_get_platform_announcement',
    { p_id: announcementId }
  );
  if (!data || typeof data !== 'object') return null;
  return normalizeAnnouncement(data);
}

export async function createPlatformAnnouncement(
  client: SupabaseClient,
  input: AnnouncementInput
): Promise<AdminPlatformAnnouncement> {
  const data = await callAnnouncementRpc<unknown>(
    client,
    'admin_create_platform_announcement',
    {
      p_heading: input.heading,
      p_message: input.message,
      p_banner_type: input.bannerType,
      p_display_placement: input.placement,
      p_starts_at: input.startsAt,
      p_ends_at: input.endsAt,
      p_is_active: input.isActive,
    }
  );
  return normalizeAnnouncement(data);
}

export async function updatePlatformAnnouncement(
  client: SupabaseClient,
  announcementId: string,
  input: AnnouncementUpdateInput
): Promise<AdminPlatformAnnouncement> {
  const data = await callAnnouncementRpc<unknown>(
    client,
    'admin_update_platform_announcement',
    {
      p_id: announcementId,
      p_heading: input.heading,
      p_message: input.message,
      p_banner_type: input.bannerType,
      p_display_placement: input.placement,
      p_starts_at: input.startsAt,
      p_ends_at: input.endsAt,
      p_is_active: input.isActive,
      p_expected_revision: input.expectedRevision,
    }
  );
  return normalizeAnnouncement(data);
}

export async function publishPlatformAnnouncement(
  client: SupabaseClient,
  announcementId: string
): Promise<AdminPlatformAnnouncement> {
  const data = await callAnnouncementRpc<unknown>(
    client,
    'admin_publish_platform_announcement',
    { p_id: announcementId }
  );
  return normalizeAnnouncement(data);
}

export async function deactivatePlatformAnnouncement(
  client: SupabaseClient,
  announcementId: string
): Promise<AdminPlatformAnnouncement> {
  const data = await callAnnouncementRpc<unknown>(
    client,
    'admin_deactivate_platform_announcement',
    { p_id: announcementId }
  );
  return normalizeAnnouncement(data);
}

export async function deletePlatformAnnouncement(
  client: SupabaseClient,
  announcementId: string
): Promise<void> {
  await callAnnouncementRpc<unknown>(
    client,
    'admin_delete_platform_announcement',
    { p_id: announcementId }
  );
}

export function isAnnouncementId(value: string): boolean {
  return UUID_PATTERN.test(value);
}
