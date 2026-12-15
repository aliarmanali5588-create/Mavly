import React from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { MavlyButton } from '../MavlyButton';
import { formatCredits } from '../../services/creditsApi';

interface CreditExhaustionModalProps {
  open: boolean;
  availableCredits: string | number;
  isStopping: boolean;
  stopError: string | null;
  onBuyCredits: () => void;
  onStopWork: () => void;
}

/**
 * Mandatory pause dialog shown only after the backend has saved the checkpoint
 * and confirmed the job is in `paused_insufficient_credits`.
 */
export const CreditExhaustionModal: React.FC<CreditExhaustionModalProps> = ({
  open,
  availableCredits,
  isStopping,
  stopError,
  onBuyCredits,
  onStopWork,
}) => {
  const shouldReduceMotion = useReducedMotion();

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="credit-exhaustion-modal"
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={shouldReduceMotion ? undefined : { opacity: 0 }}
          transition={{ duration: shouldReduceMotion ? 0 : 0.18 }}
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/45 px-4 py-6 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="credit-exhaustion-title"
          aria-describedby="credit-exhaustion-body"
        >
          <motion.div
            initial={shouldReduceMotion ? false : { opacity: 0, y: 10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={
              shouldReduceMotion ? undefined : { opacity: 0, y: 6, scale: 0.98 }
            }
            transition={{ duration: shouldReduceMotion ? 0 : 0.22, ease: 'easeOut' }}
            className="w-full max-w-[460px] rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-6 shadow-[var(--color-shadow-popover)] sm:p-7"
          >
            <h2
              id="credit-exhaustion-title"
              className="text-[20px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--color-text-primary)]"
            >
              You&apos;re out of credits
            </h2>
            <p
              id="credit-exhaustion-body"
              className="mt-3 text-[14px] leading-[1.6] text-[var(--color-text-secondary)]"
            >
              You&apos;ve used all your available credits. Your progress has been
              safely saved. Buy more credits to continue working, or stop here.
            </p>

            <div className="mt-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5 text-[12.5px] text-[var(--color-text-muted)]">
              Available credits:{' '}
              <span className="font-medium tabular-nums text-[var(--color-text-primary)]">
                {formatCredits(availableCredits)}
              </span>
            </div>

            {stopError && (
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
                  {stopError}
                </p>
              </div>
            )}

            <div className="mt-6 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
              <MavlyButton
                variant="secondary"
                size="md"
                onClick={onStopWork}
                disabled={isStopping}
              >
                {isStopping ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
                ) : null}
                <span>Stop Work</span>
              </MavlyButton>
              <MavlyButton
                variant="primary"
                size="md"
                onClick={onBuyCredits}
                disabled={isStopping}
              >
                <span>Buy Credits</span>
              </MavlyButton>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
