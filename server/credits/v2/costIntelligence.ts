import { Decimal } from 'decimal.js';
import {
  asDecimal,
  FinancialInputError,
  toUsdString,
  type DecimalInput,
} from './financialEngine.ts';

/**
 * Cost Intelligence layer.
 *
 * Every cost event is an immutable, idempotent internal record. Costs are
 * grouped into:
 *   - totalum_development: Totalum development credits × configured USD rate
 *     (agent prompt, project creation, development actions, rebuilds, other)
 *   - ai_inference: independently billed AI usage with billing evidence only.
 *     Bundled inference inside Totalum prompt metering is excluded.
 *   - infrastructure_direct / infrastructure_shared
 *   - other_direct
 *
 * A missing usage value or rate fails the event; it is never silently zero.
 */

export type CostCategory =
  | 'totalum_development'
  | 'ai_inference'
  | 'infrastructure_direct'
  | 'infrastructure_shared'
  | 'other_direct';

export type TotalumOperationKind =
  | 'agent_prompt'
  | 'project_creation'
  | 'development_action'
  | 'rebuild'
  | 'other_billable';

export const COST_CATEGORIES: readonly CostCategory[] = [
  'totalum_development',
  'ai_inference',
  'infrastructure_direct',
  'infrastructure_shared',
  'other_direct',
];

export interface CostEventInput {
  operationId?: string | null;
  clientOperationId?: string | null;
  userId?: string | null;
  projectId?: string | null;
  totalumProjectId?: string | null;
  totalumRunId?: string | null;
  category: CostCategory;
  provider: string;
  model?: string | null;
  operationKind?: TotalumOperationKind | null;
  providerUsageId: string;
  idempotencyKey?: string | null;
  quantity?: DecimalInput | null;
  unit?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cachedTokens?: number | null;
  reasoningTokens?: number | null;
  retries?: number | null;
  bundled?: boolean;
  totalumCredits?: DecimalInput | null;
  totalumCostPerCreditUsd?: DecimalInput | null;
  billedUsd?: DecimalInput | null;
  directCostUsd?: DecimalInput | null;
  billableToCustomer?: boolean;
  finalized?: boolean;
  occurredAt?: string;
  configVersion: string;
  metadata?: Record<string, unknown>;
}

export interface EvaluatedCostEvent {
  idempotencyKey: string;
  providerUsageId: string;
  category: CostCategory;
  provider: string;
  model: string | null;
  operationKind: TotalumOperationKind | null;
  totalumCredits: string | null;
  totalumCostPerCreditUsd: string | null;
  billedUsd: string | null;
  costUsd: string;
  costStatus: 'actual' | 'unallocated' | 'pending';
  bundled: boolean;
  counted: boolean;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  reasoningTokens: number | null;
  retries: number;
  billableToCustomer: boolean;
  finalized: boolean;
  occurredAt: string;
  configVersion: string;
  metadata: Record<string, unknown>;
}

export type CostEvaluationResult =
  | { ok: true; event: EvaluatedCostEvent }
  | { ok: false; code: string; message: string };

function validateUsageId(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function evaluateCostEvent(
  input: CostEventInput
): CostEvaluationResult {
  if (!COST_CATEGORIES.includes(input.category)) {
    return { ok: false, code: 'INVALID_COST_CATEGORY', message: 'Unknown cost category.' };
  }
  if (!validateUsageId(input.provider) || !validateUsageId(input.providerUsageId)) {
    return {
      ok: false,
      code: 'MISSING_PROVIDER_USAGE_ID',
      message: 'A unique provider usage id and provider are required.',
    };
  }
  const idempotencyKey =
    (input.idempotencyKey ?? '').trim() ||
    `${input.category}:${input.provider}:${input.providerUsageId}`;

  const baseMetadata = input.metadata ?? {};
  const occurredAt = input.occurredAt ?? new Date().toISOString();

  if (input.category === 'totalum_development') {
    const credits = asDecimal(input.totalumCredits);
    const rate = asDecimal(input.totalumCostPerCreditUsd);
    if (!credits || credits.lt(0)) {
      return {
        ok: false,
        code: 'MISSING_TOTALUM_USAGE',
        message: 'Totalum credits are missing or invalid.',
      };
    }
    if (!rate || rate.lte(0)) {
      return {
        ok: false,
        code: 'MISSING_TOTALUM_RATE',
        message: 'Totalum USD cost per credit is missing or invalid.',
      };
    }
    const cost = credits.mul(rate);
    return {
      ok: true,
      event: {
        idempotencyKey,
        providerUsageId: input.providerUsageId,
        category: input.category,
        provider: input.provider,
        model: input.model ?? null,
        operationKind: input.operationKind ?? 'agent_prompt',
        totalumCredits: credits.toString(),
        totalumCostPerCreditUsd: rate.toString(),
        billedUsd: toUsdString(cost),
        costUsd: toUsdString(cost),
        costStatus: 'actual',
        bundled: false,
        counted: true,
        inputTokens: null,
        outputTokens: null,
        cachedTokens: null,
        reasoningTokens: null,
        retries: Math.max(0, Math.trunc(input.retries ?? 0)),
        billableToCustomer: input.billableToCustomer !== false,
        finalized: input.finalized !== false,
        occurredAt,
        configVersion: input.configVersion,
        metadata: input.metadata ?? {},
      },
    };
  }

  // Totalum bundles AI inference inside its prompt metering. Never count it a
  // second time as an independent AI provider expense.
  if (input.category === 'ai_inference' && input.bundled === true) {
    return {
      ok: true,
      event: {
        idempotencyKey,
        providerUsageId: input.providerUsageId,
        category: input.category,
        provider: input.provider,
        model: input.model ?? null,
        operationKind: null,
        totalumCredits: null,
        totalumCostPerCreditUsd: null,
        billedUsd: null,
        costUsd: '0.00000000',
        costStatus: 'actual',
        bundled: true,
        counted: false,
        inputTokens: input.inputTokens ?? null,
        outputTokens: input.outputTokens ?? null,
        cachedTokens: input.cachedTokens ?? null,
        reasoningTokens: input.reasoningTokens ?? null,
        retries: Math.max(0, Math.trunc(input.retries ?? 0)),
        billableToCustomer: input.billableToCustomer !== false,
        finalized: input.finalized !== false,
        occurredAt,
        configVersion: input.configVersion,
        metadata: { ...baseMetadata, exclusionReason: 'bundled_inference' },
      },
    };
  }

  const billed = asDecimal(input.billedUsd);
  if (input.category === 'ai_inference') {
    if (!billed || billed.lt(0)) {
      return {
        ok: false,
        code: 'MISSING_AI_BILLING_EVIDENCE',
        message: 'Independent AI inference requires actual billed USD.',
      };
    }
  } else if (input.category === 'other_direct') {
    if (!billed || billed.lt(0)) {
      return {
        ok: false,
        code: 'MISSING_OTHER_BILLING_EVIDENCE',
        message: 'Other direct costs require actual billed USD.',
      };
    }
  } else {
    // Direct or shared infrastructure: either an explicit measured USD amount
    // or weighted-usage data is required. Unknown spend is stored separately
    // as unallocated by the allocation layer, never guessed here.
    const direct = asDecimal(input.directCostUsd);
    const usage = asDecimal(input.quantity);
    if (direct === null && usage === null) {
      return {
        ok: false,
        code: 'MISSING_INFRASTRUCTURE_TELEMETRY',
        message: 'Infrastructure cost requires measured usage or an actual USD amount.',
      };
    }
    if (direct !== null && direct.lt(0)) {
      return {
        ok: false,
        code: 'INVALID_INFRASTRUCTURE_COST',
        message: 'Infrastructure USD cost must not be negative.',
      };
    }
    const cost = direct ?? new Decimal(0);
    return {
      ok: true,
      event: {
        idempotencyKey,
        providerUsageId: input.providerUsageId,
        category: input.category,
        provider: input.provider,
        model: input.model ?? null,
        operationKind: null,
        totalumCredits: null,
        totalumCostPerCreditUsd: null,
        billedUsd: direct === null ? null : toUsdString(direct),
        costUsd: toUsdString(cost),
        costStatus: direct === null ? 'pending' : 'actual',
        bundled: false,
        counted: direct !== null,
        inputTokens: null,
        outputTokens: null,
        cachedTokens: null,
        reasoningTokens: null,
        retries: 0,
        billableToCustomer: input.billableToCustomer !== false,
        finalized: input.finalized !== false,
        occurredAt,
        configVersion: input.configVersion,
        metadata: input.metadata ?? {},
      },
    };
  }

  const cost = billed!;
  return {
    ok: true,
    event: {
      idempotencyKey,
      providerUsageId: input.providerUsageId,
      category: input.category,
      provider: input.provider,
      model: input.model ?? null,
      operationKind: null,
      totalumCredits: null,
      totalumCostPerCreditUsd: null,
      billedUsd: toUsdString(cost),
      costUsd: toUsdString(cost),
      costStatus: 'actual',
      bundled: false,
      counted: true,
      inputTokens: input.inputTokens ?? null,
      outputTokens: input.outputTokens ?? null,
      cachedTokens: input.cachedTokens ?? null,
      reasoningTokens: input.reasoningTokens ?? null,
      retries: Math.max(0, Math.trunc(input.retries ?? 0)),
      billableToCustomer: input.billableToCustomer !== false,
      finalized: input.finalized !== false,
      occurredAt,
      configVersion: input.configVersion,
      metadata: input.metadata ?? {},
    },
  };
}

export interface CostSummary {
  totalActualUsd: string;
  totalumDevelopmentUsd: string;
  aiInferenceUsd: string;
  infrastructureDirectUsd: string;
  infrastructureSharedUsd: string;
  otherDirectUsd: string;
  unallocatedOrPendingUsd: string;
  bundledExcludedCount: number;
  duplicateIgnoredCount: number;
  eventCount: number;
  countedEventCount: number;
  hasUnresolvedEvents: boolean;
  unresolvedReasons: string[];
  byProviderModel: Record<string, string>;
}

/**
 * Deduplicates by idempotency key and provider usage id, then totals counted
 * finalized events. Duplicate occurrences are reported but never counted.
 */
export function summarizeCostEvents(
  events: EvaluatedCostEvent[]
): CostSummary {
  const seenKeys = new Set<string>();
  const seenProviderUsage = new Set<string>();
  let duplicateIgnoredCount = 0;
  let bundledExcludedCount = 0;
  let total = new Decimal(0);
  let totalum = new Decimal(0);
  let ai = new Decimal(0);
  let infraDirect = new Decimal(0);
  let infraShared = new Decimal(0);
  let other = new Decimal(0);
  let pending = new Decimal(0);
  let countedEventCount = 0;
  const unresolvedReasons: string[] = [];
  const byProvider = new Map<string, Decimal>();

  for (const event of events) {
    if (seenKeys.has(event.idempotencyKey) || seenProviderUsage.has(`${event.provider}:${event.providerUsageId}`)) {
      duplicateIgnoredCount += 1;
      continue;
    }
    seenKeys.add(event.idempotencyKey);
    seenProviderUsage.add(`${event.provider}:${event.providerUsageId}`);

    if (event.bundled) {
      bundledExcludedCount += 1;
      continue;
    }
    if (!event.finalized || event.costStatus === 'pending') {
      unresolvedReasons.push(`${event.idempotencyKey}:pending`);
      const amount = asDecimal(event.costUsd) ?? new Decimal(0);
      pending = pending.plus(amount);
      continue;
    }
    if (!event.counted || event.costStatus === 'unallocated') {
      const amount = asDecimal(event.costUsd) ?? new Decimal(0);
      pending = pending.plus(amount);
      continue;
    }
    const cost = asDecimal(event.costUsd);
    if (cost === null) {
      unresolvedReasons.push(`${event.idempotencyKey}:invalid`);
      continue;
    }
    countedEventCount += 1;
    total = total.plus(cost);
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
    byProvider.set(key, (byProvider.get(key) ?? new Decimal(0)).plus(cost));
  }

  const byProviderModel: Record<string, string> = {};
  for (const [key, value] of byProvider) {
    byProviderModel[key] = toUsdString(value);
  }

  return {
    totalActualUsd: toUsdString(total),
    totalumDevelopmentUsd: toUsdString(totalum),
    aiInferenceUsd: toUsdString(ai),
    infrastructureDirectUsd: toUsdString(infraDirect),
    infrastructureSharedUsd: toUsdString(infraShared),
    otherDirectUsd: toUsdString(other),
    unallocatedOrPendingUsd: toUsdString(pending),
    bundledExcludedCount,
    duplicateIgnoredCount,
    eventCount: events.length,
    countedEventCount,
    hasUnresolvedEvents: unresolvedReasons.length > 0,
    unresolvedReasons,
    byProviderModel,
  };
}

/** Convenience builder for a Totalum development cost event. */
export function buildTotalumCostEvent(input: {
  providerUsageId: string;
  totalumCredits: DecimalInput;
  operationKind: TotalumOperationKind;
  configVersion: string;
  totalumCostPerCreditUsd: DecimalInput;
  operationId?: string | null;
  clientOperationId?: string | null;
  userId?: string | null;
  projectId?: string | null;
  totalumProjectId?: string | null;
  totalumRunId?: string | null;
  retries?: number;
  billableToCustomer?: boolean;
  occurredAt?: string;
  metadata?: Record<string, unknown>;
}): CostEvaluationResult {
  return evaluateCostEvent({
    ...input,
    category: 'totalum_development',
    provider: 'totalum',
    idempotencyKey: `v2:totalum:${input.operationKind}:${input.providerUsageId}`,
  });
}

/** Convenience builder for independently billed AI inference. */
export function buildAiInferenceCostEvent(input: {
  provider: string;
  model: string;
  providerUsageId: string;
  billedUsd: DecimalInput;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cachedTokens?: number | null;
  reasoningTokens?: number | null;
  retries?: number;
  bundled?: boolean;
  configVersion: string;
  operationId?: string | null;
  userId?: string | null;
  projectId?: string | null;
  metadata?: Record<string, unknown>;
}): CostEvaluationResult {
  return evaluateCostEvent({
    ...input,
    category: 'ai_inference',
    idempotencyKey: `v2:ai:${input.provider}:${input.providerUsageId}`,
  });
}

export { FinancialInputError };
