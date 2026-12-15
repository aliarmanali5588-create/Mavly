import { requestTotalumApi } from './totalumApi';

export interface MavlyNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
  metadata?: Record<string, unknown>;
}

export async function fetchNotifications(
  accessToken: string | null
): Promise<MavlyNotification[]> {
  if (!accessToken) return [];
  const data = await requestTotalumApi<{ notifications: MavlyNotification[] }>(
    '/api/notifications',
    accessToken
  );
  return Array.isArray(data.notifications) ? data.notifications : [];
}

export async function markNotificationRead(
  accessToken: string | null,
  id: string
): Promise<void> {
  if (!accessToken) return;
  await requestTotalumApi<{ read: boolean }>(
    `/api/notifications/${encodeURIComponent(id)}/read`,
    accessToken,
    { method: 'POST' }
  );
}
