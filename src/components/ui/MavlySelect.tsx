import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Check, ChevronDown } from 'lucide-react';

/**
 * Accessible single-select dropdown rendered as a floating overlay.
 *
 * The panel is portalled to document.body and positioned with `position: fixed`,
 * so it never participates in document flow: opening it cannot change the card
 * height or the document scroll height.
 *
 * Scroll-jump prevention (the reason this component exists):
 *   * No `scrollIntoView()` anywhere. The active option is scrolled inside the
 *     panel by setting `panel.scrollTop` directly, which cannot scroll the page.
 *   * Every programmatic focus uses `focus({ preventScroll: true })`.
 *   * Nothing is conditionally rendered in flow, so no layout height changes.
 *
 * Placement: `top` when there is room above the trigger, otherwise `bottom`,
 * then shifted horizontally into the viewport and clamped vertically.
 */

export interface MavlySelectOption {
  value: string;
  label: string;
  /** Right-aligned metadata, e.g. "100 credits". */
  meta?: string;
  /** Trailing price text. */
  trailing?: string;
  badge?: string;
  disabled?: boolean;
}

interface MavlySelectProps {
  value: string;
  options: MavlySelectOption[];
  onChange: (value: string) => void;
  /** Accessible name for the control. */
  label: string;
  className?: string;
  disabled?: boolean;
}

type Placement = 'top' | 'bottom';

const PANEL_MAX_HEIGHT = 280;
const VIEWPORT_MARGIN = 8;
const GAP = 6;

const easeMinimal = [0.16, 1, 0.3, 1] as const;

export const MavlySelect: React.FC<MavlySelectProps> = ({
  value,
  options,
  onChange,
  label,
  className,
  disabled = false,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const listId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() =>
    Math.max(0, options.findIndex((option) => option.value === value))
  );
  const [panelWidth, setPanelWidth] = useState<number | undefined>(undefined);
  const [position, setPosition] = useState<{
    top: number;
    left: number;
    maxHeight: number;
    placement: Placement;
    ready: boolean;
  }>({ top: 0, left: 0, maxHeight: PANEL_MAX_HEIGHT, placement: 'bottom', ready: false });

  const selected = options.find((option) => option.value === value) ?? options[0];
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value)
  );

  useEffect(() => {
    setActiveIndex(selectedIndex);
  }, [selectedIndex]);

  /** Measures the trigger and computes a viewport-safe fixed position. */
  const measure = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;

    const rect = trigger.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;

    const spaceBelow = viewportHeight - rect.bottom - VIEWPORT_MARGIN - GAP;
    const spaceAbove = rect.top - VIEWPORT_MARGIN - GAP;

    // Prefer opening upward when there is room, matching the Lovable reference.
    const placement: Placement = spaceAbove >= spaceBelow ? 'top' : 'bottom';
    const available = placement === 'top' ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(120, Math.min(PANEL_MAX_HEIGHT, available));

    const panelWidth = Math.min(
      rect.width,
      viewportWidth - VIEWPORT_MARGIN * 2
    );
    setPanelWidth(panelWidth);
    let left = rect.left;
    if (left + panelWidth > viewportWidth - VIEWPORT_MARGIN) {
      left = viewportWidth - VIEWPORT_MARGIN - panelWidth;
    }
    if (left < VIEWPORT_MARGIN) left = VIEWPORT_MARGIN;

    let top =
      placement === 'top' ? rect.top - GAP - maxHeight : rect.bottom + GAP;
    top = Math.min(
      Math.max(VIEWPORT_MARGIN, top),
      Math.max(VIEWPORT_MARGIN, viewportHeight - VIEWPORT_MARGIN - maxHeight)
    );

    setPosition({ top, left, maxHeight, placement, ready: true });
  }, []);

  // Measure before paint so the panel never flashes at 0,0.
  useLayoutEffect(() => {
    if (!isOpen) return;
    measure();
  }, [isOpen, measure]);

  // Stay anchored during scroll and resize. Listening in the capture phase
  // catches scrolling in any ancestor without scrolling anything ourselves.
  useEffect(() => {
    if (!isOpen) return;
    const handleViewportChange = () => measure();

    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    return () => {
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [isOpen, measure]);

  const open = useCallback(() => {
    if (disabled) return;
    setActiveIndex(selectedIndex);
    setPosition((prev) => ({ ...prev, ready: false }));
    setIsOpen(true);
  }, [disabled, selectedIndex]);

  const close = useCallback((returnFocus = false) => {
    setIsOpen(false);
    if (returnFocus) {
      // preventScroll is mandatory: a plain focus() can scroll the page.
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, []);

  const commit = useCallback(
    (index: number) => {
      const option = options[index];
      if (!option || option.disabled) return;
      onChange(option.value);
      close(true);
    },
    [close, onChange, options]
  );

  // Outside pointer press closes without touching focus.
  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      close();
    };
    window.addEventListener('pointerdown', handlePointerDown, true);
    return () => window.removeEventListener('pointerdown', handlePointerDown, true);
  }, [isOpen, close]);

  // Keep the active option visible INSIDE the panel only. Writing scrollTop on
  // the panel cannot move the document.
  useEffect(() => {
    if (!isOpen) return;
    const panel = panelRef.current;
    const option = optionRefs.current[activeIndex];
    if (!panel || !option) return;

    const optionTop = option.offsetTop;
    const optionBottom = optionTop + option.offsetHeight;
    if (optionTop < panel.scrollTop) {
      panel.scrollTop = optionTop;
    } else if (optionBottom > panel.scrollTop + panel.clientHeight) {
      panel.scrollTop = optionBottom - panel.clientHeight;
    }
  }, [isOpen, activeIndex]);

  const handleTriggerKeyDown = (event: React.KeyboardEvent) => {
    if (disabled) return;
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Enter' ||
      event.key === ' '
    ) {
      event.preventDefault();
      open();
      return;
    }
    if (event.key === 'Escape' && isOpen) {
      event.preventDefault();
      close(true);
    }
  };

  const handlePanelKeyDown = (event: React.KeyboardEvent) => {
    const lastIndex = options.length - 1;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActiveIndex((index) => {
          let next = index;
          for (let i = 0; i < options.length; i += 1) {
            next = next >= lastIndex ? 0 : next + 1;
            if (!options[next]?.disabled) break;
          }
          return next;
        });
        return;
      case 'ArrowUp':
        event.preventDefault();
        setActiveIndex((index) => {
          let next = index;
          for (let i = 0; i < options.length; i += 1) {
            next = next <= 0 ? lastIndex : next - 1;
            if (!options[next]?.disabled) break;
          }
          return next;
        });
        return;
      case 'Home':
        event.preventDefault();
        setActiveIndex(0);
        return;
      case 'End':
        event.preventDefault();
        setActiveIndex(lastIndex);
        return;
      case 'Enter':
      case ' ':
        event.preventDefault();
        commit(activeIndex);
        return;
      case 'Escape':
        event.preventDefault();
        close(true);
        return;
      case 'Tab':
        close();
        return;
      default:
        return;
    }
  };

  const panel =
    isOpen && typeof document !== 'undefined'
      ? createPortal(
          <AnimatePresence>
            {isOpen && (
              <motion.div
                ref={panelRef}
                key="mavly-select-panel"
                role="listbox"
                id={listId}
                aria-label={label}
                tabIndex={-1}
                onKeyDown={handlePanelKeyDown}
                initial={shouldReduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                transition={{ duration: shouldReduceMotion ? 0 : 0.14, ease: easeMinimal }}
                style={{
                  position: 'fixed',
                  top: position.ready ? position.top : 0,
                  left: position.ready ? position.left : 0,
                  width: position.ready ? panelWidth : undefined,
                  maxHeight: position.maxHeight,
                  overflowY: 'auto',
                  overscrollBehavior: 'contain',
                  opacity: position.ready ? 1 : 0,
                  zIndex: 70,
                }}
                className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-1 shadow-[var(--color-shadow-popover)]"
              >
                {options.map((option, index) => {
                  const isSelected = option.value === value;
                  const isActive = index === activeIndex;
                  return (
                    <button
                      key={option.value}
                      ref={(el) => {
                        optionRefs.current[index] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={option.disabled || undefined}
                      disabled={option.disabled}
                      tabIndex={-1}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => commit(index)}
                      className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors duration-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
                        isSelected
                          ? 'bg-[var(--color-accent-tint)]'
                          : isActive
                            ? 'bg-[var(--color-surface-hover)]'
                            : 'bg-transparent'
                      }`}
                    >
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="truncate text-[13.5px] font-medium text-[var(--color-text-primary)]">
                          {option.label}
                        </span>
                        {option.meta && (
                          <span className="shrink-0 text-[12px] text-[var(--color-text-muted)]">
                            {option.meta}
                          </span>
                        )}
                        {option.badge && (
                          <span className="shrink-0 rounded-md bg-[var(--color-accent-tint)] px-1.5 py-0.5 text-[10px] font-semibold tracking-[0.05em] uppercase text-[var(--color-accent)]">
                            {option.badge}
                          </span>
                        )}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        {option.trailing && (
                          <span className="text-[13px] font-medium tabular-nums text-[var(--color-text-secondary)]">
                            {option.trailing}
                          </span>
                        )}
                        <Check
                          aria-hidden="true"
                          className={`h-3.5 w-3.5 text-[var(--color-accent)] transition-opacity duration-100 ${
                            isSelected ? 'opacity-100' : 'opacity-0'
                          }`}
                          strokeWidth={2.2}
                        />
                      </span>
                    </button>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )
      : null;

  return (
    <div className={className}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={isOpen}
        aria-controls={listId}
        aria-haspopup="listbox"
        aria-label={label}
        disabled={disabled}
        onClick={() => (isOpen ? close(true) : open())}
        onKeyDown={handleTriggerKeyDown}
        className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3.5 py-3 text-left transition-colors duration-150 hover:border-[var(--color-accent)]/55 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate text-[14px] font-medium text-[var(--color-text-primary)]">
            {selected?.label}
          </span>
          {selected?.meta && (
            <span className="shrink-0 text-[12.5px] text-[var(--color-text-muted)]">
              {selected.meta}
            </span>
          )}
          {selected?.badge && (
            <span className="shrink-0 rounded-md bg-[var(--color-accent-tint)] px-1.5 py-0.5 text-[10px] font-semibold tracking-[0.05em] uppercase text-[var(--color-accent)]">
              {selected.badge}
            </span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {selected?.trailing && (
            <span className="text-[14px] font-medium tabular-nums text-[var(--color-text-primary)]">
              {selected.trailing}
            </span>
          )}
          <ChevronDown
            aria-hidden="true"
            className="h-4 w-4 text-[var(--color-text-muted)] transition-transform duration-200"
            style={{ transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}
            strokeWidth={1.9}
          />
        </span>
      </button>

      {panel}
    </div>
  );
};