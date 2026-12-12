import React, { useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertTriangle, X } from 'lucide-react';
import { MavlyButton } from '../MavlyButton';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

interface ConfirmationDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'neutral' | 'warning' | 'danger';
  demoNotice?: string;
  /** Optional short reason captured inside the existing confirmation UI. */
  reasonField?: {
    value: string;
    onChange: (value: string) => void;
    label?: string;
    placeholder?: string;
    maxLength?: number;
    error?: string | null;
    disabled?: boolean;
  };
  confirmDisabled?: boolean;
  busy?: boolean;
  /** Optional danger-styled inline error shown above the notice. */
  errorMessage?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmationDialog: React.FC<ConfirmationDialogProps> = ({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'neutral',
  demoNotice = 'This action is recorded in the server-side administrative audit trail.',
  reasonField,
  confirmDisabled = false,
  busy = false,
  errorMessage = null,
  onConfirm,
  onCancel,
}) => {
  const shouldReduceMotion = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onCancel]);

  return (
    <AnimatePresence>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
            <motion.div
              initial={shouldReduceMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={shouldReduceMotion ? undefined : { opacity: 0 }}
              transition={{ duration: 0.16, ease: easeMinimal }}
              onClick={onCancel}
              className="fixed inset-0 bg-[var(--color-scrim)]"
            />

          <motion.div
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={shouldReduceMotion ? undefined : { opacity: 0 }}
            transition={{ duration: 0.18, ease: easeMinimal }}
            className="relative z-10 w-full max-w-[440px] max-h-[85dvh] overflow-y-auto overscroll-y-contain rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-5 shadow-[var(--color-shadow-popover)] sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                {tone !== 'neutral' && (
                  <span
                    className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                      tone === 'danger'
                        ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
                        : 'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning)]'
                    }`}
                  >
                    <AlertTriangle className="h-4 w-4" strokeWidth={1.85} />
                  </span>
                )}
                <div>
                  <h2
                    id="admin-confirm-title"
                    className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
                  >
                    {title}
                  </h2>
                  <p className="mt-1.5 text-[13.5px] leading-[1.55] text-[var(--color-text-secondary)]">
                    {description}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onCancel}
                aria-label="Close confirmation dialog"
                className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] transition-colors duration-150 hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                <X className="h-4 w-4" strokeWidth={1.85} />
              </button>
            </div>

            {errorMessage && (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2 text-[12px] leading-[1.45] text-[var(--color-danger)]"
              >
                {errorMessage}
              </div>
            )}

            {reasonField && (
              <div className="mt-4">
                <label
                  htmlFor="admin-confirm-reason"
                  className="block text-[12px] font-medium text-[var(--color-text-primary)]"
                >
                  {reasonField.label ?? 'Suspension reason'}
                </label>
                <textarea
                  id="admin-confirm-reason"
                  value={reasonField.value}
                  onChange={(event) => reasonField.onChange(event.target.value)}
                  placeholder={
                    reasonField.placeholder ??
                    'Explain why this account is being suspended.'
                  }
                  maxLength={reasonField.maxLength ?? 500}
                  disabled={reasonField.disabled || busy}
                  rows={3}
                  className="mt-1.5 w-full resize-none rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[13px] leading-[1.5] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/20 disabled:opacity-70"
                />
                <div className="mt-1 flex items-center justify-between gap-3 text-[11px] text-[var(--color-text-muted)]">
                  <span>
                    {reasonField.error ? (
                      <span className="text-[var(--color-danger)]">
                        {reasonField.error}
                      </span>
                    ) : (
                      'This reason is shown to the account holder.'
                    )}
                  </span>
                  <span className="tabular-nums">
                    {reasonField.value.length}/{reasonField.maxLength ?? 500}
                  </span>
                </div>
              </div>
            )}

            <p className="mt-4 rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3 py-2 text-[12px] leading-[1.45] text-[var(--color-text-muted)]">
              {demoNotice}
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5">
              <MavlyButton
                variant="secondary"
                size="sm"
                onClick={onCancel}
                disabled={busy}
              >
                {cancelLabel}
              </MavlyButton>
              {tone === 'danger' ? (
                <button
                  type="button"
                  onClick={onConfirm}
                  disabled={confirmDisabled || busy}
                  className="inline-flex h-[36px] cursor-pointer items-center justify-center rounded-lg border border-[#B91C1C] bg-[#B91C1C] px-3.5 text-[13px] font-medium text-[#FFFFFF] whitespace-nowrap shrink-0 transition-colors duration-150 hover:bg-[#991B1B] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#B91C1C]/40 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {busy ? 'Working…' : confirmLabel}
                </button>
              ) : (
                <MavlyButton
                  variant="primary"
                  size="sm"
                  onClick={onConfirm}
                  disabled={confirmDisabled || busy}
                >
                  {busy ? 'Working…' : confirmLabel}
                </MavlyButton>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
