import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertCircle, ArrowRight, Loader2, Zap } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { MavlyButton } from '../MavlyButton';
import { MavlySelect, type MavlySelectOption } from '../ui/MavlySelect';
import {
  BillingApiError,
  createCreditPackPurchase,
  fetchCreditPackCatalog,
  fetchCreditState,
  type CreditPackCatalog,
  type CreditPackOption,
  type MavlyCreditPackId,
} from '../../services/billingApi';
import {
  createCheckoutRef,
  readResumePurchaseContext,
  storePendingCreditPurchase,
} from '../../lib/creditPurchaseContext';
import { useMavlyCheckout } from './MavlyCheckoutProvider';

/**
 * Credit Packs — one structured card with a dropdown selector.
 *
 * Rendered only on the authenticated dashboard pricing page. Every displayed
 * price and credit count comes from the server catalog; the browser submits
 * only the selected pack id.
 */

const easeMinimal = [0.16, 1, 0.3, 1] as const;

function formatPrice(minor: number): string {
  const dollars = Math.round(minor) / 100;
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
}

type Phase = 'idle' | 'processing' | 'redirecting';

export const CreditPacksSection: React.FC = () => {
  const shouldReduceMotion = useReducedMotion();
  const { accessToken } = useAuth();
  const checkout = useMavlyCheckout();

  const [catalog, setCatalog] = useState<CreditPackCatalog | null>(null);
  const [selectedId, setSelectedId] = useState<MavlyCreditPackId | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');

  useEffect(() => {
    let cancelled = false;
    if (!accessToken) {
      setIsLoading(false);
      setError('Sign in to purchase credit packs.');
      return;
    }

    setIsLoading(true);
    void fetchCreditPackCatalog(accessToken)
      .then((next) => {
        if (cancelled) return;
        setCatalog(next);
        // The server decides the default selection (Growth).
        setSelectedId(next.defaultPackId);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof BillingApiError
            ? err.message
            : 'Credit packs could not be loaded.'
        );
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken]);

  const packs = catalog?.packs ?? [];
  const selected =
    packs.find((pack) => pack.id === selectedId) ?? packs[0] ?? null;

  const options = useMemo<MavlySelectOption[]>(
    () =>
      packs.map((pack: CreditPackOption) => ({
        value: pack.id,
        label: pack.name,
        meta: `${pack.credits} credits`,
        trailing: formatPrice(pack.priceMinor),
        badge: pack.mostPopular ? 'Most Popular' : undefined,
        disabled: !pack.available,
      })),
    [packs]
  );

  const isBusy = phase === 'processing' || phase === 'redirecting';

  const handlePurchase = useCallback(() => {
    if (!accessToken || !selected || isBusy) return;
    if (!selected.available) return;

    setPhase('processing');
    setError(null);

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
        const attemptId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `pack_${Date.now()}`;
        const purchase = await createCreditPackPurchase(
          accessToken,
          selected.id,
          resume
            ? {
                resumeJob: resume.resumeJob,
                project: resume.project,
                checkoutRef,
              }
            : undefined,
          attemptId
        );
        checkout?.registerPendingAttempt({
          attemptId: purchase.attemptId ?? attemptId,
          sessionId: purchase.sessionId,
          kind: 'credit_pack',
          packId: purchase.packId,
          createdAt: Date.now(),
        });
        setPhase('redirecting');
        // The hosted URL is server-issued; the browser never constructs it.
        window.location.assign(purchase.checkoutUrl);
      } catch (err) {
        setPhase('idle');
        setError(
          err instanceof BillingApiError
            ? err.message
            : 'Checkout could not be started. Please try again.'
        );
      }
    })();
  }, [accessToken, selected, isBusy, checkout]);

  return (
    <section
      aria-labelledby="credit-packs-heading"
      className="mt-14 sm:mt-16"
    >
      {/* Section introduction */}
      <div className="mx-auto max-w-[580px] text-center">
        <p className="text-[12px] font-medium tracking-[0.08em] uppercase text-[var(--color-accent)]">
          CREDIT PACKS
        </p>
        <h2
          id="credit-packs-heading"
          className="mt-3 text-[clamp(1.35rem,2.6vw,2rem)] font-semibold leading-[1.14] tracking-[-0.025em] text-[var(--color-text-primary)]"
        >
          Need More Credits? Power Up Your Creativity.
        </h2>
        <p className="mt-3 text-[14.5px] leading-[1.6] text-[var(--color-text-secondary)] sm:text-[15.5px]">
          Choose a credit pack that fits your workflow. Purchase credits whenever
          you need them and use them to build more with Mavly.
        </p>
      </div>

      {/* Single structured card */}
      <div className="mx-auto mt-8 max-w-[560px]">
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          whileInView={{ opacity: 1 }}
          viewport={{ once: true, amount: 0.2 }}
          transition={{ duration: 0.45, ease: easeMinimal }}
          className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-[var(--color-shadow-card)] sm:p-7"
        >
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-accent-tint)] text-[var(--color-accent)]">
              <Zap className="h-4 w-4" strokeWidth={1.9} />
            </span>
            <div className="min-w-0">
              <h3 className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]">
                Credit Packs
              </h3>
              <p className="mt-0.5 text-[13px] leading-[1.55] text-[var(--color-text-muted)]">
                One-time purchases. Credits never expire and do not change your
                subscription.
              </p>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3"
            >
              <AlertCircle
                aria-hidden="true"
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-danger)]"
                strokeWidth={2}
              />
              <p className="text-[12.5px] leading-relaxed text-[var(--color-danger)]">
                {error}
              </p>
            </div>
          )}

          {/* Selected pack summary */}
          <div className="mt-6 border-t border-[var(--color-divider)] pt-5">
            {isLoading ? (
              <div className="flex items-center gap-2 py-6 text-[13px] text-[var(--color-text-muted)]">
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                <span>Loading credit packs...</span>
              </div>
            ) : selected ? (
              <>
                <p className="text-[11.5px] font-medium tracking-[0.05em] uppercase text-[var(--color-text-muted)]">
                  Selected Pack
                </p>

                <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
                    {selected.name}
                  </span>
                  <span className="text-[13.5px] font-medium text-[var(--color-accent)] tabular-nums">
                    {selected.credits} credits
                  </span>
                  {selected.mostPopular && (
                    <span className="rounded-md bg-[var(--color-accent-tint)] px-1.5 py-0.5 text-[10px] font-semibold tracking-[0.05em] uppercase text-[var(--color-accent)]">
                      Most Popular
                    </span>
                  )}
                </div>

                {/* Dynamic price */}
                <div className="mt-3 flex items-baseline gap-2 tabular-nums">
                  <span className="text-[34px] font-semibold leading-[1.1] tracking-[-0.03em] text-[var(--color-text-primary)]">
                    {formatPrice(selected.priceMinor)}
                  </span>
                  <span className="text-[13.5px] text-[var(--color-text-muted)]">
                    one time
                  </span>
                </div>

                {/* Pack selector */}
                <div className="mt-5">
                  <label
                    className="mb-1.5 block text-[11.5px] font-medium tracking-[0.05em] uppercase text-[var(--color-text-muted)]"
                    id="credit-pack-selector-label"
                  >
                    Choose a Pack
                  </label>
                  <MavlySelect
                    label="Choose a credit pack"
                    value={selected.id}
                    options={options}
                    onChange={(next) => setSelectedId(next as MavlyCreditPackId)}
                    disabled={isBusy}
                  />
                </div>

                <div className="mt-5">
                  <MavlyButton
                    variant="primary"
                    size="md"
                    fullWidth
                    onClick={handlePurchase}
                  >
                    <span>
                      {phase === 'processing'
                        ? 'Processing...'
                        : phase === 'redirecting'
                          ? 'Redirecting...'
                          : `Purchase ${selected.credits} Credits`}
                    </span>
                    {isBusy ? (
                      <Loader2
                        aria-hidden="true"
                        className="h-4 w-4 animate-spin"
                        strokeWidth={2}
                      />
                    ) : (
                      <ArrowRight className="h-4 w-4" strokeWidth={1.9} />
                    )}
                  </MavlyButton>

                  <AnimatePresence initial={false}>
                    {catalog && catalog.balance > 0 && (
                      <motion.p
                        initial={shouldReduceMotion ? false : { opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                        transition={{ duration: 0.18, ease: easeMinimal }}
                        className="mt-3 text-center text-[12px] text-[var(--color-text-muted)] tabular-nums"
                      >
                        Current balance: {catalog.balance} credits
                      </motion.p>
                    )}
                  </AnimatePresence>
                </div>
              </>
            ) : (
              <p className="py-6 text-[13px] text-[var(--color-text-muted)]">
                Credit packs are not available right now.
              </p>
            )}
          </div>
        </motion.div>
      </div>
    </section>
  );
};