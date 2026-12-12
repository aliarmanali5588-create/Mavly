import type { AdminSession } from './adminData';

export type AdminReportingPeriodId = '7d' | '30d' | '3m' | '6m' | '1y';

export interface AdminOverviewPeriod {
  id: AdminReportingPeriodId;
  label: string;
  comparisonLabel: string;
  from: string;
  to: string;
  bucketCount: number;
  bucketSeconds: number;
  bucketLabels: string[];
}

export interface AdminRevenueCurrencyMetrics {
  gross: number;
  refunds: number;
  net: number;
  successfulTx: number;
  failedOrRefundedTx: number;
}

export interface AdminRevenueSeriesPoint {
  dateLabel: string;
  usdGross: number;
  usdRefunds: number;
  usdNet: number;
  inrGross: number;
  inrRefunds: number;
  inrNet: number;
}

export interface AdminRevenueSection {
  available: boolean;
  seriesAvailable: boolean;
  reason?: string;
  usd: AdminRevenueCurrencyMetrics;
  inr: AdminRevenueCurrencyMetrics;
  previousUsd: AdminRevenueCurrencyMetrics;
  previousInr: AdminRevenueCurrencyMetrics;
  series: AdminRevenueSeriesPoint[];
}

export interface AdminUserGrowthPoint {
  dateLabel: string;
  newUsers: number;
  prevPeriodUsers: number;
}

export interface AdminUsersSection {
  available: boolean;
  seriesAvailable: boolean;
  reason?: string;
  total: number;
  newUsers: number;
  previousNewUsers: number;
  deltaPercent: string;
  series: AdminUserGrowthPoint[];
}

export interface AdminPlanItem {
  plan: 'Free' | 'Starter' | 'Pro' | 'Agency' | 'Custom' | string;
  count: number;
  percent: number;
}

export interface AdminPlansSection {
  available: boolean;
  reason?: string;
  total: number;
  items: AdminPlanItem[];
  paidCount: number;
  paidDeltaPercent: string;
}

export interface AdminProjectsSection {
  available: boolean;
  reason?: string;
  total: number;
  createdInPeriod: number;
  byAgentStatus: Record<string, number>;
}

export interface AdminOverviewResponse {
  period: AdminOverviewPeriod;
  revenue: AdminRevenueSection;
  users: AdminUsersSection;
  plans: AdminPlansSection;
  projects: AdminProjectsSection;
}

export class AdminApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AdminApiError';
    this.status = status;
    this.code = code;
  }
}

export interface AdminRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

export async function requestAdminJson<T>(
  path: string,
  accessToken: string,
  options: AdminRequestOptions = {}
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body:
      options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  const errors =
    payload && typeof payload === 'object'
      ? (payload as { errors?: { errorCode?: unknown; errorMessage?: unknown } })
          .errors
      : undefined;

  if (!response.ok) {
    throw new AdminApiError(
      response.status,
      typeof errors?.errorCode === 'string'
        ? errors.errorCode
        : 'ADMIN_API_ERROR',
      typeof errors?.errorMessage === 'string'
        ? errors.errorMessage
        : 'The admin service could not complete the request.'
    );
  }

  const data =
    payload && typeof payload === 'object'
      ? (payload as { data?: unknown }).data
      : null;

  if (data === null || data === undefined) {
    throw new AdminApiError(
      response.status,
      'ADMIN_API_EMPTY',
      'The admin service returned an empty response.'
    );
  }

  return data as T;
}

export async function fetchAdminJson<T>(
  path: string,
  accessToken: string,
  signal?: AbortSignal
): Promise<T> {
  return requestAdminJson<T>(path, accessToken, { signal });
}

export async function fetchAdminSession(
  accessToken: string,
  signal?: AbortSignal
): Promise<{ admin: AdminSession; authorizedEmail: string }> {
  return fetchAdminJson<{ admin: AdminSession; authorizedEmail: string }>(
    '/api/admin/session',
    accessToken,
    signal
  );
}

export async function fetchAdminOverview(
  accessToken: string,
  period: AdminReportingPeriodId,
  signal?: AbortSignal
): Promise<AdminOverviewResponse> {
  const query = new URLSearchParams({ period });
  return fetchAdminJson<AdminOverviewResponse>(
    `/api/admin/overview?${query.toString()}`,
    accessToken,
    signal
  );
}

const ADMIN_PERIOD_STORAGE_KEY = 'mavly_admin_reporting_period';

const VALID_PERIODS: readonly AdminReportingPeriodId[] = [
  '7d',
  '30d',
  '3m',
  '6m',
  '1y',
];

export function isAdminReportingPeriodId(
  value: unknown
): value is AdminReportingPeriodId {
  return (
    typeof value === 'string' &&
    (VALID_PERIODS as readonly string[]).includes(value)
  );
}

export function readStoredAdminPeriod(): AdminReportingPeriodId {
  if (typeof window === 'undefined') return '30d';
  try {
    const stored = window.localStorage.getItem(ADMIN_PERIOD_STORAGE_KEY);
    return isAdminReportingPeriodId(stored) ? stored : '30d';
  } catch {
    return '30d';
  }
}

export function storeAdminPeriod(period: AdminReportingPeriodId): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ADMIN_PERIOD_STORAGE_KEY, period);
  } catch {
    // Private browsing / disabled storage: the in-memory selection still works.
  }
}
