import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Check, ChevronDown } from 'lucide-react';

/**
 * Accessible single-select dropdown built on Mavly's existing tokens.
 *
 * Keyboard contract (WAI-ARIA listbox pattern):
 *   Enter/Space/ArrowDown opens, ArrowUp/Down move the active option,
 *   Home/End jump, Enter/Space select, Escape closes, Tab leaves.
 */

export interface MavlySelectOption {
  value: string;
  label: string;
  /** Optional right-aligned metadata, e.g. "100 credits". */
  meta?: string;
  /** Optional trailing price text. */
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
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() =>
    Math.max(0, options.findIndex((option) => option.value === value))
  );

  const selected = options.find((option) => option.value === value) ?? options[0];
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value)
  );

  useEffect(() => {
    setActiveIndex(selectedIndex);
  }, [selectedIndex]);

  const open = useCallback(() => {
    if (disabled) return;
    setActiveIndex(selectedIndex);
    setIsOpen(true);
  }, [disabled, selectedIndex]);

  const close = useCallback((returnFocus = false) => {
    setIsOpen(false);
    if (returnFocus) buttonRef.current?.focus();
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

  // Close on an outside pointer press.
  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [isOpen, close]);

  // Keep the active option scrolled into view.
  useEffect(() => {
    if (!isOpen) return;
    optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [isOpen, activeIndex]);

  const handleButtonKeyDown = (event: React.KeyboardEvent) => {
    if (disabled) return;
    switch (event.key) {
      case 'ArrowDown':
      case 'Enter':
      case ' ':
        event.preventDefault();
        open();
        return;
      case 'ArrowUp':
        event.preventDefault();
        open();
        return;
      default:
        return;
    }
  };

  const handleListKeyDown = (event: React.KeyboardEvent) => {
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

  return (
    <div ref={rootRef} className={className}>
      <button
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-expanded={isOpen}
        aria-controls={listId}
        aria-haspopup="listbox"
        aria-label={label}
        disabled={disabled}
        onClick={() => (isOpen ? close(true) : open())}
        onKeyDown={handleButtonKeyDown}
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

      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={shouldReduceMotion ? false : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={shouldReduceMotion ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: shouldReduceMotion ? 0 : 0.16, ease: easeMinimal }}
            className="mt-1.5 overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--color-shadow-popover)]"
          >
            <ul
              id={listId}
              role="listbox"
              aria-label={label}
              tabIndex={-1}
              onKeyDown={handleListKeyDown}
              className="max-h-[280px] overflow-y-auto p-1"
            >
              {options.map((option, index) => {
                const isSelected = option.value === value;
                const isActive = index === activeIndex;
                return (
                  <li key={option.value} role="none">
                    <button
                      ref={(el) => {
                        optionRefs.current[index] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={option.disabled || undefined}
                      disabled={option.disabled}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => commit(index)}
                      className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors duration-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
                        isActive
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
                  </li>
                );
              })}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};