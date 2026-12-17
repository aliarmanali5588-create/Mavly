import type { SupabaseClient } from '@supabase/supabase-js';
import { Decimal } from 'decimal.js';
import { asDecimal, toUsdString } from './allocationHelpers.ts';
import type { EvaluatedCostEvent, CostSummary } from './costIntelligence.ts';
import type { RevenueLot } from './revenueAttribution.ts';
import type { CreditEngineV2Settings } from './config.ts';

/**
 * Persistence helpers for the Credit Engine V2 internal tables.
 *
 * All writes use the service-role client. Every insert is idempotent by a
 * stable key/constraint, and finalized financial snapshots are append-only.
 */

export interface CostEventContext {
  userId?: string | null;
  operationId?: string | null;
  clientOperationId?: string | null;
  projectId?: string | null;
  totalumProjectId?: string | null;
  totalumRunId?: string | null;
}

export async function ensureConfigVersion(
  admin: SupabaseClient | null,
  settings: CreditEngineV2Settings
): Promise<void> {
  if (!admin) return;
  const { data: existing } = await admin
    .from('credit_engine_config')
    .select('version, is_active, approval_status')
    .eq('version', settings.version)
    .maybeSingle();

  const row = {
    version: settings.version,
    config: {
      totalumCostPerCreditUsd: settings.totalumCostPerCreditUsd,
      targetMargin: settings.targetMargin,
      minimumMarginThreshold: settings.minimumMarginThreshold,
      preferredMargin: settings.preferredMargin,
      billingStrategy: settings.billingStrategy,
      settlementStrategy: settings.settlementStrategy,
      infrastructureAllocationEnabled: settings.infrastructureAllocationEnabled,
      infrastructureAllocationMethod: settings.infrastructureAllocationMethod,
      financialPrecision: settings.financialPrecision,
      rounding: settings.rounding,
      creditPrecision: settings.creditPrecision,
      reservationEnabled: settings.reservationEnabled,
      productionActivationRequiresApproval:
        settings.productionActivationRequiresApproval,
    },
    is_active: settings.active,
    approval_status: settings.active ? 'approved' : 'pending',
  };

  if (!existing) {
    const { error } = await admin
      .from('credit_engine_config')
      .insert(row)
      .select('id');
    if (error) {
      console.error('[credits:v2] config version insert failed', {
        version: settings.version,
        message: error.message,
      });
    }
    return;
  }
  if (settings.active && existing.approval_status !== 'approved') {
    const { error } = await admin
      .from('credit_engine_config')
      .update({
        config: row.config,
        is_active: true,
        approval_status: 'approved',
        approved_at: new Date().toISOString(),
      })
      .eq('version', settings.version);
    if (error) {
      console.error('[credits:v2] config version approval update failed', {
        version: settings.version,
        message: error.message,
      });
    }
  }
}

export async function insertCostEvent(
  admin: SupabaseClient | null,
  event: EvaluatedCostEvent,
  context: CostEventContext
): Promise<boolean> {
  if (!admin) return false;
  const { error } = await admin.from('credit_cost_events').insert(
    {
      user_id: context.userId ?? null,
      operation_id: context.operationId ?? null,
      client_operation_id: context.clientOperationId ?? null,
      project_id: context.projectId ?? null,
      totalum_project_id: context.totalumProjectId ?? null,
      totalum_run_id: context.totalumRunId ?? null,
      category: event.category,
      provider: event.provider,
      model: event.model,
      operation_kind: event.operationKind,
      provider_usage_id: event.providerUsageId,
      idempotency_key: event.idempotencyKey,
      input_tokens: event.inputTokens,
      output_tokens: event.outputTokens,
      cached_tokens: event.cachedTokens,
      reasoning_tokens: event.reasoningTokens,
      retries: event.retries,
      bundled: event.bundled,
      totalum_credits: event.totalumCredits,
      totalum_cost_per_credit_usd: event.totalumCostPerCreditUsd,
      billed_usd: event.billedUsd,
      cost_usd: event.costUsd,
      cost_status: event.costStatus,
      billable_to_customer: event.billableToCustomer,
      finalized: event.finalized,
      occurred_at: event.occurredAt,
      config_version: event.configVersion,
      metadata: event.metadata,
    },
    { count: 'exact' }
  );
  if (error && error.code !== '23505') {
    console.error('[credits:v2] cost event insert failed', {
      idempotencyKey: event.idempotencyKey,
      message: error.message,
    });
    return false;
  }
  return !error;
}

export interface CostEventRow {
  id: string;
  user_id: string | null;
  operation_id: string | null;
  client_operation_id: string | null;
  project_id: string | null;
  totalum_project_id: string | null;
  totalum_run_id: string | null;
  category: EvaluatedCostEvent['category'];
  provider: string;
  model: string | null;
  operation_kind: string | null;
  provider_usage_id: string;
  idempotency_key: string;
  input_tokens: number | null;
  output_tokens: number | null;
  cached_tokens: number | null;
  reasoning_tokens: number | null;
  retries: number;
  bundled: boolean;
  totalum_credits: string | null;
  totalum_cost_per_credit_usd: string | null;
  billed_usd: string | null;
  cost_usd: string;
  cost_status: EvaluatedCostEvent['costStatus'];
  billable_to_customer: boolean;
  finalized: boolean;
  counted?: boolean;
  occurred_at: string;
  config_version: string;
  metadata: Record<string, unknown>;
}

export async function listCostEventsForOperation(
  admin: SupabaseClient | null,
  operationId: string
): Promise<CostEventRow[]> {
  if (!admin) return [];
  const { data, error } = await admin
    .from('credit_cost_events')
    .select('*')
    .eq('operation_id', operationId)
    .order('created_at', { ascending: true })
    .limit(500);
  if (error) {
    console.error('[credits:v2] cost event read failed', {
      operationId,
      message: error.message,
    });
    return [];
  }
  return (data ?? []) as CostEventRow[];
}

export interface TaskCostRow {
  operation_id?: string | null;
  client_operation_id?: string | null;
  user_id?: string | null;
  project_id?: string | null;
  totalum_project_id?: string | null;
  totalum_run_id?: string | null;
  task_category: string;
  complexity: string;
  classification_confidence?: number | null;
  classification_signals?: unknown;
  preflight_estimated_credits?: string | null;
  preflight_estimated_usd?: string | null;
  estimate_source?: string | null;
  config_version: string;
  status: string;
  billable_to_customer?: boolean;
  totalum_cost_usd?: string | null;
  direct_ai_cost_usd?: string | null;
  infrastructure_cost_usd?: string | null;
  other_direct_cost_usd?: string | null;
  actual_cost_usd?: string | null;
  revenue_per_credit_usd?: string | null;
  required_credits?: string | null;
  authorized_credits?: string | null;
  charged_credits?: string | null;
  unbilled_credits?: string | null;
  actual_margin?: string | null;
  target_margin?: string | null;
  margin_status?: string | null;
  provider_usage_event_ids?: unknown;
  settlement_key?: string | null;
  idempotency_key: string;
  reconciled?: boolean;
  metadata?: Record<string, unknown>;
}

export async function upsertTaskCost(
  admin: SupabaseClient | null,
  row: TaskCostRow
): Promise<boolean> {
  if (!admin) return false;
  const { error } = await admin
    .from('credit_task_costs')
    .upsert(row, { onConflict: 'idempotency_key' });
  if (error) {
    console.error('[credits:v2] task cost upsert failed', {
      key: row.idempotency_key,
      message: error.message,
    });
    return false;
  }
  return true;
}

export async function upsertRevenueLots(
  admin: SupabaseClient | null,
  lots: RevenueLot[]
): Promise<void> {
  if (!admin || lots.length === 0) return;
  const rows = lots.map((lot) => ({
    user_id: lot.userId,
    lot_key: lot.lotKey,
    source_type: lot.sourceType,
    source_id: lot.sourceId,
    is_paid: lot.isPaid,
    verified: lot.verified,
    gross_revenue_usd: lot.grossRevenueUsd,
    net_revenue_usd: lot.netRevenueUsd,
    refund_usd: lot.refundUsd,
    tax_usd: lot.taxUsd,
    credits: lot.credits,
    effective_revenue_per_credit_usd: lot.effectiveRevenuePerCreditUsd,
    currency: lot.currency,
    period_start: lot.periodStart,
    period_end: lot.periodEnd,
    config_version: lot.configVersion,
    metadata: lot.metadata,
  }));
  const { error } = await admin
    .from('credit_revenue_lots')
    .upsert(rows, { onConflict: 'lot_key' });
  if (error) {
    console.error('[credits:v2] revenue lot upsert failed', {
      count: rows.length,
      message: error.message,
    });
  }
}

export interface MarginSnapshotRow {
  operation_id?: string | null;
  client_operation_id?: string | null;
  user_id?: string | null;
  project_id?: string | null;
  task_cost_id?: string | null;
  mode: 'preflight' | 'actual' | 'shadow';
  idempotency_key: string;
  config_version: string;
  actual_cost_usd: string;
  allocated_infrastructure_usd: string;
  revenue_usd: string;
  revenue_per_credit_usd?: string | null;
  target_margin: string;
  minimum_margin: string;
  preferred_margin: string;
  required_credits?: string | null;
  authorized_credits?: string | null;
  charged_credits: string;
  actual_margin?: string | null;
  margin_status?: string | null;
  projected_margin?: string | null;
  projected_margin_status?: string | null;
  cost_breakdown: Record<string, unknown>;
  unresolved?: boolean;
  unresolved_reason?: string | null;
  settlement_key?: string | null;
}

export async function insertMarginSnapshot(
  admin: SupabaseClient | null,
  row: MarginSnapshotRow
): Promise<boolean> {
  if (!admin) return false;
  const { error } = await admin.from('credit_margin_snapshots').insert(row);
  if (error && error.code !== '23505') {
    console.error('[credits:v2] margin snapshot insert failed', {
      key: row.idempotency_key,
      message: error.message,
    });
    return false;
  }
  return !error || error.code === '23505';
}

export interface CostAllocationRow {
  idempotency_key: string;
  period_key: string;
  period_start?: string | null;
  period_end?: string | null;
  task_id?: string | null;
  operation_id?: string | null;
  unallocated?: boolean;
  shared_cost_usd: string;
  weighted_usage?: string;
  total_weighted_usage?: string;
  allocated_cost_usd: string;
  allocation_method?: 'weighted_usage';
  snapshot?: Record<string, unknown>;
}

export async function insertCostAllocations(
  admin: SupabaseClient | null,
  rows: CostAllocationRow[]
): Promise<void> {
  if (!admin || rows.length === 0) return;
  const { error } = await admin
    .from('credit_cost_allocations')
    .upsert(rows, { onConflict: 'idempotency_key', ignoreDuplicates: true });
  if (error) {
    console.error('[credits:v2] allocation insert failed', {
      count: rows.length,
      message: error.message,
    });
  }
}

export interface ReconciliationRow {
  reconciliation_key: string;
  operation_id?: string | null;
  client_operation_id?: string | null;
  user_id?: string | null;
  project_id?: string | null;
  kind:
    | 'unresolved_revenue'
    | 'missing_telemetry'
    | 'duplicate_usage'
    | 'overrun'
    | 'reservation_mismatch'
    | 'settlement_mismatch'
    | 'failure_absorbed'
    | 'partial_generation'
    | 'timeout_ambiguous'
    | 'provider_ambiguous'
    | 'other';
  status?: 'pending' | 'resolved' | 'ignored' | 'duplicate';
  severity?: 'info' | 'warning' | 'critical';
  details?: Record<string, unknown>;
  config_version?: string | null;
}

export async function insertReconciliation(
  admin: SupabaseClient | null,
  row: ReconciliationRow
): Promise<void> {
  if (!admin) return;
  const { error } = await admin
    .from('credit_reconciliation')
    .upsert(
      {
        ...row,
        status: row.status ?? 'pending',
        severity: row.severity ?? 'warning',
        details: row.details ?? {},
      },
      { onConflict: 'reconciliation_key', ignoreDuplicates: true }
    );
  if (error) {
    console.error('[credits:v2] reconciliation insert failed', {
      key: row.reconciliation_key,
      message: error.message,
    });
  }
}

// ---------------------------------------------------------------------------
// Admin cost intelligence aggregation
// ---------------------------------------------------------------------------

export interface CostIntelligenceSnapshot {
  since: string;
  generatedAt: string;
  configVersion: string | null;
  actual: {
    totalProviderExpenditureUsd: string;
    totalumDevelopmentUsd: string;
    directAiInferenceUsd: string;
    directInfrastructureUsd: string;
    allocatedSharedInfrastructureUsd: string;
    otherDirectUsd: string;
    totalActualCostUsd: string;
    totalSettledOperationCostUsd: string;
    revenueAttributedToSettledUsd: string;
    grossProfitUsd: string;
    actualGrossMargin: string | null;
    averageCostPerGenerationUsd: string | null;
    averageCostByTaskCategory: Record<string, string>;
    providerModelCosts: Record<string, string>;
    failedGenerationCostsUsd: string;
    retryExpenditureUsd: string;
    settledGenerationCount: number;
    costEventCount: number;
  };
  estimated: {
    totalPreflightEstimatedUsd: string;
    preflightTaskCount: number;
    note: string;
  };
  unallocated: {
    infrastructureExpenditureUsd: string;
    note: string;
  };
  pending: {
    reconciliationCount: number;
    pendingReconciliationCostUsd: string;
    duplicateUsageEventCount: number;
    reservationOrSettlementMismatchCount: number;
    pendingGenerationOperationCount: number;
    unresolvedSnapshotCount: number;
    note: string;
  };
}

/**
 * Pure aggregation used by the admin reporting endpoint and unit tests.
 * Estimated and unallocated values are always reported separately from
 * verified actual expenditure.
 */
export function computeCostIntelligence(input: {
  since: string;
  generatedAt?: string;
  configVersion?: string | null;
  costEvents: CostEventRow[];
  taskCosts: Array<Record<string, unknown>>;
  allocations: Array<Record<string, unknown>>;
  reconciliations: Array<Record<string, unknown>>;
  generationOperations: Array<Record<string, unknown>>;
}): CostIntelligenceSnapshot {
  let totalum = new Decimal(0);
  let ai = new Decimal(0);
  let infraDirect = new Decimal(0);
  let infraShared = new Decimal(0);
  let other = new Decimal(0);
  let retry = new Decimal(0);
  let costEventCount = 0;
  const providerModel = new Map<string, Decimal>();
  const seen = new Set<string>();

  for (const event of input.costEvents) {
    if (seen.has(event.idempotency_key)) continue;
    seen.add(event.idempotency_key);
    if (event.bundled || !event.finalized || event.counted === false || event.cost_status !== 'actual') {
      continue;
    }
    const cost = asDecimal(event.cost_usd) ?? new Decimal(0);
    costEventCount += 1;
    if (event.retries > 0) retry = retry.plus(cost);
    switch (event.category) {
      case 'totalum_development':
        totalum = totalum.plus(cost);
        break;
      case 'ai_inference':
        ai = ai.plus(cost);
        break;
      case 'infrastructure_direct':
        infraDirect = infraDirect.plus(cost);
        break;
      case 'infrastructure_shared':
        infraShared = infraShared.plus(cost);
        break;
      case 'other_direct':
        other = other.plus(cost);
        break;
    }
    const key = `${event.provider}:${event.model ?? 'default'}`;
    providerModel.set(key, (providerModel.get(key) ?? new Decimal(0)).plus(cost));
  }

  let settledCost = new Decimal(0);
  let settledRevenue = new Decimal(0);
  let failedCost = new Decimal(0);
  let settledCount = 0;
  let estimatedTotal = new Decimal(0);
  let preflightCount = 0;
  const categoryTotals = new Map<string, { cost: Decimal; count: number }>();

  for (const task of input.taskCosts) {
    const status = String(task.status ?? '');
    const cost = asDecimal(task.actual_cost_usd) ?? new Decimal(0);
    const category = String(task.task_category ?? 'other');
    if (status === 'settled') {
      settledCount += 1;
      settledCost = settledCost.plus(cost);
      const r = asDecimal(task.revenue_per_credit_usd);
      const charged = asDecimal(task.charged_credits) ?? new Decimal(0);
      if (r && r.gt(0) && charged.gt(0)) {
        settledRevenue = settledRevenue.plus(charged.mul(r));
      }
      const entry = categoryTotals.get(category) ?? { cost: new Decimal(0), count: 0 };
      entry.cost = entry.cost.plus(cost);
      entry.count += 1;
      categoryTotals.set(category, entry);
    } else if (status === 'failed' || status === 'absorbed') {
      failedCost = failedCost.plus(cost);
    } else if (status === 'preflight') {
      preflightCount += 1;
      estimatedTotal = estimatedTotal.plus(
        asDecimal(task.preflight_estimated_usd) ?? new Decimal(0)
      );
    }
  }

  const totalProvider = totalum.plus(ai).plus(infraDirect).plus(other);
  const totalActual = totalProvider.plus(infraShared);
  const profit = settledRevenue.minus(settledCost);
  const margin =
    settledRevenue.gt(0) ? profit.dividedBy(settledRevenue).toFixed(6) : null;
  const averageCost = settledCount > 0 ? settledCost.dividedBy(settledCount) : null;

  const averageByCategory: Record<string, string> = {};
  for (const [category, entry] of categoryTotals) {
    averageByCategory[category] =
      entry.count > 0 ? toUsdString(entry.cost.dividedBy(entry.count)) : '0.00000000';
  }
  const providerModelCosts: Record<string, string> = {};
  for (const [key, value] of providerModel) {
    providerModelCosts[key] = toUsdString(value);
  }

  let unallocated = new Decimal(0);
  for (const row of input.allocations) {
    if (row.unallocated === true) {
      unallocated = unallocated.plus(asDecimal(row.allocated_cost_usd) ?? new Decimal(0));
    }
  }

  let pendingReconciliationCount = 0;
  let pendingReconciliationCost = new Decimal(0);
  let duplicateCount = 0;
  let mismatchCount = 0;
  const kindSet = new Set([
    'reservation_mismatch',
    'settlement_mismatch',
  ]);
  for (const row of input.reconciliations) {
    const status = String(row.status ?? 'pending');
    const kind = String(row.kind ?? 'other');
    if (kind === 'duplicate_usage') duplicateCount += 1;
    if (kindSet.has(kind)) mismatchCount += 1;
    if (status === 'pending') {
      pendingReconciliationCount += 1;
      const details = (row.details ?? {}) as Record<string, unknown>;
      pendingReconciliationCost = pendingReconciliationCost.plus(
        asDecimal(details.costUsd) ?? new Decimal(0)
      );
    }
  }

  let pendingOps = 0;
  for (const op of input.generationOperations) {
    const state = String(op.state ?? '');
    if (state !== 'settled' && state !== 'released' && state !== 'failed') {
      pendingOps += 1;
    }
  }

  let unresolvedSnapshots = 0;
  for (const task of input.taskCosts) {
    if (task.status === 'unresolved') unresolvedSnapshots += 1;
  }

  return {
    since: input.since,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    configVersion: input.configVersion ?? null,
    actual: {
      totalProviderExpenditureUsd: toUsdString(totalProvider),
      totalumDevelopmentUsd: toUsdString(totalum),
      directAiInferenceUsd: toUsdString(ai),
      directInfrastructureUsd: toUsdString(infraDirect),
      allocatedSharedInfrastructureUsd: toUsdString(infraShared),
      otherDirectUsd: toUsdString(other),
      totalActualCostUsd: toUsdString(totalActual),
      totalSettledOperationCostUsd: toUsdString(settledCost),
      revenueAttributedToSettledUsd: toUsdString(settledRevenue),
      grossProfitUsd: toUsdString(profit),
      actualGrossMargin: margin,
      averageCostPerGenerationUsd: averageCost ? toUsdString(averageCost) : null,
      averageCostByTaskCategory: averageByCategory,
      providerModelCosts,
      failedGenerationCostsUsd: toUsdString(failedCost),
      retryExpenditureUsd: toUsdString(retry),
      settledGenerationCount: settledCount,
      costEventCount,
    },
    estimated: {
      totalPreflightEstimatedUsd: toUsdString(estimatedTotal),
      preflightTaskCount: preflightCount,
      note: 'Preflight estimates are planning values only and are not verified actual expenditure.',
    },
    unallocated: {
      infrastructureExpenditureUsd: toUsdString(unallocated),
      note: 'Shared infrastructure without measured allocation weights stays unallocated and is not assigned to customers.',
    },
    pending: {
      reconciliationCount: pendingReconciliationCount,
      pendingReconciliationCostUsd: toUsdString(pendingReconciliationCost),
      duplicateUsageEventCount: duplicateCount,
      reservationOrSettlementMismatchCount: mismatchCount,
      pendingGenerationOperationCount: pendingOps,
      unresolvedSnapshotCount: unresolvedSnapshots,
      note: 'Pending and unresolved items are not verified actual charges.',
    },
  };
}

export async function loadAdminCostIntelligence(
  admin: SupabaseClient | null,
  since: string,
  configVersion: string | null = null
): Promise<CostIntelligenceSnapshot | null> {
  if (!admin) return null;
  const [eventsRes, tasksRes, allocationsRes, reconciliationsRes, opsRes] =
    await Promise.all([
      admin
        .from('credit_cost_events')
        .select('*')
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(5000),
      admin
        .from('credit_task_costs')
        .select('*')
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(5000),
      admin
        .from('credit_cost_allocations')
        .select('*')
        .gte('created_at', since)
        .limit(2000),
      admin
        .from('credit_reconciliation')
        .select('*')
        .gte('created_at', since)
        .limit(2000),
      admin
        .from('generation_operations')
        .select('id, state, settled_at, updated_at')
        .gte('created_at', since)
        .limit(2000),
    ]);

  const errors = [
    eventsRes.error,
    tasksRes.error,
    allocationsRes.error,
    reconciliationsRes.error,
    opsRes.error,
  ].filter(Boolean);
  if (errors.length > 0) {
    console.error('[credits:v2] admin cost intelligence read issues', {
      messages: errors.map((err) => err?.message ?? 'unknown'),
    });
  }

  return computeCostIntelligence({
    since,
    configVersion,
    costEvents: (eventsRes.data ?? []) as CostEventRow[],
    taskCosts: (tasksRes.data ?? []) as Array<Record<string, unknown>>,
    allocations: (allocationsRes.data ?? []) as Array<Record<string, unknown>>,
    reconciliations: (reconciliationsRaw(reconciliationsRes.data)) as Array<Record<string, unknown>>,
    generationOperations: (opsRes.data ?? []) as Array<Record<string, unknown>>,
  });
}

function reconciliationsRaw(data: unknown): unknown[] {
  return Array.isArray(data) ? data : [];
}

export type { CostSummary };
