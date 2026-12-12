import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import { MetricCard } from './MetricCard';
import { TransactionTable } from './TransactionTable';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import {
  fetchAdminPaymentDetail,
  fetchAdminPayments,
} from './adminPaymentsApi';
import type {
  AdminPaymentFilters,
  AdminPaymentsSummary,
  AdminPaymentTransaction,
} from './adminData';

const DEFAULT_FILTERS: AdminPaymentFilters = {
  search: '',
  currency: 'all',
  status: 'all',
  plan: 'all',
  dateRange: 'all',
};

function describeAdminError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'Payment records could not be loaded.';
}

export const AdminPaymentsPage: React.FC = () => {
  const { accessToken } = useAuth();
  const [payments, setPayments] = useState<AdminPaymentTransaction[]>([]);
  const [summary, setSummary] = useState<AdminPaymentsSummary | null>(null);
  const [filters, setFilters] = useState<AdminPaymentFilters>(DEFAULT_FILTERS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSequence = useRef(0);

  // Every filter and every page of rows is resolved by the server, which reads
  // verified payment records. Nothing is filtered or fabricated in the browser.
  const loadPayments = useCallback(
    async (
      nextFilters: AdminPaymentFilters,
      options: { showLoading?: boolean } = {}
    ): Promise<void> => {
      if (!accessToken) {
        setPayments([]);
        setSummary(null);
        setLoading(false);
        setError('Your admin session has expired. Sign in again.');
        return;
      }

      const sequence = ++requestSequence.current;
      if (options.showLoading !== false) setLoading(true);
      setError(null);

      try {
        const result = await fetchAdminPayments(accessToken, nextFilters);
        if (sequence !== requestSequence.current) return;
        setPayments(result.payments);
        setSummary(result.summary);
      } catch (err) {
        if (sequence !== requestSequence.current) return;
        setError(describeAdminError(err));
      } finally {
        if (sequence === requestSequence.current) setLoading(false);
      }
    },
    [accessToken]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadPayments(filters);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [filters, loadPayments]);

  // Keep the latest filters and loader in refs so the Realtime channel below
  // subscribes once per session instead of re-subscribing on every keystroke.
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const loadPaymentsRef = useRef(loadPayments);
  loadPaymentsRef.current = loadPayments;

  const refreshQuietly = useCallback(() => {
    void loadPaymentsRef.current(filtersRef.current, { showLoading: false });
  }, []);

  useEffect(() => {
    const client = supabase;
    if (!client || !accessToken) return;

    // The administrator has a SELECT policy on mavly_payments, so Realtime
    // publishes only authorized payment changes. Any inserted payment or status
    // change refreshes the table and the four summary cards automatically.
    const channel = client
      .channel('admin-payments-ledger')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'mavly_payments',
        },
        () => {
          refreshQuietly();
        }
      )
      .subscribe();

    return () => {
      void client.removeChannel(channel);
    };
  }, [accessToken, refreshQuietly]);

  // The backend stays authoritative if a Realtime connection drops, so
  // refresh on focus and every minute while the page stays open.
  useEffect(() => {
    const refreshVisibleLedger = () => {
      if (document.visibilityState === 'visible') refreshQuietly();
    };
    window.addEventListener('focus', refreshVisibleLedger);
    const interval = window.setInterval(refreshVisibleLedger, 60_000);
    return () => {
      window.removeEventListener('focus', refreshVisibleLedger);
      window.clearInterval(interval);
    };
  }, [refreshQuietly]);

  const handleFiltersChange = useCallback((nextFilters: AdminPaymentFilters) => {
    setFilters(nextFilters);
  }, []);

  const handleLoadDetail = useCallback(
    async (paymentId: string) => {
      if (!accessToken) {
        throw new Error('Your admin session has expired. Sign in again.');
      }
      return fetchAdminPaymentDetail(accessToken, paymentId);
    },
    [accessToken]
  );

  const counts = useMemo(
    () => ({
      successful: summary ? String(summary.successful) : loading ? '…' : '—',
      pending: summary ? String(summary.pending) : loading ? '…' : '—',
      failed: summary ? String(summary.failed) : loading ? '…' : '—',
      refunds: summary ? String(summary.refunds) : loading ? '…' : '—',
    }),
    [loading, summary]
  );

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[22px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[24px]">
          Payments &amp; Transactions
        </h2>
        <p className="mt-1 text-[13.5px] text-[var(--color-text-secondary)]">
          Review verified payment records, statuses, and refund details.
        </p>
      </div>

      {/* 4 Payment Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Successful Payments"
          value={counts.successful}
          helperText="Verified captured USD & INR payments"
          icon={CheckCircle2}
        />
        <MetricCard
          label="Pending Payments"
          value={counts.pending}
          helperText="Awaiting confirmation or capture"
          icon={Clock}
        />
        <MetricCard
          label="Failed Payments"
          value={counts.failed}
          helperText="Declined or expired attempts"
          icon={XCircle}
        />
        <MetricCard
          label="Refunds"
          value={counts.refunds}
          helperText="Verified full and partial refunds"
          icon={RotateCcw}
        />
      </div>

      <TransactionTable
        transactions={payments}
        filters={filters}
        onFiltersChange={handleFiltersChange}
        loading={loading}
        error={error}
        onRetry={() => {
          void loadPayments(filters);
        }}
        onLoadDetail={handleLoadDetail}
      />
    </div>
  );
};
