import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Admin activity log data access.
 *
 * Reads go through SECURITY DEFINER functions that re-check
 * public.is_mavly_admin(); the browser never queries the audit table directly
 * and no write endpoint exists. Search, action/admin filters, date range,
 * sorting and pagination all run in Postgres.
 */

export type ActivityActionType =
  | 'authentication'
  | 'user_management'
  | 'payments'
  | 'platform_controls'
  | 'security';

export const ACTIVITY_ACTION_TYPES: readonly ActivityActionType[] = [
  'authentication',
  'user_management',
  'payments',
  'platform_controls',
  'security',
];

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

export interface ActivityListParams {
  search: string | null;
  actionType: ActivityActionType | null;
  adminId: string | null;
  from: string | null;
  to: string | null;
  limit: number;
  offset: number;
  sort: 'asc' | 'desc';
}

export interface ActivityListResult {
  entries: AdminActivityEntry[];
  total: number;
  limit: number;
  offset: number;
}

export interface ActivityFilterOption {
  value: string;
  label: string;
  count: number;
}

export interface ActivityAdminOption {
  id: string;
  name: string;
  email: string | null;
  count: number;
}

export interface ActivityFilters {
  actionTypes: ActivityFilterOption[];
  admins: ActivityAdminOption[];
}

export class ActivityLogsForbiddenError extends Error {}
export class ActivityLogsUnavailableError extends Error {}
export class ActivityLogNotFoundError extends Error {}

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

async function callActivityRpc<T>(
  client: SupabaseClient,
  functionName: string,
  args: Record<string, unknown>
): Promise<T> {
  const { data, error } = await client.rpc(functionName, args);
  if (!error) return data as T;

  if (error.code === '42501' || /not authorized/i.test(error.message ?? '')) {
    throw new ActivityLogsForbiddenError(
      'The database rejected admin activity log access.'
    );
  }
  if (error.code === 'P0002') {
    throw new ActivityLogNotFoundError('That activity entry was not found.');
  }
  if (error.code === '22023') {
    throw new ActivityLogsUnavailableError(
      error.message || 'The activity log query was rejected as invalid.'
    );
  }
  if (isMissingRelation(error)) {
    throw new ActivityLogsUnavailableError(
      'The audit log is not installed. Apply supabase/migrations/008_admin_activity_logs.sql.'
    );
  }

  console.error('[activity-logs] RPC failed', {
    functionName,
    code: error.code ?? null,
    message: error.message,
  });
  throw new ActivityLogsUnavailableError(
    'The activity log could not be loaded from Supabase.'
  );
}

function asText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asActionType(value: unknown): ActivityActionType {
  const text = asText(value);
  const match = ACTIVITY_ACTION_TYPES.find((candidate) => candidate === text);
  return match ?? 'platform_controls';
}

function asCount(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) ? Math.max(0, Math.round(numeric)) : 0;
}

function asDetails(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

export function normalizeActivityEntry(raw: unknown): AdminActivityEntry {
  if (!raw || typeof raw !== 'object') {
    throw new ActivityLogsUnavailableError(
      'The activity log service returned an invalid record.'
    );
  }
  const row = raw as Record<string, unknown>;
  const id = asText(row.id);
  const actionLabel = asText(row.actionLabel);
  const createdAt = asText(row.createdAt);
  if (!id || !actionLabel || !createdAt) {
    throw new ActivityLogsUnavailableError(
      'The activity log service returned an incomplete record.'
    );
  }

  return {
    id,
    adminUserId: asText(row.adminUserId),
    adminName: asText(row.adminName) ?? 'Mavly System',
    adminEmail: asText(row.adminEmail),
    actionType: asActionType(row.actionType),
    actionLabel,
    targetType: asText(row.targetType),
    targetId: asText(row.targetId),
    targetLabel: asText(row.targetLabel),
    details: asDetails(row.details),
    ipAddress: asText(row.ipAddress),
    userAgent: asText(row.userAgent),
    createdAt,
  };
}

export async function listActivityLogs(
  client: SupabaseClient,
  params: ActivityListParams
): Promise<ActivityListResult> {
  const data = await callActivityRpc<unknown>(
    client,
    'admin_list_activity_logs',
    {
      p_search: params.search,
      p_action_type: params.actionType,
      p_admin_id: params.adminId,
      p_from: params.from,
      p_to: params.to,
      p_limit: params.limit,
      p_offset: params.offset,
      p_sort: params.sort,
    }
  );

  if (!data || typeof data !== 'object') {
    throw new ActivityLogsUnavailableError(
      'The activity log service returned an invalid list.'
    );
  }

  const payload = data as Record<string, unknown>;
  const entries = Array.isArray(payload.entries)
    ? payload.entries.map(normalizeActivityEntry)
    : [];

  return {
    entries,
    total: asCount(payload.total),
    limit: asCount(payload.limit) || params.limit,
    offset: asCount(payload.offset),
  };
}

export async function getActivityLog(
  client: SupabaseClient,
  id: string
): Promise<AdminActivityEntry> {
  const data = await callActivityRpc<unknown>(
    client,
    'admin_get_activity_log',
    { p_id: id }
  );
  return normalizeActivityEntry(data);
}

export async function fetchActivityFilters(
  client: SupabaseClient
): Promise<ActivityFilters> {
  const data = await callActivityRpc<unknown>(
    client,
    'admin_activity_log_filters',
    {}
  );
  if (!data || typeof data !== 'object') {
    throw new ActivityLogsUnavailableError(
      'The activity log filters are unavailable.'
    );
  }

  const payload = data as Record<string, unknown>;
  const actionTypes = Array.isArray(payload.actionTypes)
    ? payload.actionTypes
        .map((item) => {
          if (!item || typeof item !== 'object') return null;
          const row = item as Record<string, unknown>;
          const value = asText(row.value);
          const label = asText(row.label);
          if (!value || !label) return null;
          return { value, label, count: asCount(row.count) };
        })
        .filter((item): item is ActivityFilterOption => item !== null)
    : [];

  const admins = Array.isArray(payload.admins)
    ? payload.admins
        .map((item) => {
          if (!item || typeof item !== 'object') return null;
          const row = item as Record<string, unknown>;
          const id = asText(row.id);
          if (!id) return null;
          return {
            id,
            name: asText(row.name) ?? 'Administrator',
            email: asText(row.email),
            count: asCount(row.count),
          };
        })
        .filter((item): item is ActivityAdminOption => item !== null)
    : [];

  return { actionTypes, admins };
}
