import { fetchAdminJson } from './adminAnalyticsApi';

export type ActivityActionType =
  | 'authentication'
  | 'user_management'
  | 'payments'
  | 'platform_controls'
  | 'security';

export const ACTIVITY_ACTION_LABELS: Record<ActivityActionType, string> = {
  authentication: 'Authentication',
  user_management: 'User Management',
  payments: 'Payments',
  platform_controls: 'Platform Controls',
  security: 'Security',
};

export interface AdminActivityEntry {
  id: string;
  adminUserId: string | null;
  adminName: string;
  adminEmail: string | null;
  actionType: ActivityActionType;
  actionLabel: string;
  targetType: string | null;
  targetId: string | null;
  targetLabel: string | null;
  details: Record<string, unknown>;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface AdminActivityListResponse {
  entries: AdminActivityEntry[];
  total: number;
  limit: number;
  offset: number;
}

export interface AdminActivityFilterOption {
  value: string;
  label: string;
  count: number;
}

export interface AdminActivityAdminOption {
  id: string;
  name: string;
  email: string | null;
  count: number;
}

export interface AdminActivityFilters {
  actionTypes: AdminActivityFilterOption[];
  admins: AdminActivityAdminOption[];
}

export interface AdminActivityQuery {
  search?: string | null;
  actionType?: string | null;
  adminId?: string | null;
  from?: string | null;
  to?: string | null;
  limit?: number;
  offset?: number;
  sort?: 'asc' | 'desc';
}

function buildQuery(params: AdminActivityQuery): string {
  const query = new URLSearchParams();
  if (params.search) query.set('search', params.search);
  if (params.actionType) query.set('actionType', params.actionType);
  if (params.adminId) query.set('adminId', params.adminId);
  if (params.from) query.set('from', params.from);
  if (params.to) query.set('to', params.to);
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  if (params.sort) query.set('sort', params.sort);
  const serialized = query.toString();
  return serialized ? `?${serialized}` : '';
}

export async function fetchAdminActivityLogs(
  accessToken: string,
  params: AdminActivityQuery = {},
  signal?: AbortSignal
): Promise<AdminActivityListResponse> {
  return fetchAdminJson<AdminActivityListResponse>(
    `/api/admin/activity-logs${buildQuery(params)}`,
    accessToken,
    signal
  );
}

export async function fetchAdminActivityLog(
  accessToken: string,
  id: string,
  signal?: AbortSignal
): Promise<AdminActivityEntry> {
  const result = await fetchAdminJson<{ entry: AdminActivityEntry }>(
    `/api/admin/activity-logs/${encodeURIComponent(id)}`,
    accessToken,
    signal
  );
  return result.entry;
}

export async function fetchAdminActivityFilters(
  accessToken: string,
  signal?: AbortSignal
): Promise<AdminActivityFilters> {
  return fetchAdminJson<AdminActivityFilters>(
    '/api/admin/activity-logs/filters',
    accessToken,
    signal
  );
}

/**
 * Records the administrator sign-out while the access token is still valid.
 * Best effort: signing out must never be blocked by an audit write.
 */
export async function recordAdminLogout(accessToken: string): Promise<void> {
  try {
    await fetch('/api/admin/session/logout', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });
  } catch {
    // Offline or expired token: sign-out still proceeds.
  }
}
