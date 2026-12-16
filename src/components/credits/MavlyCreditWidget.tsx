import React from 'react';
import { ArrowUpRight } from 'lucide-react';
import mavlyCreditForestUrl from '../../../Mavly-Credit-Forest.svg';

interface MavlyCreditEmblemProps {
  sizeClassName?: string;
  alt?: string;
  decorative?: boolean;
  className?: string;
}

/**
 * Renders the canonical Mavly-Credit-Forest.svg emblem with strict 1:1
 * proportions and zero stretching or cropping. The identical asset is used
 * in both light and dark themes.
 */
export const MavlyCreditEmblem: React.FC<MavlyCreditEmblemProps> = ({
  sizeClassName = 'h-7 w-7',
  alt = 'Mavly Credits',
  decorative = true,
  className = '',
}) => {
  return (
    <img
      src={mavlyCreditForestUrl}
      alt={decorative ? '' : alt}
      aria-hidden={decorative ? true : undefined}
      draggable={false}
      decoding="async"
      className={`aspect-square shrink-0 select-none object-contain ${sizeClassName} ${className}`.trim()}
    />
  );
};

interface MavlyCreditCardProps {
  remaining?: number;
  used?: number;
  total?: number;
  planName?: string;
  note?: string;
  isActive?: boolean;
  variant?: 'sidebar' | 'popover';
  /** True when the values come from the verified server ledger. */
  isLive?: boolean;
  /** True while the initial balance request is in flight. */
  isLoading?: boolean;
  /** True when a settlement is still pending confirmation. */
  pending?: boolean;
  subscriptionCredits?: number;
  adminPlanCredits?: number;
  purchasedCredits?: number;
  /** Referral rewards included in the purchased bucket (display only). */
  referralCredits?: number;
  onOpenCredits: () => void;
  onUpgrade: () => void;
}

/**
 * Shared Credit Balance & Usage widget reused across the Dashboard Sidebar
 * (desktop expanded & mobile drawer) and Workspace credit panel.
 */
export const MavlyCreditCard: React.FC<MavlyCreditCardProps> = ({
  remaining = 0,
  total = 0,
  planName = 'No plan',
  note = 'Loading balance',
  isActive = false,
  variant = 'sidebar',
  isLive = false,
  isLoading = false,
  pending = false,
  subscriptionCredits = 0,
  adminPlanCredits = 0,
  purchasedCredits = 0,
  referralCredits = 0,
  onOpenCredits,
  onUpgrade,
}) => {
  const safeTotal = total > 0 ? total : 1;
  const creditsPercent = isLive
    ? Math.min(
        100,
        Math.max(0, Math.round((remaining / safeTotal) * 100))
      )
    : 0;

  const isPopover = variant === 'popover';

  return (
    <div
      className={`rounded-xl border p-3 transition-colors duration-150 ${
        isActive
          ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)]'
          : isPopover
            ? 'border-[var(--color-border)] bg-[var(--color-surface-subtle)]'
            : 'border-[var(--color-border)] bg-[var(--color-background)] hover:border-[var(--color-accent)]/45'
      }`}
    >
      <button
        type="button"
        aria-current={isActive ? 'page' : undefined}
        onClick={onOpenCredits}
        className="group/credit-summary block w-full cursor-pointer rounded-md text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
      >
        {/* Top Row: Official Obsidian SVG Emblem + Title + Sample Tag */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-1">
              <MavlyCreditEmblem sizeClassName="h-full w-full" decorative />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[12.5px] font-semibold leading-tight text-[var(--color-text-primary)] transition-colors group-hover/credit-summary:text-[var(--color-accent)]">
                  Credits
                </span>
                <ArrowUpRight
                  className="h-3 w-3 shrink-0 text-[var(--color-text-muted)] opacity-0 transition-opacity duration-150 group-hover/credit-summary:opacity-100"
                  strokeWidth={2}
                />
              </div>
              <p className="truncate text-[10.5px] leading-tight text-[var(--color-text-muted)]">
                {note}
              </p>
            </div>
          </div>

          <span className="shrink-0 rounded-md bg-[var(--color-accent-tint)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--color-accent)]">
            {!isLive ? (isLoading || note === 'Loading balance' ? 'Loading' : 'Offline') : pending ? 'Pending' : 'Live'}
          </span>
        </div>

        {/* Dynamic Numeric Balance + Availability Percentage */}
        <div className="mt-2.5 flex items-baseline justify-between gap-2 tabular-nums">
          <span className="text-[16px] font-semibold leading-none text-[var(--color-text-primary)]">
            {isLive ? remaining : '—'}{' '}
            <span className="text-[12px] font-normal text-[var(--color-text-muted)]">
              / {isLive ? total : '—'}
            </span>
          </span>
          <span className="text-[11px] font-medium text-[var(--color-text-muted)]">
            {isLive
              ? `${creditsPercent}% available`
              : isLoading || note === 'Loading balance'
                ? 'Loading...'
                : 'Balance unavailable'}
          </span>
        </div>

        {/* Usage Progress Bar */}
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-accent-tint)]">
          <div
            className="h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-300"
            style={{ width: `${creditsPercent}%` }}
          />
        </div>

        {isLive && (
          <div className="mt-2 flex items-center justify-between gap-2 text-[10.5px] tabular-nums text-[var(--color-text-muted)]">
            <span>Sub {subscriptionCredits}</span>
            <span>Admin {adminPlanCredits}</span>
            <span>Bought {purchasedCredits}</span>
            {referralCredits > 0 && <span>Referral {referralCredits}</span>}
          </div>
        )}
      </button>

      {/* Plan Info + Upgrade Navigation */}
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--color-divider)] pt-2.5">
        <span className="truncate text-[11.5px] font-medium text-[var(--color-text-secondary)]">
          {planName}
        </span>
        <button
          type="button"
          onClick={onUpgrade}
          className="cursor-pointer rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-elevated)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-text-primary)] transition-colors duration-150 hover:border-[var(--color-accent)] hover:text-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/30 whitespace-nowrap shrink-0"
        >
          Upgrade
        </button>
      </div>
    </div>
  );
};

interface MavlyCreditCompactTileProps {
  remaining?: number;
  total?: number;
  isActive?: boolean;
  isLive?: boolean;
  onClick: () => void;
}

/**
 * Compact collapsed rail tile displaying the canonical Mavly Credit emblem
 * and live remaining balance with an accessible hover/focus tooltip.
 */
export const MavlyCreditCompactTile: React.FC<MavlyCreditCompactTileProps> = ({
  remaining = 0,
  total = 0,
  isActive = false,
  isLive = false,
  onClick,
}) => {
  return (
    <div className="group/credits relative flex justify-center">
      <button
        type="button"
        aria-current={isActive ? 'page' : undefined}
        onClick={onClick}
        aria-label={
          isLive
            ? `Credits: ${remaining} of ${total} available`
            : 'Credits: balance is loading'
        }
        className={`flex h-12 w-full cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
          isActive
            ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint)] text-[var(--color-text-primary)]'
            : 'border-[var(--color-divider)] bg-[var(--color-background)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)]'
        }`}
      >
        <MavlyCreditEmblem sizeClassName="h-[18px] w-[18px]" decorative />
        <span className="text-[10px] font-semibold leading-none tabular-nums">
          {isLive ? remaining : '—'}
        </span>
      </button>
      <span
        role="tooltip"
        className="pointer-events-none absolute left-full top-1/2 z-50 ml-2.5 -translate-y-1/2 whitespace-nowrap rounded-md bg-[var(--color-text-primary)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-background)] opacity-0 transition-opacity duration-150 group-hover/credits:opacity-100 group-focus-within/credits:opacity-100"
      >
        {isLive ? `Credits: ${remaining}/${total}` : 'Credits: loading'}
      </span>
    </div>
  );
};
