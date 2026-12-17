import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertCircle, Check, CheckCircle2, Loader2, Sparkles, X, XCircle } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  BillingApiError,
  MAVLY_OFFICIAL_PLAN_CATALOG,
  changeBillingPlan,
  createBillingCheckout,
  fetchCheckoutStatus,
  fetchCreditState,
  syncBilling,
  type ChangePlanPreview,
  type ChangePlanPreviewSnapshot,
  type MavlyBillingCycle,
  type MavlyPlanId,
} from '../../services/billingApi';
import {
  createCheckoutRef,
  readResumePurchaseContext,
  storePendingCreditPurchase,
} from '../../lib/creditPurchaseContext';

/**
 * Checkout & plan-change state machine.
 *
 * Every status displayed to the customer comes strictly from the server's
 * attempt-scoped verification (`/api/billing/checkout-status`). Returning
 * from Dodo without paying (`pending` / `cancelled` / `failed`) or returning
 * while on an unrelated existing subscription NEVER shows "Payment confirmed".
 */

type CheckoutPhase =
  | 'idle'
  | 'processing'
  | 'redirecting'
  | 'confirming'
  | 'verifying_pending'
  | 'incomplete'
  | 'success'
  | 'failed'
  | 'cancelled';

export interface PendingCheckoutAttempt {
  attemptId: string;
  sessionId: string | null;
  kind: 'subscription' | 'plan_change' | 'credit_pack';
  targetPlan?: string | null;
  targetCycle?: string | null;
  packId?: string | null;
  createdAt: number;
}

const PENDING_ATTEMPT_KEY = 'mavly:pending-checkout-attempt';
const SEEN_SUCCESS_EVENTS_KEY = 'mavly:seen-upgrade-events';

interface PlanSuccessDetails {
  eventRef: string;
  kind: 'subscription' | 'plan_change';
  planId: MavlyPlanId;
  planName: string;
  monthlyPriceLabel: string;
  creditAllocation: number;
  walletBalance: number | null;
  features: readonly string[];
}

function hasSeenSuccessEvent(eventRef: string): boolean {
  try {
    const raw = localStorage.getItem(SEEN_SUCCESS_EVENTS_KEY);
    if (!raw) return false;
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) && list.includes(eventRef);
  } catch {
    return false;
  }
}

function markSuccessEventSeen(eventRef: string): void {
  try {
    const raw = localStorage.getItem(SEEN_SUCCESS_EVENTS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    const list = Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
    if (!list.includes(eventRef)) {
      const next = [eventRef, ...list].slice(0, 40);
      localStorage.setItem(SEEN_SUCCESS_EVENTS_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage unavailability
  }
}

function resolvePlanSuccessDetails(input: {
  eventRef: string;
  kind: 'subscription' | 'plan_change';
  planName: string | null | undefined;
  walletBalance: number | null;
}): PlanSuccessDetails | null {
  const normalized = (input.planName ?? '').trim().toLowerCase();
  if (normalized !== 'starter' && normalized !== 'pro' && normalized !== 'agency') {
    return null;
  }
  const spec = MAVLY_OFFICIAL_PLAN_CATALOG[normalized];
  const dollars = spec.monthlyMinor / 100;
  const monthlyPriceLabel = Number.isInteger(dollars)
    ? `$${dollars}/month`
    : `$${dollars.toFixed(2)}/month`;
  return {
    eventRef: input.eventRef,
    kind: input.kind,
    planId: spec.id,
    planName: spec.name,
    monthlyPriceLabel,
    creditAllocation: spec.monthlyCredits,
    walletBalance: input.walletBalance,
    features: spec.features,
  };
}

function makeAttemptId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `att_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function storePendingAttempt(attempt: PendingCheckoutAttempt): void {
  try {
    sessionStorage.setItem(PENDING_ATTEMPT_KEY, JSON.stringify(attempt));
  } catch {
    // Ignore storage unavailability (private mode)
  }
}

function readPendingAttempt(): PendingCheckoutAttempt | null {
  try {
    const raw = sessionStorage.getItem(PENDING_ATTEMPT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingCheckoutAttempt>;
    if (!parsed || typeof parsed.attemptId !== 'string') return null;
    // Discard stale attempts older than 6 hours.
    if (typeof parsed.createdAt === 'number' && Date.now() - parsed.createdAt > 6 * 60 * 60 * 1000) {
      sessionStorage.removeItem(PENDING_ATTEMPT_KEY);
      return null;
    }
    return {
      attemptId: parsed.attemptId,
      sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : null,
      kind:
        parsed.kind === 'plan_change' || parsed.kind === 'credit_pack'
          ? parsed.kind
          : 'subscription',
      targetPlan: parsed.targetPlan ?? null,
      targetCycle: parsed.targetCycle ?? null,
      packId: parsed.packId ?? null,
      createdAt: parsed.createdAt ?? Date.now(),
    };
  } catch {
    return null;
  }
}

function clearPendingAttempt(): void {
  try {
    sessionStorage.removeItem(PENDING_ATTEMPT_KEY);
  } catch {
    // Ignore
  }
}

function isSafeRedirectUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export type StartCheckout = (input: {
  plan: MavlyPlanId;
  cycle: MavlyBillingCycle;
}) => void;

export type PlanChangeOutcome =
  | boolean
  | {
      ok: boolean;
      code?: string;
      message?: string;
      updatedPreview?: ChangePlanPreview;
    };

export type StartPlanChange = (input: {
  plan: MavlyPlanId;
  cycle?: MavlyBillingCycle;
  preview?: ChangePlanPreviewSnapshot;
}) => Promise<PlanChangeOutcome>;

interface MavlyCheckoutProviderProps {
  children: React.ReactNode;
}

interface MavlyCheckoutContextValue {
  phase: CheckoutPhase;
  message: string | null;
  startCheckout: StartCheckout;
  startPlanChange: StartPlanChange;
  registerPendingAttempt: (attempt: PendingCheckoutAttempt) => void;
  dismiss: () => void;
}

const MavlyCheckoutContext =
  React.createContext<MavlyCheckoutContextValue | null>(null);

const PHASE_COPY: Record<
  Exclude<CheckoutPhase, 'idle'>,
  { heading: string; detail: string }
> = {
  processing: {
    heading: 'Preparing checkout...',
    detail: 'Connecting with our payment provider.',
  },
  redirecting: {
    heading: 'Redirecting to Dodo Checkout...',
    detail: 'Opening the secure payment page.',
  },
  confirming: {
    heading: 'Verifying payment...',
    detail: 'Checking your transaction status directly with Dodo Payments.',
  },
  verifying_pending: {
    heading: 'Payment verification in progress',
    detail:
      'Your payment is still being finalized by Dodo Payments. Refresh or click Sync on Billing in a moment to see the verified update.',
  },
  incomplete: {
    heading: 'Checkout not completed',
    detail:
      'Payment details were not completed on Dodo Checkout. You have not been charged.',
  },
  success: {
    heading: 'Payment verified',
    detail: 'Your plan and credits are updated.',
  },
  failed: {
    heading: 'Payment could not be completed',
    detail: 'No charge was applied to your plan. You can try again.',
  },
  cancelled: {
    heading: 'Payment cancelled',
    detail: 'Checkout was cancelled before payment completed. You have not been charged.',
  },
};

interface ReturnQueryParams {
  attemptId: string | null;
  sessionId: string | null;
  paymentId: string | null;
  subscriptionId: string | null;
}

export const MavlyCheckoutProvider: React.FC<MavlyCheckoutProviderProps> = ({
  children,
}) => {
  const { accessToken } = useAuth();
  const shouldReduceMotion = useReducedMotion();
  const [phase, setPhase] = useState<CheckoutPhase>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [planSuccess, setPlanSuccess] = useState<PlanSuccessDetails | null>(null);
  const [returnParams, setReturnParams] = useState<ReturnQueryParams | null>(null);
  const verifyStarted = useRef(false);

  const showPlanSuccessIfUnseen = useCallback((details: PlanSuccessDetails | null) => {
    if (!details) return;
    if (hasSeenSuccessEvent(details.eventRef)) return;
    markSuccessEventSeen(details.eventRef);
    setPlanSuccess(details);
  }, []);

  useEffect(() => {
    if (!planSuccess) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPlanSuccess(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [planSuccess]);

  // Clean URL return flags and route strictly through backend attempt verification.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const paymentFlag = params.get('payment');
    const urlStatus = (params.get('status') ?? '').toLowerCase();
    const attemptId = params.get('attemptId');
    const sessionId = params.get('session_id') ?? params.get('sessionId');
    const paymentId = params.get('payment_id') ?? params.get('paymentId');
    const subscriptionId =
      params.get('subscription_id') ?? params.get('subscriptionId');

    const hasReturnMarker =
      paymentFlag === 'return' ||
      paymentFlag === 'success' ||
      paymentFlag === 'cancelled' ||
      paymentFlag === 'failed' ||
      Boolean(attemptId || paymentId);

    if (!hasReturnMarker) return;

    const url = new URL(window.location.href);
    [
      'payment',
      'attemptId',
      'kind',
      'session_id',
      'sessionId',
      'payment_id',
      'paymentId',
      'subscription_id',
      'subscriptionId',
      'status',
    ].forEach((k) => url.searchParams.delete(k));
    window.history.replaceState({}, '', url.toString());

    if (paymentFlag === 'cancelled' || urlStatus === 'cancelled' || urlStatus === 'canceled') {
      clearPendingAttempt();
      setPhase('cancelled');
      return;
    }

    if (paymentFlag === 'failed' || urlStatus === 'failed') {
      clearPendingAttempt();
      setPhase('failed');
      return;
    }

    setReturnParams({ attemptId, sessionId, paymentId, subscriptionId });
    setPhase('confirming');
  }, []);

  // Poll `/api/billing/checkout-status` strictly scoped to this user's attempt.
  useEffect(() => {
    if (phase !== 'confirming' || !accessToken || verifyStarted.current) return;
    verifyStarted.current = true;
    let cancelled = false;

    void (async () => {
      const pending = readPendingAttempt();
      const attemptId = returnParams?.attemptId ?? pending?.attemptId ?? null;
      const sessionId = returnParams?.sessionId ?? pending?.sessionId ?? null;
      const paymentId = returnParams?.paymentId ?? null;
      const subscriptionId = returnParams?.subscriptionId ?? null;

      if (!attemptId && !sessionId && !paymentId && !subscriptionId) {
        if (!cancelled) {
          setMessage('Could not locate a pending checkout attempt to verify.');
          setPhase('incomplete');
        }
        return;
      }

      let pendingChecks = 0;
      let sawProcessing = false;
      for (let i = 0; i < 6; i += 1) {
        if (cancelled) return;
        try {
          let result = await fetchCheckoutStatus(accessToken, {
            attemptId,
            sessionId,
            paymentId,
            subscriptionId,
          });
          if (cancelled) return;

          if (result.status === 'processing') {
            sawProcessing = true;
            if (i === 5) {
              await syncBilling(accessToken).catch(() => null);
              if (cancelled) return;
              result = await fetchCheckoutStatus(accessToken, {
                attemptId,
                sessionId,
                paymentId,
                subscriptionId,
              });
              if (cancelled) return;
            }
          }

          if (result.status === 'succeeded') {
            clearPendingAttempt();
            if (result.kind === 'credit_pack') {
              setMessage('Your credit pack payment is verified and credits have been added.');
              setPhase('success');
            } else {
              const kind = result.kind === 'plan_change' ? 'plan_change' : 'subscription';
              const eventRef =
                result.paymentId ??
                result.attemptId ??
                `${result.subscriptionId ?? 'sub'}:${result.entitlement.plan}`;
              const details = resolvePlanSuccessDetails({
                eventRef,
                kind,
                planName: result.entitlement.plan,
                walletBalance: result.credits,
              });
              if (details && !hasSeenSuccessEvent(eventRef)) {
                showPlanSuccessIfUnseen(details);
                setPhase('idle');
                setMessage(null);
              } else {
                setMessage(
                  kind === 'plan_change'
                    ? `Your subscription is now ${result.entitlement.plan} and your updated credits are available.`
                    : `Your ${result.entitlement.plan} subscription is active and your credits are available.`
                );
                setPhase('success');
              }
            }
            window.dispatchEvent(new CustomEvent('mavly:credits-updated'));
            return;
          }

          if (result.status === 'failed' || result.status === 'expired') {
            clearPendingAttempt();
            setMessage(result.message);
            setPhase('failed');
            return;
          }

          if (result.status === 'cancelled') {
            clearPendingAttempt();
            setMessage(result.message);
            setPhase('cancelled');
            return;
          }

          if (result.status === 'not_found') {
            clearPendingAttempt();
            setMessage(result.message);
            setPhase('incomplete');
            return;
          }

          // When `status === 'pending'` (no payment_id recorded on Dodo session),
          // allow 2 brief checks in case a webhook just fired, then report incomplete
          // honestly rather than falsely confirming an unpaid checkout.
          if (result.status === 'pending') {
            pendingChecks += 1;
            if (pendingChecks >= 2) {
              clearPendingAttempt();
              setMessage(
                'Payment details were not completed on Dodo Checkout. You have not been charged.'
              );
              setPhase('incomplete');
              return;
            }
          }
        } catch {
          // Transient lookup errors fall through to retry briefly.
        }

        await new Promise((resolve) => window.setTimeout(resolve, 2500));
      }

      if (!cancelled) {
        if (sawProcessing) {
          setMessage(
            'Your payment is still confirming with Dodo Payments. Refresh or click Sync on Billing in a moment to see the verified update.'
          );
          setPhase('verifying_pending');
          window.dispatchEvent(new CustomEvent('mavly:credits-updated'));
        } else {
          setMessage(
            'Checkout has not finished confirming yet. Refresh in a moment to see the verified update.'
          );
          setPhase('incomplete');
        }
      }
    })();

    return () => {
      cancelled = true;
      verifyStarted.current = false;
    };
  }, [phase, accessToken, returnParams]);

  const dismiss = useCallback(() => {
    setPhase('idle');
    setMessage(null);
  }, []);

  const registerPendingAttempt = useCallback((attempt: PendingCheckoutAttempt) => {
    storePendingAttempt(attempt);
  }, []);

  const startCheckout = useCallback<StartCheckout>(
    ({ plan, cycle }) => {
      if (!accessToken) {
        setMessage('Sign in to choose a plan.');
        setPhase('failed');
        return;
      }
      if (phase === 'processing' || phase === 'redirecting') return;

      setMessage(null);
      setPhase('processing');

      void (async () => {
        try {
          const resume = readResumePurchaseContext();
          let balanceBefore: number | null = null;
          if (resume) {
            try {
              const state = await fetchCreditState(accessToken);
              balanceBefore = Number(state.balance);
            } catch {
              balanceBefore = null;
            }
          }
          const checkoutRef = resume ? createCheckoutRef() : undefined;
          if (resume && checkoutRef) {
            storePendingCreditPurchase({
              resumeJob: resume.resumeJob,
              project: resume.project,
              checkoutRef,
              startedAt: Date.now(),
              balanceBefore,
            });
          }
          const attemptId = makeAttemptId();
          const checkout = await createBillingCheckout(accessToken, {
            plan,
            cycle,
            attemptId,
            returnContext: resume
              ? {
                  resumeJob: resume.resumeJob,
                  project: resume.project,
                  checkoutRef,
                }
              : undefined,
          });
          if (!isSafeRedirectUrl(checkout.checkoutUrl)) {
            throw new Error('Checkout returned an invalid redirect URL.');
          }
          storePendingAttempt({
            attemptId: checkout.attemptId ?? attemptId,
            sessionId: checkout.sessionId,
            kind: 'subscription',
            targetPlan: plan,
            targetCycle: cycle,
            createdAt: Date.now(),
          });
          setPhase('redirecting');
          window.location.assign(checkout.checkoutUrl);
        } catch (err) {
          if (
            err instanceof BillingApiError &&
            err.code === 'ACTIVE_SUBSCRIPTION_LOCKED'
          ) {
            setMessage(null);
            setPhase('idle');
            window.dispatchEvent(new CustomEvent('mavly:subscription-locked'));
            return;
          }
          const detail =
            err instanceof BillingApiError
              ? err.message
              : 'Checkout could not be started. Please try again.';
          setMessage(detail);
          setPhase('failed');
        }
      })();
    },
    [accessToken, phase]
  );

  const planChangeInFlightRef = useRef(false);

  const startPlanChange = useCallback<StartPlanChange>(
    async ({ plan, cycle, preview }) => {
      if (!accessToken) {
        setMessage('Sign in to change your plan.');
        setPhase('failed');
        return {
          ok: false,
          code: 'UNAUTHENTICATED',
          message: 'Sign in to change your plan.',
        };
      }
      if (
        planChangeInFlightRef.current ||
        phase === 'processing' ||
        phase === 'redirecting'
      ) {
        return {
          ok: false,
          code: 'REQUEST_IN_PROGRESS',
          message: 'A plan change request is already in progress.',
        };
      }

      planChangeInFlightRef.current = true;
      setMessage(null);
      setPhase('processing');

      try {
        const resume = readResumePurchaseContext();
        const attemptId = makeAttemptId();
        const result = await changeBillingPlan(accessToken, plan, {
          cycle,
          attemptId,
          returnContext: resume
            ? {
                resumeJob: resume.resumeJob,
                project: resume.project,
                checkoutRef: createCheckoutRef(),
              }
            : undefined,
          preview,
        });

        if (result.requiresPaymentAction) {
          if (!isSafeRedirectUrl(result.checkoutUrl)) {
            throw new Error('Plan change returned an invalid payment URL.');
          }
          storePendingAttempt({
            attemptId: result.attemptId ?? attemptId,
            sessionId: result.paymentId,
            kind: 'plan_change',
            targetPlan: plan,
            targetCycle: result.billingCycle,
            createdAt: Date.now(),
          });
          setPhase('redirecting');
          window.location.assign(result.checkoutUrl);
          return true;
        }

        clearPendingAttempt();
        let updatedBalance: number | null = null;
        try {
          const state = await fetchCreditState(accessToken);
          updatedBalance = Number.isFinite(Number(state.balance))
            ? Number(state.balance)
            : null;
        } catch {
          updatedBalance = null;
        }
        const eventRef = result.attemptId ?? attemptId;
        const details = resolvePlanSuccessDetails({
          eventRef,
          kind: 'plan_change',
          planName: result.plan,
          walletBalance: updatedBalance,
        });
        if (details && !hasSeenSuccessEvent(eventRef)) {
          showPlanSuccessIfUnseen(details);
          setPhase('idle');
          setMessage(null);
        } else {
          setMessage(
            `Your subscription is now ${result.plan} and your credits have been updated.`
          );
          setPhase('success');
        }
        window.dispatchEvent(new CustomEvent('mavly:credits-updated'));
        return true;
      } catch (err) {
        if (
          err instanceof BillingApiError &&
          err.code === 'ACTIVE_SUBSCRIPTION_LOCKED'
        ) {
          setPhase('idle');
          setMessage(null);
          window.dispatchEvent(new CustomEvent('mavly:subscription-locked'));
          return {
            ok: false,
            code: err.code,
            message: err.message,
          };
        }
        if (
          err instanceof BillingApiError &&
          (err.code === 'PREVIEW_PRICE_CHANGED' ||
            err.code === 'PREVIEW_EXPIRED' ||
            err.code === 'PREVIEW_SUPERSEDED')
        ) {
          const errData =
            err.data && typeof err.data === 'object'
              ? (err.data as { updatedPreview?: ChangePlanPreview })
              : null;
          setPhase('idle');
          setMessage(null);
          return {
            ok: false,
            code: err.code,
            message: err.message,
            updatedPreview: errData?.updatedPreview,
          };
        }
        const detail =
          err instanceof BillingApiError
            ? err.message
            : 'The plan change could not be completed. Your current plan was kept.';
        setPhase('idle');
        setMessage(null);
        return {
          ok: false,
          code: err instanceof BillingApiError ? err.code : 'CHANGE_PLAN_FAILED',
          message: detail,
        };
      } finally {
        planChangeInFlightRef.current = false;
      }
    },
    [accessToken, phase, showPlanSuccessIfUnseen]
  );

  const value = React.useMemo(
    () => ({
      phase,
      message,
      startCheckout,
      startPlanChange,
      registerPendingAttempt,
      dismiss,
    }),
    [phase, message, startCheckout, startPlanChange, registerPendingAttempt, dismiss]
  );

  const isBusy = phase === 'processing' || phase === 'redirecting';
  const isWaiting = isBusy || phase === 'confirming';
  const copy = phase === 'idle' ? null : PHASE_COPY[phase];

  return (
    <MavlyCheckoutContext.Provider value={value}>
      {children}

      <AnimatePresence>
        {planSuccess && (
          <motion.div
            key={planSuccess.eventRef}
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={shouldReduceMotion ? undefined : { opacity: 0 }}
            transition={{ duration: shouldReduceMotion ? 0 : 0.2, ease: 'easeOut' }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="plan-upgrade-success-title"
            className="fixed inset-0 z-[75] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
            onClick={() => setPlanSuccess(null)}
          >
            <motion.div
              initial={shouldReduceMotion ? false : { opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={shouldReduceMotion ? undefined : { opacity: 0, scale: 0.98, y: 4 }}
              transition={{ duration: shouldReduceMotion ? 0 : 0.24, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[460px] rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-6 shadow-[var(--color-shadow-popover)]"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--color-accent-tint)] text-[var(--color-accent)]">
                    <Sparkles className="h-5 w-5" strokeWidth={2} />
                  </span>
                  <div>
                    <p className="text-[11px] font-semibold tracking-[0.08em] uppercase text-[var(--color-accent)]">
                      {planSuccess.kind === 'plan_change'
                        ? 'Plan Upgraded'
                        : 'Subscription Active'}
                    </p>
                    <h3
                      id="plan-upgrade-success-title"
                      className="mt-1 text-[19px] font-semibold leading-snug tracking-[-0.02em] text-[var(--color-text-primary)]"
                    >
                      {planSuccess.kind === 'plan_change'
                        ? 'Your plan has been upgraded successfully!'
                        : `Welcome to Mavly ${planSuccess.planName}!`}
                    </h3>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Dismiss upgrade confirmation"
                  onClick={() => setPlanSuccess(null)}
                  className="cursor-pointer rounded-lg p-1.5 text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
                >
                  <X className="h-4 w-4" strokeWidth={2} />
                </button>
              </div>

              <p className="mt-3 text-[13.5px] leading-relaxed text-[var(--color-text-secondary)]">
                Your {planSuccess.planName} plan is now active. Your new plan
                benefits and credits are ready to use, and your existing credits
                have been preserved.
              </p>

              <div className="mt-4 space-y-2.5 rounded-xl border border-[var(--color-divider)] bg-[var(--color-surface)] p-4 text-[13px]">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[var(--color-text-muted)]">Active plan</span>
                  <span className="font-semibold text-[var(--color-text-primary)]">
                    {planSuccess.planName} · {planSuccess.monthlyPriceLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[var(--color-text-muted)]">
                    Subscription credit allocation
                  </span>
                  <span className="font-semibold text-[var(--color-accent)] tabular-nums">
                    +{planSuccess.creditAllocation} credits
                  </span>
                </div>
                {planSuccess.walletBalance !== null && (
                  <div className="flex items-center justify-between gap-3 border-t border-[var(--color-divider)] pt-2.5">
                    <span className="text-[var(--color-text-muted)]">
                      Updated wallet balance
                    </span>
                    <span className="font-semibold text-[var(--color-text-primary)] tabular-nums">
                      {planSuccess.walletBalance} credits
                    </span>
                  </div>
                )}
              </div>

              <div className="mt-4">
                <p className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                  Activated features
                </p>
                <ul className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {planSuccess.features.slice(0, 6).map((feature) => (
                    <li
                      key={feature}
                      className="flex items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)]"
                    >
                      <Check
                        className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]"
                        strokeWidth={2.2}
                      />
                      <span className="truncate">{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-5 flex justify-end">
                <button
                  type="button"
                  onClick={() => setPlanSuccess(null)}
                  className="cursor-pointer rounded-xl bg-[var(--color-accent)] px-4 py-2 text-[13.5px] font-medium text-white transition-opacity hover:opacity-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  Continue to Dashboard
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {copy && (
          <motion.div
            key={phase}
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={shouldReduceMotion ? undefined : { opacity: 0 }}
            transition={{ duration: shouldReduceMotion ? 0 : 0.22, ease: 'easeOut' }}
            role="status"
            aria-live="polite"
            className="fixed inset-x-0 bottom-4 z-[60] flex justify-center px-4"
          >
            <div className="flex w-full max-w-[440px] items-start gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-3.5 shadow-[var(--color-shadow-popover)]">
              <span
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-[var(--color-accent)]"
              >
                {isWaiting ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
                ) : phase === 'verifying_pending' ? (
                  <Loader2 className="h-4 w-4" strokeWidth={2} />
                ) : phase === 'success' ? (
                  <CheckCircle2 className="h-4 w-4" strokeWidth={2} />
                ) : phase === 'failed' ? (
                  <AlertCircle className="h-4 w-4 text-[var(--color-danger)]" strokeWidth={2} />
                ) : (
                  <XCircle className="h-4 w-4" strokeWidth={2} />
                )}
              </span>

              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium text-[var(--color-text-primary)]">
                  {copy.heading}
                </p>
                <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--color-text-muted)]">
                  {message ?? copy.detail}
                </p>
              </div>

              {!isBusy && (
                <button
                  type="button"
                  onClick={dismiss}
                  className="shrink-0 cursor-pointer rounded-md px-2 py-1 text-[12px] font-medium text-[var(--color-text-secondary)] transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  Dismiss
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </MavlyCheckoutContext.Provider>
  );
};

/** Returns the checkout controller, or null when used outside the provider. */
export function useMavlyCheckout(): MavlyCheckoutContextValue | null {
  return React.useContext(MavlyCheckoutContext);
}