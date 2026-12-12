import { Router, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.ts';
import {
  MAVLY_ADMIN_EMAIL,
  requireMavlyAdmin,
  sendAdminError,
  type AdminRequest,
} from '../adminAuth.ts';
import { recordAdminActivity } from '../audit/auditLogger.ts';

/* -------------------------------------------------------------------------- */
/* Report periods                                                             */
/* -------------------------------------------------------------------------- */

export type ReportingPeriodId = '7d' | '30d' | '3m' | '6m' | '1y';

interface PeriodDefinition {
  id: ReportingPeriodId;
  label: string;
  comparisonLabel: string;
  days: number;
  buckets: number;
}

const PERIOD_DEFINITIONS: Record<ReportingPeriodId, PeriodDefinition> = {
  '7d': {
    id: '7d',
    label: 'Last 7 Days',
    comparisonLabel: 'vs previous 7 days',
    days: 7,
    buckets: 7,
  },
  '30d': {
    id: '30d',
    label: 'Last 30 Days',
    comparisonLabel: 'vs previous 30 days',
    days: 30,
    buckets: 6,
  },
  '3m': {
    id: '3m',
    label: 'Last 3 Months',
    comparisonLabel: 'vs previous 3 months',
    days: 90,
    buckets: 6,
  },
  '6m': {
    id: '6m',
    label: 'Last 6 Months',
    comparisonLabel: 'vs previous 6 months',
    days: 180,
    buckets: 6,
  },
  '1y': {
    id: '1y',
    label: 'Last 1 Year',
    comparisonLabel: 'vs previous 12 months',
    days: 365,
    buckets: 6,
  },
};

const DAY_MS = 24 * 60 * 60 * 1000;

interface PeriodWindow extends PeriodDefinition {
  from: Date;
  to: Date;
  previousFrom: Date;
  previousTo: Date;
  bucketSeconds: number;
  bucketLabels: string[];
}

function formatBucketLabel(date: Date, days: number): string {
  if (days >= 180) {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      timeZone: 'UTC',
    }).format(date);
  }
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function resolvePeriod(raw: unknown, res: Response): PeriodWindow | null {
  const id =
    typeof raw === 'string' && raw.trim() ? raw.trim() : '30d';
  const definition = PERIOD_DEFINITIONS[id as ReportingPeriodId];
  if (!definition) {
    sendAdminError(
      res,
      400,
      'INVALID_PERIOD',
      'period must be one of 7d, 30d, 3m, 6m or 1y.'
    );
    return null;
  }

  const to = new Date();
  const from = new Date(to.getTime() - definition.days * DAY_MS);
  const previousTo = from;
  const previousFrom = new Date(from.getTime() - definition.days * DAY_MS);

  const bucketSeconds = Math.max(
    60,
    Math.ceil((to.getTime() - from.getTime()) / 1000 / definition.buckets)
  );

  const bucketLabels: string[] = [];
  for (let index = 0; index < definition.buckets; index += 1) {
    bucketLabels.push(
      formatBucketLabel(
        new Date(from.getTime() + index * bucketSeconds * 1000),
        definition.days
      )
    );
  }

  return {
    ...definition,
    from,
    to,
    previousFrom,
    previousTo,
    bucketSeconds,
    bucketLabels,
  };
}

/* -------------------------------------------------------------------------- */
/* Database/RPC helpers                                                       */
/* -------------------------------------------------------------------------- */

class AdminAnalyticsForbiddenError extends Error {}
class AdminAnalyticsUnavailableError extends Error {}

interface PostgrestErrorLike {
  code?: string | null;
  message?: string | null;
}

function isMissingFunction(error: PostgrestErrorLike): boolean {
  const code = error.code ?? '';
  const message = error.message ?? '';
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    /could not find the function|function .* does not exist/i.test(message)
  );
}

function isMissingTable(error: PostgrestErrorLike): boolean {
  const code = error.code ?? '';
  const message = error.message ?? '';
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    /could not find the table|relation .* does not exist/i.test(message)
  );
}

async function callAdminRpc<T>(
  client: SupabaseClient,
  functionName: string,
  args: Record<string, unknown>
): Promise<T> {
  const { data, error } = await client.rpc(functionName, args);
  if (!error) {
    return data as T;
  }

  if (
    error.code === '42501' ||
    /not authorized/i.test(error.message ?? '')
  ) {
    throw new AdminAnalyticsForbiddenError(
      'The database rejected admin analytics access.'
    );
  }

  if (isMissingFunction(error)) {
    throw new AdminAnalyticsUnavailableError(
      `The analytics function ${functionName} is not installed. Apply the Supabase admin migrations.`
    );
  }

  if (isMissingTable(error)) {
    throw new AdminAnalyticsUnavailableError(
      `The data source required by ${functionName} does not exist. Apply the Supabase admin migrations.`
    );
  }

  console.error('[admin-analytics] RPC failed', {
    functionName,
    code: error.code ?? null,
    message: error.message,
  });
  throw new AdminAnalyticsUnavailableError(
    `${functionName} could not be loaded from Supabase.`
  );
}

type SectionResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: string };

async function optionalSection<T>(
  promise: Promise<T>,
  label: string
): Promise<SectionResult<T>> {
  try {
    return { ok: true, data: await promise };
  } catch (err) {
    if (err instanceof AdminAnalyticsForbiddenError) throw err;
    if (err instanceof AdminAnalyticsUnavailableError) {
      return { ok: false, reason: err.message };
    }
    console.error(`[admin-analytics] ${label} failed`, {
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, reason: `${label} could not be loaded.` };
  }
}

/* -------------------------------------------------------------------------- */
/* Aggregation helpers                                                        */
/* -------------------------------------------------------------------------- */

function asNumber(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function minorToMajor(value: unknown): number {
  return Math.round(asNumber(value)) / 100;
}

function percentChange(current: number, previous: number): string {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return '—';
  if (previous === 0) {
    return current === 0 ? '0.0%' : 'New';
  }
  const change = ((current - previous) / previous) * 100;
  return `${change >= 0 ? '+' : ''}${change.toFixed(1)}%`;
}

function roundOne(value: number): number {
  return Math.round(value * 10) / 10;
}

interface RevenueCurrencyMetrics {
  gross: number;
  refunds: number;
  net: number;
  successfulTx: number;
  failedOrRefundedTx: number;
}

interface RawRevenueMetrics {
  USD?: {
    gross?: unknown;
    refunds?: unknown;
    net?: unknown;
    successfulTx?: unknown;
    failedOrRefundedTx?: unknown;
  };
  INR?: {
    gross?: unknown;
    refunds?: unknown;
    net?: unknown;
    successfulTx?: unknown;
    failedOrRefundedTx?: unknown;
  };
}

function normalizeCurrencyMetrics(
  raw: RawRevenueMetrics | null | undefined,
  currency: 'USD' | 'INR'
): RevenueCurrencyMetrics {
  const entry = raw?.[currency];
  return {
    gross: minorToMajor(entry?.gross),
    refunds: minorToMajor(entry?.refunds),
    net: minorToMajor(entry?.net),
    successfulTx: Math.round(asNumber(entry?.successfulTx)),
    failedOrRefundedTx: Math.round(asNumber(entry?.failedOrRefundedTx)),
  };
}

interface RevenueSeriesRow {
  bucket_start: string;
  currency: string;
  gross: unknown;
  refunds: unknown;
}

interface RevenueSeriesPoint {
  dateLabel: string;
  usdGross: number;
  usdRefunds: number;
  usdNet: number;
  inrGross: number;
  inrRefunds: number;
  inrNet: number;
}

function buildRevenueSeries(
  rows: RevenueSeriesRow[],
  labels: string[]
): RevenueSeriesPoint[] {
  const points: RevenueSeriesPoint[] = labels.map((dateLabel) => ({
    dateLabel,
    usdGross: 0,
    usdRefunds: 0,
    usdNet: 0,
    inrGross: 0,
    inrRefunds: 0,
    inrNet: 0,
  }));

  const bucketStarts = [...new Set(rows.map((row) => row.bucket_start))].sort();
  const indexByStart = new Map(
    bucketStarts.map((start, index) => [start, index])
  );

  for (const row of rows) {
    const index = indexByStart.get(row.bucket_start);
    if (index === undefined || index >= points.length) continue;

    const gross = minorToMajor(row.gross);
    const refunds = minorToMajor(row.refunds);
    const net = gross - refunds;

    if (row.currency === 'USD') {
      points[index]!.usdGross = gross;
      points[index]!.usdRefunds = refunds;
      points[index]!.usdNet = net;
    } else if (row.currency === 'INR') {
      points[index]!.inrGross = gross;
      points[index]!.inrRefunds = refunds;
      points[index]!.inrNet = net;
    }
  }

  return points;
}

interface UserSeriesRow {
  bucket_start: string;
  user_count: unknown;
}

interface UserGrowthPoint {
  dateLabel: string;
  newUsers: number;
  prevPeriodUsers: number;
}

function buildUserSeries(
  currentRows: UserSeriesRow[],
  previousRows: UserSeriesRow[],
  labels: string[]
): UserGrowthPoint[] {
  return labels.map((dateLabel, index) => ({
    dateLabel,
    newUsers: Math.round(asNumber(currentRows[index]?.user_count)),
    prevPeriodUsers: Math.round(asNumber(previousRows[index]?.user_count)),
  }));
}

interface RawUserMetrics {
  total?: unknown;
  new?: unknown;
}

interface RawPlanRow {
  plan?: unknown;
  account_count?: unknown;
}

interface PlanItem {
  plan: string;
  count: number;
  percent: number;
}

const PLAN_ORDER = ['Free', 'Starter', 'Pro', 'Agency', 'Custom'] as const;
const PAID_PLANS = new Set(['Starter', 'Pro', 'Agency', 'Custom']);

function buildPlanItems(rows: RawPlanRow[]): {
  total: number;
  items: PlanItem[];
  paidCount: number;
} {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const plan = typeof row.plan === 'string' ? row.plan : '';
    if (!plan) continue;
    counts.set(plan, Math.round(asNumber(row.account_count)));
  }

  const total = Array.from(counts.values()).reduce(
    (sum, count) => sum + count,
    0
  );

  const items: PlanItem[] = PLAN_ORDER.map((plan) => {
    const count = counts.get(plan) ?? 0;
    return {
      plan,
      count,
      percent: total > 0 ? roundOne((count / total) * 100) : 0,
    };
  });

  const paidCount = items
    .filter((item) => PAID_PLANS.has(item.plan))
    .reduce((sum, item) => sum + item.count, 0);

  return { total, items, paidCount };
}

/* -------------------------------------------------------------------------- */
/* Overview assembly                                                          */
/* -------------------------------------------------------------------------- */

interface RevenueSection {
  available: boolean;
  seriesAvailable: boolean;
  reason?: string;
  usd: RevenueCurrencyMetrics;
  inr: RevenueCurrencyMetrics;
  previousUsd: RevenueCurrencyMetrics;
  previousInr: RevenueCurrencyMetrics;
  series: RevenueSeriesPoint[];
}

interface UsersSection {
  available: boolean;
  seriesAvailable: boolean;
  reason?: string;
  total: number;
  newUsers: number;
  previousNewUsers: number;
  deltaPercent: string;
  series: UserGrowthPoint[];
}

interface PlansSection {
  available: boolean;
  reason?: string;
  total: number;
  items: PlanItem[];
  paidCount: number;
  paidDeltaPercent: string;
}

interface ProjectsSection {
  available: boolean;
  reason?: string;
  total: number;
  createdInPeriod: number;
  byAgentStatus: Record<string, number>;
}

const EMPTY_REVENUE: RevenueCurrencyMetrics = {
  gross: 0,
  refunds: 0,
  net: 0,
  successfulTx: 0,
  failedOrRefundedTx: 0,
};

async function buildOverview(
  client: SupabaseClient,
  period: PeriodWindow
): Promise<{
  revenue: RevenueSection;
  users: UsersSection;
  plans: PlansSection;
}> {
  const [
    revenueCurrent,
    revenuePrevious,
    revenueSeries,
    userCurrent,
    userPrevious,
    userSeriesCurrent,
    userSeriesPrevious,
    planRows,
    paidNow,
    paidPrevious,
  ] = await Promise.all([
    optionalSection(
      callAdminRpc<RawRevenueMetrics>(client, 'admin_revenue_metrics', {
        p_from: period.from.toISOString(),
        p_to: period.to.toISOString(),
      }),
      'Revenue totals'
    ),
    optionalSection(
      callAdminRpc<RawRevenueMetrics>(client, 'admin_revenue_metrics', {
        p_from: period.previousFrom.toISOString(),
        p_to: period.previousTo.toISOString(),
      }),
      'Previous revenue totals'
    ),
    optionalSection(
      callAdminRpc<RevenueSeriesRow[]>(client, 'admin_revenue_series', {
        p_from: period.from.toISOString(),
        p_to: period.to.toISOString(),
        p_bucket_seconds: period.bucketSeconds,
      }),
      'Revenue chart series'
    ),
    optionalSection(
      callAdminRpc<RawUserMetrics>(client, 'admin_user_metrics', {
        p_from: period.from.toISOString(),
        p_to: period.to.toISOString(),
      }),
      'User totals'
    ),
    optionalSection(
      callAdminRpc<RawUserMetrics>(client, 'admin_user_metrics', {
        p_from: period.previousFrom.toISOString(),
        p_to: period.previousTo.toISOString(),
      }),
      'Previous user totals'
    ),
    optionalSection(
      callAdminRpc<UserSeriesRow[]>(client, 'admin_user_series', {
        p_from: period.from.toISOString(),
        p_to: period.to.toISOString(),
        p_bucket_seconds: period.bucketSeconds,
      }),
      'User growth series'
    ),
    optionalSection(
      callAdminRpc<UserSeriesRow[]>(client, 'admin_user_series', {
        p_from: period.previousFrom.toISOString(),
        p_to: period.previousTo.toISOString(),
        p_bucket_seconds: period.bucketSeconds,
      }),
      'Previous user growth series'
    ),
    optionalSection(
      callAdminRpc<RawPlanRow[]>(client, 'admin_plan_distribution', {}),
      'Plan distribution'
    ),
    optionalSection(
      callAdminRpc<unknown>(client, 'admin_paid_subscribers_at', {
        p_at: period.to.toISOString(),
      }),
      'Paid subscriber total'
    ),
    optionalSection(
      callAdminRpc<unknown>(client, 'admin_paid_subscribers_at', {
        p_at: period.previousTo.toISOString(),
      }),
      'Previous paid subscriber total'
    ),
  ]);

  const scoreboard = planRows.ok ? buildPlanItems(planRows.data) : null;

  // Current paid count: prefer the plan distribution snapshot so the card and
  // the plan breakdown always agree. Fall back to the snapshot RPC.
  const paidCount = scoreboard
    ? scoreboard.paidCount
    : paidNow.ok
      ? Math.round(asNumber(paidNow.data))
      : null;
  const previousPaidCount = paidPrevious.ok
    ? Math.round(asNumber(paidPrevious.data))
    : null;

  const revenue: RevenueSection = {
    available: revenueCurrent.ok || revenuePrevious.ok,
    seriesAvailable: revenueSeries.ok,
    reason:
      revenueCurrent.ok || revenuePrevious.ok
        ? revenueSeries.ok
          ? undefined
          : revenueSeries.reason
        : revenueCurrent.reason,
    usd: revenueCurrent.ok
      ? normalizeCurrencyMetrics(revenueCurrent.data, 'USD')
      : EMPTY_REVENUE,
    inr: revenueCurrent.ok
      ? normalizeCurrencyMetrics(revenueCurrent.data, 'INR')
      : EMPTY_REVENUE,
    previousUsd: revenuePrevious.ok
      ? normalizeCurrencyMetrics(revenuePrevious.data, 'USD')
      : EMPTY_REVENUE,
    previousInr: revenuePrevious.ok
      ? normalizeCurrencyMetrics(revenuePrevious.data, 'INR')
      : EMPTY_REVENUE,
    series: revenueSeries.ok
      ? buildRevenueSeries(revenueSeries.data, period.bucketLabels)
      : buildRevenueSeries([], period.bucketLabels),
  };

  const usersAvailable = userCurrent.ok && userPrevious.ok;
  const usersSeriesAvailable =
    userSeriesCurrent.ok && userSeriesPrevious.ok;
  const usersReason = !userCurrent.ok
    ? userCurrent.reason
    : !userPrevious.ok
      ? userPrevious.reason
      : !userSeriesCurrent.ok
        ? userSeriesCurrent.reason
        : !userSeriesPrevious.ok
          ? userSeriesPrevious.reason
          : undefined;
  const users: UsersSection = {
    available: usersAvailable,
    seriesAvailable: usersSeriesAvailable,
    reason: usersReason,
    total: userCurrent.ok ? Math.round(asNumber(userCurrent.data.total)) : 0,
    newUsers: userCurrent.ok
      ? Math.round(asNumber(userCurrent.data.new))
      : 0,
    previousNewUsers: userPrevious.ok
      ? Math.round(asNumber(userPrevious.data.new))
      : 0,
    deltaPercent:
      userCurrent.ok && userPrevious.ok
        ? percentChange(
            asNumber(userCurrent.data.new),
            asNumber(userPrevious.data.new)
          )
        : '—',
    series:
      userSeriesCurrent.ok && userSeriesPrevious.ok
        ? buildUserSeries(
            userSeriesCurrent.data,
            userSeriesPrevious.data,
            period.bucketLabels
          )
        : buildUserSeries([], [], period.bucketLabels),
  };

  const plans: PlansSection = {
    available: Boolean(scoreboard),
    reason: planRows.ok ? undefined : planRows.reason,
    total: scoreboard?.total ?? 0,
    items: scoreboard?.items ?? [],
    paidCount: paidCount ?? 0,
    paidDeltaPercent:
      paidCount !== null && previousPaidCount !== null
        ? percentChange(paidCount, previousPaidCount)
        : '—',
  };

  return { revenue, users, plans };
}

async function buildProjects(
  client: SupabaseClient,
  period: PeriodWindow
): Promise<ProjectsSection> {
  const { data, error } = await client
    .from('totalum_projects')
    .select('project_id, agent_status, deployment_status, created_at')
    .limit(10000);

  if (error) {
    if (isMissingTable(error)) {
      return {
        available: false,
        reason:
          'The totalum_projects table is not installed in this Supabase project.',
        total: 0,
        createdInPeriod: 0,
        byAgentStatus: {},
      };
    }
    console.error('[admin-analytics] totalum_projects read failed', {
      code: error.code ?? null,
      message: error.message,
    });
    return {
      available: false,
      reason: 'Project metrics could not be loaded.',
      total: 0,
      createdInPeriod: 0,
      byAgentStatus: {},
    };
  }

  const rows = (data ?? []) as Array<{
    agent_status?: unknown;
    created_at?: unknown;
  }>;

  const byAgentStatus: Record<string, number> = {};
  let createdInPeriod = 0;
  for (const row of rows) {
    const status =
      typeof row.agent_status === 'string' && row.agent_status
        ? row.agent_status
        : 'unknown';
    byAgentStatus[status] = (byAgentStatus[status] ?? 0) + 1;

    if (typeof row.created_at === 'string') {
      const createdAt = Date.parse(row.created_at);
      if (
        Number.isFinite(createdAt) &&
        createdAt >= period.from.getTime() &&
        createdAt < period.to.getTime()
      ) {
        createdInPeriod += 1;
      }
    }
  }

  return {
    available: true,
    total: rows.length,
    createdInPeriod,
    byAgentStatus,
  };
}

/* -------------------------------------------------------------------------- */
/* Router                                                                     */
/* -------------------------------------------------------------------------- */

const ADMIN_USER_PLANS = new Set(['Free', 'Starter', 'Pro', 'Agency', 'Custom']);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface PostgrestFailure {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

function isPostgrestFailure(value: unknown): value is PostgrestFailure {
  return Boolean(value) && typeof value === 'object';
}

function isMissingAccountManagementRelation(error: PostgrestFailure): boolean {
  if (
    error.code === 'PGRST202' ||
    error.code === 'PGRST205' ||
    error.code === '42P01'
  ) {
    return true;
  }
  const message = (error.message ?? '').toLowerCase();
  return (
    message.includes('could not find the function') ||
    message.includes('could not find the table') ||
    message.includes('does not exist')
  );
}

function sendAccountManagementFailure(
  res: Response,
  error: unknown,
  context: string
): void {
  const failure = isPostgrestFailure(error) ? error : {};
  console.error(`[admin-users] ${context} failed`, {
    code: failure.code ?? null,
    message: failure.message ?? (error instanceof Error ? error.message : null),
  });

  if (isMissingAccountManagementRelation(failure)) {
    sendAdminError(
      res,
      503,
      'ACCOUNT_MANAGEMENT_UNAVAILABLE',
      'Account management requires the 005_account_suspension.sql migration. Apply it in Supabase and retry.'
    );
    return;
  }

  if (failure.code === '42501') {
    sendAdminError(
      res,
      403,
      'ADMIN_ACCESS_DENIED',
      'The database rejected this administrator action.'
    );
    return;
  }

  if (failure.code === 'P0002') {
    sendAdminError(res, 404, 'USER_NOT_FOUND', 'That Mavly account was not found.');
    return;
  }

  if (failure.code === '22023') {
    sendAdminError(
      res,
      400,
      'INVALID_REQUEST',
      failure.message ?? 'The request was rejected as invalid.'
    );
    return;
  }

  sendAdminError(
    res,
    500,
    'ADMIN_USER_ACTION_FAILED',
    'The account action could not be completed.'
  );
}

function readOptionalQueryString(value: unknown, maxLength = 120): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'all') return null;
  return trimmed.slice(0, maxLength);
}

function readJoinDays(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = value.trim().toLowerCase();
  const preset: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90 };
  if (preset[normalized]) return preset[normalized];
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.min(Math.round(parsed), 3650);
}

function readBoundedInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.round(parsed), min), max);
}

export function createAdminRouter(config: ServerConfig): Router {
  const router = Router();

  router.use((req: AdminRequest, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  router.use(requireMavlyAdmin(config));

  router.get('/session', async (req: AdminRequest, res) => {
    // A verified sign-in is a real security event. The database deduplicates it
    // for 30 minutes so a refresh or token re-check does not flood the log.
    let auditRecorded = false;
    if (req.mavlyAdminSupabase) {
      auditRecorded = await recordAdminActivity(req.mavlyAdminSupabase, {
        actionType: 'authentication',
        actionLabel: 'Administrator Signed In',
        targetType: 'session',
        targetLabel: 'Mavly Admin console',
        details: {
          summary: 'Verified administrator opened the Mavly Admin console',
          route: '/api/admin/session',
        },
        dedupeMinutes: 30,
      });
    }

    res.json({
      errors: null,
      data: {
        admin: req.mavlyAdmin,
        authorizedEmail: MAVLY_ADMIN_EMAIL,
        auditRecorded,
      },
    });
  });

  router.post('/session/logout', async (req: AdminRequest, res) => {
    let auditRecorded = false;
    if (req.mavlyAdminSupabase) {
      auditRecorded = await recordAdminActivity(req.mavlyAdminSupabase, {
        actionType: 'authentication',
        actionLabel: 'Administrator Signed Out',
        targetType: 'session',
        targetLabel: 'Mavly Admin console',
        details: {
          summary: 'Administrator ended the Mavly Admin session',
          route: '/api/admin/session/logout',
        },
      });
    }

    res.json({ errors: null, data: { signedOut: true, auditRecorded } });
  });

  router.get('/overview', async (req: AdminRequest, res) => {
    const period = resolvePeriod(req.query.period, res);
    if (!period) return;

    try {
      const client = req.mavlyAdminSupabase;
      if (!client) {
        sendAdminError(
          res,
          503,
          'SUPABASE_UNCONFIGURED',
          'Admin analytics database access is not configured.'
        );
        return;
      }

      const overview = await buildOverview(client, period);
      const projects = await buildProjects(client, period);

      res.json({
        errors: null,
        data: {
          period: {
            id: period.id,
            label: period.label,
            comparisonLabel: period.comparisonLabel,
            from: period.from.toISOString(),
            to: period.to.toISOString(),
            bucketCount: period.buckets,
            bucketSeconds: period.bucketSeconds,
            bucketLabels: period.bucketLabels,
          },
          ...overview,
          projects,
        },
      });
    } catch (err) {
      if (err instanceof AdminAnalyticsForbiddenError) {
        sendAdminError(
          res,
          403,
          'ADMIN_ANALYTICS_FORBIDDEN',
          'The database rejected admin analytics access.'
        );
        return;
      }
      console.error('[admin-analytics] overview failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendAdminError(
        res,
        500,
        'ADMIN_OVERVIEW_FAILED',
        'The admin overview could not be loaded.'
      );
    }
  });

  router.get('/revenue', async (req: AdminRequest, res) => {
    const period = resolvePeriod(req.query.period, res);
    if (!period) return;

    const requested =
      typeof req.query.currency === 'string'
        ? req.query.currency.trim().toUpperCase()
        : 'USD';
    if (requested !== 'USD' && requested !== 'INR') {
      sendAdminError(
        res,
        400,
        'INVALID_CURRENCY',
        'currency must be usd or inr.'
      );
      return;
    }

    try {
      const client = req.mavlyAdminSupabase;
      if (!client) {
        sendAdminError(
          res,
          503,
          'SUPABASE_UNCONFIGURED',
          'Admin analytics database access is not configured.'
        );
        return;
      }

      const overview = await buildOverview(client, period);
      const revenue = overview.revenue;
      const isUsd = requested === 'USD';
      const summary = isUsd ? revenue.usd : revenue.inr;
      const previous = isUsd
        ? revenue.previousUsd
        : revenue.previousInr;

      res.json({
        errors: null,
        data: {
          period: {
            id: period.id,
            label: period.label,
            comparisonLabel: period.comparisonLabel,
            from: period.from.toISOString(),
            to: period.to.toISOString(),
          },
          currency: requested,
          available: revenue.available,
          seriesAvailable: revenue.seriesAvailable,
          reason: revenue.reason,
          summary: {
            ...summary,
            deltaPercent: percentChange(summary.net, previous.net),
          },
          previousSummary: previous,
          series: revenue.series.map((point) => ({
            dateLabel: point.dateLabel,
            gross: isUsd ? point.usdGross : point.inrGross,
            refunds: isUsd ? point.usdRefunds : point.inrRefunds,
            net: isUsd ? point.usdNet : point.inrNet,
          })),
        },
      });
    } catch (err) {
      if (err instanceof AdminAnalyticsForbiddenError) {
        sendAdminError(
          res,
          403,
          'ADMIN_ANALYTICS_FORBIDDEN',
          'The database rejected admin analytics access.'
        );
        return;
      }
      console.error('[admin-analytics] revenue failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendAdminError(
        res,
        500,
        'ADMIN_REVENUE_FAILED',
        'Revenue analytics could not be loaded.'
      );
    }
  });

  router.get('/users/growth', async (req: AdminRequest, res) => {
    const period = resolvePeriod(req.query.period, res);
    if (!period) return;

    try {
      const client = req.mavlyAdminSupabase;
      if (!client) {
        sendAdminError(
          res,
          503,
          'SUPABASE_UNCONFIGURED',
          'Admin analytics database access is not configured.'
        );
        return;
      }

      const overview = await buildOverview(client, period);

      res.json({
        errors: null,
        data: {
          period: {
            id: period.id,
            label: period.label,
            comparisonLabel: period.comparisonLabel,
            from: period.from.toISOString(),
            to: period.to.toISOString(),
          },
          ...overview.users,
        },
      });
    } catch (err) {
      if (err instanceof AdminAnalyticsForbiddenError) {
        sendAdminError(
          res,
          403,
          'ADMIN_ANALYTICS_FORBIDDEN',
          'The database rejected admin analytics access.'
        );
        return;
      }
      console.error('[admin-analytics] user growth failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendAdminError(
        res,
        500,
        'ADMIN_USER_GROWTH_FAILED',
        'User growth analytics could not be loaded.'
      );
    }
  });

  router.get('/plans/distribution', async (req: AdminRequest, res) => {
    const period = resolvePeriod(req.query.period, res);
    if (!period) return;

    try {
      const client = req.mavlyAdminSupabase;
      if (!client) {
        sendAdminError(
          res,
          503,
          'SUPABASE_UNCONFIGURED',
          'Admin analytics database access is not configured.'
        );
        return;
      }

      const overview = await buildOverview(client, period);

      res.json({
        errors: null,
        data: {
          period: {
            id: period.id,
            label: period.label,
            from: period.from.toISOString(),
            to: period.to.toISOString(),
          },
          ...overview.plans,
        },
      });
    } catch (err) {
      if (err instanceof AdminAnalyticsForbiddenError) {
        sendAdminError(
          res,
          403,
          'ADMIN_ANALYTICS_FORBIDDEN',
          'The database rejected admin analytics access.'
        );
        return;
      }
      console.error('[admin-analytics] plan distribution failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendAdminError(
        res,
        500,
        'ADMIN_PLAN_DISTRIBUTION_FAILED',
        'Plan distribution could not be loaded.'
      );
    }
  });

  router.get('/projects/summary', async (req: AdminRequest, res) => {
    const period = resolvePeriod(req.query.period, res);
    if (!period) return;

    try {
      const client = req.mavlyAdminSupabase;
      if (!client) {
        sendAdminError(
          res,
          503,
          'SUPABASE_UNCONFIGURED',
          'Admin analytics database access is not configured.'
        );
        return;
      }

      const projects = await buildProjects(client, period);
      res.json({
        errors: null,
        data: {
          period: {
            id: period.id,
            label: period.label,
            from: period.from.toISOString(),
            to: period.to.toISOString(),
          },
          ...projects,
        },
      });
    } catch (err) {
      console.error('[admin-analytics] project summary failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendAdminError(
        res,
        500,
        'ADMIN_PROJECTS_FAILED',
        'Project metrics could not be loaded.'
      );
    }
  });

  /* ------------------------------------------------------------------------ */
  /* Real user directory and account status management                        */
  /* ------------------------------------------------------------------------ */

  router.get('/users', async (req: AdminRequest, res) => {
    const client = req.mavlyAdminSupabase;
    if (!client) {
      sendAdminError(
        res,
        503,
        'SUPABASE_UNCONFIGURED',
        'Admin user management database access is not configured.'
      );
      return;
    }

    const search = readOptionalQueryString(req.query.search);
    const plan = readOptionalQueryString(req.query.plan, 40);
    if (plan && !ADMIN_USER_PLANS.has(plan)) {
      sendAdminError(
        res,
        400,
        'INVALID_PLAN_FILTER',
        'Plan must be Free, Starter, Pro, Agency or Custom.'
      );
      return;
    }

    const rawStatus = readOptionalQueryString(req.query.status, 40);
    let status: string | null = null;
    if (rawStatus) {
      const normalized = rawStatus.toLowerCase();
      if (normalized !== 'active' && normalized !== 'suspended') {
        sendAdminError(
          res,
          400,
          'INVALID_STATUS_FILTER',
          'Status must be Active or Suspended.'
        );
        return;
      }
      status = normalized;
    }

    const joinDays = readJoinDays(req.query.joinDays);
    const limit = readBoundedInteger(req.query.limit, 100, 1, 200);
    const offset = readBoundedInteger(req.query.offset, 0, 0, 100000);

    try {
      const { data, error } = await client.rpc('admin_list_users', {
        p_search: search,
        p_plan: plan,
        p_status: status,
        p_join_days: joinDays,
        p_limit: limit,
        p_offset: offset,
      });

      if (error) {
        sendAccountManagementFailure(res, error, 'list users');
        return;
      }

      res.json({ errors: null, data });
    } catch (err) {
      sendAccountManagementFailure(res, err, 'list users');
    }
  });

  router.get('/users/:userId', async (req: AdminRequest, res) => {
    const client = req.mavlyAdminSupabase;
    if (!client) {
      sendAdminError(
        res,
        503,
        'SUPABASE_UNCONFIGURED',
        'Admin user management database access is not configured.'
      );
      return;
    }

    const userId = typeof req.params.userId === 'string' ? req.params.userId.trim() : '';
    if (!UUID_PATTERN.test(userId)) {
      sendAdminError(res, 400, 'INVALID_USER_ID', 'A valid user id is required.');
      return;
    }

    try {
      const { data, error } = await client.rpc('admin_get_user', {
        p_user_id: userId,
      });

      if (error) {
        sendAccountManagementFailure(res, error, 'load user');
        return;
      }

      if (
        !data ||
        typeof data !== 'object' ||
        !(data as { user?: unknown }).user
      ) {
        sendAdminError(res, 404, 'USER_NOT_FOUND', 'That Mavly account was not found.');
        return;
      }

      res.json({ errors: null, data });
    } catch (err) {
      sendAccountManagementFailure(res, err, 'load user');
    }
  });

  router.post('/users/:userId/suspend', async (req: AdminRequest, res) => {
    const client = req.mavlyAdminSupabase;
    if (!client) {
      sendAdminError(
        res,
        503,
        'SUPABASE_UNCONFIGURED',
        'Admin user management database access is not configured.'
      );
      return;
    }

    const userId = typeof req.params.userId === 'string' ? req.params.userId.trim() : '';
    if (!UUID_PATTERN.test(userId)) {
      sendAdminError(res, 400, 'INVALID_USER_ID', 'A valid user id is required.');
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason =
      typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 3 || reason.length > 500) {
      sendAdminError(
        res,
        400,
        'INVALID_SUSPENSION_REASON',
        'A suspension reason between 3 and 500 characters is required.'
      );
      return;
    }

    try {
      const { data, error } = await client.rpc('admin_suspend_user', {
        p_user_id: userId,
        p_reason: reason,
      });

      if (error) {
        sendAccountManagementFailure(res, error, 'suspend user');
        return;
      }

      console.info('[admin-users] account suspended', {
        targetUserId: userId,
        adminId: req.mavlyAdmin?.id ?? null,
      });

      res.json({ errors: null, data });
    } catch (err) {
      sendAccountManagementFailure(res, err, 'suspend user');
    }
  });

  router.post('/users/:userId/reactivate', async (req: AdminRequest, res) => {
    const client = req.mavlyAdminSupabase;
    if (!client) {
      sendAdminError(
        res,
        503,
        'SUPABASE_UNCONFIGURED',
        'Admin user management database access is not configured.'
      );
      return;
    }

    const userId = typeof req.params.userId === 'string' ? req.params.userId.trim() : '';
    if (!UUID_PATTERN.test(userId)) {
      sendAdminError(res, 400, 'INVALID_USER_ID', 'A valid user id is required.');
      return;
    }

    try {
      const { data, error } = await client.rpc('admin_reactivate_user', {
        p_user_id: userId,
      });

      if (error) {
        sendAccountManagementFailure(res, error, 'reactivate user');
        return;
      }

      console.info('[admin-users] account reactivated', {
        targetUserId: userId,
        adminId: req.mavlyAdmin?.id ?? null,
      });

      res.json({ errors: null, data });
    } catch (err) {
      sendAccountManagementFailure(res, err, 'reactivate user');
    }
  });

  return router;
}
