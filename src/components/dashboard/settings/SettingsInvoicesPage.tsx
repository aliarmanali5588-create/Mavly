import React, { useCallback, useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { AlertCircle, FileText, Loader2, RefreshCw } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import {
  BillingApiError,
  fetchBillingPayments,
  type BillingPaymentRecord,
} from '../../../services/billingApi';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

function statusLabel(status: string): string {
  switch (status) {
    case 'succeeded':
    case 'paid':
    case 'captured':
      return 'Paid';
    case 'pending':
    case 'authorized':
    case 'created':
      return 'Pending';
    case 'failed':
      return 'Failed';
    case 'cancelled':
    case 'canceled':
      return 'Cancelled';
    case 'refunded':
      return 'Refunded';
    case 'partially_refunded':
      return 'Partially refunded';
    default:
      return status;
  }
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return parsed.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatAmount(minor: number, currency: string): string {
  const major = Math.round(minor) / 100;
  const formatted = Number.isInteger(major)
    ? String(major)
    : major.toFixed(2);
  return currency === 'INR' ? `₹${formatted}` : `$${formatted}`;
}

export const SettingsInvoicesPage: React.FC = () => {
  const shouldReduceMotion = useReducedMotion();
  const { accessToken } = useAuth();

  const [payments, setPayments] = useState<BillingPaymentRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accessToken) {
      setIsLoading(false);
      setError('Sign in to view your billing history.');
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      setPayments(await fetchBillingPayments(accessToken));
    } catch (err) {
      setError(
        err instanceof BillingApiError
          ? err.message
          : 'Billing history could not be loaded.'
      );
    } finally {
      setIsLoading(false);
    }
  }, [accessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[22px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[25px]">
          Billing History
        </h1>
        <p className="mt-1.5 text-[14.5px] text-[var(--color-text-secondary)]">
          Every payment applied to your Mavly account.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3.5"
        >
          <AlertCircle
            aria-hidden="true"
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-danger)]"
            strokeWidth={2}
          />
          <p className="text-[13px] leading-relaxed text-[var(--color-danger)]">
            {error}
          </p>
        </div>
      )}

      <motion.section
        aria-labelledby="invoices-table-heading"
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.28, ease: easeMinimal }}
        className="overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-divider)] px-4 py-4 sm:px-6">
          <h2
            id="invoices-table-heading"
            className="text-[15.5px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
          >
            Payments
          </h2>
          <button
            type="button"
            onClick={() => void load()}
            disabled={isLoading}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 text-[12px] font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-accent)]/50 hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          >
            {isLoading ? (
              <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.9} />
            )}
            <span>Refresh</span>
          </button>
        </div>

        {isLoading && payments.length === 0 ? (
          <div className="flex items-center justify-center gap-2 px-6 py-14 text-[13px] text-[var(--color-text-muted)]">
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            <span>Loading billing history...</span>
          </div>
        ) : payments.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-accent-tint)] text-[var(--color-accent)]">
              <FileText className="h-4 w-4" strokeWidth={1.8} />
            </span>
            <div>
              <p className="text-[14px] font-medium text-[var(--color-text-primary)]">
                No payments yet
              </p>
              <p className="mt-1 text-[13px] text-[var(--color-text-muted)]">
                Your paid invoices will appear here after your first subscription
                payment.
              </p>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--color-divider)] text-[11.5px] font-medium tracking-[0.05em] uppercase text-[var(--color-text-muted)]">
                  <th scope="col" className="px-4 py-2.5 sm:px-6">Date</th>
                  <th scope="col" className="px-4 py-2.5">Description</th>
                  <th scope="col" className="px-4 py-2.5">Plan</th>
                  <th scope="col" className="px-4 py-2.5 text-right">Amount</th>
                  <th scope="col" className="px-4 py-2.5 sm:px-6">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-divider)]">
                {payments.map((payment) => (
                  <tr
                    key={payment.id}
                    className="text-[13.5px] text-[var(--color-text-secondary)]"
                  >
                    <td className="px-4 py-3 whitespace-nowrap tabular-nums sm:px-6">
                      {formatDate(payment.paid_at ?? payment.created_at)}
                    </td>
                    <td className="px-4 py-3">
                      {payment.description ?? 'Subscription payment'}
                    </td>
                    <td className="px-4 py-3">{payment.plan ?? '—'}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap tabular-nums">
                      {formatAmount(payment.amount_minor, payment.currency)}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap sm:px-6">
                      {statusLabel(payment.status)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </motion.section>
    </div>
  );
};