import type { SupabaseClient } from '@supabase/supabase-js';
import { describePaymentProvider, type PaymentProviderSummary } from './providers.ts';

/**
 * Read-only access to Mavly's verified payment ledger.
 *
 * This module never creates, verifies, refunds or reconciles a payment: it only
 * maps what the trusted server-side payment writer has already stored in
 * Supabase. Dodo Payments is the planned provider and is deliberately not
 * called from here.
 */

export type PaymentUiStatus = 'Succeeded' | 'Pending' | 'Failed' | 'Refunded';
export type PaymentCurrency = 'USD' | 'INR';
export type PaymentPlanFilter =
  | 'Starter'
  | 'Pro'
  | 'Agency'
  | 'Custom'
  | 'Credit pack';

export const PAYMENT_PLAN_FILTERS: readonly PaymentPlanFilter[] = [
  'Starter',
  'Pro',
  'Agency',
  'Custom',
  'Credit pack',
];

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 200;
const MAX_PAGE_OFFSET = 100000;

export interface AdminPaymentLedgerFilters {
  search: string | null;
  currency: PaymentCurrency | null;
  status: PaymentUiStatus | null;
  plan: PaymentPlanFilter | null;
  dateDays: number | null;
  limit: number;
  offset: number;
}

export interface AdminPaymentsSummary {
  successful: number;
  pending: number;
  failed: number;
  refunds: number;
  total: number;
}

export interface AdminPaymentRecord {
  id: string;
  transactionId: string;
  provider: string;
  providerLabel: string;
  providerIntegrated: boolean;
  providerPaymentId: string;
  providerOrderId: string | null;
  providerInvoiceId: string | null;
  userId: string | null;
  userEmail: string | null;
  needsReconciliation: boolean;
  plan: string | null;
  planName: string | null;
  planLabel: string;
  purchaseType: string | null;
  purchaseTypeLabel: string;
  amountMinor: number;
  amount: number;
  currency: PaymentCurrency;
  status: PaymentUiStatus;
  providerStatus: string;
  paymentMethod: string | null;
  description: string | null;
  refundAmountMinor: number;
  refundAmount: number;
  refundStatus: string | null;
  refundStatusLabel: string;
  refundedAt: string | null;
  paymentDate: string;
  paidAt: string | null;
  capturedAt: string | null;
  providerCreatedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AdminPaymentLedger {
  summary: AdminPaymentsSummary;
  total: number;
  limit: number;
  offset: number;
  payments: AdminPaymentRecord[];
}

export interface AdminPaymentRefund {
  id: string;
  provider: string;
  providerRefundId: string;
  amountMinor: number;
  amount: number;
  currency: PaymentCurrency;
  status: string;
  statusLabel: string;
  reason: string | null;
  providerCreatedAt: string | null;
  processedAt: string | null;
  createdAt: string | null;
}

export interface AdminPaymentDetail {
  payment: AdminPaymentRecord;
  refunds: AdminPaymentRefund[];
}

export interface AdminPaymentFilterOptions {
  currencies: string[];
  statuses: PaymentUiStatus[];
  plans: string[];
  purchaseTypes: string[];
  providers: PaymentProviderSummary[];
  earliest: string | null;
  latest: string | null;
  total: number;
}

export class AdminPaymentsForbiddenError extends Error {}

export class AdminPaymentsUnavailableError extends Error {}

interface PostgrestErrorLike {
  code?: string | null;
  message?: string | null;
}

function isMissingRelation(error: PostgrestErrorLike): boolean {
  const code = error.code ?? '';
  const message = (error.message ?? '').toLowerCase();
  return (
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    code === '42883' ||
    code === '42P01' ||
    message.includes('could not find the function') ||
    message.includes('could not find the table') ||
    message.includes('does not exist')
  );
}

async function callPaymentRpc<T>(
  client: SupabaseClient,
  functionName: string,
  args: Record<string, unknown>
): Promise<T> {
  const { data, error } = await client.rpc(functionName, args);
  if (!error) {
    return data as T;
  }

  if (error.code === '42501' || /not authorized/i.test(error.message ?? '')) {
    throw new AdminPaymentsForbiddenError(
      'The database rejected admin payment access.'
    );
  }

  if (isMissingRelation(error)) {
    throw new AdminPaymentsUnavailableError(
      'The payments data source is not installed. Apply supabase/migrations/006_admin_payments.sql.'
    );
  }

  console.error('[admin-payments] RPC failed', {
    functionName,
    code: error.code ?? null,
    message: error.message,
  });
  throw new AdminPaymentsUnavailableError(
    `${functionName} could not be loaded from Supabase.`
  );
}

/* -------------------------------------------------------------------------- */
/* Normalization                                                              */
/* -------------------------------------------------------------------------- */

function asText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asMinorUnits(value: unknown): number {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.round(numeric));
}

function asCount(value: unknown): number | null {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  return Math.round(numeric);
}

function toMajorUnits(minor: number): number {
  return Math.round(minor) / 100;
}

function isUiStatus(value: string): value is PaymentUiStatus {
  return (
    value === 'Succeeded' ||
    value === 'Pending' ||
    value === 'Failed' ||
    value === 'Refunded'
  );
}

/**
 * Mirrors public.mavly_payment_ui_status(). Used only as a fallback when the
 * database record omits the derived status; the database stays authoritative.
 */
function deriveUiStatus(
  providerStatus: string,
  refundAmountMinor: number
): PaymentUiStatus {
  if (refundAmountMinor > 0) return 'Refunded';
  const normalized = providerStatus.toLowerCase();
  if (normalized === 'refunded' || normalized === 'partially_refunded') {
    return 'Refunded';
  }
  if (
    normalized === 'captured' ||
    normalized === 'succeeded' ||
    normalized === 'paid'
  ) {
    return 'Succeeded';
  }
  if (
    normalized === 'failed' ||
    normalized === 'cancelled' ||
    normalized === 'canceled'
  ) {
    return 'Failed';
  }
  return 'Pending';
}

function purchaseTypeLabel(value: string | null): string {
  switch (value) {
    case 'subscription':
      return 'Subscription';
    case 'credit_pack':
      return 'Credit pack';
    case 'one_time':
      return 'One-time purchase';
    case 'other':
      return 'Other';
    default:
      return 'Not recorded';
  }
}

function refundStatusLabel(value: string | null): string {
  switch (value) {
    case 'requested':
      return 'Requested';
    case 'pending':
      return 'Pending';
    case 'processed':
      return 'Processed';
    case 'succeeded':
      return 'Succeeded';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    case 'none':
      return 'None';
    default:
      return 'Not recorded';
  }
}

function normalizeCurrency(value: unknown): PaymentCurrency {
  const text = asText(value)?.toUpperCase();
  if (text === 'USD' || text === 'INR') return text;
  // The database constrains currency to USD/INR, so an unexpected value means
  // the response cannot be trusted. Refuse to guess or FX-convert.
  throw new AdminPaymentsUnavailableError(
    'A payment record has an unsupported currency.'
  );
}

function normalizePaymentRecord(raw: unknown): AdminPaymentRecord {
  if (!raw || typeof raw !== 'object') {
    throw new AdminPaymentsUnavailableError(
      'The payments service returned an invalid transaction record.'
    );
  }

  const row = raw as Record<string, unknown>;
  const id = asText(row.id);
  const providerPaymentId = asText(row.providerPaymentId);
  if (!id || !providerPaymentId) {
    throw new AdminPaymentsUnavailableError(
      'The payments service returned a transaction without a provider identifier.'
    );
  }

  const provider = asText(row.provider) ?? 'unknown';
  const descriptor = describePaymentProvider(provider);
  const amountMinor = asMinorUnits(row.amountMinor);
  const refundAmountMinor = asMinorUnits(row.refundAmountMinor);
  const providerStatus = asText(row.providerStatus) ?? 'pending';
  const rawUiStatus = asText(row.uiStatus);
  const status =
    rawUiStatus && isUiStatus(rawUiStatus)
      ? rawUiStatus
      : deriveUiStatus(providerStatus, refundAmountMinor);

  const plan = asText(row.plan);
  const planName = asText(row.planName);
  const purchaseType = asText(row.purchaseType);
  const userEmail = asText(row.userEmail);
  const paidAt = asText(row.paidAt);
  const providerCreatedAt = asText(row.providerCreatedAt);
  const createdAt = asText(row.createdAt);
  const timestamp = paidAt ?? providerCreatedAt ?? createdAt ?? '';
  const transactionId =
    asText(row.transactionReference) ?? providerPaymentId;

  return {
    id,
    transactionId,
    provider,
    providerLabel: descriptor.displayName,
    providerIntegrated: descriptor.integrated,
    providerPaymentId,
    providerOrderId: asText(row.providerOrderId),
    providerInvoiceId: asText(row.providerInvoiceId),
    userId: asText(row.userId),
    userEmail,
    // A payment that cannot be linked to a Mavly account is flagged for
    // reconciliation instead of being assigned to an arbitrary account.
    needsReconciliation: !userEmail,
    plan,
    planName,
    planLabel: planName ?? plan ?? (purchaseType === 'credit_pack' ? 'Credit pack' : '—'),
    purchaseType,
    purchaseTypeLabel: purchaseTypeLabel(purchaseType),
    amountMinor,
    amount: toMajorUnits(amountMinor),
    currency: normalizeCurrency(row.currency),
    status,
    providerStatus,
    paymentMethod: asText(row.paymentMethod),
    description: asText(row.description),
    refundAmountMinor,
    refundAmount: toMajorUnits(refundAmountMinor),
    refundStatus: asText(row.refundStatus),
    refundStatusLabel: refundStatusLabel(asText(row.refundStatus)),
    refundedAt: asText(row.refundedAt),
    paymentDate: timestamp.slice(0, 10),
    paidAt,
    capturedAt: asText(row.capturedAt),
    providerCreatedAt,
    createdAt,
    updatedAt: asText(row.updatedAt),
  };
}

function normalizeSummary(raw: unknown): AdminPaymentsSummary {
  const source =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const successful = asCount(source.successful);
  const pending = asCount(source.pending);
  const failed = asCount(source.failed);
  const refunds = asCount(source.refunds);
  const total = asCount(source.total);

  if (
    successful === null ||
    pending === null ||
    failed === null ||
    refunds === null ||
    total === null
  ) {
    throw new AdminPaymentsUnavailableError(
      'The payments service returned incomplete summary counts.'
    );
  }

  return { successful, pending, failed, refunds, total };
}

/* -------------------------------------------------------------------------- */
/* Query parsing                                                              */
/* -------------------------------------------------------------------------- */

function readQueryText(value: unknown, maxLength = 120): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'all') return null;
  return trimmed.slice(0, maxLength);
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

function readDateDays(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = value.trim().toLowerCase();
  const presets: Record<string, number> = {
    '7d': 7,
    '30d': 30,
    '90d': 90,
  };
  if (presets[normalized]) return presets[normalized]!;
  return null;
}

export function parseAdminPaymentQuery(
  query: Record<string, unknown>
): { ok: true; filters: AdminPaymentLedgerFilters } | { ok: false; message: string } {
  const search = readQueryText(query.search);

  const currencyRaw = readQueryText(query.currency, 8);
  let currency: PaymentCurrency | null = null;
  if (currencyRaw) {
    const normalized = currencyRaw.toUpperCase();
    if (normalized !== 'USD' && normalized !== 'INR') {
      return { ok: false, message: 'currency must be usd, inr or all.' };
    }
    currency = normalized;
  }

  const statusRaw = readQueryText(query.status, 24);
  let status: PaymentUiStatus | null = null;
  if (statusRaw) {
    const normalized = statusRaw.toLowerCase();
    const matched: PaymentUiStatus | undefined = [
      'Succeeded',
      'Pending',
      'Failed',
      'Refunded',
    ].find((candidate) => candidate.toLowerCase() === normalized) as
      | PaymentUiStatus
      | undefined;
    if (!matched) {
      return {
        ok: false,
        message: 'status must be Succeeded, Pending, Failed, Refunded or all.',
      };
    }
    status = matched;
  }

  const planRaw = readQueryText(query.plan, 40);
  let plan: PaymentPlanFilter | null = null;
  if (planRaw) {
    const normalized = planRaw.toLowerCase().replace(/[-_]/g, ' ');
    const matched = PAYMENT_PLAN_FILTERS.find(
      (candidate) => candidate.toLowerCase() === normalized
    );
    if (!matched) {
      return {
        ok: false,
        message:
          'plan must be Starter, Pro, Agency, Custom, Credit pack or all.',
      };
    }
    plan = matched;
  }

  const rangeRaw = readQueryText(query.range, 8) ?? readQueryText(query.dateRange, 8);
  const dateDays = rangeRaw ? readDateDays(rangeRaw) : null;
  if (rangeRaw && dateDays === null) {
    return { ok: false, message: 'range must be 7d, 30d, 90d or all.' };
  }

  return {
    ok: true,
    filters: {
      search,
      currency,
      status,
      plan,
      dateDays,
      limit: readBoundedInteger(query.limit, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE),
      offset: readBoundedInteger(query.offset, 0, 0, MAX_PAGE_OFFSET),
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Reads                                                                      */
/* -------------------------------------------------------------------------- */

export async function fetchAdminPaymentLedger(
  client: SupabaseClient,
  filters: AdminPaymentLedgerFilters
): Promise<AdminPaymentLedger> {
  const payload = await callPaymentRpc<Record<string, unknown> | null>(
    client,
    'admin_list_payments',
    {
      p_search: filters.search,
      p_currency: filters.currency,
      p_status: filters.status,
      p_plan: filters.plan,
      p_date_days: filters.dateDays,
      p_limit: filters.limit,
      p_offset: filters.offset,
    }
  );

  if (!payload || typeof payload !== 'object') {
    throw new AdminPaymentsUnavailableError(
      'The payments service returned an empty ledger.'
    );
  }

  const rawPayments = payload.payments;
  if (!Array.isArray(rawPayments)) {
    throw new AdminPaymentsUnavailableError(
      'The payments service returned an invalid transaction list.'
    );
  }

  const total = asCount(payload.total);
  const limit = asCount(payload.limit);
  const offset = asCount(payload.offset);
  if (total === null || !limit || offset === null) {
    throw new AdminPaymentsUnavailableError(
      'The payments service returned invalid pagination data.'
    );
  }

  return {
    summary: normalizeSummary(payload.summary),
    total,
    limit,
    offset,
    payments: rawPayments.map(normalizePaymentRecord),
  };
}

export async function fetchAdminPaymentsSummary(
  client: SupabaseClient
): Promise<AdminPaymentsSummary> {
  const payload = await callPaymentRpc<unknown>(client, 'admin_payment_summary', {});
  return normalizeSummary(payload);
}

function normalizeRefund(raw: unknown): AdminPaymentRefund {
  const row =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const amountMinor = asMinorUnits(row.amountMinor);
  const providerRefundId = asText(row.providerRefundId) ?? '';
  const status = asText(row.status) ?? 'pending';

  return {
    id: asText(row.id) ?? providerRefundId,
    provider: asText(row.provider) ?? 'unknown',
    providerRefundId,
    amountMinor,
    amount: toMajorUnits(amountMinor),
    currency: normalizeCurrency(row.currency),
    status,
    statusLabel: refundStatusLabel(status),
    reason: asText(row.reason),
    providerCreatedAt: asText(row.providerCreatedAt),
    processedAt: asText(row.processedAt),
    createdAt: asText(row.createdAt),
  };
}

export async function fetchAdminPaymentDetail(
  client: SupabaseClient,
  paymentId: string
): Promise<AdminPaymentDetail | null> {
  const payload = await callPaymentRpc<Record<string, unknown> | null>(
    client,
    'admin_get_payment',
    { p_payment_id: paymentId }
  );

  if (!payload || typeof payload !== 'object') return null;

  const rawPayment = payload.payment;
  if (!rawPayment || typeof rawPayment !== 'object') return null;

  const rawRefunds = Array.isArray(payload.refunds) ? payload.refunds : [];

  return {
    payment: normalizePaymentRecord(rawPayment),
    refunds: rawRefunds.map(normalizeRefund),
  };
}

export async function fetchAdminPaymentFilterOptions(
  client: SupabaseClient
): Promise<AdminPaymentFilterOptions> {
  const payload = await callPaymentRpc<Record<string, unknown> | null>(
    client,
    'admin_payment_filters',
    {}
  );

  if (!payload || typeof payload !== 'object') {
    throw new AdminPaymentsUnavailableError(
      'The payments service returned empty filter options.'
    );
  }

  const asStringArray = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === 'string')
      : [];

  const statuses = asStringArray(payload.statuses).filter(isUiStatus);
  const providers = asStringArray(payload.providers)
    .map(describePaymentProvider)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  return {
    currencies: asStringArray(payload.currencies),
    statuses,
    plans: asStringArray(payload.plans),
    purchaseTypes: asStringArray(payload.purchaseTypes),
    providers,
    earliest: asText(payload.earliest),
    latest: asText(payload.latest),
    total: asCount(payload.total) ?? 0,
  };
}
