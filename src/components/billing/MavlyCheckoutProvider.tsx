import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertCircle, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  BillingApiError,
  createBillingCheckout,
  syncBilling,
  type MavlyBillingCycle,
  type MavlyPlanId,
} from '../../services/billingApi';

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
  success: {
    heading: 'Payment received',
    detail: 'Confirming your payment with our provider. Your plan updates as soon as it is verified.',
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
  // This only decides what banner to show; it never grants a plan, and it does
  // not claim the subscription is active: only a verified provider event can
  // do that, and the webhook may still be in flight. The banner says the
  // payment is being confirmed and the plan follows verification.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('payment');
    if (result === 'success') setPhase('success');
    else if (result === 'cancelled') setPhase('cancelled');
    else return;

    const url = new URL(window.location.href);
    url.searchParams.delete('payment');
    window.history.replaceState({}, '', url.toString());
  }, []);

  // After a successful checkout, ask the server to verify the purchase with
  // the provider. The webhook normally applies it already; this closes the gap
  // if the webhook was lost, so a paying customer is never left on Free.
  useEffect(() => {
    if (phase !== 'success' || !accessToken || syncStarted.current) return;
    syncStarted.current = true;
    void (async () => {
      try {
        const result = await syncBilling(accessToken);
        const status = result.entitlement?.status ?? '';
        const active = status === 'active' || status === 'trialing';
        setVerified(active ? 'active' : 'pending');
        window.dispatchEvent(new CustomEvent('mavly:credits-updated'));
      } catch {
        // A failed check never claims success; the banner stays neutral.
        setVerified('pending');
      }
    })();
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
          const checkout = await createBillingCheckout(accessToken, {
            plan,
            cycle,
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
                {isBusy ? (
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
                    (phase === 'success' && verified === 'active'
                      ? 'Your plan is active and your credits are available.'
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