import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Search, X } from 'lucide-react';
import { MavlyButton } from '../MavlyButton';
import {
  ADMIN_MAVLY_PLANS,
  type AdminPaymentDetail,
  type AdminPaymentFilters,
  type AdminPaymentRefundRow,
  type AdminPaymentTransaction,
  type MavlyPlanTier,
  type PaymentCurrency,
  type PaymentStatus,
} from './adminData';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

type TxDateRangeFilter = AdminPaymentFilters['dateRange'];
type PaidPlanTier = Exclude<MavlyPlanTier, 'Free'>;

const PLAN_FILTER_OPTIONS: readonly {
  value: PaidPlanTier | 'Credit pack';
  label: string;
}[] = [
  ...ADMIN_MAVLY_PLANS.filter((plan) => plan.isPaid).map((plan) => ({
    value: plan.name as PaidPlanTier,
    label: plan.name,
  })),
  { value: 'Credit pack', label: 'Credit packs' },
];

function formatTxAmount(amount: number, currency: PaymentCurrency): string {
  if (currency === 'USD') {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(amount);
  }
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

const STATUS_STYLE_MAP: Record<PaymentStatus, string> = {
  Succeeded:
    'border-[var(--color-accent)]/25 bg-[var(--color-accent-tint)] text-[var(--color-accent)]',
  Pending:
    'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning)]',
  Failed:
    'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]',
  Refunded:
    'border-[var(--color-border-strong)] bg-[var(--color-surface-subtle)] text-[var(--color-text-secondary)]',
};

interface TransactionTableProps {
  transactions: readonly AdminPaymentTransaction[];
  filters: AdminPaymentFilters;
  onFiltersChange: (next: AdminPaymentFilters) => void;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onLoadDetail: (paymentId: string) => Promise<AdminPaymentDetail>;
}

export const TransactionTable: React.FC<TransactionTableProps> = ({
  transactions,
  filters,
  onFiltersChange,
  loading,
  error,
  onRetry,
  onLoadDetail,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const [selectedTx, setSelectedTx] = useState<AdminPaymentTransaction | null>(
    null
  );
  const [refunds, setRefunds] = useState<AdminPaymentRefundRow[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const selectedTxId = selectedTx?.id ?? null;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedTx(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    if (!selectedTxId) {
      setRefunds([]);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }

    let cancelled = false;
    setRefunds([]);
    setDetailError(null);
    setDetailLoading(true);

    onLoadDetail(selectedTxId)
      .then((detail) => {
        if (!cancelled) setRefunds(detail.refunds);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setDetailError(
          err instanceof Error
            ? err.message
            : 'Refund details could not be loaded.'
        );
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedTxId, onLoadDetail]);

  const hasFilters =
    filters.search.trim() !== '' ||
    filters.currency !== 'all' ||
    filters.status !== 'all' ||
    filters.plan !== 'all' ||
    filters.dateRange !== 'all';

  const resetFilters = () => {
    onFiltersChange({
      search: '',
      currency: 'all',
      status: 'all',
      plan: 'all',
      dateRange: 'all',
    });
  };

  const renderEmptyState = () => {
    if (error) {
      return (
        <div className="px-6 py-12 text-center">
          <p className="text-[14.5px] font-medium text-[var(--color-text-primary)]">
            Payments could not be loaded
          </p>
          <p className="mt-1 text-[13px] text-[var(--color-text-muted)]">
            {error}
          </p>
          <div className="mt-4">
            <MavlyButton variant="secondary" size="sm" onClick={onRetry}>
              Retry
            </MavlyButton>
          </div>
        </div>
      );
    }

    if (loading) {
      return (
        <div className="px-6 py-12 text-center">
          <p className="text-[13px] text-[var(--color-text-muted)]">
            Loading payment records…
          </p>
        </div>
      );
    }

    return (
      <div className="px-6 py-12 text-center">
        <p className="text-[14.5px] font-medium text-[var(--color-text-primary)]">
          {hasFilters ? 'No matching transactions' : 'No payments recorded yet'}
        </p>
        <p className="mt-1 text-[13px] text-[var(--color-text-muted)]">
          {hasFilters
            ? 'Adjust search, currency, status, plan, or date filters to review recorded payments.'
            : 'Verified payments appear here automatically once a checkout completes.'}
        </p>
        {hasFilters && (
          <div className="mt-4">
            <MavlyButton variant="secondary" size="sm" onClick={resetFilters}>
              Clear filters
            </MavlyButton>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <section
        aria-label="Transaction history"
        className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]"
      >
        {/* Filters Toolbar */}
        <div className="flex flex-col gap-3 border-b border-[var(--color-divider)] p-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="relative min-w-0 flex-1 xl:max-w-[300px]">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--color-text-muted)]"
              strokeWidth={1.85}
            />
            <input
              type="search"
              value={filters.search}
              onChange={(e) =>
                onFiltersChange({ ...filters, search: e.target.value })
              }
              placeholder="Search transaction ID or email..."
              aria-label="Search transaction ID or email"
              className="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] pl-9 pr-3 text-[13px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-accent)] focus:bg-[var(--color-surface)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/20"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by currency"
              value={filters.currency}
              onChange={(e) =>
                onFiltersChange({
                  ...filters,
                  currency: e.target.value as 'all' | PaymentCurrency,
                })
              }
              className="h-9 cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text-secondary)] focus:border-[var(--color-accent)] focus:outline-none"
            >
              <option value="all">All Currencies</option>
              <option value="USD">USD</option>
              <option value="INR">INR</option>
            </select>

            <select
              aria-label="Filter by payment status"
              value={filters.status}
              onChange={(e) =>
                onFiltersChange({
                  ...filters,
                  status: e.target.value as 'all' | PaymentStatus,
                })
              }
              className="h-9 cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text-secondary)] focus:border-[var(--color-accent)] focus:outline-none"
            >
              <option value="all">All Statuses</option>
              <option value="Succeeded">Succeeded</option>
              <option value="Pending">Pending</option>
              <option value="Failed">Failed</option>
              <option value="Refunded">Refunded</option>
            </select>

            <select
              aria-label="Filter by plan"
              value={filters.plan}
              onChange={(e) =>
                onFiltersChange({
                  ...filters,
                  plan: e.target.value as AdminPaymentFilters['plan'],
                })
              }
              className="h-9 cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text-secondary)] focus:border-[var(--color-accent)] focus:outline-none"
            >
              <option value="all">All Plans</option>
              {PLAN_FILTER_OPTIONS.map((plan) => (
                <option key={plan.value} value={plan.value}>
                  {plan.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by date range"
              value={filters.dateRange}
              onChange={(e) =>
                onFiltersChange({
                  ...filters,
                  dateRange: e.target.value as TxDateRangeFilter,
                })
              }
              className="h-9 cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text-secondary)] focus:border-[var(--color-accent)] focus:outline-none"
            >
              <option value="all">All Dates</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
              <option value="90d">Last 90 Days</option>
            </select>

            {hasFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="h-9 cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3 text-[12px] font-medium text-[var(--color-accent)] transition-colors hover:border-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Transactions Table */}
        {transactions.length === 0 ? (
          renderEmptyState()
        ) : (
          <div className="overflow-x-auto overscroll-x-contain">
            <table className="w-full min-w-[780px] border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--color-divider)] bg-[var(--color-surface-subtle)] text-[11.5px] font-medium uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                  <th scope="col" className="px-4 py-3">
                    Transaction ID
                  </th>
                  <th scope="col" className="px-4 py-3">
                    User Email
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Plan
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Amount
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Currency
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Payment Date
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Payment Status
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-divider)] text-[13.5px]">
                {transactions.map((tx) => (
                  <tr
                    key={tx.id}
                    onClick={() => setSelectedTx(tx)}
                    className="cursor-pointer transition-colors duration-150 hover:bg-[var(--color-surface-hover)]"
                  >
                    <td className="px-4 py-3 font-mono text-[12.5px] font-medium text-[var(--color-text-primary)]">
                      {tx.transactionId}
                    </td>
                    <td className="px-4 py-3 text-[var(--color-text-secondary)]">
                      {tx.userEmail ?? (
                        <span className="text-[var(--color-text-muted)]">
                          Unresolved — needs reconciliation
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-medium text-[var(--color-text-primary)]">
                      {tx.planLabel}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-[var(--color-text-primary)] tabular-nums">
                      {formatTxAmount(tx.amount, tx.currency)}
                    </td>
                    <td className="px-4 py-3 font-medium text-[var(--color-text-secondary)]">
                      {tx.currency}
                    </td>
                    <td className="px-4 py-3 text-[var(--color-text-secondary)] tabular-nums">
                      {tx.paymentDate}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11.5px] font-medium ${
                          STATUS_STYLE_MAP[tx.status]
                        }`}
                      >
                        {tx.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Transaction Detail Drawer */}
      <AnimatePresence>
        {selectedTx && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="tx-detail-title"
            className="fixed inset-0 z-40 flex justify-end"
          >
            <motion.div
              initial={shouldReduceMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={shouldReduceMotion ? undefined : { opacity: 0 }}
              transition={{ duration: 0.18, ease: easeMinimal }}
              onClick={() => setSelectedTx(null)}
              className="fixed inset-0 bg-[var(--color-scrim)]"
            />

            <motion.aside
              initial={shouldReduceMotion ? false : { x: 420 }}
              animate={{ x: 0 }}
              exit={shouldReduceMotion ? undefined : { x: 420 }}
              transition={{ duration: 0.24, ease: easeMinimal }}
              className="relative z-10 flex h-full w-full max-w-[440px] flex-col border-l border-[var(--color-border)] bg-[var(--color-surface-elevated)] shadow-[var(--color-shadow-popover)]"
            >
              <div className="flex items-start justify-between gap-3 border-b border-[var(--color-divider)] px-4 py-4 sm:px-6 sm:py-5">
                <div>
                  <p className="font-mono text-[12px] text-[var(--color-text-muted)]">
                    {selectedTx.transactionId}
                  </p>
                  <h2
                    id="tx-detail-title"
                    className="mt-1 text-[18px] font-semibold text-[var(--color-text-primary)] tabular-nums"
                  >
                    {formatTxAmount(selectedTx.amount, selectedTx.currency)}{' '}
                    <span className="text-[13px] font-medium text-[var(--color-text-muted)]">
                      ({selectedTx.currency})
                    </span>
                  </h2>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedTx(null)}
                  aria-label="Close transaction details"
                  className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <X className="h-4 w-4" strokeWidth={1.85} />
                </button>
              </div>

              <div className="flex-1 space-y-5 overflow-y-auto overscroll-y-contain p-4 sm:p-6">
                <div className="rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3.5 py-2.5 text-[12px] leading-[1.45] text-[var(--color-text-muted)]">
                  Read-only payment record. Every status is verified by the Mavly
                  backend before it appears here.
                </div>

                <dl className="space-y-3.5 rounded-xl border border-[var(--color-divider)] bg-[var(--color-surface)] p-4 text-[13px]">
                  <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-3">
                    <dt className="text-[var(--color-text-muted)]">Provider</dt>
                    <dd className="font-medium text-[var(--color-text-primary)]">
                      {selectedTx.providerLabel}
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-3">
                    <dt className="text-[var(--color-text-muted)]">Transaction ID</dt>
                    <dd className="font-mono text-[12.5px] font-medium text-[var(--color-text-primary)]">
                      {selectedTx.transactionId}
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-3">
                    <dt className="text-[var(--color-text-muted)]">Payment ID</dt>
                    <dd className="min-w-0 truncate font-mono text-[12px] font-medium text-[var(--color-text-primary)]">
                      {selectedTx.providerPaymentId}
                    </dd>
                  </div>
                  {selectedTx.providerOrderId && (
                    <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-3">
                      <dt className="text-[var(--color-text-muted)]">Order ID</dt>
                      <dd className="min-w-0 truncate font-mono text-[12px] font-medium text-[var(--color-text-primary)]">
                        {selectedTx.providerOrderId}
                      </dd>
                    </div>
                  )}
                  {selectedTx.providerInvoiceId && (
                    <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-3">
                      <dt className="text-[var(--color-text-muted)]">Invoice ID</dt>
                      <dd className="min-w-0 truncate font-mono text-[12px] font-medium text-[var(--color-text-primary)]">
                        {selectedTx.providerInvoiceId}
                      </dd>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-3">
                    <dt className="text-[var(--color-text-muted)]">Customer Email</dt>
                    <dd className="min-w-0 truncate font-medium text-[var(--color-text-primary)]">
                      {selectedTx.userEmail ?? 'Unresolved'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-[var(--color-text-muted)]">Plan</dt>
                    <dd className="font-medium text-[var(--color-text-primary)]">
                      {selectedTx.planLabel}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-[var(--color-text-muted)]">Purchase Type</dt>
                    <dd className="font-medium text-[var(--color-text-primary)]">
                      {selectedTx.purchaseTypeLabel}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-[var(--color-text-muted)]">Amount &amp; Currency</dt>
                    <dd className="font-semibold text-[var(--color-text-primary)] tabular-nums">
                      {formatTxAmount(selectedTx.amount, selectedTx.currency)} ·{' '}
                      {selectedTx.currency}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-[var(--color-text-muted)]">Payment Status</dt>
                    <dd>
                      <span
                        className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11.5px] font-medium ${
                          STATUS_STYLE_MAP[selectedTx.status]
                        }`}
                      >
                        {selectedTx.status}
                      </span>
                    </dd>
                  </div>
                  {selectedTx.paymentMethod && (
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[var(--color-text-muted)]">Payment Method</dt>
                      <dd className="font-medium text-[var(--color-text-primary)]">
                        {selectedTx.paymentMethod}
                      </dd>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-[var(--color-text-muted)]">Payment Date</dt>
                    <dd className="text-[var(--color-text-primary)] tabular-nums">
                      {selectedTx.paymentDate}
                    </dd>
                  </div>
                </dl>

                {selectedTx.needsReconciliation && (
                  <div className="rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-4 text-[12.5px] leading-[1.45] text-[var(--color-warning)]">
                    This payment is not linked to a Mavly account yet and is
                    flagged for reconciliation.
                  </div>
                )}

                {selectedTx.refundInfo && (
                  <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4">
                    <h3 className="text-[13.5px] font-semibold text-[var(--color-text-primary)]">
                      Refund Information
                    </h3>
                    <dl className="mt-3 space-y-2 text-[12.5px]">
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-[var(--color-text-muted)]">Refunded Amount</dt>
                        <dd className="font-semibold text-[var(--color-text-primary)] tabular-nums">
                          {formatTxAmount(
                            selectedTx.refundInfo.amount,
                            selectedTx.currency
                          )}{' '}
                          ({selectedTx.currency})
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-[var(--color-text-muted)]">Refund Status</dt>
                        <dd className="text-[var(--color-text-primary)]">
                          {selectedTx.refundInfo.statusLabel}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-[var(--color-text-muted)]">Refund Date</dt>
                        <dd className="text-[var(--color-text-primary)] tabular-nums">
                          {selectedTx.refundInfo.refundDate ?? 'Not recorded'}
                        </dd>
                      </div>
                    </dl>

                    {detailLoading && (
                      <p className="mt-3 text-[12px] text-[var(--color-text-muted)]">
                        Loading refund records…
                      </p>
                    )}

                    {!detailLoading && detailError && (
                      <p className="mt-3 text-[12px] text-[var(--color-text-muted)]">
                        {detailError}
                      </p>
                    )}

                    {refunds.length > 0 && (
                      <ul className="mt-3 space-y-2 border-t border-[var(--color-divider)] pt-3 text-[12px]">
                        {refunds.map((refund) => (
                          <li
                            key={refund.id || refund.providerRefundId}
                            className="space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-[11.5px] text-[var(--color-text-secondary)]">
                                {refund.providerRefundId || 'Refund'}
                              </span>
                              <span className="font-semibold text-[var(--color-text-primary)] tabular-nums">
                                {formatTxAmount(refund.amount, refund.currency)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[var(--color-text-muted)]">
                              <span>{refund.statusLabel}</span>
                              <span className="tabular-nums">
                                {refund.processedAt?.slice(0, 10) ??
                                  refund.createdAt?.slice(0, 10) ??
                                  'Date not recorded'}
                              </span>
                            </div>
                            {refund.reason && (
                              <p className="text-[var(--color-text-secondary)]">
                                {refund.reason}
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </>
  );
};
