import type { SupabaseClient } from '@supabase/supabase-js';
import Decimal from 'decimal.js';
import type { ServerConfig } from '../config.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';
import {
  convertTotalumToMavly,
  readTotalumCredits,
  toLedgerString,
  toDecimal,
} from './creditMath.ts';
import type { CreditEngineSettings } from './config.ts';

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
  totalAvailableCredits: string;
  currency: string;
  /** Entitlement values, read from the user's billing record. */
  planName: string;
  subscriptionStatus: string;
  billingCycle: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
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

export function createCreditEngine(config: ServerConfig): CreditEngineHandle {
  const { client } = getSupabaseAdminClient(config);
  const settings = config.credits;

  let configError: string | null = null;
  if (settings.enabled && !settings.active) {
    configError = settings.errors.join(' ');
  }

  return {
    settings,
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

interface AccountRow {
  subscriptionCredits: number | string;
  adminPlanCredits: number | string;
  purchasedCredits: number | string;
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

  constructor(private readonly handle: CreditEngineHandle) {
    this.engineSettings = handle.settings;
    this.adminClient = handle.admin;
    this.dbClient = handle.db ?? handle.admin;
    this.engineActive = handle.active;
    this.engineConfigError = handle.configError;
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

    const [entitlementRes, usageRes, pendingRes] = await Promise.all([
      db
        .from('mavly_billing_entitlements')
        .select(
          'plan, status, current_period_start, current_period_end, billing_cycle'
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
      db
        .from('credit_transactions')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('transaction_type', 'reservation')
        .eq('status', 'pending'),
    ]);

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
            }
          | null);

    // Billing period: the entitlement period when billing has run, otherwise
    // the current calendar month (UTC). All period figures come from ledger
    // rows inside that window, never from a plan constant.
    const now = new Date();
    const monthStart = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      1
    );
    const periodStart =
      entitlement?.current_period_start ?? new Date(monthStart).toISOString();
    const periodEnd = entitlement?.current_period_end ?? null;

    let periodQuery = db
      .from('credit_transactions')
      .select('mavly_credits, transaction_type, credit_source, created_at')
      .eq('user_id', userId)
      .gte('created_at', periodStart)
      .in('transaction_type', [
        'actual_usage',
        'fixed_action_usage',
        'infrastructure_usage',
        'subscription_grant',
        'admin_plan_grant',
        'admin_plan_adjustment',
      ]);
    if (periodEnd) periodQuery = periodQuery.lt('created_at', periodEnd);

    const { data: periodRows } = await periodQuery;
    let periodUsed = toDecimal(0);
    let periodAllocated = toDecimal(0);
    for (const row of (periodRows ?? []) as Array<{
      mavly_credits: number | string;
      transaction_type: string;
      credit_source: string;
    }>) {
      const amount = toDecimal(row.mavly_credits);
      if (
        row.transaction_type === 'subscription_grant' ||
        (row.transaction_type.startsWith('admin_plan_') &&
          row.credit_source === 'admin_plan')
      ) {
        periodAllocated = periodAllocated.plus(amount);
      } else if (amount.lt(0)) {
        periodUsed = periodUsed.plus(amount.abs());
      }
    }

    // Consumption is subscription-first, so a reservation reduces the
    // subscription balance for display purposes before purchased credits.
    const reserved = toDecimal(account.reservedCredits);
    const subscription = toDecimal(account.subscriptionCredits);
    const adminPlan = toDecimal(account.adminPlanCredits);
    const purchased = toDecimal(account.purchasedCredits);
    const availableSubscription = toDecimal(
      Decimal.max(subscription.minus(reserved), 0)
    );
    const reservedOverflow = toDecimal(
      Decimal.max(reserved.minus(subscription), 0)
    );
    const availableAdminPlan = toDecimal(
      Decimal.max(adminPlan.minus(reservedOverflow), 0)
    );
    const purchasedReservedOverflow = toDecimal(
      Decimal.max(reservedOverflow.minus(adminPlan), 0)
    );
    const availablePurchased = toDecimal(
      Decimal.max(purchased.minus(purchasedReservedOverflow), 0)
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
        totalAvailableCredits: toLedgerString(account.totalAvailableCredits),
        currency: account.currency ?? 'CREDITS',
        planName: entitlement?.plan ?? 'Free',
        subscriptionStatus: entitlement?.status ?? 'none',
        billingCycle: entitlement?.billing_cycle ?? null,
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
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
        pendingSettlement: (pendingRes.count ?? 0) > 0,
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
