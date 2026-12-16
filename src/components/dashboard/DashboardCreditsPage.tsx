import React, { useEffect, useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowRight, ChevronLeft, ChevronRight, RotateCw } from 'lucide-react';
import { MavlyButton } from '../MavlyButton';
import { MavlyCreditEmblem } from '../credits/MavlyCreditWidget';
import { useAuth } from '../../context/AuthContext';
import { useCreditBalance } from '../../hooks/useCreditBalance';
import { useEntitlements } from '../../hooks/useEntitlements';
import {
  fetchCreditTransactions,
  formatCredits,
  type CreditLedgerTransaction,
} from '../../services/creditsApi';
import { CreditPacksSection } from '../billing/CreditPacksSection';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

const PAGE_SIZE = 5;

const USAGE_TYPES = [
  'actual_usage',
  'fixed_action_usage',
  'infrastructure_usage',
];

interface DashboardCreditsPageProps {
  onExplorePlans: () => void;
  onUpgrade: () => void;
}

function formatDate(value: string | null): string {
  if (!value) return 'Not available';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not available';
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const DashboardCreditsPage: React.FC<DashboardCreditsPageProps> = ({
  onExplorePlans,
  onUpgrade,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const [page, setPage] = useState(1);
  const { accessToken, status } = useAuth();
  const { summary, loading, error, refresh } = useCreditBalance();
  const { entitlements } = useEntitlements();
  const [transactions, setTransactions] = useState<CreditLedgerTransaction[]>(
    []
  );
  const [transactionsLoading, setTransactionsLoading] = useState(true);
  const [transactionsError, setTransactionsError] = useState(false);
  const [transactionsTick, setTransactionsTick] = useState(0);

  const isLive = Boolean(summary);
  const showLoading = loading && !summary;
  const showError = error && !summary;

  useEffect(() => {
    const onCreditsUpdated = () => {
      setTransactionsTick((n) => n + 1);
    };
    window.addEventListener('mavly:credits-updated', onCreditsUpdated);
    return () => {
      window.removeEventListener('mavly:credits-updated', onCreditsUpdated);
    };
  }, []);

  useEffect(() => {
    if (!accessToken || status !== 'authenticated') {
      setTransactions([]);
      setTransactionsLoading(false);
      return;
    }
    let cancelled = false;
    setTransactionsLoading(true);
    fetchCreditTransactions(accessToken, 100)
      .then((rows) => {
        if (cancelled) return;
        setTransactions(rows);
        setTransactionsError(false);
      })
      .catch(() => {
        if (cancelled) return;
        setTransactions([]);
        setTransactionsError(true);
      })
      .finally(() => {
        if (!cancelled) setTransactionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [accessToken, status, summary, transactionsTick]);

  const availableCredits = summary
    ? Number(summary.totalAvailableCredits)
    : 0;
  const subscriptionAvailable = summary
    ? Number(summary.availableSubscriptionCredits)
    : 0;
  const adminPlanAvailable = summary
    ? Number(summary.availableAdminPlanCredits)
    : 0;
  const purchasedAvailable = summary
    ? Number(summary.availablePurchasedCredits)
    : 0;
  const referralAvailable = summary
    ? Number(summary.availableReferralCredits ?? 0)
    : 0;
  const bucketLabel = `Sub ${formatCredits(subscriptionAvailable)} · Admin ${formatCredits(adminPlanAvailable)} · Bought ${formatCredits(purchasedAvailable)}${
    referralAvailable > 0
      ? ` · Referral ${formatCredits(referralAvailable)}`
      : ''
  }`;
  const allocatedCredits = summary
    ? Number(summary.periodAllocatedCredits)
    : 0;
  const usedCredits = summary ? Number(summary.periodUsedCredits) : 0;

  const progressTotal = Math.max(allocatedCredits, availableCredits, 1);
  const availablePercent = Math.min(
    100,
    Math.max(0, Math.round((availableCredits / progressTotal) * 100))
  );

  const historyRows = useMemo(
    () =>
      transactions
        .filter((tx) =>
          [
            ...USAGE_TYPES,
            'subscription_grant',
            'recharge_purchase',
            'refund',
            'adjustment',
            'referral_reward',
          ].includes(tx.transaction_type)
        )
        .map((tx) => {
          const amount = Number(tx.mavly_credits);
          const credits = formatCredits(amount);
          return {
            id: tx.id,
            activity:
              tx.description ||
              tx.transaction_type.replace(/_/g, ' '),
            dateLabel: formatTimestamp(tx.created_at),
            creditsUsed: Number.isFinite(amount) && amount > 0 ? `+${credits}` : credits,
            status:
              tx.status === 'settled'
                ? 'Settled'
                : tx.status === 'pending'
                  ? 'Pending'
                  : tx.status,
          };
        }),
    [transactions]
  );

  const totalPages = Math.max(1, Math.ceil(historyRows.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = useMemo(
    () =>
      historyRows.slice(
        (currentPage - 1) * PAGE_SIZE,
        currentPage * PAGE_SIZE
      ),
    [historyRows, currentPage]
  );

  const planLabel =
    entitlements?.planName ?? summary?.planName ?? 'No plan';
  const statusLabel =
    entitlements?.subscriptionStatus ?? summary?.subscriptionStatus ?? 'none';
  const renewalLabel = summary?.currentPeriodEnd
    ? formatDate(summary.currentPeriodEnd)
    : null;
  const cycleLabel = summary?.billingCycle
    ? summary.billingCycle === 'yearly'
      ? 'Yearly (monthly credits)'
      : 'Monthly'
    : 'No billing cycle';
  const nextAllocationLabel = formatDate(
    summary?.nextCreditAllocationAt ?? null
  );
  const nextBillingLabel = formatDate(summary?.nextBillingDate ?? null);
  const subscriptionEndLabel = formatDate(
    summary?.subscriptionEndDate ?? summary?.currentPeriodEnd ?? null
  );

  return (
    <div className="mx-auto w-full max-w-[1120px] px-4 pb-14 pt-6 sm:px-8 sm:pb-16 sm:pt-10">
      {/* Page Introduction */}
      <motion.div
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.32, ease: easeMinimal }}
        className="flex flex-col justify-between gap-5 border-b border-[var(--color-divider)] pb-6 sm:flex-row sm:items-end"
      >
        <div>
          <p className="text-[11.5px] font-medium tracking-[0.08em] uppercase text-[var(--color-accent)]">
            YOUR AI USAGE
          </p>
          <h1 className="mt-2 text-[24px] font-semibold leading-[1.15] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[28px]">
            Credits &amp; Usage
          </h1>
          <p className="mt-1.5 text-[14.5px] text-[var(--color-text-secondary)]">
            Understand your available credits and keep track of your
            website-building activity.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          <MavlyButton variant="secondary" size="md" onClick={onUpgrade}>
            <span>Upgrade</span>
          </MavlyButton>
          <MavlyButton variant="primary" size="md" onClick={onExplorePlans}>
            <span>Explore Plans</span>
            <ArrowRight className="h-4 w-4" strokeWidth={1.9} />
          </MavlyButton>
        </div>
      </motion.div>

      {/* A. Credit Balance Overview */}
      <motion.section
        aria-labelledby="credits-balance-heading"
        aria-busy={showLoading}
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.34, delay: 0.04, ease: easeMinimal }}
        className="mt-7 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-7"
      >
        {showLoading ? (
          <div className="animate-pulse">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3.5 sm:gap-4">
                <div className="h-12 w-12 shrink-0 rounded-2xl bg-[var(--color-surface-muted)] sm:h-14 sm:w-14" />
                <div className="space-y-2.5">
                  <div className="h-4 w-40 rounded bg-[var(--color-surface-muted)]" />
                  <div className="h-3 w-56 rounded bg-[var(--color-surface-muted)]" />
                </div>
              </div>
              <div className="h-8 w-28 rounded bg-[var(--color-surface-muted)]" />
            </div>
            <div className="mt-6 h-2 w-full rounded-full bg-[var(--color-surface-muted)]" />
          </div>
        ) : showError ? (
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3.5 sm:gap-4">
              <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-1.5 sm:h-14 sm:w-14">
                <MavlyCreditEmblem
                  sizeClassName="h-full w-full"
                  alt="Mavly Credit balance emblem"
                  decorative={false}
                />
              </span>
              <div>
                <h2
                  id="credits-balance-heading"
                  className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
                >
                  Credit Balance Overview
                </h2>
                <p className="mt-1 text-[13.5px] text-[var(--color-text-secondary)]">
                  We could not load your credit balance. No figures are shown
                  until the server responds.
                </p>
              </div>
            </div>
            <MavlyButton variant="secondary" size="sm" onClick={refresh}>
              <RotateCw className="h-3.5 w-3.5" strokeWidth={2} />
              <span>Retry</span>
            </MavlyButton>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3.5 sm:gap-4">
                <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-1.5 sm:h-14 sm:w-14">
                  <MavlyCreditEmblem
                    sizeClassName="h-full w-full"
                    alt="Mavly Credit balance emblem"
                    decorative={false}
                  />
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2
                      id="credits-balance-heading"
                      className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
                    >
                      Credit Balance Overview
                    </h2>
                    <span className="rounded-md bg-[var(--color-accent-tint)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-accent)]">
                      {summary?.pendingSettlement
                        ? 'Settlement pending'
                        : 'Live ledger'}
                    </span>
                  </div>
                  <p className="mt-1 text-[13.5px] text-[var(--color-text-muted)]">
                    Current plan:{' '}
                    <span className="font-medium text-[var(--color-text-secondary)]">
                      {planLabel}
                    </span>{' '}
                    · {statusLabel} · {cycleLabel}
                    {renewalLabel ? ` · renews ${renewalLabel}` : ''}
                  </p>
                </div>
              </div>

              <div className="text-left sm:text-right tabular-nums">
                <div className="flex items-baseline gap-1.5 sm:justify-end">
                  <span className="text-[32px] font-semibold leading-[1.1] tracking-[-0.03em] text-[var(--color-text-primary)]">
                    {formatCredits(availableCredits)}
                  </span>
                  <span className="text-[14px] text-[var(--color-text-muted)]">
                    / {formatCredits(allocatedCredits)} credits
                  </span>
                </div>
                <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">
                  {summary?.pendingSettlement
                    ? 'A settlement is pending confirmation'
                    : bucketLabel}
                </p>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3.5 py-2.5">
                <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                  Next credit allocation
                </p>
                <p className="mt-0.5 text-[12.5px] font-medium text-[var(--color-text-primary)]">
                  {nextAllocationLabel}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3.5 py-2.5">
                <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                  Next billing date
                </p>
                <p className="mt-0.5 text-[12.5px] font-medium text-[var(--color-text-primary)]">
                  {nextBillingLabel}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3.5 py-2.5">
                <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                  Subscription ends
                </p>
                <p className="mt-0.5 text-[12.5px] font-medium text-[var(--color-text-primary)]">
                  {subscriptionEndLabel}
                </p>
              </div>
            </div>

            {/* Visual Usage Progress Bar */}
            <div className="mt-6">
              <div
                className="h-2 w-full overflow-hidden rounded-full bg-[var(--color-accent-tint)]"
                role="progressbar"
                aria-valuenow={availablePercent}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Credits available"
              >
                <motion.div
                  initial={shouldReduceMotion ? false : { width: 0 }}
                  animate={{ width: `${availablePercent}%` }}
                  transition={{ duration: 0.5, ease: easeMinimal }}
                  className="h-full rounded-full bg-[var(--color-accent)]"
                />
              </div>
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[var(--color-text-secondary)] tabular-nums">
                <span>
                  {formatCredits(availableCredits)} of{' '}
                  {formatCredits(allocatedCredits)} credits available (
                  {availablePercent}%)
                </span>
                <span className="text-[var(--color-text-muted)]">
                  {formatCredits(usedCredits)} credits used this period
                </span>
              </div>
            </div>
          </>
        )}
      </motion.section>

      {/* B. Credit Usage Summary */}
      <motion.section
        aria-label="Credit usage summary"
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.34, delay: 0.08, ease: easeMinimal }}
        className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-3"
      >
        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12.5px] font-medium text-[var(--color-text-muted)]">
              Available Credits
            </p>
            <MavlyCreditEmblem sizeClassName="h-5 w-5" decorative />
          </div>
          {showLoading ? (
            <div className="mt-2 h-7 w-16 rounded bg-[var(--color-surface-muted)] animate-pulse" />
          ) : (
            <p className="mt-2 text-[26px] font-semibold leading-[1.15] tracking-[-0.025em] text-[var(--color-text-primary)] tabular-nums">
              {showError ? '—' : formatCredits(availableCredits)}
            </p>
          )}
          <p className="mt-1.5 text-[12px] text-[var(--color-accent)]">
            {showError
              ? 'Balance unavailable'
              : bucketLabel}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
          <p className="text-[12.5px] font-medium text-[var(--color-text-muted)]">
            Used Credits
          </p>
          {showLoading ? (
            <div className="mt-2 h-7 w-16 rounded bg-[var(--color-surface-muted)] animate-pulse" />
          ) : (
            <p className="mt-2 text-[26px] font-semibold leading-[1.15] tracking-[-0.025em] text-[var(--color-text-primary)] tabular-nums">
              {showError ? '—' : formatCredits(usedCredits)}
            </p>
          )}
          <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)]">
            Settled this period · pending excluded
          </p>
        </div>

        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
          <p className="text-[12.5px] font-medium text-[var(--color-text-muted)]">
            Credit Allocation
          </p>
          {showLoading ? (
            <div className="mt-2 h-7 w-16 rounded bg-[var(--color-surface-muted)] animate-pulse" />
          ) : (
            <p className="mt-2 text-[26px] font-semibold leading-[1.15] tracking-[-0.025em] text-[var(--color-text-primary)] tabular-nums">
              {showError ? '—' : formatCredits(allocatedCredits)}
            </p>
          )}
          <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)]">
            Subscription allowance this period
          </p>
        </div>
      </motion.section>

      {/* Credit Packs */}
      <CreditPacksSection />

      {/* C. Credit Usage History */}
      <motion.section
        aria-labelledby="credit-history-heading"
        aria-busy={showLoading || transactionsLoading}
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.34, delay: 0.12, ease: easeMinimal }}
        className="mt-7 overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-divider)] px-4 py-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <MavlyCreditEmblem sizeClassName="h-5 w-5" decorative />
            <h2
              id="credit-history-heading"
              className="text-[15.5px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
            >
              Credit Usage History
            </h2>
            <span className="rounded-md border border-[var(--color-divider)] bg-[var(--color-background)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-text-muted)]">
              Ledger
            </span>
          </div>

          {transactionsError && (
            <button
              type="button"
              onClick={() => setTransactionsTick((n) => n + 1)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-1.5 text-[12px] font-medium text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-accent)]/50 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <RotateCw className="h-3.5 w-3.5" strokeWidth={2} />
              Retry
            </button>
          )}
        </div>

        {showLoading || transactionsLoading ? (
          <div className="divide-y divide-[var(--color-divider)]">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="flex items-center gap-4 px-6 py-3.5">
                <div className="h-3.5 flex-1 rounded bg-[var(--color-surface-muted)] animate-pulse" />
                <div className="h-3.5 w-24 rounded bg-[var(--color-surface-muted)] animate-pulse" />
                <div className="h-3.5 w-14 rounded bg-[var(--color-surface-muted)] animate-pulse" />
              </div>
            ))}
          </div>
        ) : transactionsError ? (
          <div className="px-6 py-12 text-center">
            <div className="mx-auto flex justify-center">
              <MavlyCreditEmblem sizeClassName="h-11 w-11" decorative />
            </div>
            <h3 className="mt-3.5 text-[15px] font-semibold text-[var(--color-text-primary)]">
              We could not load your credit history.
            </h3>
            <p className="mx-auto mt-1 max-w-[380px] text-[13.5px] leading-[1.55] text-[var(--color-text-muted)]">
              The server did not return ledger records. No sample entries are
              shown. Retry to load the real history.
            </p>
            <button
              type="button"
              onClick={() => setTransactionsTick((n) => n + 1)}
              className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-1.5 text-[12px] font-medium text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-accent)]/50 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <RotateCw className="h-3.5 w-3.5" strokeWidth={2} />
              Retry
            </button>
          </div>
        ) : historyRows.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <div className="mx-auto flex justify-center">
              <MavlyCreditEmblem sizeClassName="h-11 w-11" decorative />
            </div>
            <h3 className="mt-3.5 text-[15px] font-semibold text-[var(--color-text-primary)]">
              No credit usage history yet.
            </h3>
            <p className="mx-auto mt-1 max-w-[380px] text-[13.5px] leading-[1.55] text-[var(--color-text-muted)]">
              Credit deductions and generation records will appear here after
              your first verified run.
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto overscroll-x-contain">
              <table className="w-full min-w-[600px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-[var(--color-divider)] bg-[var(--color-background)] text-[11.5px] font-medium tracking-[0.04em] uppercase text-[var(--color-text-muted)]">
                    <th className="px-6 py-3">Activity</th>
                    <th className="px-6 py-3">Date</th>
                    <th className="px-6 py-3">Credits Used</th>
                    <th className="px-6 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-divider)] text-[13.5px]">
                  {pagedRows.map((entry) => (
                    <tr
                      key={entry.id}
                      className="transition-colors duration-150 hover:bg-[var(--color-surface-hover)]"
                    >
                      <td className="px-6 py-3.5 font-medium text-[var(--color-text-primary)]">
                        {entry.activity}
                      </td>
                      <td className="px-6 py-3.5 text-[var(--color-text-muted)]">
                        {entry.dateLabel}
                      </td>
                      <td className="px-6 py-3.5 font-medium text-[var(--color-text-secondary)] tabular-nums">
                        {entry.creditsUsed}
                      </td>
                      <td className="px-6 py-3.5">
                        <span className="inline-flex rounded-md bg-[var(--color-accent-tint)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--color-accent)]">
                          {entry.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-divider)] px-4 py-3 sm:px-6">
              <p className="text-[12px] text-[var(--color-text-muted)] tabular-nums">
                Showing {(currentPage - 1) * PAGE_SIZE + 1}–
                {Math.min(currentPage * PAGE_SIZE, historyRows.length)} of{' '}
                {historyRows.length} ledger entries
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  aria-label="Previous page"
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-accent)]/50 hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-[var(--color-border)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <ChevronLeft className="h-4 w-4" strokeWidth={2} />
                </button>
                <span className="text-[12px] text-[var(--color-text-secondary)] tabular-nums">
                  Page {currentPage} of {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  aria-label="Next page"
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-accent)]/50 hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-[var(--color-border)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <ChevronRight className="h-4 w-4" strokeWidth={2} />
                </button>
              </div>
            </div>
          </>
        )}
      </motion.section>
    </div>
  );
};
