import React, { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Eye,
  EyeOff,
  Info,
  Megaphone,
  Plus,
  ShieldAlert,
  Trash2,
  Wrench,
} from 'lucide-react';
import { MavlyButton } from '../MavlyButton';
import { ConfirmationDialog } from './ConfirmationDialog';
import { useAuth } from '../../context/AuthContext';
import {
  createAdminAnnouncement,
  deactivateAdminAnnouncement,
  deleteAdminAnnouncement,
  fetchAdminAnnouncements,
  publishAdminAnnouncement,
  updateAdminAnnouncement,
} from './adminAnnouncementsApi';
import type {
  AdminPlatformAnnouncement,
  AnnouncementStatus,
  BannerPlacement,
  BannerType,
} from './adminData';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

const BANNER_TYPES: readonly BannerType[] = [
  'Informational',
  'Warning',
  'Maintenance',
  'Critical',
];

const BANNER_PLACEMENTS: readonly BannerPlacement[] = [
  'Both',
  'Homepage',
  'Dashboard',
  'Workspace',
];

const STATUS_CLASS_MAP: Record<AnnouncementStatus, string> = {
  Active:
    'border-[var(--color-accent)]/25 bg-[var(--color-accent-tint)] text-[var(--color-accent)]',
  Scheduled:
    'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning)]',
  Expired:
    'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]',
  Draft:
    'border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-muted)]',
  Inactive:
    'border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-muted)]',
};

const DEFAULT_DRAFT = {
  heading: 'Scheduled Platform Notice',
  message:
    'Share concise updates with builders while keeping all workspace features available.',
  type: 'Informational' as BannerType,
  placement: 'Both' as BannerPlacement,
  isActive: true,
};

/** Stored UTC timestamp -> the date value the existing date input expects. */
function toDateInput(value: string | null): string {
  return value ? value.slice(0, 10) : '';
}

/** A chosen start day covers that whole UTC day. */
function toStartIso(date: string): string | null {
  return date ? `${date}T00:00:00.000Z` : null;
}

/** A chosen end day stays displayed until the end of that UTC day. */
function toEndIso(date: string): string | null {
  return date ? `${date}T23:59:59.999Z` : null;
}

function formatUpdatedLabel(value: string | null): string {
  if (!value) return 'Not recorded';
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return 'Not recorded';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(parsed);
}

function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'The announcement could not be saved.';
}

export const BannerEditor: React.FC = () => {
  const shouldReduceMotion = useReducedMotion();
  const { accessToken } = useAuth();

  const [announcement, setAnnouncement] =
    useState<AdminPlatformAnnouncement | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [busy, setBusy] = useState<
    'save' | 'publish' | 'deactivate' | 'delete' | null
  >(null);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  const [heading, setHeading] = useState(DEFAULT_DRAFT.heading);
  const [message, setMessage] = useState(DEFAULT_DRAFT.message);
  const [type, setType] = useState<BannerType>(DEFAULT_DRAFT.type);
  const [placement, setPlacement] = useState<BannerPlacement>(
    DEFAULT_DRAFT.placement
  );
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isActive, setIsActive] = useState(false);

  const seedForm = useCallback((record: AdminPlatformAnnouncement | null) => {
    if (!record) {
      setHeading(DEFAULT_DRAFT.heading);
      setMessage(DEFAULT_DRAFT.message);
      setType(DEFAULT_DRAFT.type);
      setPlacement(DEFAULT_DRAFT.placement);
      setStartDate('');
      setEndDate('');
      setIsActive(true);
      return;
    }

    setHeading(record.heading);
    setMessage(record.message);
    setType(record.type);
    setPlacement(record.placement);
    setStartDate(toDateInput(record.startsAt));
    setEndDate(toDateInput(record.endsAt));
    setIsActive(record.isActive);
  }, []);

  const loadAnnouncements = useCallback(async () => {
    if (!accessToken) {
      setLoading(false);
      setLoadError('Your admin session has expired. Sign in again.');
      return;
    }

    setLoading(true);
    try {
      const list = await fetchAdminAnnouncements(accessToken);
      const current = list[0] ?? null;
      setAnnouncement(current);
      seedForm(current);
      setIsCreating(false);
      setLoadError(null);
    } catch (err) {
      setLoadError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [accessToken, seedForm]);

  useEffect(() => {
    void loadAnnouncements();
  }, [loadAnnouncements]);

  const showEditor = !loading && (announcement !== null || isCreating);

  const isDirty =
    announcement !== null &&
    (heading !== announcement.heading ||
      message !== announcement.message ||
      type !== announcement.type ||
      placement !== announcement.placement ||
      startDate !== toDateInput(announcement.startsAt) ||
      endDate !== toDateInput(announcement.endsAt) ||
      isActive !== announcement.isActive);

  const previewToneClasses =
    type === 'Warning'
      ? {
          container:
            'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-text-primary)]',
          iconWrap:
            'border-[var(--color-warning-border)] bg-[var(--color-surface)] text-[var(--color-warning)]',
          badge: 'text-[var(--color-warning)]',
        }
      : type === 'Critical'
      ? {
          container:
            'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-text-primary)]',
          iconWrap:
            'border-[var(--color-danger-border)] bg-[var(--color-surface)] text-[var(--color-danger)]',
          badge: 'text-[var(--color-danger)]',
        }
      : type === 'Maintenance'
      ? {
          container:
            'border-[var(--color-border-strong)] bg-[var(--color-surface-hover)] text-[var(--color-text-primary)]',
          iconWrap:
            'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-primary)]',
          badge: 'text-[var(--color-text-secondary)]',
        }
      : {
          container:
            'border-[var(--color-accent)]/30 bg-[var(--color-accent-tint)] text-[var(--color-text-primary)]',
          iconWrap:
            'border-[var(--color-accent)]/25 bg-[var(--color-surface)] text-[var(--color-accent)]',
          badge: 'text-[var(--color-accent)]',
        };

  const PreviewIcon =
    type === 'Warning'
      ? AlertTriangle
      : type === 'Critical'
      ? ShieldAlert
      : type === 'Maintenance'
      ? Wrench
      : Info;

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;

    const cleanHeading = heading.trim();
    const cleanMessage = message.trim();
    if (!cleanHeading || !cleanMessage) {
      setFeedback({
        tone: 'error',
        text: 'A banner heading and message are required.',
      });
      return;
    }

    if (startDate && endDate && endDate < startDate) {
      setFeedback({
        tone: 'error',
        text: 'End date must be after the start date.',
      });
      return;
    }

    if (!accessToken) {
      setFeedback({
        tone: 'error',
        text: 'Your admin session has expired. Sign in again.',
      });
      return;
    }

    setBusy('save');
    setFeedback(null);

    const input = {
      heading: cleanHeading,
      message: cleanMessage,
      type,
      placement,
      startsAt: toStartIso(startDate),
      endsAt: toEndIso(endDate),
      isActive,
      expectedRevision: announcement?.revision ?? null,
    };

    try {
      const saved = announcement
        ? await updateAdminAnnouncement(accessToken, announcement.id, input)
        : await createAdminAnnouncement(accessToken, input);

      setAnnouncement(saved);
      seedForm(saved);
      setIsCreating(false);
      setFeedback({
        tone: 'success',
        text: announcement
          ? 'Changes saved to Supabase.'
          : 'Announcement saved as a draft. Publish it when you are ready.',
      });
    } catch (err) {
      setFeedback({ tone: 'error', text: describeError(err) });
      // A concurrent edit means the local copy is stale; reload authoritative
      // state so the next save is based on the newest revision.
      if (err instanceof Error && /another session/i.test(err.message)) {
        void loadAnnouncements();
      }
    } finally {
      setBusy(null);
    }
  };

  const handlePublish = async () => {
    if (!announcement || !accessToken || busy) return;

    if (isDirty) {
      setFeedback({
        tone: 'error',
        text: 'Save your changes before publishing.',
      });
      return;
    }

    setBusy('publish');
    setFeedback(null);
    try {
      const published = await publishAdminAnnouncement(
        accessToken,
        announcement.id
      );
      setAnnouncement(published);
      seedForm(published);
      setFeedback({
        tone: 'success',
        text:
          published.status === 'Scheduled'
            ? 'Announcement published. It will appear automatically when its start date is reached.'
            : 'Announcement published. It is now live on the selected surfaces.',
      });
    } catch (err) {
      setFeedback({ tone: 'error', text: describeError(err) });
    } finally {
      setBusy(null);
    }
  };

  const handleDeactivate = async () => {
    if (!announcement || !accessToken || busy) return;

    setBusy('deactivate');
    setFeedback(null);
    try {
      const deactivated = await deactivateAdminAnnouncement(
        accessToken,
        announcement.id
      );
      setAnnouncement(deactivated);
      seedForm(deactivated);
      setFeedback({
        tone: 'success',
        text: 'Banner hidden. It disappears from Homepage, Dashboard and Workspace immediately.',
      });
    } catch (err) {
      setFeedback({ tone: 'error', text: describeError(err) });
    } finally {
      setBusy(null);
    }
  };

  const handleRemove = async () => {
    if (!announcement || !accessToken || busy) return;

    setBusy('delete');
    setFeedback(null);
    try {
      await deleteAdminAnnouncement(accessToken, announcement.id);
      setAnnouncement(null);
      seedForm(null);
      setIsCreating(false);
      setConfirmRemoveOpen(false);
      setFeedback({
        tone: 'success',
        text: 'Announcement removed from every surface.',
      });
    } catch (err) {
      setFeedback({ tone: 'error', text: describeError(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Introduction */}
      <div>
        <h2 className="text-[22px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[24px]">
          Platform Controls
        </h2>
        <p className="mt-1 text-[13.5px] text-[var(--color-text-secondary)]">
          Manage platform announcements and maintenance notifications.
        </p>
      </div>

      {/* Scope Distinction Notice */}
      <div className="rounded-xl border border-[var(--color-accent)]/25 bg-[var(--color-accent-tint-soft)] px-4 py-3 text-[12.5px] leading-[1.5] text-[var(--color-text-secondary)]">
        <span className="font-semibold text-[var(--color-text-primary)]">
          Global Announcement Banner:
        </span>{' '}
        Published banners appear on the Mavly Homepage, Dashboard and Workspace.
        This controls notices only and does{' '}
        <span className="font-medium text-[var(--color-text-primary)]">not</span> disable Mavly
        services, enable platform maintenance downtime, or interrupt active
        workspaces.
      </div>

      <AnimatePresence>
        {feedback && (
          <motion.div
            role="status"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={shouldReduceMotion ? undefined : { opacity: 0 }}
            transition={{ duration: 0.18, ease: easeMinimal }}
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-[12.5px] ${
              feedback.tone === 'error'
                ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
                : 'border-[var(--color-accent)]/30 bg-[var(--color-surface-elevated)] text-[var(--color-text-primary)]'
            }`}
          >
            <span className="flex items-center gap-2">
              {feedback.tone === 'error' ? (
                <AlertCircle className="h-4 w-4 shrink-0" />
              ) : (
                <Check className="h-4 w-4 text-[var(--color-accent)]" />
              )}
              <span>{feedback.text}</span>
            </span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="cursor-pointer text-[12px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
            >
              Dismiss
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Banner Overview Card or Empty State */}
      <section
        aria-label="Current platform announcement overview"
        className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-6"
      >
        {loading ? (
          <div className="flex items-center justify-center py-6">
            <p className="text-[13px] text-[var(--color-text-muted)]">
              Loading announcement…
            </p>
          </div>
        ) : loadError ? (
          <div className="flex flex-col items-center justify-center py-6 text-center">
            <p className="text-[14.5px] font-medium text-[var(--color-text-primary)]">
              Announcements could not be loaded
            </p>
            <p className="mt-1 max-w-[520px] text-[13px] leading-[1.55] text-[var(--color-text-muted)]">
              {loadError}
            </p>
            <div className="mt-4">
              <MavlyButton
                variant="secondary"
                size="sm"
                onClick={() => void loadAnnouncements()}
              >
                Retry
              </MavlyButton>
            </div>
          </div>
        ) : !announcement ? (
          <div className="flex flex-col items-center justify-center py-6 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-accent)]">
              <Megaphone className="h-5 w-5" strokeWidth={1.75} />
            </span>
            <h3 className="mt-3 text-[16px] font-semibold text-[var(--color-text-primary)]">
              No active announcement banner
            </h3>
            <p className="mt-1 max-w-[440px] text-[13px] leading-[1.55] text-[var(--color-text-muted)]">
              Create an announcement to notify users across the homepage,
              dashboard, or workspace.
            </p>
            {!isCreating && (
              <div className="mt-4">
                <MavlyButton
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    seedForm(null);
                    setIsCreating(true);
                  }}
                >
                  <Plus className="h-4 w-4" />
                  <span>Create Banner</span>
                </MavlyButton>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                  Banner Status
                </span>
                <span
                  className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11.5px] font-medium ${
                    STATUS_CLASS_MAP[announcement.status]
                  }`}
                >
                  {announcement.status}
                </span>
              </div>

              <h3 className="mt-2 truncate text-[16px] font-semibold text-[var(--color-text-primary)]">
                {announcement.heading}
              </h3>
              <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">
                {announcement.type} · {announcement.placement} · Last updated:{' '}
                <span className="tabular-nums">
                  {formatUpdatedLabel(announcement.updatedAt)}
                </span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {announcement.publishedAt && announcement.isActive ? (
                <MavlyButton
                  variant="secondary"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void handleDeactivate()}
                >
                  <EyeOff className="h-3.5 w-3.5" />
                  <span>{busy === 'deactivate' ? 'Hiding…' : 'Hide Banner'}</span>
                </MavlyButton>
              ) : (
                <MavlyButton
                  variant="primary"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void handlePublish()}
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>{busy === 'publish' ? 'Publishing…' : 'Publish Banner'}</span>
                </MavlyButton>
              )}

              <button
                type="button"
                onClick={() => setConfirmRemoveOpen(true)}
                disabled={busy !== null}
                className="inline-flex h-[36px] cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-surface)] px-3 text-[13px] font-medium text-[var(--color-danger)] transition-colors duration-150 hover:border-[var(--color-danger)] hover:bg-[var(--color-danger-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-danger)]/30 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Remove Banner</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Editor + Live Banner Preview */}
      {showEditor && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.15fr_1fr]">
          {/* Banner Editor Form */}
          <form
            onSubmit={handleFormSubmit}
            className="space-y-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-6"
          >
            <div className="border-b border-[var(--color-divider)] pb-3.5">
              <h3 className="text-[15.5px] font-semibold text-[var(--color-text-primary)]">
                {announcement ? 'Edit Banner' : 'Create New Banner'}
              </h3>
              <p className="mt-0.5 text-[12px] text-[var(--color-text-muted)]">
                Changes preview live on the right and save to Supabase.
              </p>
            </div>

            <div>
              <label
                htmlFor="banner-heading-input"
                className="block text-[12.5px] font-medium text-[var(--color-text-primary)]"
              >
                Banner Heading
              </label>
              <input
                id="banner-heading-input"
                type="text"
                required
                maxLength={160}
                value={heading}
                onChange={(e) => setHeading(e.target.value)}
                className="mt-1.5 h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13.5px] text-[var(--color-text-primary)] focus:border-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/20"
              />
            </div>

            <div>
              <label
                htmlFor="banner-message-input"
                className="block text-[12.5px] font-medium text-[var(--color-text-primary)]"
              >
                Banner Message
              </label>
              <textarea
                id="banner-message-input"
                rows={3}
                required
                maxLength={2000}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[13.5px] leading-[1.5] text-[var(--color-text-primary)] focus:border-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/20"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="banner-type-select"
                  className="block text-[12.5px] font-medium text-[var(--color-text-primary)]"
                >
                  Banner Type
                </label>
                <select
                  id="banner-type-select"
                  value={type}
                  onChange={(e) => setType(e.target.value as BannerType)}
                  className="mt-1.5 h-9 w-full cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px] text-[var(--color-text-primary)] focus:border-[var(--color-accent)] focus:outline-none"
                >
                  {BANNER_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="banner-placement-select"
                  className="block text-[12.5px] font-medium text-[var(--color-text-primary)]"
                >
                  Display Placement
                </label>
                <select
                  id="banner-placement-select"
                  value={placement}
                  onChange={(e) =>
                    setPlacement(e.target.value as BannerPlacement)
                  }
                  className="mt-1.5 h-9 w-full cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px] text-[var(--color-text-primary)] focus:border-[var(--color-accent)] focus:outline-none"
                >
                  {BANNER_PLACEMENTS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="banner-start-date"
                  className="block text-[12.5px] font-medium text-[var(--color-text-primary)]"
                >
                  Start Date (optional)
                </label>
                <input
                  id="banner-start-date"
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="mt-1.5 h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px] text-[var(--color-text-primary)] tabular-nums focus:border-[var(--color-accent)] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="banner-end-date"
                  className="block text-[12.5px] font-medium text-[var(--color-text-primary)]"
                >
                  End Date (optional)
                </label>
                <input
                  id="banner-end-date"
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="mt-1.5 h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px] text-[var(--color-text-primary)] tabular-nums focus:border-[var(--color-accent)] focus:outline-none"
                />
              </div>
            </div>

            {/* Active / Inactive Toggle */}
            <div className="flex flex-wrap items-center justify-between gap-3 sm:flex-nowrap rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3.5 py-2.5">
              <div>
                <p className="text-[13px] font-medium text-[var(--color-text-primary)]">
                  Banner Active State
                </p>
                <p className="text-[11.5px] text-[var(--color-text-muted)]">
                  Toggle whether this announcement may display globally.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={isActive}
                onClick={() => setIsActive((prev) => !prev)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                  isActive
                    ? 'border-[var(--color-accent)] bg-[var(--color-accent)]'
                    : 'border-[var(--color-border-strong)] bg-[var(--color-surface-muted)]'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 rounded-full transition-transform duration-200 ${
                    isActive
                      ? 'translate-x-5 bg-[var(--color-accent-contrast)]'
                      : 'translate-x-1 bg-[var(--color-text-muted)]'
                  }`}
                />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--color-divider)] pt-4">
              {!announcement && (
                <MavlyButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => {
                    setIsCreating(false);
                    seedForm(null);
                  }}
                >
                  Cancel
                </MavlyButton>
              )}
              <MavlyButton
                type="submit"
                variant="primary"
                size="sm"
                disabled={busy !== null}
              >
                <span>
                  {busy === 'save'
                    ? 'Saving…'
                    : announcement
                    ? 'Save Changes'
                    : 'Create Banner'}
                </span>
              </MavlyButton>
            </div>
          </form>

          {/* Live Banner Preview */}
          <section
            aria-label="Live banner preview"
            className="flex flex-col justify-between rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-6"
          >
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-divider)] pb-3.5">
                <div>
                  <h3 className="text-[15.5px] font-semibold text-[var(--color-text-primary)]">
                    Live Banner Preview
                  </h3>
                  <p className="mt-0.5 text-[12px] text-[var(--color-text-muted)]">
                    Updates immediately · Target: {placement}
                    {isDirty ? ' · Unsaved changes' : ''}
                  </p>
                </div>
                <span className="text-[11.5px] font-medium text-[var(--color-accent)]">
                  {isActive ? 'Active' : 'Inactive'}
                </span>
              </div>

              <div className="mt-5 rounded-xl border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] p-4">
                <p className="mb-3 text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                  Surface Preview ({placement})
                </p>

                <motion.div
                  key={`${type}-${isActive}`}
                  initial={shouldReduceMotion ? false : { opacity: 0.7 }}
                  animate={{ opacity: isActive ? 1 : 0.65 }}
                  transition={{ duration: 0.2, ease: easeMinimal }}
                  className={`rounded-xl border p-4 transition-colors duration-200 ${previewToneClasses.container}`}
                >
                  <div className="flex items-start gap-3">
                    <span
                      className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${previewToneClasses.iconWrap}`}
                    >
                      <PreviewIcon className="h-4 w-4" strokeWidth={1.85} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-[11px] font-semibold uppercase tracking-[0.06em] ${previewToneClasses.badge}`}
                        >
                          {type}
                        </span>
                        {!isActive && (
                          <span className="text-[11px] text-[var(--color-text-muted)]">
                            · Currently inactive
                          </span>
                        )}
                        {isActive && announcement?.status === 'Scheduled' && (
                          <span className="text-[11px] text-[var(--color-text-muted)]">
                            · Scheduled
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[14px] font-semibold leading-[1.3] text-[var(--color-text-primary)]">
                        {heading.trim() || 'Banner Heading'}
                      </p>
                      <p className="mt-1 text-[13px] leading-[1.5] text-[var(--color-text-secondary)]">
                        {message.trim() ||
                          'Your banner message will appear here.'}
                      </p>
                      {(startDate || endDate) && (
                        <p className="mt-2 text-[11.5px] text-[var(--color-text-muted)] tabular-nums">
                          Schedule: {startDate || 'Immediate'} →{' '}
                          {endDate || 'Ongoing'}
                        </p>
                      )}
                    </div>
                  </div>
                </motion.div>
              </div>
            </div>

            <p className="mt-4 text-[12px] leading-[1.5] text-[var(--color-text-muted)]">
              This preview shows the saved announcement. Published changes reach
              Homepage, Dashboard, and Workspace automatically and cannot be made
              public before publishing.
            </p>
          </section>
        </div>
      )}

      <ConfirmationDialog
        open={confirmRemoveOpen}
        title="Remove Announcement Banner?"
        description="This permanently deletes the announcement from the global platform table. It disappears from Homepage, Dashboard and Workspace for every user."
        confirmLabel="Remove Banner"
        tone="danger"
        demoNotice="This removes the saved announcement, not local UI state."
        busy={busy === 'delete'}
        onCancel={() => {
          if (busy === 'delete') return;
          setConfirmRemoveOpen(false);
        }}
        onConfirm={() => void handleRemove()}
      />
    </div>
  );
};
