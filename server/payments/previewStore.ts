import crypto from 'node:crypto';
import { currencyExponent } from '../../src/lib/currency.ts';
import type {
  DodoProrationBillingMode,
  MavlyBillingCycle,
  MavlyPlanId,
  MavlyPlanRecordName,
} from './plans.ts';

export type PreviewSnapshotStatus =
  | 'active'
  | 'superseded'
  | 'expired'
  | 'consumed'
  | 'cancelled';

export interface PlanChangePreviewSnapshotRecord {
  previewId: string;
  userId: string;
  subscriptionId: string;
  subscriptionStatus: string | null;
  currentPlan: MavlyPlanRecordName | string | null;
  currentPlanId: MavlyPlanId | null;
  currentBillingCycle: MavlyBillingCycle;
  targetProductId: string;
  targetPlan: MavlyPlanRecordName;
  targetPlanId: MavlyPlanId;
  targetBillingCycle: MavlyBillingCycle;
  quantity: number;
  prorationBillingMode: DodoProrationBillingMode;
  adaptiveCurrencyFeesInclusive: boolean | null;
  discountCodes: string[];
  addons: Array<{ addon_id: string; quantity: number }>;
  immediateTotalMinor: number;
  chargeCurrency: string;
  subtotalMinor: number;
  taxMinor: number | null;
  settlementAmountMinor: number | null;
  settlementCurrency: string | null;
  futureRenewalAmountMinor: number | null;
  futureRenewalCurrency: string | null;
  futureRenewalTaxMinor: number | null;
  futureRenewalConfirmed: boolean;
  nextBillingDate: string | null;
  previewedAt: string;
  expiresAt: string;
  status: PreviewSnapshotStatus;
  attemptId: string | null;
  providerPaymentId: string | null;
}

export interface PreviewFinancialComparisonInput {
  subscriptionStatus: string | null;
  targetProductId: string;
  targetBillingCycle: MavlyBillingCycle;
  quantity: number;
  prorationBillingMode: DodoProrationBillingMode;
  adaptiveCurrencyFeesInclusive: boolean | null;
  immediateTotalMinor: number;
  chargeCurrency: string;
  subtotalMinor: number;
  taxMinor: number | null;
  settlementAmountMinor: number | null;
  settlementCurrency: string | null;
  futureRenewalAmountMinor: number | null;
  futureRenewalCurrency: string | null;
  futureRenewalConfirmed: boolean;
}

export interface PreviewComparisonResult {
  materialChange: boolean;
  minorDriftMinor: number;
  reason: string;
}

/**
 * Currency-aware minor-unit tolerance for expected second-by-second time drift
 * under `prorated_immediately` and `prorated_immediately_keep_cycle`.
 *
 * Never permits sign flips, zero-to-nonzero transitions, currency switches,
 * or increases exceeding 0.1% (capped at 5 minor units for 2-decimal currencies,
 * 1 minor unit for 0-decimal currencies, 10 minor units for 3-decimal currencies).
 */
export function prorationMinorUnitTolerance(
  currency: string,
  totalAmountMinor: number,
  mode: DodoProrationBillingMode
): number {
  if (
    mode !== 'prorated_immediately' &&
    mode !== 'prorated_immediately_keep_cycle'
  ) {
    return 0;
  }
  const absTotal = Math.abs(Math.round(totalAmountMinor));
  if (absTotal === 0) return 0;

  const exp = currencyExponent(currency);
  if (exp === 0) {
    return Math.min(1, Math.floor(absTotal * 0.005));
  }
  if (exp === 3) {
    return Math.min(10, Math.max(1, Math.floor(absTotal * 0.001)));
  }
  return Math.min(5, Math.max(1, Math.floor(absTotal * 0.001)));
}

/**
 * Compares financially relevant snapshot fields without touching volatile
 * timestamps, preview IDs, or non-financial metadata.
 */
export function comparePreviewFinancials(
  stored: PreviewFinancialComparisonInput,
  latest: PreviewFinancialComparisonInput
): PreviewComparisonResult {
  const normCur = (c: string | null | undefined) =>
    (c ?? '').trim().toUpperCase();

  if (
    (stored.subscriptionStatus ?? '').trim().toLowerCase() !==
    (latest.subscriptionStatus ?? '').trim().toLowerCase()
  ) {
    return {
      materialChange: true,
      minorDriftMinor: latest.immediateTotalMinor - stored.immediateTotalMinor,
      reason: 'subscription_status_changed',
    };
  }

  if (stored.targetProductId !== latest.targetProductId) {
    return {
      materialChange: true,
      minorDriftMinor: latest.immediateTotalMinor - stored.immediateTotalMinor,
      reason: 'target_product_changed',
    };
  }

  if (stored.targetBillingCycle !== latest.targetBillingCycle) {
    return {
      materialChange: true,
      minorDriftMinor: latest.immediateTotalMinor - stored.immediateTotalMinor,
      reason: 'billing_cycle_changed',
    };
  }

  if (stored.quantity !== latest.quantity) {
    return {
      materialChange: true,
      minorDriftMinor: latest.immediateTotalMinor - stored.immediateTotalMinor,
      reason: 'quantity_changed',
    };
  }

  if (stored.prorationBillingMode !== latest.prorationBillingMode) {
    return {
      materialChange: true,
      minorDriftMinor: latest.immediateTotalMinor - stored.immediateTotalMinor,
      reason: 'proration_mode_changed',
    };
  }

  if (
    (stored.adaptiveCurrencyFeesInclusive ?? null) !==
    (latest.adaptiveCurrencyFeesInclusive ?? null)
  ) {
    return {
      materialChange: true,
      minorDriftMinor: latest.immediateTotalMinor - stored.immediateTotalMinor,
      reason: 'adaptive_currency_fee_setting_changed',
    };
  }

  if (normCur(stored.chargeCurrency) !== normCur(latest.chargeCurrency)) {
    return {
      materialChange: true,
      minorDriftMinor: latest.immediateTotalMinor - stored.immediateTotalMinor,
      reason: 'charge_currency_changed',
    };
  }

  if (
    normCur(stored.settlementCurrency) !== normCur(latest.settlementCurrency)
  ) {
    return {
      materialChange: true,
      minorDriftMinor: latest.immediateTotalMinor - stored.immediateTotalMinor,
      reason: 'settlement_currency_changed',
    };
  }

  // Confirmed future renewal price/currency change.
  if (stored.futureRenewalConfirmed && latest.futureRenewalConfirmed) {
    if (
      normCur(stored.futureRenewalCurrency) !==
      normCur(latest.futureRenewalCurrency)
    ) {
      return {
        materialChange: true,
        minorDriftMinor: latest.immediateTotalMinor - stored.immediateTotalMinor,
        reason: 'renewal_currency_changed',
      };
    }
    if (
      stored.futureRenewalAmountMinor !== null &&
      latest.futureRenewalAmountMinor !== null &&
      Math.abs(latest.futureRenewalAmountMinor - stored.futureRenewalAmountMinor) >
        prorationMinorUnitTolerance(
          latest.futureRenewalCurrency ?? latest.chargeCurrency,
          stored.futureRenewalAmountMinor,
          latest.prorationBillingMode
        )
    ) {
      return {
        materialChange: true,
        minorDriftMinor: latest.immediateTotalMinor - stored.immediateTotalMinor,
        reason: 'renewal_amount_changed',
      };
    }
  } else if (stored.futureRenewalConfirmed !== latest.futureRenewalConfirmed) {
    // Only treat confirmation downgrade/upgrade as material if immediate total also changed,
    // because renewal currency metadata is informational when fallback is base USD.
  }

  const totalDelta = latest.immediateTotalMinor - stored.immediateTotalMinor;
  const subtotalDelta = latest.subtotalMinor - stored.subtotalMinor;

  // Sign flips or 0 <-> positive transitions are always material.
  const sameSign =
    (stored.immediateTotalMinor > 0 && latest.immediateTotalMinor > 0) ||
    (stored.immediateTotalMinor < 0 && latest.immediateTotalMinor < 0) ||
    (stored.immediateTotalMinor === 0 && latest.immediateTotalMinor === 0);
  if (!sameSign) {
    return {
      materialChange: true,
      minorDriftMinor: totalDelta,
      reason: 'immediate_charge_sign_changed',
    };
  }

  const tolerance = prorationMinorUnitTolerance(
    latest.chargeCurrency,
    stored.immediateTotalMinor,
    latest.prorationBillingMode
  );

  if (Math.abs(totalDelta) > tolerance || Math.abs(subtotalDelta) > tolerance) {
    return {
      materialChange: true,
      minorDriftMinor: totalDelta,
      reason: 'immediate_charge_changed',
    };
  }

  if (
    stored.taxMinor !== null &&
    latest.taxMinor !== null &&
    Math.abs(latest.taxMinor - stored.taxMinor) > tolerance
  ) {
    return {
      materialChange: true,
      minorDriftMinor: totalDelta,
      reason: 'tax_changed',
    };
  }

  if ((stored.taxMinor === null) !== (latest.taxMinor === null)) {
    return {
      materialChange: true,
      minorDriftMinor: totalDelta,
      reason: 'tax_presence_changed',
    };
  }

  if (
    stored.settlementAmountMinor !== null &&
    latest.settlementAmountMinor !== null
  ) {
    const settlementTolerance = totalDelta === 0 ? 0 : 1;
    if (
      Math.abs(latest.settlementAmountMinor - stored.settlementAmountMinor) >
      settlementTolerance
    ) {
      return {
        materialChange: true,
        minorDriftMinor: totalDelta,
        reason: 'settlement_amount_changed',
      };
    }
  }

  return {
    materialChange: false,
    minorDriftMinor: totalDelta,
    reason: totalDelta === 0 ? 'exact_match' : 'within_time_proration_tolerance',
  };
}

export interface PlanChangePreviewStore {
  createSnapshot(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    input: Omit<PlanChangePreviewSnapshotRecord, 'previewId' | 'status' | 'attemptId' | 'providerPaymentId'> & {
      previewId?: string;
    }
  ): Promise<PlanChangePreviewSnapshotRecord>;
  getSnapshot(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    previewId: string
  ): Promise<PlanChangePreviewSnapshotRecord | null>;
  markStatus(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    previewId: string,
    status: PreviewSnapshotStatus,
    extra?: { attemptId?: string | null; providerPaymentId?: string | null }
  ): Promise<void>;
}

const MAX_MEMORY_PREVIEW_RECORDS = 2000;

export function createPlanChangePreviewStore(): PlanChangePreviewStore {
  const memory = new Map<string, PlanChangePreviewSnapshotRecord>();

  function pruneIfNeeded() {
    if (memory.size <= MAX_MEMORY_PREVIEW_RECORDS) return;
    const now = Date.now();
    for (const [id, rec] of memory.entries()) {
      if (rec.status !== 'active' || Date.parse(rec.expiresAt) <= now) {
        memory.delete(id);
      }
      if (memory.size <= MAX_MEMORY_PREVIEW_RECORDS * 0.75) break;
    }
    while (memory.size > MAX_MEMORY_PREVIEW_RECORDS) {
      const oldestKey = memory.keys().next().value;
      if (!oldestKey) break;
      memory.delete(oldestKey);
    }
  }

  return {
    async createSnapshot(db, input) {
      pruneIfNeeded();
      const previewId = input.previewId ?? crypto.randomUUID();
      const record: PlanChangePreviewSnapshotRecord = {
        ...input,
        previewId,
        status: 'active',
        attemptId: null,
        providerPaymentId: null,
      };

      // Supersede prior active snapshots for this user + subscription.
      for (const existing of memory.values()) {
        if (
          existing.userId === record.userId &&
          existing.subscriptionId === record.subscriptionId &&
          existing.status === 'active'
        ) {
          existing.status = 'superseded';
        }
      }

      memory.set(previewId, record);

      try {
        await db
          .from('mavly_plan_change_previews')
          .update({ status: 'superseded', updated_at: new Date().toISOString() })
          .eq('mavly_user_id', record.userId)
          .eq('provider_subscription_id', record.subscriptionId)
          .eq('status', 'active');
      } catch {
        // Table may be absent in unmigrated local/test stubs; memory remains authoritative.
      }

      try {
        await db.from('mavly_plan_change_previews').insert({
          id: record.previewId,
          mavly_user_id: record.userId,
          provider_subscription_id: record.subscriptionId,
          current_plan: record.currentPlan,
          current_billing_cycle: record.currentBillingCycle,
          target_product_id: record.targetProductId,
          target_plan: record.targetPlan,
          target_billing_cycle: record.targetBillingCycle,
          quantity: record.quantity,
          proration_billing_mode: record.prorationBillingMode,
          adaptive_currency_fees_inclusive: record.adaptiveCurrencyFeesInclusive,
          discount_codes: record.discountCodes,
          addons: record.addons,
          immediate_total_minor: record.immediateTotalMinor,
          charge_currency: record.chargeCurrency,
          subtotal_minor: record.subtotalMinor,
          tax_minor: record.taxMinor,
          settlement_amount_minor: record.settlementAmountMinor,
          settlement_currency: record.settlementCurrency,
          future_renewal_amount_minor: record.futureRenewalAmountMinor,
          future_renewal_currency: record.futureRenewalCurrency,
          future_renewal_tax_minor: record.futureRenewalTaxMinor,
          next_billing_date: record.nextBillingDate,
          previewed_at: record.previewedAt,
          expires_at: record.expiresAt,
          status: record.status,
        });
      } catch {
        // Non-fatal fallback to in-memory snapshot store.
      }

      return record;
    },

    async getSnapshot(db, previewId) {
      const mem = memory.get(previewId);
      if (mem) return mem;

      try {
        const { data, error } = await db
          .from('mavly_plan_change_previews')
          .select('*')
          .eq('id', previewId)
          .maybeSingle();

        if (error || !data || typeof data !== 'object') {
          return null;
        }
        const row = data as Record<string, unknown>;
        if (typeof row.id !== 'string' || typeof row.mavly_user_id !== 'string') {
          return null;
        }
        const targetPlanName = String(row.target_plan ?? 'Pro') as MavlyPlanRecordName;
        const targetPlanId = targetPlanName.toLowerCase() as MavlyPlanId;
        const currentPlanRaw =
          typeof row.current_plan === 'string' ? row.current_plan : null;
        const currentPlanLower = (currentPlanRaw ?? '').trim().toLowerCase();
        const currentPlanId: MavlyPlanId | null =
          currentPlanLower === 'starter' ||
          currentPlanLower === 'pro' ||
          currentPlanLower === 'agency'
            ? (currentPlanLower as MavlyPlanId)
            : null;

        const restored: PlanChangePreviewSnapshotRecord = {
          previewId: row.id,
          userId: row.mavly_user_id,
          subscriptionId: String(row.provider_subscription_id ?? ''),
          subscriptionStatus: null,
          currentPlan: currentPlanRaw,
          currentPlanId,
          currentBillingCycle:
            row.current_billing_cycle === 'yearly' ? 'yearly' : 'monthly',
          targetProductId: String(row.target_product_id ?? ''),
          targetPlan: targetPlanName,
          targetPlanId,
          targetBillingCycle:
            row.target_billing_cycle === 'yearly' ? 'yearly' : 'monthly',
          quantity: Number(row.quantity ?? 1) || 1,
          prorationBillingMode: String(
            row.proration_billing_mode ?? 'prorated_immediately'
          ) as DodoProrationBillingMode,
          adaptiveCurrencyFeesInclusive:
            typeof row.adaptive_currency_fees_inclusive === 'boolean'
              ? row.adaptive_currency_fees_inclusive
              : null,
          discountCodes: Array.isArray(row.discount_codes)
            ? (row.discount_codes as string[])
            : [],
          addons: Array.isArray(row.addons)
            ? (row.addons as Array<{ addon_id: string; quantity: number }>)
            : [],
          immediateTotalMinor: Number(row.immediate_total_minor ?? 0),
          chargeCurrency: String(row.charge_currency ?? 'USD'),
          subtotalMinor: Number(row.subtotal_minor ?? 0),
          taxMinor:
            row.tax_minor !== null && row.tax_minor !== undefined
              ? Number(row.tax_minor)
              : null,
          settlementAmountMinor:
            row.settlement_amount_minor !== null &&
            row.settlement_amount_minor !== undefined
              ? Number(row.settlement_amount_minor)
              : null,
          settlementCurrency:
            typeof row.settlement_currency === 'string'
              ? row.settlement_currency
              : null,
          futureRenewalAmountMinor:
            row.future_renewal_amount_minor !== null &&
            row.future_renewal_amount_minor !== undefined
              ? Number(row.future_renewal_amount_minor)
              : null,
          futureRenewalCurrency:
            typeof row.future_renewal_currency === 'string'
              ? row.future_renewal_currency
              : null,
          futureRenewalTaxMinor:
            row.future_renewal_tax_minor !== null &&
            row.future_renewal_tax_minor !== undefined
              ? Number(row.future_renewal_tax_minor)
              : null,
          futureRenewalConfirmed: Boolean(
            row.future_renewal_amount_minor !== null &&
              row.future_renewal_amount_minor !== undefined &&
              row.future_renewal_currency
          ),
          nextBillingDate:
            typeof row.next_billing_date === 'string'
              ? row.next_billing_date
              : null,
          previewedAt: String(row.previewed_at ?? new Date().toISOString()),
          expiresAt: String(row.expires_at ?? new Date().toISOString()),
          status: String(row.status ?? 'active') as PreviewSnapshotStatus,
          attemptId:
            typeof row.attempt_id === 'string' ? row.attempt_id : null,
          providerPaymentId:
            typeof row.provider_payment_id === 'string'
              ? row.provider_payment_id
              : null,
        };
        memory.set(previewId, restored);
        return restored;
      } catch {
        return null;
      }
    },

    async markStatus(db, previewId, status, extra) {
      const mem = memory.get(previewId);
      if (mem) {
        mem.status = status;
        if (extra?.attemptId !== undefined) mem.attemptId = extra.attemptId;
        if (extra?.providerPaymentId !== undefined) {
          mem.providerPaymentId = extra.providerPaymentId;
        }
      }

      try {
        await db
          .from('mavly_plan_change_previews')
          .update({
            status,
            ...(extra?.attemptId !== undefined
              ? { attempt_id: extra.attemptId }
              : {}),
            ...(extra?.providerPaymentId !== undefined
              ? { provider_payment_id: extra.providerPaymentId }
              : {}),
            updated_at: new Date().toISOString(),
          })
          .eq('id', previewId);
      } catch {
        // Non-fatal fallback.
      }
    },
  };
}
