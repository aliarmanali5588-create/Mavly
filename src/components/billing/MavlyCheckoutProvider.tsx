import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertCircle, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  BillingApiError,
  changeBillingPlan,
  createBillingCheckout,
  fetchCheckoutStatus,
  fetchCreditState,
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

export type StartPlanChange = (input: {
  plan: MavlyPlanId;
}) => Promise<boolean>;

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
  const [returnParams, setReturnParams] = useState<ReturnQueryParams | null>(null);
  const verifyStarted = useRef(false);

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
      for (let i = 0; i < 6; i += 1) {
        if (cancelled) return;
        try {
          const result = await fetchCheckoutStatus(accessToken, {
            attemptId,
            sessionId,
            paymentId,
            subscriptionId,
          });
          if (cancelled) return;

          if (result.status === 'succeeded') {
            clearPendingAttempt();
            if (result.kind === 'credit_pack') {
              setMessage('Your credit pack payment is verified and credits have been added.');
            } else if (result.kind === 'plan_change') {
              setMessage(
                `Your subscription is now ${result.entitlement.plan} and your updated credits are available.`
              );
            } else {
              setMessage(
                `Your ${result.entitlement.plan} subscription is active and your credits are available.`
              );
            }
            setPhase('success');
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
        setMessage(
          'Your payment is still processing with Dodo Payments. Refresh in a moment to see the verified update.'
        );
        setPhase('incomplete');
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

  const startPlanChange = useCallback<StartPlanChange>(
    async ({ plan }) => {
      if (!accessToken) {
        setMessage('Sign in to change your plan.');
        setPhase('failed');
        return false;
      }
      if (phase === 'processing' || phase === 'redirecting') return false;

      setMessage(null);
      setPhase('processing');

      try {
        const resume = readResumePurchaseContext();
        const attemptId = makeAttemptId();
        const result = await changeBillingPlan(accessToken, plan, {
          attemptId,
          returnContext: resume
            ? {
                resumeJob: resume.resumeJob,
                project: resume.project,
                checkoutRef: createCheckoutRef(),
              }
            : undefined,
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
        setMessage(
          `Your subscription is now ${result.plan} and your credits have been updated.`
        );
        setPhase('success');
        window.dispatchEvent(new CustomEvent('mavly:credits-updated'));
        return true;
      } catch (err) {
        const detail =
          err instanceof BillingApiError
            ? err.message
            : 'The plan change could not be completed. Your current plan was kept.';
        setMessage(detail);
        setPhase('failed');
        return false;
      }
    },
    [accessToken, phase]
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