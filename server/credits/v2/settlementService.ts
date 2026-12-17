import type { SupabaseClient } from '@supabase/supabase-js';
import { Decimal } from 'decimal.js';
import type { ServerConfig } from '../../config.ts';
import type { CreditEngineV2Settings } from './config.ts';
import { getCreditEngineV2Settings } from './config.ts';
import {
  buildTotalumCostEvent,
  evaluateCostEvent,
  summarizeCostEvents,
  type CostSummary,
  type EvaluatedCostEvent,
} from './costIntelligence.ts';
import {
  asDecimal,
  toUsdString,
} from './allocationHelpers.ts';
import {
  evaluateActualMarginAndCharge,
  projectPreflightMargin,
  type ActualMarginDecision,
} from './marginController.ts';
import { evaluateActualMargin } from './financialEngine.ts';
import {
  loadUserRevenueLots,
  weightedRevenuePerCredit,
  type RevenueLot,
} from './revenueAttribution.ts';
import {
  ensureConfigVersion,
  insertCostEvent,
  insertMarginSnapshot,
  insertReconciliation,
  listCostEventsForOperation,
  upsertRevenueLots,
  upsertTaskCost,
  type CostEventRow,
} from './repository.ts';
import { analyzeTask, type TaskAnalysis } from './taskAnalyzer.ts';

export interface V2SettlementSuccess {
  ok: true;
  charged: string;
  duplicate: boolean;
  pending: boolean;
  unbilled: string;
  state: string;
}

export interface V2SettlementFailure {
  ok: false;
  code: string;
  message: string;
  details?: unknown;
}

export type V2SettlementResult = V2SettlementSuccess | V2SettlementFailure;

interface GenerationOperationRow {
  id: string;
  user_id: string;
  project_id: string;
  totalum_project_id: string;
  client_operation_id: string;
  state: string;
  reservation_key: string | null;
  reserved_credits: string | number;
  conversion_rate: string | number | null;
  totalum_run_id: string | null;
  actual_totalum_credits: string | number | null;
  mavly_credits: string | number | null;
  authorized_credits: string | number | null;
  unbilled_credits: string | number;
  metadata: Record<string, unknown> | null;
}

const ABSORBED_FAILURE_STATES = new Set(['failed', 'error']);

function rowToEvaluatedEvent(row: CostEventRow): EvaluatedCostEvent {
  return {
    idempotencyKey: row.idempotency_key,
    providerUsageId: row.provider_usage_id,
    category: row.category,
    provider: row.provider,
    model: row.model,
    operationKind: (row.operation_kind ?? null) as EvaluatedCostEvent['operationKind'],
    totalumCredits: row.totalum_credits === null ? null : String(row.totalum_credits),
    totalumCostPerCreditUsd:
      row.totalum_cost_per_credit_usd === null
        ? null
        : String(row.totalum_cost_per_credit_usd),
    billedUsd: row.billed_usd === null ? null : String(row.billed_usd),
    costUsd: String(row.cost_usd),
    costStatus: row.cost_status,
    bundled: row.bundled,
    counted: !row.bundled && row.finalized && row.cost_status === 'actual',
    inputTokens: row.input_tokens === null ? null : Number(row.input_tokens),
    outputTokens: row.output_tokens === null ? null : Number(row.output_tokens),
    cachedTokens: row.cached_tokens === null ? null : Number(row.cached_tokens),
    reasoningTokens:
      row.reasoning_tokens === null ? null : Number(row.reasoning_tokens),
    retries: Number(row.retries ?? 0),
    billableToCustomer: row.billable_to_customer,
    finalized: row.finalized,
    occurredAt: row.occurred_at,
    configVersion: row.config_version,
    metadata: row.metadata ?? {},
  };
}

/** Deterministic idempotency keys for one operation. */
function taskKey(operationId: string): string {
  return `task:${operationId}`;
}
function actualSnapshotKey(operationId: string): string {
  return `margin:actual:${operationId}`;
}
function shadowSnapshotKey(operationId: string): string {
  return `margin:shadow:${operationId}`;
}

export interface PreflightV2Result {
  settings: CreditEngineV2Settings;
  analysis: TaskAnalysis;
  estimatedCredits: string;
  estimatedUsd: string | null;
  estimateSource: 'historical_max' | 'configured_reservation';
}

/**
 * Preflight classification and conservative budget estimate. The estimate is
 * the larger of the configured reservation and the largest observed settled
 * charge for the same task category. If no history exists, the existing
 * configured reservation is used and labelled as such; no task cost is
 * invented.
 */
export async function prepareGenerationV2(input: {
  config: ServerConfig;
  admin: SupabaseClient | null;
  userId: string;
  projectId: string;
  totalumProjectId: string;
  operationId: string;
  prompt?: string | null;
  isNewProject?: boolean;
  fallbackReservationCredits: string;
}): Promise<PreflightV2Result | null> {
  const settings = getCreditEngineV2Settings(input.config);
  if (!settings.enabled && !settings.shadowMode) return null;
  if (!settings.enabled) return null;

  await ensureConfigVersion(input.admin, settings);
  const analysis = analyzeTask({
    prompt: input.prompt ?? null,
    operationType: input.isNewProject ? 'launch' : 'edit',
    isNewProject: input.isNewProject,
  });

  const fallback = asDecimal(input.fallbackReservationCredits) ?? new Decimal(0);
  let estimatedCredits = fallback;
  let estimatedUsd: string | null = null;
  let estimateSource: PreflightV2Result['estimateSource'] = 'configured_reservation';

  if (input.admin) {
    const { data, error } = await input.admin
      .from('credit_task_costs')
      .select('required_credits, charged_credits, actual_cost_usd')
      .eq('task_category', analysis.category)
      .in('status', ['settled', 'partial'])
      .order('created_at', { ascending: false })
      .limit(100);
    if (!error && Array.isArray(data) && data.length > 0) {
      let maxCredits = new Decimal(0);
      let maxUsd: Decimal | null = null;
      for (const row of data as Array<{
        required_credits: string | null;
        charged_credits: string | null;
        actual_cost_usd: string | null;
      }>) {
        const candidate =
          asDecimal(row.required_credits) ?? asDecimal(row.charged_credits);
        if (candidate && candidate.gt(maxCredits)) maxCredits = candidate;
        const usd = asDecimal(row.actual_cost_usd);
        if (usd && (!maxUsd || usd.gt(maxUsd))) maxUsd = usd;
      }
      if (maxCredits.gt(0)) {
        estimatedCredits = Decimal.max(fallback, maxCredits);
        estimatedUsd = maxUsd ? toUsdString(maxUsd) : null;
        estimateSource = 'historical_max';
      }
    }
  }

  return {
    settings,
    analysis,
    estimatedCredits: estimatedCredits.toString(),
    estimatedUsd,
    estimateSource,
  };
}

export async function recordPreflightTaskCost(input: {
  config: ServerConfig;
  admin: SupabaseClient | null;
  operationId: string;
  clientOperationId: string;
  userId: string;
  projectId: string;
  totalumProjectId: string;
  fallbackReservationCredits: string;
  prompt?: string | null;
  isNewProject?: boolean;
}): Promise<PreflightV2Result | null> {
  const prep = await prepareGenerationV2(input);
  if (!prep || !input.admin) return prep;
  const settings = prep.settings;
  const revenueRate: string | null = null;
  await upsertTaskCost(input.admin, {
    operation_id: input.operationId,
    client_operation_id: input.clientOperationId,
    user_id: input.userId,
    project_id: input.projectId,
    totalum_project_id: input.totalumProjectId,
    task_category: prep.analysis.category,
    complexity: prep.analysis.complexity,
    classification_confidence: prep.analysis.confidence,
    classification_signals: prep.analysis.signals,
    preflight_estimated_credits: prep.estimatedCredits,
    preflight_estimated_usd: prep.estimatedUsd,
    estimate_source: prep.estimateSource,
    config_version: settings.version,
    status: 'preflight',
    target_margin: settings.targetMargin,
    revenue_per_credit_usd: revenueRate,
    idempotency_key: taskKey(input.operationId),
    metadata: {
      fallbackReservationCredits: input.fallbackReservationCredits,
      classificationFallback: prep.analysis.isFallback,
    },
  });
  return prep;
}

/** Records a failed submission with zero customer charge (platform-absorbed). */
export async function recordFailedGenerationV2(input: {
  config: ServerConfig;
  admin: SupabaseClient | null;
  operationId: string;
  userId: string;
  projectId: string;
  totalumProjectId: string;
  clientOperationId: string;
  reason: string;
  definitive: boolean;
}): Promise<void> {
  const settings = getCreditEngineV2Settings(input.config);
  if (!settings.active || !input.admin) return;
  const analysis = analyzeTask({ operationType: 'edit' });
  try {
    await upsertTaskCost(input.admin, {
      operation_id: input.operationId,
      client_operation_id: input.clientOperationId,
      user_id: input.userId,
      project_id: input.projectId,
      totalum_project_id: input.totalumProjectId,
      task_category: analysis.category,
      complexity: analysis.complexity,
      classification_confidence: analysis.confidence,
      classification_signals: analysis.signals,
      config_version: settings.version,
      status: input.definitive ? 'failed' : 'pending',
      billable_to_customer: false,
      totalum_cost_usd: '0.00000000',
      direct_ai_cost_usd: '0.00000000',
      infrastructure_cost_usd: '0.00000000',
      other_direct_cost_usd: '0.00000000',
      actual_cost_usd: '0.00000000',
      charged_credits: '0.00000000',
      unbilled_credits: '0.00000000',
      target_margin: settings.targetMargin,
      idempotency_key: taskKey(input.operationId),
      metadata: { reason: input.reason, definitive: input.definitive },
    });
    await insertReconciliation(input.admin, {
      reconciliation_key: `reconcile:${input.definitive ? 'failure_absorbed' : 'timeout_ambiguous'}:${input.operationId}`,
      operation_id: input.operationId,
      client_operation_id: input.clientOperationId,
      user_id: input.userId,
      project_id: input.projectId,
      kind: input.definitive ? 'failure_absorbed' : 'timeout_ambiguous',
      severity: 'info',
      details: { reason: input.reason, costUsd: '0.00000000' },
      config_version: settings.version,
    });
  } catch (err) {
    console.error('[credits:v2] failed-generation record error', {
      operationId: input.operationId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

async function loadOperation(
  admin: SupabaseClient,
  operationId: string,
  userId: string
): Promise<GenerationOperationRow | null> {
  const { data, error } = await admin
    .from('generation_operations')
    .select('*')
    .eq('id', operationId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error || !data) return null;
  return data as GenerationOperationRow;
}

async function markUnresolved(input: {
  admin: SupabaseClient;
  settings: CreditEngineV2Settings;
  operation: GenerationOperationRow;
  runId: string | null;
  totalumCredits: Decimal | null;
  analysis: TaskAnalysis;
  summary: CostSummary | null;
  reasonCode: string;
  reasonMessage: string;
  revenueLots?: RevenueLot[];
}): Promise<V2SettlementResult> {
  const { admin, settings, operation, reasonCode, reasonMessage } = input;
  const actualCost = input.summary?.totalActualUsd ?? '0.00000000';
  await upsertTaskCost(admin, {
    operation_id: operation.id,
    client_operation_id: operation.client_operation_id,
    user_id: operation.user_id,
    project_id: operation.project_id,
    totalum_project_id: operation.totalum_project_id,
    totalum_run_id: input.runId,
    task_category: input.analysis.category,
    complexity: input.analysis.complexity,
    classification_confidence: input.analysis.confidence,
    classification_signals: input.analysis.signals,
    config_version: settings.version,
    status: 'unresolved',
    billable_to_customer: true,
    totalum_cost_usd: input.summary?.totalumDevelopmentUsd ?? '0.00000000',
    direct_ai_cost_usd: input.summary?.aiInferenceUsd ?? '0.00000000',
    infrastructure_cost_usd:
      input.summary?.infrastructureDirectUsd ?? '0.00000000',
    other_direct_cost_usd: input.summary?.otherDirectUsd ?? '0.00000000',
    actual_cost_usd: actualCost,
    charged_credits: '0.00000000',
    unbilled_credits: '0.00000000',
    target_margin: settings.targetMargin,
    idempotency_key: taskKey(operation.id),
    metadata: { unresolvedReason: reasonCode, unresolvedMessage: reasonMessage },
  });
  await insertReconciliation(admin, {
    reconciliation_key: `reconcile:${reasonCode}:${operation.id}`,
    operation_id: operation.id,
    client_operation_id: operation.client_operation_id,
    user_id: operation.user_id,
    project_id: operation.project_id,
    kind:
      reasonCode === 'UNRESOLVED_REVENUE_ATTRIBUTION'
        ? 'unresolved_revenue'
        : 'missing_telemetry',
    severity: 'critical',
    details: {
      code: reasonCode,
      message: reasonMessage,
      costUsd: actualCost,
    },
    config_version: settings.version,
  });
  await insertMarginSnapshot(admin, {
    operation_id: operation.id,
    client_operation_id: operation.client_operation_id,
    user_id: operation.user_id,
    project_id: operation.project_id,
    mode: 'actual',
    idempotency_key: actualSnapshotKey(operation.id),
    config_version: settings.version,
    actual_cost_usd: actualCost,
    allocated_infrastructure_usd: input.summary?.infrastructureSharedUsd ?? '0.00000000',
    revenue_usd: '0.00000000',
    target_margin: settings.targetMargin,
    minimum_margin: settings.minimumMarginThreshold,
    preferred_margin: settings.preferredMargin,
    required_credits: null,
    authorized_credits: String(operation.authorized_credits ?? operation.reserved_credits ?? '0'),
    charged_credits: '0.00000000',
    actual_margin: null,
    margin_status: 'unresolved',
    cost_breakdown: input.summary ? { ...input.summary } : {},
    unresolved: true,
    unresolved_reason: reasonCode,
  });
  try {
    await admin.rpc('generation_mark_usage_pending', {
      p_operation_id: operation.id,
      p_totalum_run_id: input.runId,
      p_reason: reasonMessage,
    });
  } catch (err) {
    console.error('[credits:v2] mark usage pending failed', {
      operationId: operation.id,
      message: err instanceof Error ? err.message : String(err),
    });
  }
  return {
    ok: true,
    charged: '0.00000000',
    duplicate: false,
    pending: true,
    unbilled: '0.00000000',
    state: 'usage_pending',
  };
}

/**
 * Actual-cost settlement for one generation operation under Credit Engine V2.
 * Uses the existing immutable ledger RPC for the balance change; all internal
 * cost/revenue/margin records are stored before or after that call with stable
 * idempotency keys.
 */
export async function settleGenerationV2(input: {
  config: ServerConfig;
  admin: SupabaseClient | null;
  operationId: string;
  userId: string;
  projectId: string;
  totalumProjectId: string;
  runId: string | null;
  totalumCredits: Decimal;
  description?: string;
  metadata?: Record<string, unknown>;
  taskState?: string | null;
}): Promise<V2SettlementResult> {
  if (!input.admin) {
    return {
      ok: false,
      code: 'CREDIT_ENGINE_UNAVAILABLE',
      message: 'The credit database is not configured.',
    };
  }
  const admin = input.admin;
  const settings = getCreditEngineV2Settings(input.config);
  if (!settings.active) {
    return {
      ok: false,
      code: 'CREDIT_ENGINE_V2_INACTIVE',
      message:
        'Credit Engine V2 is not approved and active. No V2 settlement was applied.',
    };
  }
  await ensureConfigVersion(admin, settings);

  const operation = await loadOperation(admin, input.operationId, input.userId);
  if (!operation) {
    return {
      ok: false,
      code: 'OPERATION_NOT_FOUND',
      message: 'The generation operation could not be found for V2 settlement.',
    };
  }
  const analysis = analyzeTask({
    prompt:
      typeof operation.metadata?.prompt === 'string'
        ? (operation.metadata.prompt as string)
        : null,
    isNewProject: false,
  });

  const runId = input.runId ?? operation.totalum_run_id;
  if (!runId) {
    return {
      ok: false,
      code: 'RUN_ID_REQUIRED',
      message: 'A Totalum run id is required for V2 settlement.',
    };
  }

  // 1. Record the authoritative Totalum development cost event (idempotent).
  const totalumEvent = buildTotalumCostEvent({
    providerUsageId: `${operation.totalum_project_id}:${runId}`,
    totalumCredits: input.totalumCredits,
    operationKind: 'agent_prompt',
    configVersion: settings.version,
    totalumCostPerCreditUsd: settings.totalumCostPerCreditUsd,
    operationId: operation.id,
    clientOperationId: operation.client_operation_id,
    userId: operation.user_id,
    projectId: operation.project_id,
    totalumProjectId: operation.totalum_project_id,
    totalumRunId: runId,
    billableToCustomer: true,
    metadata: { source: 'generation_settlement' },
  });
  if (!totalumEvent.ok) {
    const failureSummary: CostSummary | null = null;
    return markUnresolved({
      admin,
      settings,
      operation,
      runId,
      totalumCredits: input.totalumCredits,
      analysis,
      summary: failureSummary,
      reasonCode: totalumEvent.code,
      reasonMessage: totalumEvent.message,
    });
  }
  await insertCostEvent(admin, totalumEvent.event, {
    userId: operation.user_id,
    operationId: operation.id,
    clientOperationId: operation.client_operation_id,
    projectId: operation.project_id,
    totalumProjectId: operation.totalum_project_id,
    totalumRunId: runId,
  });

  // 2. Load all cost events for this operation and summarize actual costs.
  const costRows = await listCostEventsForOperation(admin, operation.id);
  const evaluated = costRows.map(rowToEvaluatedEvent);
  const summary = summarizeCostEvents(evaluated);
  const actualCost = asDecimal(summary.totalActualUsd);
  if (!actualCost) {
    return markUnresolved({
      admin,
      settings,
      operation,
      runId,
      totalumCredits: input.totalumCredits,
      analysis,
      summary,
      reasonCode: 'MISSING_ACTUAL_COST',
      reasonMessage: 'Actual cost could not be calculated from verified events.',
    });
  }

  // 3. Revenue attribution from existing verified billing records.
  const revenue = await loadUserRevenueLots(
    admin,
    operation.user_id,
    settings.version
  );
  await upsertRevenueLots(admin, revenue.lots);
  const weighted = weightedRevenuePerCredit(revenue.lots);
  if (!weighted.ok) {
    return markUnresolved({
      admin,
      settings,
      operation,
      runId,
      totalumCredits: input.totalumCredits,
      analysis,
      summary,
      revenueLots: revenue.lots,
      reasonCode: weighted.code,
      reasonMessage: weighted.message,
    });
  }

  // 4. Failure policy: platform-caused failures are absorbed by Mavly (charge
  //    zero) while actual provider expenditure is still recorded internally.
  const taskState = (input.taskState ?? '').trim().toLowerCase();
  const absorbed = ABSORBED_FAILURE_STATES.has(taskState);
  const authorizedRaw =
    operation.authorized_credits ?? operation.reserved_credits ?? null;
  const authorized = authorizedRaw === null ? null : String(authorizedRaw);

  if (absorbed) {
    const evaluation = evaluateActualMargin({
      revenueUsd: null,
      costUsd: actualCost,
      config: settings,
    });
    const released = await admin.rpc('credit_engine_release_generation', {
      p_operation_id: operation.id,
      p_user_id: operation.user_id,
      p_reason: `Platform failure absorbed by Mavly (${taskState})`,
      p_state: 'failed',
    });
    if (released.error || !released.data) {
      return {
        ok: false,
        code: 'RELEASE_FAILED',
        message: released.error?.message ?? 'The failed operation could not be released.',
      };
    }
    await upsertTaskCost(admin, {
      operation_id: operation.id,
      client_operation_id: operation.client_operation_id,
      user_id: operation.user_id,
      project_id: operation.project_id,
      totalum_project_id: operation.totalum_project_id,
      totalum_run_id: runId,
      task_category: analysis.category,
      complexity: analysis.complexity,
      classification_confidence: analysis.confidence,
      classification_signals: analysis.signals,
      config_version: settings.version,
      status: 'absorbed',
      billable_to_customer: false,
      totalum_cost_usd: summary.totalumDevelopmentUsd,
      direct_ai_cost_usd: summary.aiInferenceUsd,
      infrastructure_cost_usd: summary.infrastructureDirectUsd,
      other_direct_cost_usd: summary.otherDirectUsd,
      actual_cost_usd: summary.totalActualUsd,
      revenue_per_credit_usd: weighted.revenuePerCreditUsd,
      required_credits: '0.00000000',
      authorized_credits: authorized,
      charged_credits: '0.00000000',
      unbilled_credits: '0.00000000',
      actual_margin: null,
      target_margin: settings.targetMargin,
      margin_status: evaluation.status,
      provider_usage_event_ids: evaluated.map((event) => event.idempotencyKey),
      idempotency_key: taskKey(operation.id),
      metadata: { taskState, absorbed: true, reason: 'platform_failure' },
    });
    await insertMarginSnapshot(admin, {
      operation_id: operation.id,
      client_operation_id: operation.client_operation_id,
      user_id: operation.user_id,
      project_id: operation.project_id,
      mode: 'actual',
      idempotency_key: actualSnapshotKey(operation.id),
      config_version: settings.version,
      actual_cost_usd: summary.totalActualUsd,
      allocated_infrastructure_usd: summary.infrastructureSharedUsd,
      revenue_usd: '0.00000000',
      revenue_per_credit_usd: weighted.revenuePerCreditUsd,
      target_margin: settings.targetMargin,
      minimum_margin: settings.minimumMarginThreshold,
      preferred_margin: settings.preferredMargin,
      required_credits: '0.00000000',
      authorized_credits: authorized,
      charged_credits: '0.00000000',
      actual_margin: null,
      margin_status: 'unresolved',
      cost_breakdown: { ...summary },
      unresolved: true,
      unresolved_reason: 'platform_failure_absorbed',
    });
    await insertReconciliation(admin, {
      reconciliation_key: `reconcile:failure_absorbed:${operation.id}`,
      operation_id: operation.id,
      client_operation_id: operation.client_operation_id,
      user_id: operation.user_id,
      project_id: operation.project_id,
      kind: 'failure_absorbed',
      severity: 'info',
      details: {
        taskState,
        costUsd: summary.totalActualUsd,
        chargedCredits: '0.00000000',
      },
      config_version: settings.version,
    });
    return {
      ok: true,
      charged: '0.00000000',
      duplicate: false,
      pending: false,
      unbilled: '0.00000000',
      state: 'released',
    };
  }

  // 5. Calculate required credits and enforce the authorized budget.
  const decision: ActualMarginDecision = evaluateActualMarginAndCharge({
    actualCostUsd: actualCost,
    revenuePerCreditUsd: weighted.revenuePerCreditUsd,
    authorizedCredits: authorized,
    config: settings,
    billableToCustomer: true,
  });
  if (!decision.requiredCredits) {
    return markUnresolved({
      admin,
      settings,
      operation,
      runId,
      totalumCredits: input.totalumCredits,
      analysis,
      summary,
      revenueLots: revenue.lots,
      reasonCode: decision.reasons[0] ?? 'UNRESOLVED_FINANCIAL_INPUT',
      reasonMessage: 'Required credits could not be calculated from verified inputs.',
    });
  }

  const totalumString = input.totalumCredits.toFixed(8);
  const effectiveRate = input.totalumCredits.gt(0)
    ? new Decimal(decision.requiredCredits)
        .dividedBy(input.totalumCredits)
        .toFixed(8)
    : '0.00000000';

  const metadata = {
    ...(input.metadata ?? {}),
    creditEngineV2: {
      configVersion: settings.version,
      actualCostUsd: summary.totalActualUsd,
      revenuePerCreditUsd: weighted.revenuePerCreditUsd,
      requiredCredits: decision.requiredCredits,
      targetMargin: settings.targetMargin,
      minimumMargin: settings.minimumMarginThreshold,
      preferredMargin: settings.preferredMargin,
      taskCategory: analysis.category,
      complexity: analysis.complexity,
      costBreakdown: { ...summary },
    },
  };

  const { data, error } = await admin.rpc('credit_engine_settle_generation', {
    p_operation_id: operation.id,
    p_user_id: operation.user_id,
    p_totalum_run_id: runId,
    p_totalum_credits: totalumString,
    p_mavly_credits: decision.requiredCredits,
    p_conversion_rate: effectiveRate,
    p_description:
      input.description ??
      `Generation run ${runId} (${input.totalumCredits.toString()} Totalum credits, actual-cost V2)`,
    p_metadata: metadata,
    p_authorized_credits: authorized,
  });

  if (error || !data) {
    await insertReconciliation(admin, {
      reconciliation_key: `reconcile:settlement_mismatch:${operation.id}`,
      operation_id: operation.id,
      client_operation_id: operation.client_operation_id,
      user_id: operation.user_id,
      project_id: operation.project_id,
      kind: 'settlement_mismatch',
      severity: 'critical',
      details: { message: error?.message ?? 'RPC returned no result', costUsd: summary.totalActualUsd },
      config_version: settings.version,
    });
    await upsertTaskCost(admin, {
      operation_id: operation.id,
      client_operation_id: operation.client_operation_id,
      user_id: operation.user_id,
      project_id: operation.project_id,
      totalum_project_id: operation.totalum_project_id,
      totalum_run_id: runId,
      task_category: analysis.category,
      complexity: analysis.complexity,
      classification_confidence: analysis.confidence,
      classification_signals: analysis.signals,
      config_version: settings.version,
      status: 'pending',
      billable_to_customer: true,
      totalum_cost_usd: summary.totalumDevelopmentUsd,
      direct_ai_cost_usd: summary.aiInferenceUsd,
      infrastructure_cost_usd: summary.infrastructureDirectUsd,
      other_direct_cost_usd: summary.otherDirectUsd,
      actual_cost_usd: summary.totalActualUsd,
      revenue_per_credit_usd: weighted.revenuePerCreditUsd,
      required_credits: decision.requiredCredits,
      authorized_credits: authorized,
      target_margin: settings.targetMargin,
      idempotency_key: taskKey(operation.id),
      metadata: { settlementError: error?.message ?? 'no_result' },
    });
    return {
      ok: false,
      code: 'SETTLEMENT_FAILED',
      message: error?.message ?? 'The V2 settlement was not accepted by the database.',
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
      message: 'The V2 settlement was rejected by the database.',
    };
  }

  const charged = asDecimal(result.charged ?? 0) ?? new Decimal(0);
  const unbilled = asDecimal(result.unbilled ?? 0) ?? new Decimal(0);
  const chargedRevenue = charged.mul(weighted.revenuePerCreditUsd);
  const finalEvaluation = evaluateActualMargin({
    revenueUsd: chargedRevenue.gt(0) ? chargedRevenue : null,
    costUsd: actualCost,
    config: settings,
  });
  const hasOverrun = unbilled.gt(0);
  const status = hasOverrun ? 'partial' : 'settled';

  await upsertTaskCost(admin, {
    operation_id: operation.id,
    client_operation_id: operation.client_operation_id,
    user_id: operation.user_id,
    project_id: operation.project_id,
    totalum_project_id: operation.totalum_project_id,
    totalum_run_id: runId,
    task_category: analysis.category,
    complexity: analysis.complexity,
    classification_confidence: analysis.confidence,
    classification_signals: analysis.signals,
    config_version: settings.version,
    status,
    billable_to_customer: true,
    totalum_cost_usd: summary.totalumDevelopmentUsd,
    direct_ai_cost_usd: summary.aiInferenceUsd,
    infrastructure_cost_usd: summary.infrastructureDirectUsd,
    other_direct_cost_usd: summary.otherDirectUsd,
    actual_cost_usd: summary.totalActualUsd,
    revenue_per_credit_usd: weighted.revenuePerCreditUsd,
    required_credits: decision.requiredCredits,
    authorized_credits: authorized,
    charged_credits: charged.toString(),
    unbilled_credits: unbilled.toString(),
    actual_margin: finalEvaluation.actualMargin
      ? finalEvaluation.actualMargin.toFixed(8)
      : null,
    target_margin: settings.targetMargin,
    margin_status: finalEvaluation.status,
    provider_usage_event_ids: evaluated.map((event) => event.idempotencyKey),
    settlement_key: `usage:gen:${operation.totalum_project_id}:${runId}`,
    idempotency_key: taskKey(operation.id),
    metadata: {
      taskState: taskState || null,
      partialGeneration:
        taskState === 'incomplete' || taskState === 'cancelled' ? taskState : null,
      duplicate: Boolean(result.duplicate),
      overrun: hasOverrun,
    },
  });

  await insertMarginSnapshot(admin, {
    operation_id: operation.id,
    client_operation_id: operation.client_operation_id,
    user_id: operation.user_id,
    project_id: operation.project_id,
    mode: 'actual',
    idempotency_key: actualSnapshotKey(operation.id),
    config_version: settings.version,
    actual_cost_usd: summary.totalActualUsd,
    allocated_infrastructure_usd: summary.infrastructureSharedUsd,
    revenue_usd: toUsdString(chargedRevenue.gt(0) ? chargedRevenue : 0),
    revenue_per_credit_usd: weighted.revenuePerCreditUsd,
    target_margin: settings.targetMargin,
    minimum_margin: settings.minimumMarginThreshold,
    preferred_margin: settings.preferredMargin,
    required_credits: decision.requiredCredits,
    authorized_credits: authorized,
    charged_credits: toUsdString(charged),
    actual_margin: finalEvaluation.actualMargin
      ? finalEvaluation.actualMargin.toFixed(8)
      : null,
    margin_status: finalEvaluation.status,
    cost_breakdown: { ...summary },
    unresolved: Boolean(result.pending),
    unresolved_reason: result.pending ? 'usage_pending' : null,
    settlement_key: `usage:gen:${operation.totalum_project_id}:${runId}`,
  });

  if (hasOverrun) {
    await insertReconciliation(admin, {
      reconciliation_key: `reconcile:overrun:${operation.id}`,
      operation_id: operation.id,
      client_operation_id: operation.client_operation_id,
      user_id: operation.user_id,
      project_id: operation.project_id,
      kind: 'overrun',
      severity: 'critical',
      details: {
        requiredCredits: decision.requiredCredits,
        authorizedCredits: authorized,
        chargedCredits: charged.toString(),
        unbilledCredits: unbilled.toString(),
        costUsd: summary.totalActualUsd,
        reasons: decision.reasons,
      },
      config_version: settings.version,
    });
  }
  if (taskState === 'incomplete' || taskState === 'cancelled') {
    await insertReconciliation(admin, {
      reconciliation_key: `reconcile:partial_generation:${operation.id}`,
      operation_id: operation.id,
      client_operation_id: operation.client_operation_id,
      user_id: operation.user_id,
      project_id: operation.project_id,
      kind: 'partial_generation',
      severity: 'warning',
      details: { taskState, costUsd: summary.totalActualUsd, chargedCredits: charged.toString() },
      config_version: settings.version,
    });
  }
  if (!finalEvaluation.withinMinimum) {
    await insertReconciliation(admin, {
      reconciliation_key: `reconcile:margin_below_minimum:${operation.id}`,
      operation_id: operation.id,
      client_operation_id: operation.client_operation_id,
      user_id: operation.user_id,
      project_id: operation.project_id,
      kind: 'other',
      severity: 'warning',
      details: {
        reason: finalEvaluation.status,
        actualMargin: finalEvaluation.actualMargin?.toFixed(6) ?? null,
        targetMargin: settings.targetMargin,
        minimumMargin: settings.minimumMarginThreshold,
        costUsd: summary.totalActualUsd,
        chargedCredits: charged.toString(),
      },
      config_version: settings.version,
    });
  }

  return {
    ok: true,
    charged: toUsdString(charged),
    duplicate: Boolean(result.duplicate),
    pending: Boolean(result.pending),
    unbilled: toUsdString(unbilled),
    state: String(result.state ?? 'settled'),
  };
}

/**
 * Shadow observation: computes the hypothetical V2 charge without touching any
 * customer balance or calling any settlement RPC. Used before activation.
 */
export async function observeGenerationShadow(input: {
  config: ServerConfig;
  admin: SupabaseClient | null;
  operationId: string;
  userId: string;
  projectId: string;
  totalumProjectId: string;
  runId: string | null;
  totalumCredits: Decimal;
  taskState?: string | null;
}): Promise<void> {
  const settings = getCreditEngineV2Settings(input.config);
  if (!settings.shadowMode || settings.active || !input.admin) return;
  const admin = input.admin;
  try {
    const operation = await loadOperation(admin, input.operationId, input.userId);
    if (!operation) return;
    const runId = input.runId ?? operation.totalum_run_id;
    if (!runId) return;

    const analysis = analyzeTask({ operationType: 'edit' });
    const costEvent = buildTotalumCostEvent({
      providerUsageId: `${operation.totalum_project_id}:${runId}`,
      totalumCredits: input.totalumCredits,
      operationKind: 'agent_prompt',
      configVersion: settings.version,
      totalumCostPerCreditUsd: settings.totalumCostPerCreditUsd,
    });
    if (!costEvent.ok) return;
    const summary = summarizeCostEvents([costEvent.event]);
    const revenue = await loadUserRevenueLots(admin, input.userId, settings.version);
    const weighted = weightedRevenuePerCredit(revenue.lots);
    const actualCost = asDecimal(summary.totalActualUsd) ?? new Decimal(0);

    let requiredCredits: string | null = null;
    let actualMargin: string | null = null;
    let marginStatus = 'unresolved';
    let charged = '0.00000000';
    let revenueUsd = '0.00000000';
    let unresolvedReason: string | null = null;

    if (!weighted.ok) {
      unresolvedReason = weighted.code;
    } else {
      const decision = evaluateActualMarginAndCharge({
        actualCostUsd: actualCost,
        revenuePerCreditUsd: weighted.revenuePerCreditUsd,
        authorizedCredits: operation.authorized_credits ?? operation.reserved_credits,
        config: settings,
        billableToCustomer: !ABSORBED_FAILURE_STATES.has(
          (input.taskState ?? '').toLowerCase()
        ),
      });
      requiredCredits = decision.requiredCredits;
      charged = decision.chargedCredits;
      marginStatus = decision.status;
      actualMargin = decision.evaluation.actualMargin
        ? decision.evaluation.actualMargin.toFixed(8)
        : null;
      const r = asDecimal(weighted.revenuePerCreditUsd);
      const c = asDecimal(charged) ?? new Decimal(0);
      if (r) revenueUsd = toUsdString(c.mul(r));
      if (!requiredCredits) unresolvedReason = decision.reasons[0] ?? 'unresolved';
    }

    await insertMarginSnapshot(admin, {
      operation_id: operation.id,
      client_operation_id: operation.client_operation_id,
      user_id: operation.user_id,
      project_id: operation.project_id,
      mode: 'shadow',
      idempotency_key: shadowSnapshotKey(operation.id),
      config_version: settings.version,
      actual_cost_usd: summary.totalActualUsd,
      allocated_infrastructure_usd: summary.infrastructureSharedUsd,
      revenue_usd: revenueUsd,
      revenue_per_credit_usd: weighted.ok ? weighted.revenuePerCreditUsd : null,
      target_margin: settings.targetMargin,
      minimum_margin: settings.minimumMarginThreshold,
      preferred_margin: settings.preferredMargin,
      required_credits: requiredCredits,
      authorized_credits: String(operation.authorized_credits ?? operation.reserved_credits ?? '0'),
      charged_credits: charged,
      actual_margin: actualMargin,
      margin_status: marginStatus,
      cost_breakdown: { ...summary },
      unresolved: Boolean(unresolvedReason),
      unresolved_reason: unresolvedReason,
    });

    await insertReconciliation(admin, {
      reconciliation_key: `reconcile:shadow:${operation.id}`,
      operation_id: operation.id,
      client_operation_id: operation.client_operation_id,
      user_id: operation.user_id,
      project_id: operation.project_id,
      kind: unresolvedReason ? 'unresolved_revenue' : 'other',
      severity: 'info',
      details: {
        mode: 'shadow',
        hypotheticalRequiredCredits: requiredCredits,
        hypotheticalChargedCredits: charged,
        actualCostUsd: summary.totalActualUsd,
        taskCategory: analysis.category,
        hypothetical: true,
      },
      config_version: settings.version,
    });
  } catch (err) {
    console.error('[credits:v2] shadow observation failed', {
      operationId: input.operationId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export { projectPreflightMargin, evaluateCostEvent };
