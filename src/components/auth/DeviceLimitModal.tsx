import React from 'react';
import { ShieldAlert, X } from 'lucide-react';
import { MavlyButton } from '../MavlyButton';
import { MavlyLogo } from '../MavlyLogo';
import {
  supportDestinationIsExternal,
  supportDestinationUrl,
} from '../../lib/supportDestination';

interface DeviceLimitModalProps {
  open: boolean;
  onClose: () => void;
  accountCount?: number;
  maxAccounts?: number;
}

export const DeviceLimitModal: React.FC<DeviceLimitModalProps> = ({
  open,
  onClose,
}) => {
  if (!open) return null;

  const openSupport = () => {
    if (supportDestinationIsExternal) {
      window.open(supportDestinationUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    window.location.assign(supportDestinationUrl);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="device-limit-modal-title"
      aria-describedby="device-limit-modal-description"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-scrim)] px-4 py-8 backdrop-blur-[2px]"
    >
      <div className="relative w-full max-w-[440px] rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 text-center shadow-[var(--color-shadow-popover)] sm:p-8">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close warning dialog"
          className="absolute right-4 top-4 flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex justify-center">
          <MavlyLogo size="auth" />
        </div>

        <span className="mx-auto mt-6 flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning)]">
          <ShieldAlert className="h-6 w-6" strokeWidth={1.85} />
        </span>

        <h2
          id="device-limit-modal-title"
          className="mt-5 text-[20px] font-semibold leading-[1.25] tracking-[-0.02em] text-[var(--color-text-primary)]"
        >
          Too Many Accounts on This Device
        </h2>

        <p
          id="device-limit-modal-description"
          className="mt-2.5 text-[13.5px] leading-[1.6] text-[var(--color-text-secondary)]"
        >
          You&apos;ve reached the maximum of 2 accounts allowed per device.
          Creating multiple accounts to abuse Mavly&apos;s services may result
          in account suspension. Contact support if you believe this is a
          mistake.
        </p>

        <div className="mt-6 space-y-2.5">
          <MavlyButton
            type="button"
            variant="primary"
            size="lg"
            fullWidth
            onClick={openSupport}
          >
            Contact Support
          </MavlyButton>
          <MavlyButton
            type="button"
            variant="secondary"
            size="md"
            fullWidth
            onClick={onClose}
          >
            Back to Sign In
          </MavlyButton>
        </div>
      </div>
    </div>
  );
};
