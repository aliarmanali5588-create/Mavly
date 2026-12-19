import type { SupabaseClient } from '@supabase/supabase-js';
import { Decimal } from 'decimal.js';
import type { ServerConfig } from '../config.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';
import {
  convertTotalumToMavly,
  readTotalumCredits,
  toLedgerString,
  toDecimal,
} from './creditMath.ts';
import type { CreditEngineSettings } from './config.ts';
import { monthlyCreditsForPlan } from './allowances.ts';
import { getCreditEngineV2Settings } from './v2/config.ts';
import { observeGenerationShadow } from './v2/settlementService.ts';

/**
 * The server-side credit engine.
 *
 * All balance changes go through SECURITY DEFINER PostgreSQL functions that
 * lock the account row and enforce unique idempotency keys. This class only
 * validates input, performs decimal conversion and calls those functions.
 *
 * The engine never deducts when `settings.active` is false.
 */

export interface CreditEngineHandle {
  settings: CreditEngineSettings;
  /** Full server config for internal V2 accounting modules. */
  config?: ServerConfig;
  /** Service-role client, or null when no real secret key is configured. */
  admin: SupabaseClient | null;
  /**
   * Role actually used for database access. `admin` when a real service-role
   * key is configured, otherwise the RLS-scoped client built from the
   * verified caller's own access token. Writes still require `admin`.
   */
  db: SupabaseClient | null;
  /** True only when billing is enabled, approved and the DB is reachable. */
  active: boolean;
  configError: string | null;
}

export interface CreditSummary {
  userId: string;
  subscriptionCredits: string;
  adminPlanCredits: string;
  purchasedCredits: string;
  reservedCredits: string;
  availableSubscriptionCredits: string;
  availableAdminPlanCredits: string;
  availablePurchasedCredits: string;
  /**
   * Permanent referral bonus credits. They live in their own non-expiring
   * bucket and are included once in totalAvailableCredits.
   */
  referralCredits: string;
  availableReferralCredits: string;
  totalAvailableCredits: string;
  currency: string;
  /** Entitlement values, read from the user's billing record. */
  planName: string;
  subscriptionStatus: string;
  billingCycle: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  nextCreditAllocationAt: string | null;
  nextBillingDate: string | null;
  subscriptionEndDate: string | null;
  /** Authoritative ledger totals for the active billing period. */
  periodAllocatedCredits: string;
  periodUsedCredits: string;
  latestUsage: {
    mavlyCredits: string;
    totalumCredits: string | null;
    description: string | null;
    createdAt: string;
  } | null;
  active: boolean;
  pendingSettlement: boolean;
}

export type Result<T> =
  | ({ ok: true } & T)
  | { ok: false; code: string; message: string; details?: unknown };

export interface GenerationOperation {
  id: string;
  user_id: string;
  project_id: string;
  totalum_project_id: string;
  client_operation_id: string;
  state: string;
  reservation_key: string | null;
  reserved_credits: string;
  conversion_rate: string | null;
  totalum_run_id: string | null;
  actual_totalum_credits: string | null;
  mavly_credits: string | null;
  authorized_credits: string | null;
  unbilled_credits: string;
  overrun_resolved_at: string | null;
  overrun_resolved_by: string | null;
  overrun_note: string | null;
  submission_attempts: number;
  submitted_at: string | null;
  last_observed_at: string | null;
  settled_at: string | null;
  failure_code: string | null;
  failure_message: string | null;
  metadata: Record<string, unknown>;
  checkpoint: Record<string, unknown>;
  checkpointed_at: string | null;
  paused_at: string | null;
  pause_reason: string | null;
  resumed_at: string | null;
  cancelled_at: string | null;
  resume_count: number;
  available_credits_at_pause: string | null;
  created_at: string;
  updated_at: string;
}

function toGenerationOperation(row: unknown): GenerationOperation | null {
  const record = (row ?? null) as Record<string, unknown> | null;
  if (!record || typeof record.id !== 'string') return null;
  return {
    id: record.id,
    user_id: String(record.user_id ?? ''),
    project_id: String(record.project_id ?? ''),
    totalum_project_id: String(record.totalum_project_id ?? ''),
    client_operation_id: String(record.client_operation_id ?? ''),
    state: String(record.state ?? 'created'),
    reservation_key:
      typeof record.reservation_key === 'string'
        ? record.reservation_key
        : null,
    reserved_credits: String(record.reserved_credits ?? '0'),
    conversion_rate:
      record.conversion_rate === null || record.conversion_rate === undefined
        ? null
        : String(record.conversion_rate),
    totalum_run_id:
      typeof record.totalum_run_id === 'string' ? record.totalum_run_id : null,
    actual_totalum_credits:
      record.actual_totalum_credits === null ||
      record.actual_totalum_credits === undefined
        ? null
        : String(record.actual_totalum_credits),
    mavly_credits:
      record.mavly_credits === null || record.mavly_credits === undefined
        ? null
        : String(record.mavly_credits),
    authorized_credits:
      record.authorized_credits === null ||
      record.authorized_credits === undefined
        ? null
        : String(record.authorized_credits),
    unbilled_credits: String(record.unbilled_credits ?? '0'),
    overrun_resolved_at:
      typeof record.overrun_resolved_at === 'string'
        ? record.overrun_resolved_at
        : null,
    overrun_resolved_by:
      typeof record.overrun_resolved_by === 'string'
        ? record.overrun_resolved_by
        : null,
    overrun_note:
      typeof record.overrun_note === 'string' ? record.overrun_note : null,
    submission_attempts: Number(record.submission_attempts ?? 0),
    submitted_at:
      typeof record.submitted_at === 'string' ? record.submitted_at : null,
    last_observed_at:
      typeof record.last_observed_at === 'string'
        ? record.last_observed_at
        : null,
    settled_at:
      typeof record.settled_at === 'string' ? record.settled_at : null,
    failure_code:
      typeof record.failure_code === 'string' ? record.failure_code : null,
    failure_message:
      typeof record.failure_message === 'string'
        ? record.failure_message
        : null,
    metadata:
      record.metadata && typeof record.metadata === 'object'
        ? (record.metadata as Record<string, unknown>)
        : {},
    checkpoint:
      record.checkpoint && typeof record.checkpoint === 'object'
        ? (record.checkpoint as Record<string, unknown>)
        : {},
    checkpointed_at:
      typeof record.checkpointed_at === 'string'
        ? record.checkpointed_at
        : null,
    paused_at: typeof record.paused_at === 'string' ? record.paused_at : null,
    pause_reason:
      typeof record.pause_reason === 'string' ? record.pause_reason : null,
    resumed_at:
      typeof record.resumed_at === 'string' ? record.resumed_at : null,
    cancelled_at:
      typeof record.cancelled_at === 'string' ? record.cancelled_at : null,
    resume_count: Number(record.resume_count ?? 0),
    available_credits_at_pause:
      record.available_credits_at_pause === null ||
      record.available_credits_at_pause === undefined
        ? null
        : String(record.available_credits_at_pause),
    created_at: String(record.created_at ?? ''),
    updated_at: String(record.updated_at ?? ''),
  };
}

export function createCreditEngine(config: ServerConfig): CreditEngineHandle {
  const { client } = getSupabaseAdminClient(config);
  const settings = config.credits;

  let configError: string | null = null;
  if (settings.enabled && !settings.active) {
    configError = settings.errors.join(' ');
  }

  return {
    settings,
    config,
    admin: client,
    // Until a real service-role key is configured, database access uses the
    // caller's own RLS-scoped client (supplied per request by the router).
    db: client,
    active: settings.active && Boolean(client),
    configError,
  };
}

function rpcError(error: { message?: string } | null): string {
  return error?.message ?? 'Credit database operation failed.';
}

/**
 * Counts reservations that are still genuinely pending. The ledger is
 * append-only, so a reservation row keeps status `pending`; the
 * `credit_pending_reservations` SQL helper excludes rows that already have a
 * matching reservation_release entry. Falls back to the legacy query when the
 * helper is not present yet.
 */
async function pendingReservationsCount(
  db: SupabaseClient,
  userId: string
): Promise<number> {
  const { data, error } = await db.rpc('credit_pending_reservations', {
    p_user_id: userId,
  });
  if (!error && Array.isArray(data)) {
    return data.length;
  }
  const pendingRes = await db
    .from('credit_transactions')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('transaction_type', 'reservation')
    .eq('status', 'pending');
  return pendingRes.count ?? 0;
}

interface AccountRow {
  subscriptionCredits: number | string;
  adminPlanCredits: number | string;
  purchasedCredits: number | string;
  referralCredits: number | string;
  reservedCredits: number | string;
  totalAvailableCredits: number | string;
  currency: string;
}

export class CreditEngine {
  private readonly engineSettings: CreditEngineSettings;
  private readonly adminClient: SupabaseClient | null;
  private readonly dbClient: SupabaseClient | null;
  private readonly engineActive: boolean;
  private readonly engineConfigError: string | null;
  private readonly serverConfig: ServerConfig | null;

  constructor(handle: CreditEngineHandle) {
    this.engineSettings = handle.settings;
    this.adminClient = handle.admin;
    this.dbClient = handle.db ?? handle.admin;
    this.engineActive = handle.active;
    this.engineConfigError = handle.configError;
    this.serverConfig = handle.config ?? null;
  }

  /**
   * A read-only view of this engine bound to one caller's RLS-scoped client.
   *
   * Deployments without a service-role key still serve balance reads: the
   * database itself restricts every row to the verified caller. The view can
   * never deduct, reserve or settle, whatever the master switch says.
   */
  forClient(client: SupabaseClient | null): CreditEngine {
    if (!client || client === this.adminClient) return this;
    const scoped = new CreditEngine({
      settings: this.settings,
      config: this.serverConfig ?? undefined,
      admin: null,
      db: client,
      active: false,
      configError: this.engineConfigError,
    });
    return scoped;
  }

  get active(): boolean {
    return this.engineActive;
  }

  get settings(): CreditEngineSettings {
    return this.engineSettings;
  }

  get configError(): string | null {
    return this.engineConfigError;
  }

  /** Client used for reads: the caller's client, else the service-role one. */
  private db(): SupabaseClient | null {
    return this.dbClient ?? this.adminClient;
  }

  /** Client allowed to change balances. Never the caller's client. */
  private admin(): SupabaseClient | null {
    return this.adminClient;
  }

  private conversionRate(): string {
    const rate = this.engineSettings.conversionRate;
    if (!rate) throw new Error('CONVERSION_RATE_NOT_CONFIGURED');
    return rate;
  }

  private async syncMonthlyAllowance(
    admin: SupabaseClient,
    userId: string
  ): Promise<boolean> {
    const { data, error } = await admin.rpc(
      'admin_plan_sync_monthly_allowance',
      { p_user_id: userId }
    );
    if (error || !data || data.ok !== true) {
      console.error('[credits] monthly plan allowance sync failed', {
        userId,
        message: error?.message ?? 'RPC returned no success result',
      });
      return false;
    }
    return true;
  }

  /** Current authoritative balance plus the latest settled usage. */
  async readSummary(userId: string): Promise<Result<{ summary: CreditSummary }>> {
    const db = this.db();
    if (!db) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }

    let { data, error } = await db.rpc('credit_engine_account', {
      p_user_id: userId,
    });
    // Phase 10: `credit_engine_account` is granted to service_role only. When
    // the read runs through the caller's own RLS-scoped client that call is
    // denied, so fall back to the read-only own-account wrapper, which derives
    // the user from the verified JWT and can never read another account.
    if (error?.code === '42501') {
      const own = await db.rpc('credit_engine_account_own');
      if (!own.error && own.data) {
        data = own.data;
        error = null;
      } else {
        error = own.error ?? error;
      }
    }
    if (error || !data) {
      return {
        ok: false,
        code: 'CREDIT_ACCOUNT_READ_FAILED',
        message: rpcError(error),
      };
    }
    const account = data as AccountRow;

    const [entitlementRes, usageRes] =
      await Promise.all([
        db
          .from('mavly_billing_entitlements')
          .select(
            'plan, status, current_period_start, current_period_end, billing_cycle, next_credit_allocation_at'
          )
          .eq('mavly_user_id', userId)
          .maybeSingle(),
        db
          .from('credit_transactions')
          .select(
            'mavly_credits, totalum_credits, description, created_at'
          )
          .eq('user_id', userId)
          .in('transaction_type', [
            'actual_usage',
            'fixed_action_usage',
            'infrastructure_usage',
          ])
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);
    const pendingReservationCount = await pendingReservationsCount(
      db,
      userId
    );

    const usageRow = usageRes.data as
      | {
          mavly_credits: number | string;
          totalum_credits: number | string | null;
          description: string | null;
          created_at: string;
        }
      | null;

    const entitlement = entitlementRes.error
      ? null
      : (entitlementRes.data as
          | {
              plan: string | null;
              status: string | null;
              current_period_start: string | null;
              current_period_end: string | null;
              billing_cycle: string | null;
              next_credit_allocation_at?: string | null;
            }
          | null);

    // Billing period: the entitlement period when billing has run, otherwise
    // the current calendar month (UTC). All period figures come from ledger
    // rows inside that window, never from a plan constant.
    const now = new Date();
    const rawStatus = (entitlement?.status ?? 'none').toLowerCase();
    const periodEndMs = entitlement?.current_period_end
      ? Date.parse(entitlement.current_period_end)
      : NaN;
    const stillInPaidPeriod =
      Number.isFinite(periodEndMs) && periodEndMs > now.getTime();
    const paidAccessActive =
      rawStatus === 'active' || rawStatus === 'trialing'
        ? !entitlement?.current_period_end || stillInPaidPeriod
        : (rawStatus === 'cancelled' || rawStatus === 'past_due') &&
          stillInPaidPeriod;
    const effectivePlanName = paidAccessActive
      ? entitlement?.plan ?? 'Free'
      : 'Free';
    const effectiveStatus =
      !paidAccessActive &&
      ['active', 'trialing', 'cancelled', 'past_due'].includes(rawStatus)
        ? 'expired'
        : rawStatus;
    const monthStart = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      1
    );
    const periodStart =
      entitlement?.current_period_start ?? new Date(monthStart).toISOString();
    const periodEnd = entitlement?.current_period_end ?? null;

    // For yearly subscriptions credits allocate monthly; anchor the active
    // monthly allocation window around next_credit_allocation_at when present.
    let creditWindowStart = periodStart;
    let creditWindowEnd = periodEnd;
    if (
      paidAccessActive &&
      entitlement?.billing_cycle === 'yearly' &&
      entitlement?.next_credit_allocation_at
    ) {
      const nextAlloc = new Date(entitlement.next_credit_allocation_at);
      if (!Number.isNaN(nextAlloc.getTime())) {
        const cycleStart = new Date(nextAlloc);
        cycleStart.setUTCMonth(cycleStart.getUTCMonth() - 1);
        const periodStartMs = Date.parse(periodStart);
        creditWindowStart =
          Number.isFinite(periodStartMs) && cycleStart.getTime() < periodStartMs
            ? periodStart
            : cycleStart.toISOString();
        creditWindowEnd = nextAlloc.toISOString();
      }
    }

    const windowStartMs = Date.parse(creditWindowStart);
    const windowEndMs = creditWindowEnd ? Date.parse(creditWindowEnd) : NaN;
    const lookbackStart = new Date(
      (Number.isFinite(windowStartMs) ? windowStartMs : monthStart) -
        35 * 24 * 60 * 60 * 1000
    ).toISOString();

    let periodQuery = db
      .from('credit_transactions')
      .select(
        'mavly_credits, transaction_type, credit_source, metadata, idempotency_key, created_at'
      )
      .eq('user_id', userId)
      .gte('created_at', lookbackStart)
      .in('transaction_type', [
        'actual_usage',
        'fixed_action_usage',
        'infrastructure_usage',
        'subscription_grant',
        'adjustment',
        'admin_plan_grant',
        'admin_plan_adjustment',
      ])
      .order('created_at', { ascending: false })
      .limit(500);
    if (periodEnd) periodQuery = periodQuery.lt('created_at', periodEnd);

    const { data: periodRows } = await periodQuery;
    const rows = (periodRows ?? []) as Array<{
      mavly_credits: number | string;
      transaction_type: string;
      credit_source: string;
      metadata?: Record<string, unknown> | null;
      idempotency_key?: string | null;
      created_at: string;
    }>;

    let periodUsed = toDecimal(0);
    let periodAllocated = toDecimal(0);
    const twoDaysMs = 2 * 24 * 60 * 60 * 1000;

    for (const row of rows) {
      const amount = toDecimal(row.mavly_credits);
      const createdMs = Date.parse(row.created_at);
      const inUsageWindow =
        Number.isFinite(createdMs) &&
        (!Number.isFinite(windowStartMs) || createdMs >= windowStartMs) &&
        (!Number.isFinite(windowEndMs) || createdMs < windowEndMs);

      const meta =
        row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
      const metaSource =
        typeof meta.source === 'string' ? meta.source : null;
      const isUpgradeDiff =
        row.transaction_type === 'adjustment' &&
        row.credit_source === 'subscription' &&
        metaSource === 'subscription_upgrade_diff' &&
        amount.gt(0);

      if (row.transaction_type === 'subscription_grant' || isUpgradeDiff) {
        const metaPeriodStr =
          typeof meta.cycleStart === 'string'
            ? meta.cycleStart
            : typeof meta.periodStart === 'string'
              ? meta.periodStart
              : null;
        const metaPeriodMs = metaPeriodStr ? Date.parse(metaPeriodStr) : NaN;
        const matchesMetaDay =
          metaPeriodStr !== null &&
          (metaPeriodStr.slice(0, 10) === creditWindowStart.slice(0, 10) ||
            metaPeriodStr.slice(0, 10) === periodStart.slice(0, 10));
        const inAllocTolerance =
          (Number.isFinite(createdMs) &&
            (!Number.isFinite(windowStartMs) ||
              createdMs >= windowStartMs - twoDaysMs) &&
            (!Number.isFinite(windowEndMs) || createdMs < windowEndMs)) ||
          (Number.isFinite(metaPeriodMs) &&
            (!Number.isFinite(windowStartMs) ||
              metaPeriodMs >= windowStartMs - twoDaysMs) &&
            (!Number.isFinite(windowEndMs) || metaPeriodMs < windowEndMs));

        if (matchesMetaDay || inAllocTolerance) {
          periodAllocated = periodAllocated.plus(amount);
        }
      } else if (
        row.transaction_type.startsWith('admin_plan_') &&
        row.credit_source === 'admin_plan'
      ) {
        if (inUsageWindow) {
          periodAllocated = periodAllocated.plus(amount);
        }
      } else if (amount.lt(0) && row.transaction_type !== 'adjustment') {
        if (inUsageWindow) {
          periodUsed = periodUsed.plus(amount.abs());
        }
      }
    }

    // If an active paid subscription still shows 0 allocated because a
    // plan-change or reconciliation shifted `current_period_start` forward
    // after the cycle's grant was written, surface the active cycle's grants.
    if (
      paidAccessActive &&
      periodAllocated.eq(0) &&
      toDecimal(account.subscriptionCredits).gt(0)
    ) {
      const latestGrant = rows.find(
        (row) => row.transaction_type === 'subscription_grant'
      );
      if (latestGrant) {
        const grantMs = Date.parse(latestGrant.created_at);
        periodAllocated = periodAllocated.plus(
          toDecimal(latestGrant.mavly_credits)
        );
        for (const row of rows) {
          const meta =
            row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
          if (
            row.transaction_type === 'adjustment' &&
            row.credit_source === 'subscription' &&
            meta.source === 'subscription_upgrade_diff' &&
            Date.parse(row.created_at) >= grantMs
          ) {
            periodAllocated = periodAllocated.plus(toDecimal(row.mavly_credits));
          }
        }
      }
    }

    if (!paidAccessActive) {
      periodAllocated = toDecimal(0);
    } else {
      const planKey = (effectivePlanName ?? '').toLowerCase();
      const baseAllowance = monthlyCreditsForPlan(planKey);
      const expectedAllowance = baseAllowance ? toDecimal(baseAllowance) : toDecimal(0);
      if (periodAllocated.lt(expectedAllowance) && expectedAllowance.gt(0)) {
        periodAllocated = expectedAllowance;
      }
      periodAllocated = Decimal.max(periodAllocated, 0);
    }

    // Consumption order is subscription, admin plan, purchased, referral.
    // A reservation therefore reduces the earlier buckets first.
    const reserved = toDecimal(account.reservedCredits);
    const subscription = toDecimal(account.subscriptionCredits);
    const adminPlan = toDecimal(account.adminPlanCredits);
    const purchased = toDecimal(account.purchasedCredits);
    const referralCredits = toDecimal(account.referralCredits ?? 0);
    const availableSubscription = toDecimal(
      Decimal.max(subscription.minus(reserved), 0)
    );
    const reservedAfterSubscription = toDecimal(
      Decimal.max(reserved.minus(subscription), 0)
    );
    const availableAdminPlan = toDecimal(
      Decimal.max(adminPlan.minus(reservedAfterSubscription), 0)
    );
    const reservedAfterAdmin = toDecimal(
      Decimal.max(reservedAfterSubscription.minus(adminPlan), 0)
    );
    const availablePurchased = toDecimal(
      Decimal.max(purchased.minus(reservedAfterAdmin), 0)
    );
    const reservedAfterPurchased = toDecimal(
      Decimal.max(reservedAfterAdmin.minus(purchased), 0)
    );
    const availableReferral = toDecimal(
      Decimal.max(referralCredits.minus(reservedAfterPurchased), 0)
    );

    return {
      ok: true,
      summary: {
        userId,
        subscriptionCredits: toLedgerString(account.subscriptionCredits),
        adminPlanCredits: toLedgerString(account.adminPlanCredits),
        purchasedCredits: toLedgerString(account.purchasedCredits),
        reservedCredits: toLedgerString(account.reservedCredits),
        availableSubscriptionCredits: toLedgerString(availableSubscription),
        availableAdminPlanCredits: toLedgerString(availableAdminPlan),
        availablePurchasedCredits: toLedgerString(availablePurchased),
        referralCredits: toLedgerString(referralCredits),
        availableReferralCredits: toLedgerString(availableReferral),
        totalAvailableCredits: toLedgerString(account.totalAvailableCredits),
        currency: account.currency ?? 'CREDITS',
        planName: effectivePlanName,
        subscriptionStatus: effectiveStatus,
        billingCycle: paidAccessActive ? entitlement?.billing_cycle ?? null : null,
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
        nextCreditAllocationAt:
          paidAccessActive
            ? entitlement?.next_credit_allocation_at ?? null
            : null,
        nextBillingDate: paidAccessActive ? periodEnd : null,
        subscriptionEndDate: entitlement?.current_period_end ?? null,
        periodAllocatedCredits: toLedgerString(periodAllocated),
        periodUsedCredits: toLedgerString(periodUsed),
        latestUsage: usageRow
          ? {
              mavlyCredits: toLedgerString(
                toDecimal(usageRow.mavly_credits).abs()
              ),
              totalumCredits:
                usageRow.totalum_credits === null
                  ? null
                  : toLedgerString(usageRow.totalum_credits),
              description: usageRow.description,
              createdAt: usageRow.created_at,
            }
          : null,
        active: this.active,
        pendingSettlement: pendingReservationCount > 0,
      },
    };
  }

  async listTransactions(
    userId: string,
    limit = 50
  ): Promise<Result<{ transactions: Array<Record<string, unknown>> }>> {
    const db = this.db();
    if (!db) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const bounded = Math.min(Math.max(1, Math.round(limit)), 200);
    const { data, error } = await db
      .from('credit_transactions')
      .select(
        'id, project_id, totalum_project_id, totalum_run_id, operation_id, transaction_type, credit_source, mavly_credits, totalum_credits, conversion_rate, status, description, created_at'
      )
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(bounded);

    if (error) {
      return {
        ok: false,
        code: 'CREDIT_HISTORY_READ_FAILED',
        message: rpcError(error),
      };
    }
    return { ok: true, transactions: data ?? [] };
  }

  /**
   * Reserves the configured minimum before a generation run. A retry with the
   * same operation id cannot reserve twice.
   */
  async reserveGeneration(input: {
    userId: string;
    projectId: string;
    totalumProjectId: string;
    operationId: string;
    amount?: string;
  }): Promise<
    Result<{
      reservationKey: string;
      reserved: string;
      available: string | null;
    }>
  > {
    if (!this.active) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_INACTIVE',
        message:
          this.configError ??
          'The credit engine is disabled. No credits were reserved.',
      };
    }
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    if (!(await this.syncMonthlyAllowance(admin, input.userId))) {
      return {
        ok: false,
        code: 'PLAN_ALLOWANCE_SYNC_FAILED',
        message: 'The current plan allowance could not be verified.',
      };
    }

    const amount = input.amount ?? this.engineSettings.reservationCredits;
    const reservationKey = `reserve:gen:${input.userId}:${input.totalumProjectId}:${input.operationId}`;

    const { data, error } = await admin.rpc('credit_engine_reserve', {
      p_user_id: input.userId,
      p_amount: amount,
      p_idempotency_key: reservationKey,
      p_operation_id: input.operationId,
      p_project_id: input.projectId,
      p_totalum_project_id: input.totalumProjectId,
      p_description: 'Generation reservation',
      p_metadata: { kind: 'generation', reservationKey },
    });

    if (error || !data) {
      return {
        ok: false,
        code: 'RESERVATION_FAILED',
        message: rpcError(error),
      };
    }

    const result = data as {
      ok: boolean;
      duplicate?: boolean;
      error?: string;
      available?: number | string;
      reserved?: number | string;
    };

    if (!result.ok) {
      return {
        ok: false,
        code: result.error ?? 'INSUFFICIENT_CREDITS',
        message: 'You do not have enough Mavly credits for this run.',
        details: { available: result.available, required: amount },
      };
    }

    return {
      ok: true,
      reservationKey,
      reserved: toLedgerString(result.reserved ?? amount),
      available:
        result.available === undefined
          ? null
          : toLedgerString(result.available),
    };
  }

  /** Records a run as pending settlement. One row per Totalum run. */
  async registerPendingGeneration(input: {
    userId: string;
    projectId: string;
    totalumProjectId: string;
    runId: string;
    operationId: string;
    reservationKey: string;
  }): Promise<void> {
    const admin = this.admin();
    if (!admin) return;

    const eventKey = `gen:${input.totalumProjectId}:${input.runId}`;
    const { error } = await admin.from('credit_usage_events').upsert(
      {
        user_id: input.userId,
        project_id: input.projectId,
        totalum_project_id: input.totalumProjectId,
        run_id: input.runId,
        operation_id: input.operationId,
        event_type: 'generation',
        source_endpoint: '/projects/:projectId/agent/status',
        source_payload: {
          reservationKey: input.reservationKey,
          operationId: input.operationId,
        },
        idempotency_key: eventKey,
        reconciliation_status: 'pending',
        occurred_at: new Date().toISOString(),
      },
      { onConflict: 'idempotency_key', ignoreDuplicates: true }
    );

    if (error) {
      console.error('[credits] pending generation record failed:', {
        message: error.message,
      });
    }
  }

  /**
   * Records a fixed-action or infrastructure usage event without charging.
   * Used when Totalum does not return an authoritative charge.
   */
  async recordPendingUsage(input: {
    userId: string;
    projectId: string;
    totalumProjectId: string;
    operationId: string;
    eventType: 'fixed_action' | 'infrastructure' | 'monthly_fee';
    idempotencyKey: string;
    sourceEndpoint: string;
    sourcePayload?: Record<string, unknown>;
    occurredAt?: string;
  }): Promise<void> {
    const admin = this.admin();
    if (!admin) return;
    const { error } = await admin.from('credit_usage_events').upsert(
      {
        user_id: input.userId,
        project_id: input.projectId,
        totalum_project_id: input.totalumProjectId,
        operation_id: input.operationId,
        event_type: input.eventType,
        source_endpoint: input.sourceEndpoint,
        source_payload: input.sourcePayload ?? {},
        idempotency_key: input.idempotencyKey,
        reconciliation_status: 'pending',
        occurred_at: input.occurredAt ?? new Date().toISOString(),
      },
      { onConflict: 'idempotency_key', ignoreDuplicates: true }
    );
    if (error) {
      console.error('[credits] pending usage record failed:', {
        message: error.message,
      });
    }
  }

  /**
   * Settles authoritative Totalum usage for a run exactly once.
   * Reads the pending usage event to find its reservation. A run that the
   * engine never reserved (engine was off at start) is not charged.
   */
  async settleGeneration(input: {
    userId: string;
    projectId: string;
    totalumProjectId: string;
    runId: string;
    totalumCredits: unknown;
    description?: string;
  }): Promise<
    Result<{
      charged: string;
      duplicate: boolean;
      pending: boolean;
      unbilled: string;
    }>
  > {
    if (!this.active) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_INACTIVE',
        message:
          this.configError ??
          'The credit engine is disabled. Usage was not settled.',
      };
    }
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }

    const { data: eventRow, error: eventError } = await admin
      .from('credit_usage_events')
      .select('idempotency_key, operation_id, source_payload, reconciliation_status')
      .eq('totalum_project_id', input.totalumProjectId)
      .eq('run_id', input.runId)
      .eq('user_id', input.userId)
      .eq('event_type', 'generation')
      .maybeSingle();

    if (eventError) {
      return {
        ok: false,
        code: 'USAGE_EVENT_READ_FAILED',
        message: rpcError(eventError),
      };
    }
    if (!eventRow) {
      // Not a Mavly-tracked run. Never invent a charge.
      return {
        ok: true,
        charged: '0.00000000',
        duplicate: false,
        pending: false,
        unbilled: '0.00000000',
      };
    }

    const totalumCredits = readTotalumCredits(input.totalumCredits);
    if (!totalumCredits) {
      // Authoritative usage is not available yet. Keep the event pending and
      // retry later; never assume zero.
      return {
        ok: true,
        charged: '0.00000000',
        duplicate: false,
        pending: true,
        unbilled: '0.00000000',
      };
    }

    const mavlyCredits = convertTotalumToMavly(
      totalumCredits,
      this.conversionRate()
    );
    const reservationKey =
      (eventRow.source_payload as { reservationKey?: string } | null)
        ?.reservationKey ?? null;

    const { data, error } = await admin.rpc('credit_engine_settle', {
      p_user_id: input.userId,
      p_settlement_key: `usage:gen:${input.totalumProjectId}:${input.runId}`,
      p_reservation_key: reservationKey,
      p_transaction_type: 'actual_usage',
      p_event_type: 'generation',
      p_event_key: eventRow.idempotency_key,
      p_totalum_credits: toLedgerString(totalumCredits),
      p_mavly_credits: toLedgerString(mavlyCredits),
      p_conversion_rate: this.conversionRate(),
      p_project_id: input.projectId,
      p_totalum_project_id: input.totalumProjectId,
      p_totalum_run_id: input.runId,
      p_operation_id: eventRow.operation_id,
      p_source_endpoint: '/projects/:projectId/agent/status',
      p_description:
        input.description ??
        `Generation run ${input.runId} (${totalumCredits.toString()} Totalum credits)`,
      p_metadata: {
        totalumCreditsSpent: totalumCredits.toString(),
        runId: input.runId,
      },
    });

    if (error || !data) {
      return {
        ok: false,
        code: 'SETTLEMENT_FAILED',
        message: rpcError(error),
      };
    }

    const result = data as {
      ok: boolean;
      duplicate?: boolean;
      charged?: number | string;
      unbilled?: number | string;
    };

    if (!result.ok) {
      return {
        ok: false,
        code: 'SETTLEMENT_REJECTED',
        message: 'The settlement was rejected by the database.',
      };
    }

    return {
      ok: true,
      charged: toLedgerString(result.charged ?? 0),
      duplicate: Boolean(result.duplicate),
      pending: false,
      unbilled: toLedgerString(result.unbilled ?? 0),
    };
  }

  /** Releases an unused generation reservation (for example: no run started). */
  async releaseReservation(
    userId: string,
    reservationKey: string,
    reason: string
  ): Promise<Result<{ released: string }>> {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc('credit_engine_release', {
      p_user_id: userId,
      p_reservation_key: reservationKey,
      p_reason: reason,
    });
    if (error || !data) {
      return {
        ok: false,
        code: 'RELEASE_FAILED',
        message: rpcError(error),
      };
    }
    const result = data as { released?: number | string };
    return { ok: true, released: toLedgerString(result.released ?? 0) };
  }

  // -------------------------------------------------------------------------
  // Persistent generation operations (migration 018)
  // -------------------------------------------------------------------------

  /**
   * Server-only database client. Never returned to a request handler; used by
   * the upstream budget and reconciler modules.
   */
  serviceClient(): SupabaseClient | null {
    return this.admin();
  }

  private generationActiveError():
    | { ok: false; code: string; message: string }
    | null {
    if (!this.active) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_INACTIVE',
        message:
          this.configError ??
          'The credit engine is disabled. No generation was started.',
      };
    }
    if (!this.admin()) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    return null;
  }

  /** Creates or resumes the persistent operation for one client operation id. */
  async beginGenerationOperation(input: {
    userId: string;
    projectId: string;
    totalumProjectId: string;
    operationId: string;
    reservedCredits: string;
    authorizedCredits?: string | null;
  }): Promise<
    Result<{ duplicate: boolean; operation: GenerationOperation }>
  > {
    const inactive = this.generationActiveError();
    if (inactive) return inactive;
    const admin = this.admin()!;

    const { data, error } = await admin.rpc('generation_operation_begin', {
      p_user_id: input.userId,
      p_project_id: input.projectId,
      p_totalum_project_id: input.totalumProjectId,
      p_client_operation_id: input.operationId,
      p_reserved_credits: toLedgerString(input.reservedCredits),
      p_conversion_rate: this.engineSettings.conversionRate,
      p_authorized_credits: input.authorizedCredits ?? null,
    });
    if (error || !data) {
      return {
        ok: false,
        code: 'GENERATION_OPERATION_FAILED',
        message: rpcError(error),
      };
    }
    const result = data as {
      ok?: boolean;
      duplicate?: boolean;
      operation?: unknown;
      error?: string;
    };
    if (result.ok !== true) {
      return {
        ok: false,
        code: result.error ?? 'GENERATION_OPERATION_FAILED',
        message: 'The generation operation could not be recorded.',
      };
    }
    const operation = toGenerationOperation(result.operation);
    if (!operation) {
      return {
        ok: false,
        code: 'GENERATION_OPERATION_INVALID',
        message: 'The generation operation record is invalid.',
      };
    }
    return {
      ok: true,
      duplicate: Boolean(result.duplicate),
      operation,
    };
  }

  /**
   * Records the authoritative Totalum project id (often corrected on launch).
   *
   * Returns the updated operation on success, and `null` ONLY after a logged,
   * structured failure. This write is the single durable trace of a real
   * remote project id when Totalum suffixes the requested id, so swallowing
   * the error here once turned recoverable launches into orphaned remote
   * projects. Callers MUST treat `null` as a failure and keep the operation
   * recoverable; they must never proceed as if the id were stored.
   */
  async setGenerationOperationProject(
    operationId: string,
    totalumProjectId: string,
    context?: { requestId?: string; stage?: string }
  ): Promise<GenerationOperation | null> {
    const admin = this.admin();
    if (!admin) {
      console.error(
        '[credits] setGenerationOperationProject: service-role client unavailable',
        {
          operationId,
          totalumProjectId,
          requestId: context?.requestId ?? null,
          failureStage: context?.stage ?? 'operation_project_persistence',
          errorCode: 'CREDIT_ENGINE_UNAVAILABLE',
          retryability: 'retryable',
        }
      );
      return null;
    }
    const { data, error } = await admin.rpc(
      'generation_operation_set_project',
      {
        p_operation_id: operationId,
        p_totalum_project_id: totalumProjectId,
      }
    );
    if (error) {
      console.error(
        '[credits] setGenerationOperationProject RPC failed',
        {
          operationId,
          totalumProjectId,
          requestId: context?.requestId ?? null,
          failureStage: context?.stage ?? 'operation_project_persistence',
          errorCode: error.code ?? 'OPERATION_PROJECT_PERSISTENCE_FAILED',
          errorMessage: error.message,
          retryability: 'retryable',
        }
      );
      return null;
    }
    const operation = toGenerationOperation(
      (data as { operation?: unknown } | null)?.operation
    );
    if (!operation) {
      console.error(
        '[credits] setGenerationOperationProject returned an invalid operation',
        {
          operationId,
          totalumProjectId,
          requestId: context?.requestId ?? null,
          failureStage: context?.stage ?? 'operation_project_persistence',
          errorCode: 'OPERATION_PROJECT_INVALID',
          retryability: 'retryable',
        }
      );
      return null;
    }
    return operation;
  }

  /** Persists the deterministic ledger reservation key for an operation. */
  async setGenerationReservation(input: {
    operationId: string;
    reservationKey: string;
    reservedCredits: string;
  }): Promise<Result<{ operation: GenerationOperation }>> {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc(
      'generation_operation_set_reservation',
      {
        p_operation_id: input.operationId,
        p_reservation_key: input.reservationKey,
        p_reserved_credits: input.reservedCredits,
      }
    );
    const operation = toGenerationOperation(
      (data as { operation?: unknown } | null)?.operation
    );
    if (error || !operation) {
      return {
        ok: false,
        code: 'GENERATION_STATE_FAILED',
        message: rpcError(error),
      };
    }
    return { ok: true, operation };
  }

  /** Exactly one concurrent request can claim the Totalum submission. */
  async claimGenerationSubmission(operationId: string): Promise<
    Result<{ claimed: boolean; operation: GenerationOperation }>
  > {
    const inactive = this.generationActiveError();
    if (inactive) return inactive;
    const admin = this.admin()!;
    const { data, error } = await admin.rpc('generation_claim_submission', {
      p_operation_id: operationId,
    });
    if (error || !data) {
      return {
        ok: false,
        code: 'GENERATION_CLAIM_FAILED',
        message: rpcError(error),
      };
    }
    const result = data as {
      ok?: boolean;
      claimed?: boolean;
      operation?: unknown;
      error?: string;
    };
    const operation = toGenerationOperation(result.operation);
    if (result.ok !== true || !operation) {
      return {
        ok: false,
        code: result.error ?? 'GENERATION_CLAIM_FAILED',
        message: 'The generation submission could not be claimed.',
      };
    }
    return { ok: true, claimed: Boolean(result.claimed), operation };
  }

  async markGenerationSubmitted(input: {
    operationId: string;
    runId: string;
    state?: 'submitted' | 'running';
  }): Promise<Result<{ operation: GenerationOperation }>> {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc('generation_mark_submitted', {
      p_operation_id: input.operationId,
      p_totalum_run_id: input.runId,
      p_state: input.state ?? 'submitted',
    });
    const operation = toGenerationOperation(
      (data as { operation?: unknown } | null)?.operation
    );
    if (error || !operation) {
      return {
        ok: false,
        code: 'GENERATION_STATE_FAILED',
        message: rpcError(error),
      };
    }
    return { ok: true, operation };
  }

  async markGenerationSubmissionUnknown(
    operationId: string,
    reason: string
  ): Promise<Result<{ operation: GenerationOperation }>> {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc(
      'generation_mark_submission_unknown',
      { p_operation_id: operationId, p_reason: reason }
    );
    const operation = toGenerationOperation(
      (data as { operation?: unknown } | null)?.operation
    );
    if (error || !operation) {
      return {
        ok: false,
        code: 'GENERATION_STATE_FAILED',
        message: rpcError(error),
      };
    }
    return { ok: true, operation };
  }

  async markGenerationUsagePending(input: {
    operationId: string;
    runId: string | null;
    reason: string;
  }): Promise<Result<{ operation: GenerationOperation }>> {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc(
      'generation_mark_usage_pending',
      {
        p_operation_id: input.operationId,
        p_totalum_run_id: input.runId,
        p_reason: input.reason,
      }
    );
    const operation = toGenerationOperation(
      (data as { operation?: unknown } | null)?.operation
    );
    if (error || !operation) {
      return {
        ok: false,
        code: 'GENERATION_STATE_FAILED',
        message: rpcError(error),
      };
    }
    return { ok: true, operation };
  }

  async adoptGenerationRun(
    operationId: string,
    runId: string
  ): Promise<Result<{ operation: GenerationOperation }>> {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc('generation_adopt_run', {
      p_operation_id: operationId,
      p_totalum_run_id: runId,
    });
    const operation = toGenerationOperation(
      (data as { operation?: unknown } | null)?.operation
    );
    if (error || !operation) {
      return {
        ok: false,
        code: 'GENERATION_STATE_FAILED',
        message: rpcError(error),
      };
    }
    return { ok: true, operation };
  }

  /** Marks an operation as running after a non-terminal observation. */
  async markGenerationRunning(
    operationId: string,
    runId: string | null
  ): Promise<Result<{ operation: GenerationOperation }>> {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc('generation_mark_running', {
      p_operation_id: operationId,
      p_totalum_run_id: runId,
    });
    const operation = toGenerationOperation(
      (data as { operation?: unknown } | null)?.operation
    );
    if (error || !operation) {
      return {
        ok: false,
        code: 'GENERATION_STATE_FAILED',
        message: rpcError(error),
      };
    }
    return { ok: true, operation };
  }

  /** True while this customer has an unreviewed unbilled overrun. */
  async readOverrunStatus(userId: string): Promise<{
    pending: boolean;
    count: number;
    credits: string;
  }> {
    const admin = this.admin();
    if (!admin) return { pending: false, count: 0, credits: '0.00000000' };
    const { data, error } = await admin.rpc('generation_overrun_pending', {
      p_user_id: userId,
    });
    if (error || !data) {
      return { pending: false, count: 0, credits: '0.00000000' };
    }
    const result = data as {
      pending?: boolean;
      count?: number;
      credits?: number | string;
    };
    return {
      pending: result.pending === true,
      count: Number(result.count ?? 0),
      credits: toLedgerString(result.credits ?? 0),
    };
  }

  async markGenerationReconciliationRequired(
    operationId: string,
    reason: string
  ): Promise<Result<{ ok: true }>> {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { error } = await admin.rpc(
      'generation_mark_reconciliation_required',
      { p_operation_id: operationId, p_reason: reason }
    );
    if (error) {
      return {
        ok: false,
        code: 'GENERATION_STATE_FAILED',
        message: rpcError(error),
      };
    }
    return { ok: true };
  }

  /**
   * Settles authoritative Totalum usage for one persistent operation.
   * Missing usage keeps the operation pending; it never settles zero.
   */
  async settleGenerationOperation(input: {
    operationId: string;
    userId: string;
    runId: string | null;
    totalumCredits: unknown;
    description?: string;
    metadata?: Record<string, unknown>;
    taskState?: string | null;
  }): Promise<
    Result<{
      charged: string;
      duplicate: boolean;
      pending: boolean;
      unbilled: string;
      state: string;
    }>
  > {
    if (!this.active) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_INACTIVE',
        message:
          this.configError ??
          'The credit engine is disabled. Usage was not settled.',
      };
    }
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }

    const parsed = readTotalumCredits(input.totalumCredits);
    if (input.totalumCredits !== null && input.totalumCredits !== undefined && !parsed) {
      return {
        ok: false,
        code: 'INVALID_TOTALUM_USAGE',
        message: 'Totalum reported an invalid usage value.',
      };
    }

    // Cost and margin (Credit Engine V2) are internal reporting only. They
    // never decide the customer charge. The customer charge is always the
    // verified Totalum usage multiplied by the configured rate.
    const v2 = this.serverConfig
      ? getCreditEngineV2Settings(this.serverConfig)
      : null;

    const rate = this.conversionRate();
    const mavlyCredits = parsed
      ? convertTotalumToMavly(parsed, rate)
      : null;

    // Never pass an authorization or reservation cap: a reservation is a
    // temporary hold only. Insufficient balance is handled atomically by
    // credit_engine_settle (charge up to available, record the remainder as
    // outstanding and mark reconciliation required).
    const { data, error } = await admin.rpc(
      'credit_engine_settle_generation',
      {
        p_operation_id: input.operationId,
        p_user_id: input.userId,
        p_totalum_run_id: input.runId,
        p_totalum_credits: parsed ? toLedgerString(parsed) : null,
        p_mavly_credits: mavlyCredits ? toLedgerString(mavlyCredits) : null,
        p_conversion_rate: rate,
        p_description:
          input.description ??
          (parsed
            ? `Generation run ${input.runId ?? ''} (${parsed.toString()} Totalum credits × ${rate})`
            : 'Generation usage pending'),
        p_metadata: {
          ...(input.metadata ?? {}),
          appliedMultiplier: rate,
          verifiedTotalumCredits: parsed ? toLedgerString(parsed) : null,
          calculatedMavlyCredits: mavlyCredits
            ? toLedgerString(mavlyCredits)
            : null,
          usageSource: '/projects/:projectId/agent/status',
        },
        p_authorized_credits: null,
      }
    );
    if (error || !data) {
      return {
        ok: false,
        code: 'SETTLEMENT_FAILED',
        message: rpcError(error),
      };
    }
    const result = data as {
      ok?: boolean;
      error?: string;
      duplicate?: boolean;
      pending?: boolean;
      charged?: number | string;
      unbilled?: number | string;
      state?: string;
    };
    if (result.ok !== true) {
      return {
        ok: false,
        code: result.error ?? 'SETTLEMENT_REJECTED',
        message: 'The settlement was rejected by the database.',
      };
    }
    if (v2 && (v2.shadowMode || v2.enabled) && this.serverConfig && parsed) {
      try {
        await observeGenerationShadow({
          config: this.serverConfig,
          admin,
          operationId: input.operationId,
          userId: input.userId,
          projectId: '',
          totalumProjectId: '',
          runId: input.runId,
          totalumCredits: parsed,
          taskState: input.taskState ?? null,
        });
      } catch (err) {
        console.error('[credits:v2] shadow observation skipped', {
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return {
      ok: true,
      charged: toLedgerString(result.charged ?? 0),
      duplicate: Boolean(result.duplicate),
      pending: Boolean(result.pending),
      unbilled: toLedgerString(result.unbilled ?? 0),
      state: String(result.state ?? 'settled'),
    };
  }

  /** Releases an operation whose authoritative usage is zero/not accepted. */
  async releaseGenerationOperation(input: {
    operationId: string;
    userId: string;
    reason: string;
    state?: 'released' | 'failed';
  }): Promise<
    Result<{ released: string; duplicate: boolean; state: string }>
  > {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc(
      'credit_engine_release_generation',
      {
        p_operation_id: input.operationId,
        p_user_id: input.userId,
        p_reason: input.reason,
        p_state: input.state ?? 'released',
      }
    );
    if (error || !data) {
      return {
        ok: false,
        code: 'RELEASE_FAILED',
        message: rpcError(error),
      };
    }
    const result = data as {
      ok?: boolean;
      error?: string;
      released?: number | string;
      duplicate?: boolean;
      state?: string;
    };
    if (result.ok !== true) {
      return {
        ok: false,
        code: result.error ?? 'RELEASE_REJECTED',
        message: 'The release was rejected by the database.',
      };
    }
    return {
      ok: true,
      released: toLedgerString(result.released ?? 0),
      duplicate: Boolean(result.duplicate),
      state: String(result.state ?? 'released'),
    };
  }

  async getGenerationOperation(
    userId: string,
    operationId: string
  ): Promise<GenerationOperation | null> {
    const admin = this.admin();
    if (!admin) return null;
    const { data, error } = await admin.rpc('generation_operation_get', {
      p_user_id: userId,
      p_client_operation_id: operationId,
    });
    if (error) return null;
    return toGenerationOperation(data);
  }

  async rememberGenerationPrompt(input: {
    operationId: string;
    userId: string;
    prompt: string;
  }): Promise<boolean> {
    const admin = this.admin();
    if (!admin) return false;
    const { error } = await admin.rpc('generation_operation_remember_prompt', {
      p_operation_id: input.operationId,
      p_user_id: input.userId,
      p_prompt: input.prompt,
    });
    return !error;
  }

  async saveGenerationCheckpoint(input: {
    operationId: string;
    userId: string;
    checkpoint: Record<string, unknown>;
  }): Promise<Result<{ operation: GenerationOperation }>> {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc('generation_save_checkpoint', {
      p_operation_id: input.operationId,
      p_user_id: input.userId,
      p_checkpoint: input.checkpoint,
    });
    const result = (data ?? {}) as {
      ok?: boolean;
      error?: string;
      operation?: unknown;
    };
    const operation = toGenerationOperation(result.operation);
    if (error || result.ok !== true || !operation) {
      return {
        ok: false,
        code: result.error ?? 'CHECKPOINT_FAILED',
        message: rpcError(error),
      };
    }
    return { ok: true, operation };
  }

  async pauseGenerationForCredits(input: {
    operationId: string;
    userId: string;
    checkpoint: Record<string, unknown>;
    reason?: string;
  }): Promise<
    Result<{
      duplicate: boolean;
      availableCredits: string;
      operation: GenerationOperation;
    }>
  > {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc('generation_pause_for_credits', {
      p_operation_id: input.operationId,
      p_user_id: input.userId,
      p_checkpoint: input.checkpoint,
      p_reason: input.reason ?? 'INSUFFICIENT_CREDITS',
    });
    const result = (data ?? {}) as {
      ok?: boolean;
      error?: string;
      duplicate?: boolean;
      availableCredits?: number | string;
      operation?: unknown;
    };
    const operation = toGenerationOperation(result.operation);
    if (error || result.ok !== true || !operation) {
      return {
        ok: false,
        code: result.error ?? 'PAUSE_FAILED',
        message: rpcError(error),
      };
    }
    return {
      ok: true,
      duplicate: Boolean(result.duplicate),
      availableCredits: toLedgerString(result.availableCredits ?? 0),
      operation,
    };
  }

  async prepareGenerationResume(input: {
    operationId: string;
    userId: string;
  }): Promise<
    Result<{
      duplicate: boolean;
      availableCredits: string;
      operation: GenerationOperation;
    }>
  > {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc('generation_prepare_resume', {
      p_operation_id: input.operationId,
      p_user_id: input.userId,
    });
    const result = (data ?? {}) as {
      ok?: boolean;
      error?: string;
      duplicate?: boolean;
      availableCredits?: number | string;
      operation?: unknown;
    };
    const operation = toGenerationOperation(result.operation);
    if (error || result.ok !== true || !operation) {
      return {
        ok: false,
        code: result.error ?? 'RESUME_FAILED',
        message: rpcError(error),
        details: {
          availableCredits: result.availableCredits,
        },
      };
    }
    return {
      ok: true,
      duplicate: Boolean(result.duplicate),
      availableCredits: toLedgerString(result.availableCredits ?? 0),
      operation,
    };
  }

  async cancelGenerationJob(input: {
    operationId: string;
    userId: string;
    reason?: string;
  }): Promise<
    Result<{ duplicate: boolean; operation: GenerationOperation }>
  > {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc('generation_cancel_job', {
      p_operation_id: input.operationId,
      p_user_id: input.userId,
      p_reason: input.reason ?? 'USER_STOPPED',
    });
    const result = (data ?? {}) as {
      ok?: boolean;
      error?: string;
      duplicate?: boolean;
      operation?: unknown;
    };
    const operation = toGenerationOperation(result.operation);
    if (error || result.ok !== true || !operation) {
      return {
        ok: false,
        code: result.error ?? 'CANCEL_FAILED',
        message: rpcError(error),
      };
    }
    return {
      ok: true,
      duplicate: Boolean(result.duplicate),
      operation,
    };
  }

  async getLatestGenerationOperationForProject(
    userId: string,
    totalumProjectId: string
  ): Promise<GenerationOperation | null> {
    const admin = this.admin();
    if (!admin) return null;
    const { data, error } = await admin
      .from('generation_operations')
      .select('*')
      .eq('user_id', userId)
      .eq('totalum_project_id', totalumProjectId)
      .order('created_at', { ascending: false })
      .limit(5);
    if (error || !Array.isArray(data)) return null;
    for (const row of data) {
      const op = toGenerationOperation(row);
      if (op) return op;
    }
    return null;
  }

  /**
   * Latest operation for a project id, matching either the originally
   * requested project id or the authoritative Totalum id. Used by launch
   * idempotency so a retry with a fresh client operation id still replays the
   * existing operation instead of creating a second remote project.
   */
  async getLatestLaunchOperationForProject(
    userId: string,
    projectId: string
  ): Promise<GenerationOperation | null> {
    const admin = this.admin();
    if (!admin) return null;
    const { data, error } = await admin
      .from('generation_operations')
      .select('*')
      .eq('user_id', userId)
      .or(`project_id.eq.${projectId},totalum_project_id.eq.${projectId}`)
      .order('created_at', { ascending: false })
      .limit(5);
    if (error || !Array.isArray(data)) return null;
    for (const row of data) {
      const op = toGenerationOperation(row);
      if (op) return op;
    }
    return null;
  }

  async getGenerationOperationForRun(input: {
    userId: string;
    totalumProjectId: string;
    runId: string;
  }): Promise<GenerationOperation | null> {
    const admin = this.admin();
    if (!admin) return null;
    const { data, error } = await admin.rpc('generation_operation_for_run', {
      p_user_id: input.userId,
      p_totalum_project_id: input.totalumProjectId,
      p_totalum_run_id: input.runId,
    });
    if (error) return null;
    return toGenerationOperation(data);
  }

  /** Ops that still need observation/settlement (reconciler input). */
  async listPendingGenerationOperations(
    limit = 100
  ): Promise<GenerationOperation[]> {
    const admin = this.admin();
    if (!admin) return [];
    const { data, error } = await admin.rpc('generation_operations_pending', {
      p_limit: limit,
    });
    if (error || !Array.isArray(data)) return [];
    return data
      .map((row) => toGenerationOperation(row))
      .filter((row): row is GenerationOperation => row !== null);
  }


  private async settleFixedLike(input: {
    userId: string;
    projectId: string;
    totalumProjectId: string;
    operationId: string;
    actionKey: string;
    reservationKey: string | null;
    totalumCredits: unknown;
    transactionType: 'fixed_action_usage' | 'infrastructure_usage';
    eventType: 'fixed_action' | 'infrastructure';
    sourceEndpoint: string;
    description: string;
    metadata?: Record<string, unknown>;
  }): Promise<
    Result<{ charged: string; duplicate: boolean; pending: boolean; unbilled: string }>
  > {
    if (!this.active) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_INACTIVE',
        message: this.configError ?? 'The credit engine is disabled.',
      };
    }
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }

    const totalumCredits = readTotalumCredits(input.totalumCredits);
    if (!totalumCredits) {
      return {
        ok: true,
        charged: '0.00000000',
        duplicate: false,
        pending: true,
        unbilled: '0.00000000',
      };
    }

    const mavlyCredits = convertTotalumToMavly(
      totalumCredits,
      this.conversionRate()
    );
    const settlementKey = `usage:${input.transactionType}:${input.actionKey}:${input.totalumProjectId}:${input.operationId}`;

    const { data, error } = await admin.rpc('credit_engine_settle', {
      p_user_id: input.userId,
      p_settlement_key: settlementKey,
      p_reservation_key: input.reservationKey,
      p_transaction_type: input.transactionType,
      p_event_type: input.eventType,
      p_event_key: `event:${settlementKey}`,
      p_totalum_credits: toLedgerString(totalumCredits),
      p_mavly_credits: toLedgerString(mavlyCredits),
      p_conversion_rate: this.conversionRate(),
      p_project_id: input.projectId,
      p_totalum_project_id: input.totalumProjectId,
      p_totalum_run_id: null,
      p_operation_id: input.operationId,
      p_source_endpoint: input.sourceEndpoint,
      p_description: input.description,
      p_metadata: input.metadata ?? {},
    });

    if (error || !data) {
      return {
        ok: false,
        code: 'SETTLEMENT_FAILED',
        message: rpcError(error),
      };
    }
    const result = data as {
      ok: boolean;
      duplicate?: boolean;
      charged?: number | string;
      unbilled?: number | string;
    };
    if (!result.ok) {
      return {
        ok: false,
        code: 'SETTLEMENT_REJECTED',
        message: 'The settlement was rejected by the database.',
      };
    }
    return {
      ok: true,
      charged: toLedgerString(result.charged ?? 0),
      duplicate: Boolean(result.duplicate),
      pending: false,
      unbilled: toLedgerString(result.unbilled ?? 0),
    };
  }

  /** Settles a fixed-price action with its authoritative charge. */
  async settleFixedAction(input: {
    userId: string;
    projectId: string;
    totalumProjectId: string;
    operationId: string;
    actionKey: string;
    reservationKey: string | null;
    totalumCredits: unknown;
    description: string;
    metadata?: Record<string, unknown>;
  }): Promise<
    Result<{ charged: string; duplicate: boolean; pending: boolean; unbilled: string }>
  > {
    return this.settleFixedLike({
      ...input,
      transactionType: 'fixed_action_usage',
      eventType: 'fixed_action',
      sourceEndpoint: `/actions/${input.actionKey}`,
    });
  }

  /** Settles an infrastructure usage charge with a stable daily identity. */
  async settleInfrastructure(input: {
    userId: string;
    projectId: string;
    totalumProjectId: string;
    operationId: string;
    actionKey: string;
    totalumCredits: unknown;
    description: string;
    metadata?: Record<string, unknown>;
  }): Promise<
    Result<{ charged: string; duplicate: boolean; pending: boolean; unbilled: string }>
  > {
    return this.settleFixedLike({
      ...input,
      reservationKey: null,
      transactionType: 'infrastructure_usage',
      eventType: 'infrastructure',
      sourceEndpoint: '/api/v1/credits/spending-analytics',
    });
  }

  /** Reserves credits for a fixed-price action price when the price is known. */
  async reserveFixedAction(input: {
    userId: string;
    projectId: string;
    totalumProjectId: string;
    actionKey: string;
    operationId: string;
    amount: string;
  }): Promise<
    Result<{ reservationKey: string; reserved: string; available: string | null }>
  > {
    if (!this.active) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_INACTIVE',
        message: this.configError ?? 'The credit engine is disabled.',
      };
    }
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    if (!(await this.syncMonthlyAllowance(admin, input.userId))) {
      return {
        ok: false,
        code: 'PLAN_ALLOWANCE_SYNC_FAILED',
        message: 'The current plan allowance could not be verified.',
      };
    }
    const reservationKey = `reserve:fixed:${input.actionKey}:${input.userId}:${input.totalumProjectId}:${input.operationId}`;
    const { data, error } = await admin.rpc('credit_engine_reserve', {
      p_user_id: input.userId,
      p_amount: input.amount,
      p_idempotency_key: reservationKey,
      p_operation_id: input.operationId,
      p_project_id: input.projectId,
      p_totalum_project_id: input.totalumProjectId,
      p_description: `Fixed action reservation: ${input.actionKey}`,
      p_metadata: { kind: 'fixed_action', actionKey: input.actionKey },
    });
    if (error || !data) {
      return {
        ok: false,
        code: 'RESERVATION_FAILED',
        message: rpcError(error),
      };
    }
    const result = data as {
      ok: boolean;
      error?: string;
      available?: number | string;
      reserved?: number | string;
    };
    if (!result.ok) {
      return {
        ok: false,
        code: result.error ?? 'INSUFFICIENT_CREDITS',
        message: 'You do not have enough Mavly credits for this action.',
        details: { available: result.available, required: input.amount },
      };
    }
    return {
      ok: true,
      reservationKey,
      reserved: toLedgerString(result.reserved ?? input.amount),
      available:
        result.available === undefined
          ? null
          : toLedgerString(result.available),
    };
  }

  /** Grants subscription credits. Idempotent per billing reference. */
  async grantSubscriptionCredits(input: {
    userId: string;
    amount: string;
    idempotencyKey: string;
    description: string;
    metadata?: Record<string, unknown>;
  }): Promise<Result<{ granted: boolean }>> {
    return this.grant('subscription', input);
  }

  /** Grants purchased (recharge) credits. Idempotent per payment reference. */
  async grantPurchasedCredits(input: {
    userId: string;
    amount: string;
    idempotencyKey: string;
    description: string;
    metadata?: Record<string, unknown>;
  }): Promise<Result<{ granted: boolean }>> {
    return this.grant('purchased', input);
  }

  private async grant(
    source: 'subscription' | 'purchased',
    input: {
      userId: string;
      amount: string;
      idempotencyKey: string;
      description: string;
      metadata?: Record<string, unknown>;
    }
  ): Promise<Result<{ granted: boolean }>> {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const amount = toDecimal(input.amount);
    if (amount.lte(0)) {
      return {
        ok: false,
        code: 'INVALID_CREDIT_AMOUNT',
        message: 'The grant amount must be positive.',
      };
    }
    const { data, error } = await admin.rpc('credit_engine_grant', {
      p_user_id: input.userId,
      p_source: source,
      p_amount: toLedgerString(amount),
      p_idempotency_key: input.idempotencyKey,
      p_description: input.description,
      p_metadata: input.metadata ?? {},
    });
    if (error || !data) {
      return {
        ok: false,
        code: 'GRANT_FAILED',
        message: rpcError(error),
      };
    }
    const result = data as { ok?: boolean; granted?: boolean; duplicate?: boolean };
    return {
      ok: true,
      granted: Boolean(result.granted) && !result.duplicate,
    };
  }

  /**
   * Reconciles the plan-allowance bucket for one period. This is the only way
   * an administrator plan change moves plan credits: the delta is computed
   * deterministically from the plan allowance and what was already consumed,
   * and it is applied through the same append-only ledger with a stable
   * idempotency key. Purchased and referral credits are never touched.
   */
  async reconcileAllowance(input: {
    userId: string;
    delta: string;
    idempotencyKey: string;
    description: string;
    metadata?: Record<string, unknown>;
  }): Promise<Result<{ applied: string; duplicate: boolean }>> {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const delta = toDecimal(input.delta);
    const { data, error } = await admin.rpc(
      'admin_plan_reconcile_allowance',
      {
        p_user_id: input.userId,
        p_delta: toLedgerString(delta),
        p_idempotency_key: input.idempotencyKey,
        p_description: input.description,
        p_metadata: input.metadata ?? {},
      }
    );
    if (error || !data) {
      return {
        ok: false,
        code: 'PLAN_ALLOWANCE_RECONCILE_FAILED',
        message: rpcError(error),
      };
    }
    const result = data as {
      ok?: boolean;
      applied?: number | string;
      duplicate?: boolean;
    };
    if (result.ok === false) {
      return {
        ok: false,
        code: 'PLAN_ALLOWANCE_RECONCILE_REJECTED',
        message: 'The plan allowance could not be reconciled.',
      };
    }
    return {
      ok: true,
      applied: toLedgerString(result.applied ?? 0),
      duplicate: Boolean(result.duplicate),
    };
  }

  /** Creates a compensating adjustment. Never edits an existing row. */
  async adjust(input: {
    userId: string;
    source: 'subscription' | 'purchased';
    delta: string;
    idempotencyKey: string;
    description: string;
    metadata?: Record<string, unknown>;
  }): Promise<Result<{ applied: string }>> {
    const admin = this.admin();
    if (!admin) {
      return {
        ok: false,
        code: 'CREDIT_ENGINE_UNAVAILABLE',
        message: 'The credit database is not configured.',
      };
    }
    const { data, error } = await admin.rpc('credit_engine_adjust', {
      p_user_id: input.userId,
      p_source: input.source,
      p_delta: toLedgerString(input.delta),
      p_idempotency_key: input.idempotencyKey,
      p_description: input.description,
      p_metadata: input.metadata ?? {},
    });
    if (error || !data) {
      return {
        ok: false,
        code: 'ADJUSTMENT_FAILED',
        message: rpcError(error),
      };
    }
    const result = data as { ok?: boolean; applied?: number | string; error?: string };
    if (result.ok === false) {
      return {
        ok: false,
        code: result.error ?? 'ADJUSTMENT_REJECTED',
        message: 'The adjustment could not be applied.',
      };
    }
    return { ok: true, applied: toLedgerString(result.applied ?? 0) };
  }
}

export function getCreditEngine(config: ServerConfig): CreditEngine {
  return new CreditEngine(createCreditEngine(config));
}
