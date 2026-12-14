import React from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { RefreshCw } from 'lucide-react';
import { SpiralLoader } from '../agent-elements/spiral-loader';
import { TextShimmer } from '../agent-elements/text-shimmer';

interface WorkspaceAgentStatusBarProps {
  stageLabel: string;
  runActive: boolean;
  sseConnectionState?: 'connecting' | 'connected' | 'reconnecting' | 'closed';
  creditsSpent?: number | null;
  onRefresh?: () => void;
}

/**
 * Compact agent activity row shown directly above the Ask Mavly composer.
 * It reuses the existing spiral spinner and stage label. It adds no card or
 * background of its own, so it reads as part of the composer area.
 */
export const WorkspaceAgentStatusBar: React.FC<
  WorkspaceAgentStatusBarProps
> = ({
  stageLabel,
  runActive,
  sseConnectionState = 'closed',
  creditsSpent = null,
  onRefresh,
}) => {
  const shouldReduceMotion = useReducedMotion();

  return (
    <div
      className="flex shrink-0 items-center justify-between gap-2 px-3 pb-1.5 pt-2.5 sm:px-3.5"
      aria-live="polite"
    >
      <div className="flex min-w-0 items-center gap-2">
        {runActive && <SpiralLoader size={14} />}
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={stageLabel}
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={shouldReduceMotion ? undefined : { opacity: 0 }}
            transition={{ duration: shouldReduceMotion ? 0 : 0.15 }}
            className="min-w-0 truncate"
          >
            {runActive ? (
              <TextShimmer
                as="span"
                duration={1.4}
                className="text-[12px] font-medium"
              >
                {stageLabel}
              </TextShimmer>
            ) : (
              <span className="text-[12px] font-medium text-[var(--color-text-secondary)]">
                {stageLabel}
              </span>
            )}
          </motion.span>
        </AnimatePresence>
        {sseConnectionState === 'reconnecting' && (
          <span className="shrink-0 rounded bg-[var(--color-warning-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-warning)]">
            Reconnecting
          </span>
        )}
        {typeof creditsSpent === 'number' && (
          <span className="shrink-0 text-[11px] tabular-nums text-[var(--color-text-muted)]">
            · {creditsSpent} credits
          </span>
        )}
      </div>

      <button
        type="button"
        onClick={onRefresh}
        title="Sync build status"
        aria-label="Sync build status"
        className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
      >
        <RefreshCw className="h-3 w-3" strokeWidth={1.85} />
        <span>Sync</span>
      </button>
    </div>
  );
};
