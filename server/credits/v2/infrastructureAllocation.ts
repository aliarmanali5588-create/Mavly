import { Decimal } from 'decimal.js';
import { asDecimal, financialError, toUsdString, type DecimalInput } from './allocationHelpers.ts';

/**
 * Infrastructure cost allocation.
 *
 * Direct costs are attached to the operation that caused them. Shared monthly
 * infrastructure costs are allocated only from measured weighted usage:
 *
 *   TaskAllocatedCost = (TaskWeightedUsage / TotalWeightedUsage) × SharedCost
 *
 * Unmeasured spend is never split equally or pushed onto customers; it is
 * reported as an unallocated accounting category.
 */

export interface UsageMetrics {
  cpuSeconds?: DecimalInput;
  memoryGbSeconds?: DecimalInput;
  executionDurationSeconds?: DecimalInput;
  databaseUsage?: DecimalInput;
  storageGbDays?: DecimalInput;
  networkRequests?: DecimalInput;
  browserSessionSeconds?: DecimalInput;
}

export interface AllocationWeights {
  cpuSeconds: DecimalInput;
  memoryGbSeconds: DecimalInput;
  executionDurationSeconds: DecimalInput;
  databaseUsage: DecimalInput;
  storageGbDays: DecimalInput;
  networkRequests: DecimalInput;
  browserSessionSeconds: DecimalInput;
}

export const DEFAULT_ALLOCATION_WEIGHTS: AllocationWeights = {
  cpuSeconds: '1',
  memoryGbSeconds: '0.5',
  executionDurationSeconds: '1',
  databaseUsage: '0.25',
  storageGbDays: '0.1',
  networkRequests: '0.01',
  browserSessionSeconds: '1',
};

export function computeWeightedUsage(
  metrics: UsageMetrics | null | undefined,
  weights: AllocationWeights = DEFAULT_ALLOCATION_WEIGHTS
): Decimal {
  if (!metrics) return new Decimal(0);
  let total = new Decimal(0);
  for (const key of Object.keys(weights) as Array<keyof AllocationWeights>) {
    const weight = asDecimal(weights[key]);
    const value = asDecimal(metrics[key] ?? 0);
    if (!weight || weight.lt(0) || !value || value.lt(0)) {
      throw financialError(
        'INVALID_ALLOCATION_WEIGHT',
        `Allocation metric ${key} must be a non-negative decimal.`
      );
    }
    total = total.plus(value.mul(weight));
  }
  return total;
}

export interface SharedAllocationRow {
  taskId: string;
  weightedUsage: DecimalInput;
}

export interface SharedAllocationResult {
  allocations: Array<{
    taskId: string;
    weightedUsage: string;
    allocatedCostUsd: string;
  }>;
  totalWeightedUsage: string;
  sharedCostUsd: string;
  allocatedTotalUsd: string;
  unallocatedUsd: string;
}

/**
 * Allocates a shared monthly cost across tasks by measured weight. If total
 * weight is zero/missing, nothing is allocated and the whole cost stays in the
 * unallocated category.
 */
export function allocateSharedInfrastructureCost(input: {
  sharedCostUsd: DecimalInput;
  tasks: SharedAllocationRow[];
  totalWeightedUsage?: DecimalInput | null;
}): SharedAllocationResult {
  const shared = asDecimal(input.sharedCostUsd);
  if (!shared || shared.lt(0)) {
    throw financialError(
      'INVALID_SHARED_COST',
      'Shared infrastructure cost must be a non-negative decimal.'
    );
  }

  const rows: Array<{ taskId: string; weight: Decimal }> = [];
  let weightSum = new Decimal(0);
  for (const task of input.tasks) {
    const weight = asDecimal(task.weightedUsage);
    if (!weight || weight.lt(0)) {
      throw financialError(
        'INVALID_ALLOCATION_WEIGHT',
        `Task ${task.taskId} has an invalid weighted usage value.`
      );
    }
    rows.push({ taskId: task.taskId, weight });
    weightSum = weightSum.plus(weight);
  }

  const explicitTotal = asDecimal(input.totalWeightedUsage ?? null);
  if (input.totalWeightedUsage !== undefined && input.totalWeightedUsage !== null && !explicitTotal) {
    throw financialError(
      'INVALID_ALLOCATION_WEIGHT',
      'totalWeightedUsage must be a non-negative decimal when provided.'
    );
  }
  const total = explicitTotal ?? weightSum;
  if (total.lt(weightSum)) {
    throw financialError(
      'INVALID_ALLOCATION_WEIGHT',
      'totalWeightedUsage must be at least the sum of task weights.'
    );
  }
  if (total.eq(0) || weightSum.eq(0)) {
    return {
      allocations: rows.map((row) => ({
        taskId: row.taskId,
        weightedUsage: row.weight.toString(),
        allocatedCostUsd: toUsdString(0),
      })),
      totalWeightedUsage: total.toString(),
      sharedCostUsd: toUsdString(shared),
      allocatedTotalUsd: toUsdString(0),
      unallocatedUsd: toUsdString(shared),
    };
  }

  let allocated = new Decimal(0);
  const allocations = rows.map((row) => {
    const share = row.weight.dividedBy(total).mul(shared);
    const rounded = share.toDecimalPlaces(8, Decimal.ROUND_HALF_UP);
    allocated = allocated.plus(rounded);
    return {
      taskId: row.taskId,
      weightedUsage: row.weight.toString(),
      allocatedCostUsd: toUsdString(rounded),
    };
  });

  const unallocated = shared.minus(allocated);
  return {
    allocations,
    totalWeightedUsage: total.toString(),
    sharedCostUsd: toUsdString(shared),
    allocatedTotalUsd: toUsdString(allocated),
    unallocatedUsd: toUsdString(unallocated.lt(0) ? 0 : unallocated),
  };
}

export function monthAllocationPeriod(instant: Date): {
  periodKey: string;
  periodStart: string;
  periodEnd: string;
} {
  const start = new Date(Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), 1));
  const end = new Date(Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth() + 1, 1));
  return {
    periodKey: `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, '0')}`,
    periodStart: start.toISOString(),
    periodEnd: end.toISOString(),
  };
}

export interface AllocationSnapshot {
  periodKey: string;
  periodStart: string;
  periodEnd: string;
  sharedCostUsd: string;
  method: 'weighted_usage';
  allocations: SharedAllocationResult['allocations'];
  unallocatedUsd: string;
  immutable: true;
}

/** Builds an immutable monthly snapshot from measured weights. */
export function buildMonthlyAllocationSnapshot(input: {
  period: Date;
  sharedCostUsd: DecimalInput;
  tasks: SharedAllocationRow[];
}): AllocationSnapshot {
  const period = monthAllocationPeriod(input.period);
  const result = allocateSharedInfrastructureCost({
    sharedCostUsd: input.sharedCostUsd,
    tasks: input.tasks,
  });
  return {
    periodKey: period.periodKey,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    sharedCostUsd: result.sharedCostUsd,
    method: 'weighted_usage',
    allocations: result.allocations,
    unallocatedUsd: result.unallocatedUsd,
    immutable: true,
  };
}
