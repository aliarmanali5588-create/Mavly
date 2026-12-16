import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertCircle, Check, Loader2, X } from 'lucide-react';
import { MavlyButton } from '../../MavlyButton';
import {
  loadAvatarCatalog,
  type AvatarCategory,
  type ClientAvatarCatalog,
  type MavlyAvatarItem,
} from '../../../lib/avatarCatalog';

interface AvatarPickerModalProps {
  isOpen: boolean;
  currentAvatarId: string | null;
  saving: boolean;
  saveError: string | null;
  onClose: () => void;
  onSaveAvatar: (avatar: MavlyAvatarItem) => Promise<void> | void;
}

export const AvatarPickerModal: React.FC<AvatarPickerModalProps> = ({
  isOpen,
  currentAvatarId,
  saving,
  saveError,
  onClose,
  onSaveAvatar,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const [catalog, setCatalog] = useState<ClientAvatarCatalog | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [category, setCategory] = useState<AvatarCategory>('male');
  const [selectedId, setSelectedId] = useState<string | null>(currentAvatarId);
  const [failedAssets, setFailedAssets] = useState<Set<string>>(() => new Set());
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    setSelectedId(currentAvatarId);
    if (currentAvatarId?.startsWith('female-')) {
      setCategory('female');
    } else if (currentAvatarId?.startsWith('male-')) {
      setCategory('male');
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void loadAvatarCatalog()
      .then((loaded) => {
        if (cancelled) return;
        setCatalog(loaded);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : 'Could not load the Mavly avatar collection.'
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, currentAvatarId]);

  useEffect(() => {
    if (!isOpen) {
      previousFocusRef.current?.focus?.();
      return;
    }
    const timer = window.setTimeout(() => closeButtonRef.current?.focus(), 20);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, saving, onClose]);

  const items = catalog
    ? category === 'male'
      ? catalog.male
      : catalog.female
    : [];
  const selectedAvatar =
    selectedId && catalog ? catalog.byId.get(selectedId) ?? null : null;

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={shouldReduceMotion ? undefined : { opacity: 0 }}
          transition={{ duration: shouldReduceMotion ? 0 : 0.18, ease: 'easeOut' }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="avatar-picker-title"
          aria-describedby="avatar-picker-subtitle"
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-5"
          onClick={() => {
            if (!saving) onClose();
          }}
        >
          <motion.div
            initial={shouldReduceMotion ? false : { opacity: 0, scale: 0.98, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={shouldReduceMotion ? undefined : { opacity: 0, scale: 0.98, y: 4 }}
            transition={{ duration: shouldReduceMotion ? 0 : 0.22, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[90vh] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] shadow-[var(--color-shadow-popover)]"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-4 border-b border-[var(--color-divider)] px-5 py-4 sm:px-6">
              <div>
                <h3
                  id="avatar-picker-title"
                  className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]"
                >
                  Choose Your Avatar
                </h3>
                <p
                  id="avatar-picker-subtitle"
                  className="mt-0.5 text-[13px] text-[var(--color-text-muted)]"
                >
                  Select a profile avatar from the Mavly collection.
                </p>
              </div>
              <button
                ref={closeButtonRef}
                type="button"
                aria-label="Close avatar picker"
                disabled={saving}
                onClick={onClose}
                className="cursor-pointer rounded-lg p-1.5 text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] disabled:opacity-50"
              >
                <X className="h-4 w-4" strokeWidth={2} />
              </button>
            </div>

            {/* Category Tabs + Selected Preview */}
            <div className="flex flex-col gap-3 border-b border-[var(--color-divider)] bg-[var(--color-surface)] px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
              <div
                role="tablist"
                aria-label="Avatar collections"
                className="inline-flex rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={category === 'male'}
                  onClick={() => setCategory('male')}
                  className={`cursor-pointer rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition-colors ${
                    category === 'male'
                      ? 'bg-[var(--color-accent-tint)] text-[var(--color-accent)]'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  Male — {catalog ? catalog.male.length : 50} avatars
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={category === 'female'}
                  onClick={() => setCategory('female')}
                  className={`cursor-pointer rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition-colors ${
                    category === 'female'
                      ? 'bg-[var(--color-accent-tint)] text-[var(--color-accent)]'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  Female — {catalog ? catalog.female.length : 50} avatars
                </button>
              </div>

              {selectedAvatar && (
                <div className="flex items-center gap-2.5">
                  <img
                    src={selectedAvatar.path}
                    alt={`Selected avatar ${selectedAvatar.id}`}
                    className="h-10 w-10 shrink-0 rounded-full border-2 border-[var(--color-accent)] bg-[var(--color-background)] object-cover"
                  />
                  <div className="text-[12px]">
                    <p className="font-medium text-[var(--color-text-primary)]">
                      Selected preview
                    </p>
                    <p className="text-[var(--color-text-muted)]">
                      {selectedAvatar.id}
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Grid Body */}
            <div className="min-h-[260px] flex-1 overflow-y-auto p-5 sm:p-6">
              {loading ? (
                <div className="flex h-52 items-center justify-center gap-2 text-[13.5px] text-[var(--color-text-muted)]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading Mavly avatars...</span>
                </div>
              ) : loadError ? (
                <div
                  role="alert"
                  className="flex items-center gap-2.5 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-4 text-[13px] text-[var(--color-danger)]"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{loadError}</span>
                </div>
              ) : (
                <div
                  role="radiogroup"
                  aria-label={`${category === 'male' ? 'Male' : 'Female'} avatars`}
                  className="grid grid-cols-3 gap-3 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8"
                >
                  {items.map((item) => {
                    const isSelected = selectedId === item.id;
                    const hasFailed = failedAssets.has(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        aria-label={`Select avatar ${item.id}`}
                        onClick={() => setSelectedId(item.id)}
                        className={`group relative flex aspect-square cursor-pointer items-center justify-center rounded-full border-2 bg-[var(--color-background)] p-1 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                          isSelected
                            ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]/25'
                            : 'border-[var(--color-border)] hover:border-[var(--color-accent)]/55'
                        }`}
                      >
                        {hasFailed ? (
                          <span className="text-[11px] font-medium text-[var(--color-text-muted)]">
                            N/A
                          </span>
                        ) : (
                          <img
                            src={item.path}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            onError={() =>
                              setFailedAssets((prev) => new Set(prev).add(item.id))
                            }
                            className="h-full w-full rounded-full object-cover"
                          />
                        )}
                        {isSelected && (
                          <span
                            aria-hidden="true"
                            className="absolute -right-0.5 -bottom-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--color-accent)] text-white shadow-sm"
                          >
                            <Check className="h-3 w-3" strokeWidth={2.5} />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {saveError && (
                <div
                  role="alert"
                  className="mt-4 flex items-center gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 text-[12.5px] text-[var(--color-danger)]"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{saveError}</span>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--color-divider)] bg-[var(--color-surface)] px-5 py-3.5 sm:px-6">
              <MavlyButton
                type="button"
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={onClose}
              >
                <span>Cancel</span>
              </MavlyButton>
              <MavlyButton
                type="button"
                variant="primary"
                size="sm"
                disabled={!selectedAvatar || saving}
                onClick={() => {
                  if (selectedAvatar && !saving) {
                    void onSaveAvatar(selectedAvatar);
                  }
                }}
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{saving ? 'Saving...' : 'Save Avatar'}</span>
              </MavlyButton>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
