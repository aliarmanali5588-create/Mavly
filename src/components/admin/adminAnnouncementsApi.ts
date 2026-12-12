import { AdminApiError, requestAdminJson } from './adminAnalyticsApi';
import type {
  AdminAnnouncementInput,
  AdminPlatformAnnouncement,
  AnnouncementStatus,
  BannerPlacement,
  BannerType,
} from './adminData';

/**
 * Browser client for /api/admin/platform-announcements.
 *
 * Mutations are only ever requested here; the Express server verifies the
 * administrator and the database re-checks is_mavly_admin().
 */

const TYPES: readonly BannerType[] = [
  'Informational',
  'Warning',
  'Maintenance',
  'Critical',
];

const PLACEMENTS: readonly BannerPlacement[] = [
  'Both',
  'Homepage',
  'Dashboard',
  'Workspace',
];

const STATUSES: readonly AnnouncementStatus[] = [
  'Draft',
  'Scheduled',
  'Active',
  'Inactive',
  'Expired',
];

interface RawAnnouncement {
  id?: unknown;
  heading?: unknown;
  message?: unknown;
  bannerType?: unknown;
  placement?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
  isActive?: unknown;
  publishedAt?: unknown;
  status?: unknown;
  revision?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function invalidResponse(): AdminApiError {
  return new AdminApiError(
    502,
    'INVALID_ANNOUNCEMENT_RESPONSE',
    'The admin service returned invalid announcement data.'
  );
}

function normalizeAnnouncement(raw: unknown): AdminPlatformAnnouncement {
  if (!raw || typeof raw !== 'object') throw invalidResponse();
  const row = raw as RawAnnouncement;

  const id = asString(row.id);
  const heading = asString(row.heading);
  const message = asString(row.message);
  const type = asString(row.bannerType);
  const placement = asString(row.placement);
  const status = asString(row.status);

  if (!id || !heading || !message) throw invalidResponse();
  if (!type || !(TYPES as readonly string[]).includes(type)) {
    throw invalidResponse();
  }
  if (!placement || !(PLACEMENTS as readonly string[]).includes(placement)) {
    throw invalidResponse();
  }
  if (!status || !(STATUSES as readonly string[]).includes(status)) {
    throw invalidResponse();
  }

  const revision =
    typeof row.revision === 'number' && Number.isFinite(row.revision)
      ? Math.max(1, Math.round(row.revision))
      : 1;

  return {
    id,
    heading,
    message,
    type: type as BannerType,
    placement: placement as BannerPlacement,
    startsAt: asString(row.startsAt),
    endsAt: asString(row.endsAt),
    isActive: row.isActive === true,
    publishedAt: asString(row.publishedAt),
    status: status as AnnouncementStatus,
    revision,
    createdAt: asString(row.createdAt),
    updatedAt: asString(row.updatedAt),
  };
}

function buildBody(input: AdminAnnouncementInput): Record<string, unknown> {
  return {
    heading: input.heading,
    message: input.message,
    bannerType: input.type,
    placement: input.placement,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    isActive: input.isActive,
    ...(input.expectedRevision !== undefined
      ? { expectedRevision: input.expectedRevision }
      : {}),
  };
}

export async function fetchAdminAnnouncements(
  accessToken: string,
  signal?: AbortSignal
): Promise<AdminPlatformAnnouncement[]> {
  const payload = await requestAdminJson<{ announcements?: unknown }>(
    '/api/admin/platform-announcements',
    accessToken,
    { signal }
  );

  if (!Array.isArray(payload.announcements)) {
    throw new AdminApiError(
      502,
      'INVALID_ANNOUNCEMENT_RESPONSE',
      'The admin service returned an incomplete announcement list.'
    );
  }

  return payload.announcements.map(normalizeAnnouncement);
}

export async function createAdminAnnouncement(
  accessToken: string,
  input: AdminAnnouncementInput
): Promise<AdminPlatformAnnouncement> {
  const payload = await requestAdminJson<{ announcement?: unknown }>(
    '/api/admin/platform-announcements',
    accessToken,
    { method: 'POST', body: buildBody(input) }
  );
  return normalizeAnnouncement(payload.announcement);
}

export async function updateAdminAnnouncement(
  accessToken: string,
  id: string,
  input: AdminAnnouncementInput
): Promise<AdminPlatformAnnouncement> {
  const payload = await requestAdminJson<{ announcement?: unknown }>(
    `/api/admin/platform-announcements/${encodeURIComponent(id)}`,
    accessToken,
    { method: 'PATCH', body: buildBody(input) }
  );
  return normalizeAnnouncement(payload.announcement);
}

export async function publishAdminAnnouncement(
  accessToken: string,
  id: string
): Promise<AdminPlatformAnnouncement> {
  const payload = await requestAdminJson<{ announcement?: unknown }>(
    `/api/admin/platform-announcements/${encodeURIComponent(id)}/publish`,
    accessToken,
    { method: 'POST' }
  );
  return normalizeAnnouncement(payload.announcement);
}

export async function deactivateAdminAnnouncement(
  accessToken: string,
  id: string
): Promise<AdminPlatformAnnouncement> {
  const payload = await requestAdminJson<{ announcement?: unknown }>(
    `/api/admin/platform-announcements/${encodeURIComponent(id)}/deactivate`,
    accessToken,
    { method: 'POST' }
  );
  return normalizeAnnouncement(payload.announcement);
}

export async function deleteAdminAnnouncement(
  accessToken: string,
  id: string
): Promise<void> {
  await requestAdminJson<{ deleted?: unknown }>(
    `/api/admin/platform-announcements/${encodeURIComponent(id)}`,
    accessToken,
    { method: 'DELETE' }
  );
}
