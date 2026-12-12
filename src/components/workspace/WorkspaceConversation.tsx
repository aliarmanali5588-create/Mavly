import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { ChatStatus, UIMessage } from 'ai';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Folder,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { AgentChat } from '../agent-elements/agent-chat';
import { Markdown } from '../agent-elements/markdown';
import { SpiralLoader } from '../agent-elements/spiral-loader';
import { TextShimmer } from '../agent-elements/text-shimmer';
import type { AgentBridgeSnapshot } from '../../services/totalumApi';
import {
  formatTotalumStage,
  isTotalumRunActive,
} from './totalumMessageAdapter';
import {
  COLOR_PALETTE_PRESETS,
  SITE_STRUCTURE_NODES,
  type ColorPalettePreset,
  type PreviewPageId,
  type WorkspaceMessage,
} from './workspaceData';
import {
  TotalumBuildTimelineCard,
  type LiveBuildTimelineState,
} from './TotalumBuildTimelineCard';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

const EmptyInputSlot: React.FC = () => null;

interface WorkspaceConversationProps {
  messages: WorkspaceMessage[];
  selectedPalette: ColorPalettePreset;
  onSelectPalette: (palette: ColorPalettePreset) => void;
  activePreviewPage: PreviewPageId;
  onSelectPreviewPage: (page: PreviewPageId) => void;
  isLiveProject?: boolean;
  uiMessages?: UIMessage[];
  chatStatus?: ChatStatus;
  liveSnapshot?: AgentBridgeSnapshot | null;
  sseConnectionState?: 'connecting' | 'connected' | 'reconnecting' | 'closed';
  liveTimelineState?: LiveBuildTimelineState | null;
  onRefreshLiveStatus?: () => void;
  onResumeLivePolling?: () => void;
  onNavigateLogin?: () => void;
  onOpenSampleWorkspace?: () => void;
}

export const WorkspaceConversation: React.FC<WorkspaceConversationProps> = ({
  messages,
  selectedPalette,
  onSelectPalette,
  activePreviewPage,
  onSelectPreviewPage,
  isLiveProject = false,
  uiMessages = [],
  chatStatus = 'ready',
  liveSnapshot = null,
  sseConnectionState = 'closed',
  liveTimelineState = null,
  onRefreshLiveStatus,
  onResumeLivePolling,
  onNavigateLogin,
  onOpenSampleWorkspace,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const prevCountRef = useRef(messages.length);
  const [expandedPages, setExpandedPages] = useState<Record<string, boolean>>({
    home: true,
    about: false,
    services: false,
    contact: false,
  });

  // Scroll to bottom only when a new message is appended in sample mode
  useEffect(() => {
    if (
      !isLiveProject &&
      messages.length > prevCountRef.current &&
      scrollContainerRef.current
    ) {
      const container = scrollContainerRef.current;
      container.scrollTo({
        top: container.scrollHeight,
        behavior: shouldReduceMotion ? 'auto' : 'smooth',
      });
    }
    prevCountRef.current = messages.length;
  }, [isLiveProject, messages.length, shouldReduceMotion]);

  const currentPaletteIndex = Math.max(
    0,
    COLOR_PALETTE_PRESETS.findIndex((p) => p.id === selectedPalette.id)
  );

  const handleCyclePalette = (delta: number) => {
    const nextIdx =
      (currentPaletteIndex + delta + COLOR_PALETTE_PRESETS.length) %
      COLOR_PALETTE_PRESETS.length;
    onSelectPalette(COLOR_PALETTE_PRESETS[nextIdx]);
  };

  const toggleNode = (id: string) => {
    setExpandedPages((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const agentError = useMemo(() => {
    const errText =
      liveSnapshot?.failure ||
      liveSnapshot?.errorMessage ||
      liveTimelineState?.buildError ||
      null;
    return errText ? new Error(errText) : undefined;
  }, [
    liveSnapshot?.failure,
    liveSnapshot?.errorMessage,
    liveTimelineState?.buildError,
  ]);

  const showTimelineCard = Boolean(
    liveTimelineState &&
      (liveTimelineState.secretsNeeded.length > 0 ||
        liveTimelineState.pollError ||
        (liveTimelineState.retryInSeconds !== null &&
          liveTimelineState.retryInSeconds > 0) ||
        liveTimelineState.pollingTimedOut)
  );

  if (isLiveProject) {
    const runActive = isTotalumRunActive(liveSnapshot?.state);
    const stageLabel = formatTotalumStage(
      liveSnapshot?.stage ?? liveTimelineState?.stage
    );

    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Live Totalum Stage & Connection Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-2">
            {runActive ? (
              <>
                <SpiralLoader size={14} />
                <TextShimmer
                  as="span"
                  duration={1.4}
                  className="truncate text-[12px] font-medium"
                >
                  {stageLabel}
                </TextShimmer>
              </>
            ) : (
              <span className="truncate text-[12px] font-medium text-[var(--color-text-secondary)]">
                {stageLabel}
              </span>
            )}
            {sseConnectionState === 'reconnecting' && (
              <span className="rounded bg-[var(--color-warning-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-warning)]">
                Reconnecting
              </span>
            )}
            {typeof liveSnapshot?.creditsSpent === 'number' && (
              <span className="text-[11px] text-[var(--color-text-muted)] tabular-nums">
                · {liveSnapshot.creditsSpent} credits
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => onRefreshLiveStatus?.()}
            title="Sync build status"
            aria-label="Sync build status"
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)]"
          >
            <RefreshCw className="h-3 w-3" strokeWidth={1.85} />
            <span>Sync</span>
          </button>
        </div>

        {/* Official AgentChat Message Stream */}
        <AgentChat
          messages={uiMessages}
          status={chatStatus}
          error={agentError}
          onSend={() => {
            // Submission handled by locked WorkspaceComposer below
          }}
          onStop={() => {
            // Totalum vcaas does not expose a cancel endpoint; no-op
          }}
          slots={{ InputBar: EmptyInputSlot }}
          showCopyToolbar={true}
          enableImagePreview={true}
          className="min-h-0 flex-1 bg-transparent"
          classNames={{
            root: 'min-h-0 flex-1',
            userMessage:
              'rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-primary)]',
            inputBar: 'hidden',
          }}
        />

        {/* Actionable Notices (Auth, Secrets, Rate Limit) */}
        {showTimelineCard && liveTimelineState && (
          <div className="shrink-0 border-t border-[var(--color-divider)] px-3 py-2.5 max-h-[220px] overflow-y-auto">
            <TotalumBuildTimelineCard
              state={liveTimelineState}
              onRefreshStatus={() => onRefreshLiveStatus?.()}
              onResumePolling={() => onResumeLivePolling?.()}
              onNavigateLogin={onNavigateLogin}
              onOpenSampleWorkspace={onOpenSampleWorkspace}
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={scrollContainerRef}
      className="flex-1 overflow-y-auto overscroll-y-contain px-4 py-5 space-y-5"
    >
      {messages.map((msg) => {
        if (msg.role === 'user') {
          return (
            <motion.div
              key={msg.id}
              initial={shouldReduceMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.24, ease: easeMinimal }}
              className="flex flex-col items-end"
            >
              <div className="max-w-[92%] rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-4 py-3 text-[13.5px] leading-[1.55] text-[var(--color-text-primary)]">
                <p>{msg.content}</p>
                {msg.attachmentName && (
                  <span className="mt-2 inline-block rounded-md border border-[var(--color-divider)] bg-[var(--color-surface-elevated)] px-2 py-0.5 text-[11.5px] text-[var(--color-accent)]">
                    Attached: {msg.attachmentName}
                  </span>
                )}
              </div>
              <span className="mt-1 px-1 text-[11px] text-[var(--color-text-muted)]">
                {msg.timestamp}
              </span>
            </motion.div>
          );
        }

        return (
          <motion.div
            key={msg.id}
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.26, ease: easeMinimal }}
            className="space-y-4"
          >
            {/* Mavly Assistant Identity + Response */}
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-accent-tint)] text-[var(--color-accent)]">
                <Sparkles className="h-3.5 w-3.5" strokeWidth={1.85} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">
                    Mavly Assistant
                  </span>
                  <span className="rounded border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--color-text-muted)]">
                    {msg.timestamp}
                  </span>
                </div>
                <div className="mt-1.5 text-[13.5px] leading-[1.6] text-[var(--color-text-secondary)]">
                  <Markdown content={msg.content} />
                </div>
                {msg.isDemoResponse && (
                  <p className="mt-1.5 text-[11.5px] text-[var(--color-text-muted)]">
                    Demo assistant reply · Live AI generation is not connected
                    in this frontend prototype.
                  </p>
                )}
              </div>
            </div>

            {/* Embedded Visual Direction Cards (Initial Assistant Response) */}
            {msg.includesVisualDirection && (
              <div className="space-y-3.5 pl-0 sm:pl-9">
                {/* C. Color Palette Visualization */}
                <section
                  aria-label="Color palette visualization"
                  className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">
                        Color Palette
                      </h3>
                      <p className="text-[11.5px] text-[var(--color-text-muted)]">
                        {selectedPalette.name} · {currentPaletteIndex + 1} of{' '}
                        {COLOR_PALETTE_PRESETS.length}
                      </p>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleCyclePalette(-1)}
                        aria-label="Previous color palette"
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-accent)]/50 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCyclePalette(1)}
                        aria-label="Next color palette"
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-accent)]/50 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Large Palette Preview Strip */}
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={selectedPalette.id}
                      initial={shouldReduceMotion ? false : { opacity: 0.5 }}
                      animate={{ opacity: 1 }}
                      exit={shouldReduceMotion ? undefined : { opacity: 0.5 }}
                      transition={{ duration: 0.18, ease: easeMinimal }}
                      className="mt-3"
                    >
                      <div className="flex h-10 w-full overflow-hidden rounded-lg border border-[var(--color-border)]">
                        {selectedPalette.swatches.map((swatch) => (
                          <div
                            key={`${selectedPalette.id}-bar-${swatch.label}`}
                            className="flex-1"
                            style={{ backgroundColor: swatch.hex }}
                            title={`${swatch.label}: ${swatch.hex}`}
                          />
                        ))}
                      </div>

                      {/* Individual Color Swatches + Hex Labels */}
                      <div className="mt-3 grid grid-cols-5 gap-1.5">
                        {selectedPalette.swatches.map((swatch) => (
                          <div
                            key={`${selectedPalette.id}-swatch-${swatch.label}`}
                            className="min-w-0 text-center"
                          >
                            <div
                              className="mx-auto h-6 w-full rounded-md border border-[var(--color-border-strong)]"
                              style={{ backgroundColor: swatch.hex }}
                            />
                            <p className="mt-1 truncate text-[10px] font-medium text-[var(--color-text-secondary)]">
                              {swatch.label}
                            </p>
                            <p className="truncate font-mono text-[9.5px] text-[var(--color-text-muted)]">
                              {swatch.hex}
                            </p>
                          </div>
                        ))}
                      </div>
                    </motion.div>
                  </AnimatePresence>
                </section>

                {/* D. Site Structure Hierarchy */}
                <section
                  aria-label="Site structure"
                  className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-divider)] pb-2.5">
                    <h3 className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">
                      Site Structure
                    </h3>
                    <span className="text-[11px] text-[var(--color-text-muted)]">
                      4 pages · Preview
                    </span>
                  </div>

                  <div className="mt-2 divide-y divide-[var(--color-divider)]">
                    {SITE_STRUCTURE_NODES.map((node) => {
                      const isExpanded = Boolean(expandedPages[node.id]);
                      const isCurrentPage = activePreviewPage === node.id;

                      return (
                        <div key={node.id} className="py-1.5 first:pt-1 last:pb-0">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() => toggleNode(node.id)}
                              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1 text-left text-[12.5px] font-medium text-[var(--color-text-primary)] transition-colors hover:text-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)]" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)]" />
                              )}
                              <Folder
                                className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]"
                                strokeWidth={1.8}
                              />
                              <span className="truncate">{node.title}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => onSelectPreviewPage(node.id)}
                              className={`cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                                isCurrentPage
                                  ? 'bg-[var(--color-accent-tint)] text-[var(--color-accent)]'
                                  : 'text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
                              }`}
                            >
                              {isCurrentPage ? 'Viewing' : 'Preview'}
                            </button>
                          </div>

                          <AnimatePresence initial={false}>
                            {isExpanded && (
                              <motion.ul
                                initial={
                                  shouldReduceMotion
                                    ? false
                                    : { height: 0, opacity: 0 }
                                }
                                animate={{ height: 'auto', opacity: 1 }}
                                exit={
                                  shouldReduceMotion
                                    ? undefined
                                    : { height: 0, opacity: 0 }
                                }
                                transition={{ duration: 0.2, ease: easeMinimal }}
                                className="overflow-hidden pl-6 pt-1 space-y-1"
                              >
                                {node.sections.map((sectionName) => (
                                  <li
                                    key={sectionName}
                                    className="flex items-center gap-2 py-0.5 text-[12px] text-[var(--color-text-secondary)]"
                                  >
                                    <FileText
                                      className="h-3 w-3 shrink-0 text-[var(--color-text-muted)]"
                                      strokeWidth={1.75}
                                    />
                                    <span>{sectionName}</span>
                                  </li>
                                ))}
                              </motion.ul>
                            )}
                          </AnimatePresence>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </div>
            )}
          </motion.div>
        );
      })}
    </div>
  );
};
