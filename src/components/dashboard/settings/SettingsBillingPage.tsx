import React, { useCallback, useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  ExternalLink,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { MavlyButton } from '../../MavlyButton';
import {
  BillingApiError,
  MAVLY_OFFICIAL_PLAN_CATALOG,
  cancelBillingSubscription,
  createBillingPortalSession,
  fetchBillingPayments,
  fetchBillingSubscription,
  formatRenewalDate,
  isPaidPlanActive,
  syncBilling,
  type BillingPaymentRecord,
  type BillingSubscription,
} from '../../../services/billingApi';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

const PLAN_FEATURES: Record<string, readonly string[]> = {
  Starter: MAVLY_OFFICIAL_PLAN_CATALOG.starter.features,
  Pro: MAVLY_OFFICIAL_PLAN_CATALOG.pro.features,
  Agency: MAVLY_OFFICIAL_PLAN_CATALOG.agency.features,
};

const PLAN_PRICE_MINOR: Record<string, { monthly: number; yearly: number }> = {
  Starter: {
    monthly: MAVLY_OFFICIAL_PLAN_CATALOG.starter.monthlyMinor,
    yearly: MAVLY_OFFICIAL_PLAN_CATALOG.starter.yearlyMinor,
  },
  Pro: {
    monthly: MAVLY_OFFICIAL_PLAN_CATALOG.pro.monthlyMinor,
    yearly: MAVLY_OFFICIAL_PLAN_CATALOG.pro.yearlyMinor,
  },
  Agency: {
    monthly: MAVLY_OFFICIAL_PLAN_CATALOG.agency.monthlyMinor,
    yearly: MAVLY_OFFICIAL_PLAN_CATALOG.agency.yearlyMinor,
  },
};

function formatCurrencyMinor(minor: number, currency = 'USD'): string {
  const code = (currency || 'USD').toUpperCase();
  const value = minor / 100;
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${code} ${(minor / 100).toFixed(2)}`;
  }
}

interface SettingsBillingPageProps {
  onExplorePlans: () => void;
}

export const SettingsBillingPage: React.FC<SettingsBillingPageProps> = ({
  onExplorePlans,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const { accessToken } = useAuth();

  const [subscription, setSubscription] = useState<BillingSubscription | null>(
    null
  );
  const [payments, setPayments] = useState<BillingPaymentRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isActing, setIsActing] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const load = useCallback(async () => {
    if (!accessToken) {
      setIsLoading(false);
      setError('Sign in to view your subscription.');
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const [next, recentPayments] = await Promise.all([
        fetchBillingSubscription(accessToken),
        fetchBillingPayments(accessToken).catch(() => []),
      ]);
      setSubscription(next);
      setPayments(recentPayments.slice(0, 5));
    } catch (err) {
      setError(
        err instanceof BillingApiError
          ? err.message
          : 'Your subscription could not be loaded.'
      );
    } finally {
      setIsLoading(false);
    }
  }, [accessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onCreditsUpdated = () => {
      void load();
    };
    window.addEventListener('mavly:credits-updated', onCreditsUpdated);
    return () => {
      window.removeEventListener('mavly:credits-updated', onCreditsUpdated);
    };
  }, [load]);

  const handleSync = useCallback(async () => {
    if (!accessToken || isLoading || isActing) return;
    setIsLoading(true);
    setError(null);
    try {
      await syncBilling(accessToken);
      await load();
      window.dispatchEvent(new CustomEvent('mavly:credits-updated'));
    } catch (err) {
      setError(
        err instanceof BillingApiError
          ? err.message
          : 'Your subscription could not be synced with Dodo Payments.'
      );
      setIsLoading(false);
    }
  }, [accessToken, isLoading, isActing, load]);

  const handlePortal = async () => {
    if (!accessToken || isActing) return;
    setIsActing(true);
    setError(null);
    try {
      const url = await createBillingPortalSession(accessToken);
      window.location.assign(url);
    } catch (err) {
      setError(
        err instanceof BillingApiError
          ? err.message
          : 'The billing portal could not be opened.'
      );
      setIsActing(false);
    }
  };

  const handleCancel = async () => {
    if (!accessToken || isActing) return;
    setIsActing(true);
    setError(null);
    try {
      await cancelBillingSubscription(accessToken);
      setConfirmCancel(false);
      await load();
    } catch (err) {
      setError(
        err instanceof BillingApiError
          ? err.message
          : 'The subscription could not be cancelled.'
      );
    } finally {
      setIsActing(false);
    }
  };

  const planName = subscription?.plan ?? 'Free';
  const status = subscription?.status ?? 'none';
  const isActive = isPaidPlanActive(status);
  const isFree = planName === 'Free' || planName === 'Custom';
  const features = PLAN_FEATURES[planName] ?? [];
  const isYearly = subscription?.billingCycle === 'yearly';
  const pricing = PLAN_PRICE_MINOR[planName];
  const displayPriceMinor = pricing
    ? isYearly
      ? pricing.yearly
      : pricing.monthly
    : 0;
  const renewal = formatRenewalDate(subscription?.currentPeriodEnd ?? null);
  const cancelScheduled = subscription?.cancelAtNextBillingDate === true;

  const statusLabel = (() => {
    if (status === 'active') return 'Active';
    if (status === 'trialing') return 'Trial';
    if (status === 'past_due') return 'Past due';
    if (status === 'unpaid' || status === 'on_hold') return 'Payment required';
    if (status === 'paused') return 'Paused';
    if (status === 'cancelled') return 'Cancelled';
    if (status === 'expired') return 'Expired';
    return 'No subscription';
  })();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[22px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[25px]">
          Plans and Billing
        </h1>
        <p className="mt-1.5 text-[14.5px] text-[var(--color-text-secondary)]">
          Review your current plan, renewal date and payment options.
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

      {/* Current subscription */}
      <motion.section
        aria-labelledby="current-subscription-heading"
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.28, ease: easeMinimal }}
        className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 sm:p-7"
      >
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--color-divider)] pb-5">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2
                id="current-subscription-heading"
                className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
              >
                Current Plan
              </h2>
              {isLoading ? (
                <Loader2
                  aria-hidden="true"
                  className="h-3.5 w-3.5 animate-spin text-[var(--color-text-muted)]"
                />
              ) : (
                <span className="rounded-md bg-[var(--color-accent-tint)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-accent)]">
                  {statusLabel}
                </span>
              )}
            </div>
            <p className="mt-1 text-[13.5px] text-[var(--color-text-muted)]">
              {isActive
                ? 'Your subscription is managed securely by Dodo Payments.'
                : 'You are on the free workspace. Choose a plan to unlock more.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSync()}
              disabled={isLoading || isActing}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3 text-[12.5px] font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-accent)]/50 hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.9} />
              <span>Sync</span>
            </button>

            <MavlyButton variant="primary" size="md" onClick={onExplorePlans}>
              <span>{isActive ? 'Change Plan' : 'Explore Plans'}</span>
              <ArrowRight className="h-4 w-4" strokeWidth={1.9} />
            </MavlyButton>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[1fr_auto] lg:items-start">
          <div>
            <div className="flex flex-wrap items-baseline gap-3">
              <span className="text-[24px] font-semibold tracking-[-0.025em] text-[var(--color-text-primary)]">
                {planName === 'Custom' ? 'Custom' : planName}
              </span>
              {isActive && (
                <span className="text-[13px] font-medium text-[var(--color-accent)]">
                  {isYearly ? 'Yearly billing' : 'Monthly billing'}
                </span>
              )}
            </div>

            {!isFree && displayPriceMinor > 0 && (
              <div className="mt-2 flex flex-wrap items-baseline gap-2 tabular-nums">
                <span className="text-[30px] font-semibold leading-[1.1] tracking-[-0.03em] text-[var(--color-text-primary)]">
                  {formatCurrencyMinor(displayPriceMinor, 'USD')}
                </span>
                <span className="text-[14px] text-[var(--color-text-muted)]">
                  {isYearly
                    ? `/ year (${formatCurrencyMinor(Math.round(displayPriceMinor / 12), 'USD')}/mo equivalent)`
                    : '/ month'}
                </span>
              </div>
            )}

            <p className="mt-1.5 text-[12.5px] text-[var(--color-text-muted)] tabular-nums">
              {isActive
                ? cancelScheduled
                  ? `Access ends ${renewal ?? 'at the end of the paid period'}`
                  : renewal
                    ? `Renews ${renewal}`
                    : 'Renews automatically each period'
                : isFree
                  ? 'Free workspace'
                  : 'No active paid period'}
            </p>

            {features.length > 0 && (
              <ul className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {features.map((feature) => (
                  <li
                    key={feature}
                    className="flex items-start gap-2 text-[13.5px] text-[var(--color-text-secondary)]"
                  >
                    <Check
                      className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]"
                      strokeWidth={2}
                    />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {isActive && (
            <div className="rounded-xl border border-[var(--color-divider)] bg-[var(--color-background)] p-4 lg:w-[240px]">
              <p className="text-[11.5px] font-medium tracking-[0.05em] uppercase text-[var(--color-text-muted)]">
                Subscription
              </p>
              <div className="mt-3 space-y-2.5 text-[13px]">
                <button
                  type="button"
                  onClick={() => void handlePortal()}
                  disabled={isActing}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-left font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-accent)] hover:text-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <span>Manage billing</span>
                  <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.9} />
                </button>

                {!cancelScheduled && status !== 'cancelled' && (
                  <button
                    type="button"
                    onClick={() => setConfirmCancel(true)}
                    disabled={isActing}
                    className="w-full cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[12.5px] font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-danger-border)] hover:text-[var(--color-danger)] disabled:cursor-not-allowed disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                  >
                    Cancel subscription
                  </button>
                )}

                {cancelScheduled && (
                  <p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">
                    Cancellation is scheduled. You keep access until the period
                    ends.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Cancellation confirmation */}
        {confirmCancel && (
          <div className="mt-5 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-4">
            <p className="text-[13.5px] font-medium text-[var(--color-text-primary)]">
              Cancel this subscription?
            </p>
            <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--color-text-secondary)]">
              You keep access until the end of the paid period, then the plan
              returns to Free. This cannot be undone from here.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleCancel()}
                disabled={isActing}
                className="cursor-pointer rounded-lg bg-[var(--color-danger)] px-3 py-1.5 text-[12.5px] font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-danger)]"
              >
                {isActing ? 'Cancelling...' : 'Yes, cancel'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmCancel(false)}
                disabled={isActing}
                className="cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                Keep subscription
              </button>
            </div>
          </div>
        )}
      </motion.section>

      {/* Payment method + currency */}
      <motion.section
        aria-labelledby="billing-preferences-heading"
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.28, delay: 0.05, ease: easeMinimal }}
        className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 sm:p-7"
      >
        <div className="border-b border-[var(--color-divider)] pb-4">
          <h2
            id="billing-preferences-heading"
            className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
          >
            Payment Details
          </h2>
          <p className="mt-0.5 text-[13px] text-[var(--color-text-muted)]">
            Card details are collected by Dodo Payments and never touch Mavly
            servers.
          </p>
        </div>

        <div className="divide-y divide-[var(--color-divider)]">
          <div className="flex flex-col justify-between gap-3 py-4 sm:flex-row sm:items-center">
            <div>
              <p className="text-[14px] font-medium text-[var(--color-text-primary)]">
                Payment methods and invoices
              </p>
              <p className="mt-0.5 text-[13px] text-[var(--color-text-muted)]">
                Update cards, download invoices and change billing details in the
                secure Dodo portal.
              </p>
            </div>
            <MavlyButton
              variant="secondary"
              size="md"
              onClick={() => void handlePortal()}
            >
              <span>{isActing ? 'Opening...' : 'Open billing portal'}</span>
              <ExternalLink className="h-4 w-4" strokeWidth={1.9} />
            </MavlyButton>
          </div>

          <div className="flex flex-col justify-between gap-2 py-4 sm:flex-row sm:items-center">
            <div>
              <p className="text-[14px] font-medium text-[var(--color-text-primary)]">
                Base currency &amp; local tax
              </p>
              <p className="mt-0.5 text-[13px] text-[var(--color-text-muted)]">
                Plans are priced in USD. Dodo Payments may convert to your local
                currency and apply required regional taxes at checkout.
              </p>
            </div>
            <span className="w-fit rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-1.5 text-[13px] font-medium text-[var(--color-text-secondary)]">
              USD ($) base
            </span>
          </div>

          {payments.length > 0 && (
            <div className="pt-4">
              <p className="text-[13.5px] font-medium text-[var(--color-text-primary)]">
                Recent Transactions
              </p>
              <div className="mt-3 divide-y divide-[var(--color-divider)] rounded-xl border border-[var(--color-divider)] bg-[var(--color-background)]">
                {payments.map((payment) => {
                  const formattedAmount = formatCurrencyMinor(
                    payment.amount_minor,
                    payment.currency
                  );
                  const date = formatRenewalDate(
                    payment.paid_at ?? payment.created_at
                  );
                  return (
                    <div
                      key={payment.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[13px]"
                    >
                      <div>
                        <p className="font-medium text-[var(--color-text-primary)]">
                          {payment.description ||
                            (payment.plan ? `${payment.plan} plan` : 'Payment')}
                        </p>
                        <p className="text-[12px] text-[var(--color-text-muted)]">
                          {date ?? 'Recorded'}
                          {payment.tax_minor && payment.tax_minor > 0
                            ? ` · includes ${formatCurrencyMinor(payment.tax_minor, payment.currency)} tax`
                            : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2.5 tabular-nums">
                        <span className="font-semibold text-[var(--color-text-primary)]">
                          {formattedAmount}
                        </span>
                        <span className="rounded-md bg-[var(--color-accent-tint)] px-2 py-0.5 text-[11px] font-medium capitalize text-[var(--color-accent)]">
                          {payment.status}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </motion.section>
    </div>
  );
};