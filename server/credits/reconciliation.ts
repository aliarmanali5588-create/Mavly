import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.ts';
import {
  fetchProjectCreditLimits,
  fetchSpendingAnalytics,
  fetchTotalumAccount,
} from './totalumMetering.ts';
import type { CreditEngine } from './creditEngine.ts';
import { readTotalumCredits, toLedgerString } from './creditMath.ts';

/**
 * Totalum usage reconciliation.
 *
 * The reconciler records what Totalum reports. It never treats the account-wide
 * balance difference as a customer charge, and it never edits a settled
 * transaction. Corrections are compensating ledger rows.
 */

export interface ReconciliationResult {
  ok: boolean;
  scope: 'account' | 'project' | 'analytics';
  recorded: number;
  charged: number;
  unmatched: number;
  errors: string[];
}

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Upserts one reconciliation row. */
async function recordReconciliation(
  admin: SupabaseClient,
  row: {
    scope: 'account' | 'project' | 'analytics';
    totalumProjectId: string;
    periodKey: string;
    totalumCredits?: string | null;
    mavlyCredits?: string | null;
    differenceCredits?: string | null;
    status: 'ok' | 'diff' | 'unmatched' | 'error' | 'pending';
    details: Record<string, unknown>;
  }
): Promise<boolean> {
  const { error } = await admin.from('totalum_credit_reconciliation').upsert(
    {
      provider: 'totalum',
      scope: row.scope,
      totalum_project_id: row.totalumProjectId,
      period_key: row.periodKey,
      totalum_credits: row.totalumCredits ?? null,
      mavly_credits: row.mavlyCredits ?? null,
      difference_credits: row.differenceCredits ?? null,
      status: row.status,
      details: row.details,
    },
    {
      onConflict: 'provider,scope,totalum_project_id,period_key',
      ignoreDuplicates: false,
    }
  );
  if (error) {
    console.error('[credits] reconciliation record failed:', {
      message: error.message,
    });
    return false;
  }
  return true;
}

/** Reads the Totalum account balance and stores a daily snapshot. */
export async function reconcileAccountBalance(
  config: ServerConfig,
  admin: SupabaseClient
): Promise<ReconciliationResult> {
  const result: ReconciliationResult = {
    ok: false,
    scope: 'account',
    recorded: 0,
    charged: 0,
    unmatched: 0,
    errors: [],
  };

  const account = await fetchTotalumAccount(config);
  if (!account) {
    await recordReconciliation(admin, {
      scope: 'account',
      totalumProjectId: '',
      periodKey: `${dayKey(new Date())}:error`,
      status: 'error',
      details: { message: 'Totalum /account is unavailable.' },
    });
    result.errors.push('Totalum /account is unavailable.');
    return result;
  }

  const total = account.credits ? toLedgerString(account.credits) : null;
  result.recorded = (
    await recordReconciliation(admin, {
      scope: 'account',
      totalumProjectId: '',
      periodKey: dayKey(new Date()),
      totalumCredits: total,
      differenceCredits: null,
      status: 'ok',
      details: {
        accountWideBalance: account.credits,
        recurrentCredits: account.recurrentCredits,
        oneTimeCredits: account.oneTimeCredits,
        note: 'Account-wide balance is monitoring data, not an individual charge.',
      },
    })
  )
    ? 1
    : 0;
  result.ok = result.recorded === 1;
  return result;
}

/** Stores a project credit-limit snapshot and compares it with the ledger. */
export async function reconcileProjectUsage(
  config: ServerConfig,
  admin: SupabaseClient,
  projectId: string
): Promise<ReconciliationResult> {
  const result: ReconciliationResult = {
    ok: false,
    scope: 'project',
    recorded: 0,
    charged: 0,
    unmatched: 0,
    errors: [],
  };

  const snapshot = await fetchProjectCreditLimits(config, projectId);
  if (!snapshot) {
    await recordReconciliation(admin, {
      scope: 'project',
      totalumProjectId: projectId,
      periodKey: `${dayKey(new Date())}:error`,
      status: 'error',
      details: { message: 'Totalum project credit limits are unavailable.' },
    });
    result.errors.push('Totalum project credit limits are unavailable.');
    return result;
  }

  const reported =
    readTotalumCredits(snapshot.totalCreditsSpent) ??
    readTotalumCredits(snapshot.creditsSpent) ??
    readTotalumCredits(snapshot.totalCreditsUsed) ??
    null;

  const dayStart = `${dayKey(new Date())}T00:00:00.000Z`;
  const { data: ledgerRows, error } = await admin
    .from('credit_transactions')
    .select('totalum_credits')
    .eq('totalum_project_id', projectId)
    .in('transaction_type', [
      'actual_usage',
      'fixed_action_usage',
      'infrastructure_usage',
    ])
    .gte('created_at', dayStart);
  if (error) {
    result.errors.push(error.message);
  }

  const ledgerTotal = (ledgerRows ?? []).reduce(
    (sum, row) => sum + Number((row as { totalum_credits: number | null }).totalum_credits ?? 0),
    0
  );

  if (reported === null) {
    result.recorded = (
      await recordReconciliation(admin, {
        scope: 'project',
        totalumProjectId: projectId,
        periodKey: dayKey(new Date()),
        status: 'pending',
        details: {
          note: 'No authoritative project usage field was returned.',
          snapshot,
        },
      })
    )
      ? 1
      : 0;
    result.ok = result.recorded === 1;
    return result;
  }

  const difference = reported.toNumber() - ledgerTotal;
  const status = Math.abs(difference) < 0.00000001 ? 'ok' : 'diff';
  if (status === 'diff') result.unmatched += 1;

  result.recorded = (
    await recordReconciliation(admin, {
      scope: 'project',
      totalumProjectId: projectId,
      periodKey: dayKey(new Date()),
      totalumCredits: toLedgerString(reported),
      differenceCredits: toLedgerString(difference),
      status,
      details: {
        ledgerTotalumCredits: ledgerTotal,
        note: 'A difference is reported for review; it is never charged automatically.',
      },
    })
  )
    ? 1
    : 0;
  result.ok = result.recorded === 1;
  return result;
}

interface ParsedAnalyticsRow {
  totalumProjectId: string;
  periodKey: string;
  category: string;
  credits: string;
}

function parseAnalyticsRows(raw: unknown): ParsedAnalyticsRow[] {
  const rows: unknown[] = Array.isArray(raw)
    ? raw
    : Array.isArray(asRecord(raw)?.rows)
      ? (asRecord(raw)!.rows as unknown[])
      : Array.isArray(asRecord(raw)?.items)
        ? (asRecord(raw)!.items as unknown[])
        : [];

  const parsed: ParsedAnalyticsRow[] = [];
  for (const entry of rows) {
    const row = asRecord(entry);
    if (!row) continue;
    const projectId =
      readString(row.projectId) ?? readString(row.project_id) ?? null;
    const credits =
      readTotalumCredits(row.credits) ??
      readTotalumCredits(row.creditsSpent) ??
      readTotalumCredits(row.creditsCharged) ??
      readTotalumCredits(row.amount) ??
      null;
    if (!projectId || !credits) continue;
    const date =
      readString(row.date) ??
      readString(row.day) ??
      readString(row.period) ??
      dayKey(new Date());
    const category =
      readString(row.category) ??
      readString(row.type) ??
      readString(row.source) ??
      'infrastructure';
    parsed.push({
      totalumProjectId: projectId,
      periodKey: `${date.slice(0, 10)}:${category.toLowerCase()}`,
      category: category.toLowerCase(),
      credits: credits.toString(),
    });
  }
  return parsed;
}

/**
 * Reconciles daily spending analytics.
 *
 * Each parsed row has a stable identity (project + date + category), so a
 * repeated analytics window can never create a duplicate charge. Rows that
 * cannot be attributed to a Mavly project are stored as unmatched. Monthly and
 * hosting fees are recorded separately and never charged as usage.
 */
export async function reconcileSpendingAnalytics(
  config: ServerConfig,
  admin: SupabaseClient,
  engine: CreditEngine,
  range: { from?: string; to?: string } = {}
): Promise<ReconciliationResult> {
  const result: ReconciliationResult = {
    ok: false,
    scope: 'analytics',
    recorded: 0,
    charged: 0,
    unmatched: 0,
    errors: [],
  };

  const analytics = await fetchSpendingAnalytics(config, range);
  if (!analytics.ok) {
    result.errors.push(analytics.error.errorMessage);
    await recordReconciliation(admin, {
      scope: 'analytics',
      totalumProjectId: '',
      periodKey: `${dayKey(new Date())}:error`,
      status: 'error',
      details: { error: analytics.error },
    });
    return result;
  }

  const rows = parseAnalyticsRows(analytics.data);
  if (rows.length === 0) {
    result.ok = true;
    await recordReconciliation(admin, {
      scope: 'analytics',
      totalumProjectId: '',
      periodKey: dayKey(new Date()),
      status: 'pending',
      details: { note: 'No attributable analytics rows were returned.' },
    });
    return result;
  }

  const projectIds = [...new Set(rows.map((row) => row.totalumProjectId))];
  const { data: owned } = await admin
    .from('totalum_projects')
    .select('project_id, owner_id')
    .in('project_id', projectIds);
  const ownerByProject = new Map<string, string>();
  for (const row of owned ?? []) {
    const record = row as { project_id: string; owner_id: string };
    ownerByProject.set(record.project_id, record.owner_id);
  }

  for (const row of rows) {
    const isFee = /monthly|hosting|domain-fee/.test(row.category);
    const ownerId = ownerByProject.get(row.totalumProjectId) ?? null;
    const eventKey = `infra:${row.totalumProjectId}:${row.periodKey}`;

    if (!ownerId) {
      result.unmatched += 1;
      const recorded = await recordReconciliation(admin, {
        scope: 'analytics',
        totalumProjectId: row.totalumProjectId,
        periodKey: row.periodKey,
        totalumCredits: row.credits,
        status: 'unmatched',
        details: {
          category: row.category,
          note: 'No Mavly owner mapping; no charge was created.',
        },
      });
      if (recorded) result.recorded += 1;
      continue;
    }

    const { error: eventError } = await admin.from('credit_usage_events').upsert(
      {
        user_id: ownerId,
        project_id: row.totalumProjectId,
        totalum_project_id: row.totalumProjectId,
        operation_id: row.periodKey,
        event_type: isFee ? 'monthly_fee' : 'infrastructure',
        totalum_credits: row.credits,
        source_endpoint: '/api/v1/credits/spending-analytics',
        source_payload: { ...row },
        idempotency_key: eventKey,
        reconciliation_status: isFee ? 'ignored' : 'pending',
        occurred_at: new Date().toISOString(),
      },
      { onConflict: 'idempotency_key', ignoreDuplicates: true }
    );
    if (eventError) {
      result.errors.push(eventError.message);
      continue;
    }

    if (
      !isFee &&
      engine.active &&
      engine.settings.infrastructureBilling
    ) {
      const settled = await engine.settleInfrastructure({
        userId: ownerId,
        projectId: row.totalumProjectId,
        totalumProjectId: row.totalumProjectId,
        operationId: row.periodKey,
        actionKey: row.category,
        totalumCredits: row.credits,
        description: `Infrastructure usage ${row.category} (${row.periodKey})`,
        metadata: { category: row.category, periodKey: row.periodKey },
      });
      if (settled.ok && !settled.pending) {
        result.charged += Number(settled.charged);
      } else if (!settled.ok) {
        result.errors.push(settled.message);
      }
    }

    const recorded = await recordReconciliation(admin, {
      scope: 'analytics',
      totalumProjectId: row.totalumProjectId,
      periodKey: row.periodKey,
      totalumCredits: row.credits,
      status: isFee ? 'ok' : 'pending',
      details: {
        category: row.category,
        charged:
          engine.active && engine.settings.infrastructureBilling && !isFee,
        note: isFee
          ? 'Monthly/hosting fee recorded separately; not charged as usage.'
          : 'Infrastructure row recorded with a stable project/date/category key.',
      },
    });
    if (recorded) result.recorded += 1;
  }

  result.ok = result.errors.length === 0;
  return result;
}
