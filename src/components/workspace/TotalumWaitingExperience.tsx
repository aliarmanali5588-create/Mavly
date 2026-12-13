import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { AgentBridgeSnapshot } from '../../services/totalumApi';

/**
 * TotalumWaitingExperience
 *
 * A standalone, additive waiting surface for Mavly's Workspace. It renders only
 * while a real submitted Totalum run is still queued / provisioning / starting,
 * and it reads exclusively from the snapshot the existing SSE bridge already
 * produces. It owns no subscription, no polling loop and no status machine of
 * its own: every label below is derived from `snapshot.state` / `snapshot.stage`.
 */

const WAITING_STATES = new Set([
  'queued',
  'init',
  'provisioning',
  'sandbox',
  'starting',
]);
/**
 * Stages that represent real agent activity. Pre-activity stages (queued,
 * provisioning, sandbox, starting) are deliberately absent: they are waiting
 * states even though the backend reports them as "active".
 */
const REAL_ACTIVITY_STATES = new Set([
  'thinking',
  'working',
  'running',
  'build',
  'deploy',
  'fixing',
  'wrapping-up',
  'entry-page',
  'finishing',
]);

const COPY_BY_STATE: Record<string, { label: string; detail: string }> = {
  queued: {
    label: 'Waiting for your AI agent...',
    detail: 'Your prompt is in the queue. Nothing is running yet.',
  },
  provisioning: {
    label: 'Preparing your development environment...',
    detail: 'Totalum is provisioning the sandbox for this run.',
  },
  starting: {
    label: 'Starting your AI agent...',
    detail: 'The agent is attaching to the run.',
  },
};

function normalize(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function resolveWaitingCopy(snapshot: AgentBridgeSnapshot | null): {
  state: string;
  label: string;
  detail: string;
} {
  const state = normalize(snapshot?.state) || 'queued';
  // Stage refines the message only while the run is still pre-activity.
  const stage = normalize(snapshot?.stage);
  const effective = WAITING_STATES.has(stage) ? stage : state;
  const copy = COPY_BY_STATE[effective] ?? COPY_BY_STATE.queued!;
  return { state: effective, ...copy };
}

/** Real activity = anything the agent has actually produced or reported. */
function hasRealActivity(snapshot: AgentBridgeSnapshot | null): boolean {
  if (!snapshot) return false;
  if (snapshot.failure || snapshot.errorMessage) return true;
  if (snapshot.steps.length > 0) return true;
  if (snapshot.files.length > 0) return true;
  if (snapshot.realtimeConversation.length > 0) return true;
  if (snapshot.build && typeof snapshot.build.ok === 'boolean') return true;
  if (snapshot.previewAt) return true;
  return REAL_ACTIVITY_STATES.has(normalize(snapshot.stage));
}

export interface TotalumWaitingExperienceProps {
  snapshot: AgentBridgeSnapshot | null;
  /** True between submitting a prompt and the first snapshot arriving. */
  isSubmitting?: boolean;
  className?: string;
}

export const TotalumWaitingExperience: React.FC<TotalumWaitingExperienceProps> = ({
  snapshot,
  isSubmitting = false,
  className,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const state = normalize(snapshot?.state);
  const stage = normalize(snapshot?.stage);

  const isWaitingRun =
    WAITING_STATES.has(state) || WAITING_STATES.has(stage) || isSubmitting;
  const visible = isWaitingRun && !hasRealActivity(snapshot);

  // Keep the last real copy while fading out so the exit never flashes empty.
  const [rendered, setRendered] = useState(() => resolveWaitingCopy(snapshot));
  const lastCopyRef = useRef(rendered);
  if (visible) {
    const next = resolveWaitingCopy(snapshot);
    if (next.state !== lastCopyRef.current.state) {
      lastCopyRef.current = next;
      setRendered(next);
    }
  }

  useEffect(() => {
    if (!visible) return;
    const next = resolveWaitingCopy(snapshot);
    if (next.state !== lastCopyRef.current.state) {
      lastCopyRef.current = next;
      setRendered(next);
    }
  }, [visible, snapshot]);

  return (
    <AnimatePresence initial={false}>
      {visible && (
        <motion.div
          key="totalum-waiting-experience"
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={shouldReduceMotion ? undefined : { opacity: 0 }}
          transition={{ duration: shouldReduceMotion ? 0 : 0.28, ease: 'easeOut' }}
          aria-live="polite"
          aria-busy="true"
          className={[
            'flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-6 py-8 text-center',
            'bg-transparent text-[var(--color-text-primary)]',
            className ?? '',
          ].join(' ')}
        >
          <WaitingMark reducedMotion={Boolean(shouldReduceMotion)} />

          <div className="flex flex-col items-center gap-1.5">
            <AnimatePresence mode="wait" initial={false}>
              <motion.p
                key={rendered.state}
                initial={shouldReduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                transition={{ duration: shouldReduceMotion ? 0 : 0.2, ease: 'easeOut' }}
                className="text-[13.5px] font-medium leading-snug text-[var(--color-text-primary)]"
              >
                {rendered.label}
              </motion.p>
            </AnimatePresence>
            <p className="max-w-[34ch] text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">
              {rendered.detail}
            </p>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

/**
 * Restrained looping mark: two counter-rotating arcs with a slow opacity
 * breathe. Purely decorative — it conveys no progress and advances no stage.
 */
const WaitingMark: React.FC<{ reducedMotion: boolean }> = ({ reducedMotion }) => (
  <div
    aria-hidden="true"
    className="relative h-11 w-11 shrink-0"
    style={{ contain: 'layout paint' }}
  >
    <motion.span
      className="absolute inset-0 rounded-full border border-[var(--color-border-strong)]"
      animate={reducedMotion ? undefined : { opacity: [0.35, 0.7, 0.35] }}
      transition={
        reducedMotion
          ? undefined
          : { duration: 3.6, repeat: Infinity, ease: 'easeInOut' }
      }
    />
    <motion.span
      className="absolute inset-[3px] rounded-full border border-transparent border-t-[var(--color-accent)]"
      animate={reducedMotion ? undefined : { rotate: 360 }}
      transition={
        reducedMotion
          ? undefined
          : { duration: 5.2, repeat: Infinity, ease: 'linear' }
      }
    />
    <motion.span
      className="absolute inset-[10px] rounded-full bg-[var(--color-accent-tint)]"
      animate={reducedMotion ? undefined : { opacity: [0.5, 0.9, 0.5] }}
      transition={
        reducedMotion
          ? undefined
          : { duration: 3.6, repeat: Infinity, ease: 'easeInOut' }
      }
    />
  </div>
);

export default TotalumWaitingExperience;