export type AnnouncementSurface = 'homepage' | 'dashboard' | 'workspace';
export type ActiveAnnouncementType =
  | 'Informational'
  | 'Warning'
  | 'Maintenance'
  | 'Critical';

export interface ActivePlatformAnnouncement {
  id: string;
  heading: string;
  message: string;
  bannerType: ActiveAnnouncementType;
  placement: 'Both' | 'Homepage' | 'Dashboard' | 'Workspace';
  startsAt: string | null;
  endsAt: string | null;
}

const TYPES: readonly ActiveAnnouncementType[] = [
  'Informational',
  'Warning',
  'Maintenance',
  'Critical',
];

function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeAnnouncement(raw: unknown): ActivePlatformAnnouncement | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;

  const id = asString(row.id);
  const heading = asString(row.heading);
  const message = asString(row.message);
  if (!id || !heading || !message) return null;

  const typeCandidate = asString(row.bannerType);
  const bannerType =
    typeCandidate && (TYPES as readonly string[]).includes(typeCandidate)
      ? (typeCandidate as ActiveAnnouncementType)
      : 'Informational';

  const placementCandidate = asString(row.placement);

  return {
    id,
    heading,
    message,
    bannerType,
    placement:
      placementCandidate === 'Homepage' ||
      placementCandidate === 'Dashboard' ||
      placementCandidate === 'Workspace'
        ? placementCandidate
        : 'Both',
    startsAt: asString(row.startsAt),
    endsAt: asString(row.endsAt),
  };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Reads the backend-authoritative banner for one surface. The server decides
 * publication, active state, schedule and per-user dismissal; the browser never
 * makes that decision on its own.
 */
export async function fetchActivePlatformAnnouncement(
  surface: AnnouncementSurface,
  accessToken: string | null,
  signal?: AbortSignal
): Promise<ActivePlatformAnnouncement | null> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  const response = await fetch(
    `/api/platform-announcements/active?placement=${encodeURIComponent(surface)}`,
    { headers, signal, cache: 'no-store' }
  );

  const payload = await readJson(response);
  if (!response.ok) {
    throw new Error('Announcements could not be loaded.');
  }

  const data =
    payload && typeof payload === 'object'
      ? (payload as { data?: unknown }).data
      : null;
  const announcement =
    data && typeof data === 'object'
      ? (data as { announcement?: unknown }).announcement
      : null;

  return normalizeAnnouncement(announcement);
}

/**
 * Records a per-user dismissal. Closing a banner never changes the global
 * announcement or another user's view.
 */
export async function dismissPlatformAnnouncement(
  accessToken: string,
  announcementId: string
): Promise<void> {
  const response = await fetch(
    `/api/platform-announcements/${encodeURIComponent(announcementId)}/dismiss`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (!response.ok) {
    throw new Error('The dismissal could not be saved.');
  }
}
