import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  fetchCreditState,
  syncBilling,
  BillingApiError,
} from '../../services/billingApi';
import { MavlyButton } from '../MavlyButton';
import {
  clearPendingCreditPurchase,
  readPendingCreditPurchase,
  readResumePurchaseContext,
} from '../../lib/creditPurchaseContext';

interface CreditPurchaseResumeBannerProps {
  onResumeWork: (jobId: string, projectId: string) => void;
}

type BannerPhase = 'idle' | 'checking' | 'verified' | 'unverified';

/**
 * Shown on the credit purchase page when the user came from the out-of-credits
 * modal. Success is displayed only after the server confirms that credits from
 * the verified purchase are present in the ledger.
 */
export const CreditPurchaseResumeBanner: React.FC<
  CreditPurchaseResumeBannerProps
> = ({ onResumeWork }) => {
  const { accessToken, status } = useAuth();
  const context = readResumePurchaseContext();
  const [phase, setPhase] = useState<BannerPhase>(
    context ? 'checking' : 'idle'
  );
  const [error, setError] = useState<string | null>(null);
  const attemptRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  const verifyOnce = useCallback(async (): Promise<boolean> => {
    if (!accessToken) return false;
    const pending = readPendingCreditPurchase();
    const state = await fetchCreditState(accessToken);
    const balance = Number(state.balance);
    const transactions = Array.isArray(state.transactions)
      ? state.transactions
      : [];
    const balanceIncreased =
      pending?.balanceBefore !== null &&
      pending?.balanceBefore !== undefined &&
      Number.isFinite(balance) &&
      balance > pending.balanceBefore;
    const newPurchase =
      pending !== null &&
      transactions.some((tx) => {
        const row = tx as Record<string, unknown>;
        const type = String(row.transaction_type ?? '');
        const createdAt = Date.parse(String(row.created_at ?? ''));
        const credits = Number(row.mavly_credits ?? 0);
        return (
          (type === 'recharge_purchase' || type === 'subscription_grant') &&
          credits > 0 &&
          Number.isFinite(createdAt) &&
          createdAt >= pending.startedAt - 5000
        );
      });
    return balanceIncreased || newPurchase;
  }, [accessToken]);

  const check = useCallback(
    async (allowServerSync: boolean) => {
      if (!context || !accessToken || status !== 'authenticated') return;
      setError(null);
      try {
        if (allowServerSync) {
          // Server re-verifies with the payment provider, recovering a lost webhook.
          try {
            await syncBilling(accessToken);
          } catch (err) {
            if (err instanceof BillingApiError && err.status === 401) return;
            // Continue with the read check; the webhook may already have applied it.
          }
        }
        const verified = await verifyOnce();
        if (verified) {
          setPhase('verified');
          clearPendingCreditPurchase();
          return;
        }
        attemptRef.current += 1;
        if (attemptRef.current < 8) {
          setPhase('checking');
          timerRef.current = window.setTimeout(() => {
            void check(false);
          }, 2500);
        } else {
          setPhase('unverified');
        }
      } catch (err) {
        attemptRef.current += 1;
        if (attemptRef.current >= 6) {
          setPhase('unverified');
          setError(
            err instanceof Error
              ? err.message
              : 'We could not verify the purchase yet.'
          );
        } else {
          timerRef.current = window.setTimeout(() => {
            void check(false);
          }, 2500);
        }
      }
    },
    [accessToken, context, status, verifyOnce]
  );

  useEffect(() => {
    if (!context || status !== 'authenticated' || !accessToken) return;
    attemptRef.current = 0;
    setPhase('checking');
    void check(true);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, status, context?.resumeJob, context?.project]);

  if (!context || phase === 'idle') return null;

  return (
    <div className="relative z-20 mx-auto mt-6 w-full max-w-[1120px] px-4 sm:px-8">
      <div
        role="status"
        aria-live="polite"
        className="flex flex-col gap-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-4 shadow-[var(--color-shadow-card)] sm:flex-row sm:items-center sm:justify-between sm:p-5"
      >
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-[var(--color-accent)]"
          >
            {phase === 'checking' ? (
              <Loader2 className="h-5 w-5 animate-spin" strokeWidth={2} />
            ) : phase === 'verified' ? (
              <CheckCircle2 className="h-5 w-5" strokeWidth={2} />
            ) : (
              <RefreshCw className="h-5 w-5" strokeWidth={2} />
            )}
          </span>
          <div>
            <p className="text-[14px] font-medium text-[var(--color-text-primary)]">
              {phase === 'verified'
                ? 'Credits added successfully'
                : phase === 'checking'
                  ? 'Confirming your credit purchase…'
                  : 'We could not verify the purchase yet'}
            </p>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--color-text-muted)]">
              {phase === 'verified'
                ? 'Your saved work is ready. Resume the job when you want to continue.'
                : phase === 'checking'
                  ? 'Waiting for the payment provider to confirm the credits. This page updates automatically.'
                  : error ??
                    'If you completed payment, wait a moment and check again. No credits are shown until the server confirms them.'}
            </p>
          </div>
        </div>

        {phase === 'verified' && (
          <MavlyButton
            variant="primary"
            size="md"
            onClick={() =>
              onResumeWork(context.resumeJob, context.project)
            }
          >
            Resume Work
          </MavlyButton>
        )}
        {phase === 'unverified' && (
          <MavlyButton
            variant="secondary"
            size="md"
            onClick={() => {
              attemptRef.current = 0;
              setPhase('checking');
              void check(true);
            }}
          >
            <RefreshCw className="h-4 w-4" strokeWidth={1.9} />
            <span>Check again</span>
          </MavlyButton>
        )}
      </div>
    </div>
  );
};
