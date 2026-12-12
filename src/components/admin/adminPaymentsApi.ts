import { AdminApiError, requestAdminJson } from './adminAnalyticsApi';
import type {
  AdminPaymentDetail,
  AdminPaymentFilters,
  AdminPaymentRefundRow,
  AdminPaymentsSummary,
  AdminPaymentTransaction,
  PaymentCurrency,
  PaymentStatus,
} from './adminData';

/**
 * Browser client for /api/admin/payments.
 *
 * The server is the source of truth: this module only normalizes the verified
 * payload. It never talks to a payment provider and holds no payment keys.
 */

export const ADMIN_PAYMENT_PAGE_SIZE = 200;

export interface AdminPaymentsResult {
  payments: AdminPaymentTransaction[];
  summary: AdminPaymentsSummary;
  total: number;
  limit: number;
  offset: number;
}

const STATUSES: readonly PaymentStatus[] = [
  'Succeeded',
  'Pending',
  'Failed',
  'Refunded',
];

function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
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

function invalidResponse(): AdminApiError {
  return new AdminApiError(
    502,
    'INVALID_ADMIN_PAYMENT_RESPONSE',
    'The admin service returned invalid payment data.'
  );
}

function normalizeCurrency(value: unknown): PaymentCurrency {
  const normalized = asString(value)?.toUpperCase();
  if (normalized === 'USD' || normalized === 'INR') return normalized;
  throw invalidResponse();
}

function normalizeStatus(value: unknown): PaymentStatus {
  const candidate = asString(value);
  const matched = STATUSES.find(
    (status) => candidate !== null && status === candidate
  );
  if (!matched) throw invalidResponse();
  return matched;
}

function normalizePayment(raw: unknown): AdminPaymentTransaction {
  if (!raw || typeof raw !== 'object') throw invalidResponse();
  const row = raw as Record<string, unknown>;

  const id = asString(row.id);
  const providerPaymentId = asString(row.providerPaymentId);
  if (!id || !providerPaymentId) throw invalidResponse();

  const status = normalizeStatus(row.status ?? row.uiStatus);
  const currency = normalizeCurrency(row.currency);
  const amountMinor = asCount(row.amountMinor);
  const refundAmountMinor = asCount(row.refundAmountMinor);

  if (amountMinor === null || refundAmountMinor === null) throw invalidResponse();

  const refundedAt = asString(row.refundedAt);
  const refundStatus = asString(row.refundStatus);
  const hasRefund = refundAmountMinor > 0 || status === 'Refunded';

  return {
    id,
    transactionId: asString(row.transactionReference) ?? providerPaymentId,
    provider: asString(row.provider) ?? 'unknown',
    providerLabel: asString(row.providerLabel) ?? asString(row.provider) ?? 'Unknown',
    providerIntegrated: row.providerIntegrated === true,
    providerPaymentId,
    providerOrderId: asString(row.providerOrderId),
    providerInvoiceId: asString(row.providerInvoiceId),
    userEmail: asString(row.userEmail),
    needsReconciliation: row.needsReconciliation === true,
    planLabel: asString(row.planLabel) ?? '—',
    purchaseTypeLabel: asString(row.purchaseTypeLabel) ?? 'Not recorded',
    amount: Math.round(amountMinor) / 100,
    amountMinor,
    currency,
    paymentDate: asString(row.paymentDate) ?? '—',
    status,
    providerStatus: asString(row.providerStatus) ?? 'unknown',
    paymentMethod: asString(row.paymentMethod),
    refundInfo: hasRefund
      ? {
          amount: Math.round(refundAmountMinor) / 100,
          amountMinor: refundAmountMinor,
          status: refundStatus,
          statusLabel: asString(row.refundStatusLabel) ?? 'Not recorded',
          refundDate: refundedAt ? refundedAt.slice(0, 10) : null,
        }
      : null,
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
    throw new AdminApiError(
      502,
      'INVALID_ADMIN_PAYMENT_RESPONSE',
      'The admin service returned incomplete payment summary counts.'
    );
  }

  return { successful, pending, failed, refunds, total };
}

function normalizeRefund(raw: unknown): AdminPaymentRefundRow {
  if (!raw || typeof raw !== 'object') throw invalidResponse();
  const row = raw as Record<string, unknown>;
  const amountMinor = asCount(row.amountMinor);
  if (amountMinor === null) throw invalidResponse();

  return {
    id: asString(row.id) ?? asString(row.providerRefundId) ?? '',
    providerRefundId: asString(row.providerRefundId) ?? '',
    amount: Math.round(amountMinor) / 100,
    amountMinor,
    currency: normalizeCurrency(row.currency),
    statusLabel: asString(row.statusLabel) ?? 'Not recorded',
    reason: asString(row.reason),
    processedAt: asString(row.processedAt),
    createdAt: asString(row.createdAt),
  };
}

export function buildAdminPaymentsQuery(
  filters: AdminPaymentFilters,
  offset = 0
): string {
  const params = new URLSearchParams();
  const search = filters.search.trim();
  if (search) params.set('search', search.slice(0, 120));
  if (filters.currency !== 'all') params.set('currency', filters.currency);
  if (filters.status !== 'all') params.set('status', filters.status);
  if (filters.plan !== 'all') params.set('plan', filters.plan);
  if (filters.dateRange !== 'all') params.set('range', filters.dateRange);
  params.set('limit', String(ADMIN_PAYMENT_PAGE_SIZE));
  params.set('offset', String(Math.max(0, Math.floor(offset))));
  return params.toString();
}

export async function fetchAdminPayments(
  accessToken: string,
  filters: AdminPaymentFilters,
  options: { offset?: number; signal?: AbortSignal } = {}
): Promise<AdminPaymentsResult> {
  const query = buildAdminPaymentsQuery(filters, options.offset);
  const payload = await requestAdminJson<{
    summary?: unknown;
    total?: unknown;
    limit?: unknown;
    offset?: unknown;
    payments?: unknown;
  }>(`/api/admin/payments?${query}`, accessToken, {
    signal: options.signal,
  });

  if (!Array.isArray(payload.payments)) {
    throw new AdminApiError(
      502,
      'INVALID_ADMIN_PAYMENT_RESPONSE',
      'The admin service returned an incomplete payment ledger.'
    );
  }

  const total = asCount(payload.total);
  const limit = asCount(payload.limit);
  const offset = asCount(payload.offset);
  if (total === null || limit === null || offset === null) {
    throw new AdminApiError(
      502,
      'INVALID_ADMIN_PAYMENT_RESPONSE',
      'The admin service returned invalid payment pagination data.'
    );
  }

  return {
    summary: normalizeSummary(payload.summary),
    total,
    limit,
    offset,
    payments: payload.payments.map(normalizePayment),
  };
}

export async function fetchAdminPaymentsSummary(
  accessToken: string,
  signal?: AbortSignal
): Promise<AdminPaymentsSummary> {
  const payload = await requestAdminJson<unknown>(
    '/api/admin/payments/summary',
    accessToken,
    { signal }
  );
  return normalizeSummary(payload);
}

export async function fetchAdminPaymentDetail(
  accessToken: string,
  paymentId: string,
  signal?: AbortSignal
): Promise<AdminPaymentDetail> {
  const payload = await requestAdminJson<{
    payment?: unknown;
    refunds?: unknown;
  }>(`/api/admin/payments/${encodeURIComponent(paymentId)}`, accessToken, {
    signal,
  });

  if (!payload.payment) {
    throw new AdminApiError(
      404,
      'PAYMENT_NOT_FOUND',
      'That payment record was not found.'
    );
  }

  const refunds = Array.isArray(payload.refunds)
    ? payload.refunds.map(normalizeRefund)
    : [];

  return { payment: normalizePayment(payload.payment), refunds };
}
