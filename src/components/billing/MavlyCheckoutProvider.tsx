import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertCircle, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  BillingApiError,
  createBillingCheckout,
  fetchCreditState,
  syncBilling,
  type MavlyBillingCycle,
  type MavlyPlanId,
} from '../../services/billingApi';
import {
  createCheckoutRef,
  readResumePurchaseContext,
  storePendingCreditPurchase,
} from '../../lib/creditPurchaseContext';

/**
 * Checkout state machine for the pricing page.
 *
 * Every state label reflects a real server response. Nothing here marks a
 * payment successful: success is only ever shown after the server reports an
 * active subscription, which requires a verified provider event.
 */

type CheckoutPhase =
  | 'idle'
  | 'processing'
  | 'redirecting'
  | 'confirming'
  | 'success'
  | 'failed'
  | 'cancelled';

export type StartCheckout = (input: {
  plan: MavlyPlanId;
  cycle: MavlyBillingCycle;
}) => void;

interface MavlyCheckoutProviderProps {
  children: React.ReactNode;
}

interface MavlyCheckoutContextValue {
  phase: CheckoutPhase;
  message: string | null;
  startCheckout: StartCheckout;
  dismiss: () => void;
}

const MavlyCheckoutContext =
  React.createContext<MavlyCheckoutContextValue | null>(null);

const PHASE_COPY: Record<Exclude<CheckoutPhase, 'idle'>, { heading: string; detail: string }> = {
  processing: {
    heading: 'Processing checkout...',
    detail: 'Confirming your plan with our payment provider.',
  },
  redirecting: {
    heading: 'Redirecting to payment...',
    detail: 'Opening the secure Dodo Payments checkout page.',
  },
  confirming: {
    heading: 'Confirming payment...',
    detail: 'Waiting for the payment provider to confirm your purchase. Your plan updates as soon as it is verified.',
  },
  success: {
    heading: 'Payment confirmed',
    detail: 'Your plan is active and your credits are available.',
  },
  failed: {
    heading: 'Payment failed',
    detail: 'No charge was applied to your plan. You can try again.',
  },
  cancelled: {
    heading: 'Payment cancelled',
    detail: 'Checkout was cancelled. You have not been charged.',
  },
};

export const MavlyCheckoutProvider: React.FC<MavlyCheckoutProviderProps> = ({
  children,
}) => {
  const { accessToken } = useAuth();
  const shouldReduceMotion = useReducedMotion();
  const [phase, setPhase] = useState<CheckoutPhase>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [verified, setVerified] = useState<'active' | 'pending' | null>(null);
  const syncStarted = useRef(false);

  // A completed or cancelled checkout returns to the site with a query flag.
  // The success flag never grants a plan and never shows success: it only
  // starts a verification check with the server. Only a server-reported active
  // entitlement (backed by a verified provider event) shows success.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('payment');
    if (result === 'success') setPhase('confirming');
    else if (result === 'cancelled') setPhase('cancelled');
    else return;

    const url = new URL(window.location.href);
    url.searchParams.delete('payment');
    window.history.replaceState({}, '', url.toString());
  }, []);

  // After checkout returns, ask the server to verify the purchase with the
  // provider. The webhook normally applies it already; a few short retries
  // cover a webhook that is still in flight. Only a verified active plan may
  // move the banner from confirming to success.
  useEffect(() => {
    if (phase !== 'confirming' || !accessToken || syncStarted.current) return;
    syncStarted.current = true;
    let cancelled = false;
    void (async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        if (cancelled) return;
        try {
          const result = await syncBilling(accessToken);
          if (cancelled) return;
          const status = result.entitlement?.status ?? '';
          const active = status === 'active' || status === 'trialing';
          if (active) {
            setVerified('active');
            setPhase('success');
            window.dispatchEvent(new CustomEvent('mavly:credits-updated'));
            return;
          }
          // The provider may still be confirming; refresh credits after the
          // sync so a recovered credit pack balance appears immediately.
          window.dispatchEvent(new CustomEvent('mavly:credits-updated'));
        } catch {
          // A failed check never claims success.
        }
        await new Promise((resolve) => window.setTimeout(resolve, 3000));
      }
      if (!cancelled) setVerified('pending');
    })();
    return () => {
      cancelled = true;
      syncStarted.current = false;
    };
  }, [phase, accessToken]);

  const dismiss = useCallback(() => {
    setPhase('idle');
    setMessage(null);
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
          const checkout = await createBillingCheckout(accessToken, {
            plan,
            cycle,
            returnContext: resume
              ? {
                  resumeJob: resume.resumeJob,
                  project: resume.project,
                  checkoutRef,
                }
              : undefined,
          });
          setPhase('redirecting');
          // The hosted URL comes from the server; the browser never builds it.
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

  const value = React.useMemo(
    () => ({ phase, message, startCheckout, dismiss }),
    [phase, message, startCheckout, dismiss]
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
            <div className="flex w-full max-w-[420px] items-start gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-3.5 shadow-[var(--color-shadow-popover)]">
              <span
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-[var(--color-accent)]"
              >
                {isWaiting ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
                ) : phase === 'success' ? (
                  <CheckCircle2 className="h-4 w-4" strokeWidth={2} />
                ) : phase === 'failed' ? (
                  <AlertCircle className="h-4 w-4" strokeWidth={2} />
                ) : (
                  <XCircle className="h-4 w-4" strokeWidth={2} />
                )}
              </span>

              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium text-[var(--color-text-primary)]">
                  {copy.heading}
                </p>
                <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--color-text-muted)]">
                  {message ??
                    (phase === 'confirming' && verified === 'pending'
                      ? 'Payment is still being confirmed by the provider. Refresh in a moment to see the update.'
                      : copy.detail)}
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

/** Returns the checkout starter, or null when used outside the provider. */
export function useMavlyCheckout(): MavlyCheckoutContextValue | null {
  return React.useContext(MavlyCheckoutContext);
}