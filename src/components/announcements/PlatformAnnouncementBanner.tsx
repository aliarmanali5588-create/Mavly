import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Info,
  ShieldAlert,
  Wrench,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import {
  dismissPlatformAnnouncement,
  fetchActivePlatformAnnouncement,
  type ActiveAnnouncementType,
  type ActivePlatformAnnouncement,
  type AnnouncementSurface,
} from '../../services/platformAnnouncementsApi';

const DISMISS_STORAGE_KEY = 'mavly_dismissed_platform_announcements';
const MAX_STORED_DISMISSALS = 50;

interface AnnouncementTone {
  container: string;
  icon: string;
  label: string;
  Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}

const TONE_BY_TYPE: Record<ActiveAnnouncementType, AnnouncementTone> = {
  Informational: {
    container:
      'border-[var(--color-divider)] bg-[var(--color-accent-tint)]',
    icon: 'border-[var(--color-accent)]/25 text-[var(--color-accent)]',
    label: 'text-[var(--color-accent)]',
    Icon: Info,
  },
  Warning: {
    container:
      'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)]',
    icon: 'border-[var(--color-warning-border)] text-[var(--color-warning)]',
    label: 'text-[var(--color-warning)]',
    Icon: AlertTriangle,
  },
  Maintenance: {
    container:
      'border-[var(--color-border-strong)] bg-[var(--color-surface-hover)]',
    icon: 'border-[var(--color-border)] text-[var(--color-text-secondary)]',
    label: 'text-[var(--color-text-secondary)]',
    Icon: Wrench,
  },
  Critical: {
    container:
      'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]',
    icon: 'border-[var(--color-danger-border)] text-[var(--color-danger)]',
    label: 'text-[var(--color-danger)]',
    Icon: ShieldAlert,
  },
};

function readDismissedIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(DISMISS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string')
      : [];
  } catch {
    return [];
  }
}

function rememberDismissedId(id: string): string[] {
  const next = [
    id,
    ...readDismissedIds().filter((value) => value !== id),
  ].slice(0, MAX_STORED_DISMISSALS);

  try {
    window.localStorage.setItem(DISMISS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Restricted storage: the in-memory dismissal for this page still applies.
  }

  return next;
}

function nextBoundaryDelay(announcement: ActivePlatformAnnouncement): number | null {
  const now = Date.now();
  const boundaries = [announcement.startsAt, announcement.endsAt]
    .map((value) => (value ? Date.parse(value) : Number.NaN))
    .filter((time) => Number.isFinite(time) && time > now)
    // A far-future window is covered by the periodic refetch instead.
    .filter((time) => time - now < 24 * 60 * 60 * 1000);

  if (boundaries.length === 0) return null;
  return Math.min(...boundaries) - now + 500;
}

interface PlatformAnnouncementBannerProps {
  placement: AnnouncementSurface;
}

/**
 * The one global announcement banner. Homepage, Dashboard and Workspace mount
 * this component with their own placement; content, scheduling, status and
 * per-user dismissal all come from the backend.
 */
export const PlatformAnnouncementBanner: React.FC<
  PlatformAnnouncementBannerProps
> = ({ placement }) => {
  const { accessToken } = useAuth();
  const [announcement, setAnnouncement] =
    useState<ActivePlatformAnnouncement | null>(null);
  const [dismissedIds, setDismissedIds] = useState<string[]>(() =>
    readDismissedIds()
  );

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const next = await fetchActivePlatformAnnouncement(
          placement,
          accessToken,
          signal
        );
        setAnnouncement(next);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Keep the last known banner; the backend stays authoritative on the
        // next refresh and the periodic fallback below always runs.
      }
    },
    [placement, accessToken]
  );

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  // Live publication, edits, deactivation and removal.
  useEffect(() => {
    const client = supabase;
    if (!client) return;

    const channel = client
      .channel(`platform-announcement-${placement}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'platform_announcements',
        },
        () => {
          void refresh();
        }
      )
      .subscribe();

    return () => {
      void client.removeChannel(channel);
    };
  }, [placement, refresh]);

  // Safe refetch after a dropped connection, tab focus or network recovery.
  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('focus', refreshWhenVisible);
    window.addEventListener('online', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    const interval = window.setInterval(refreshWhenVisible, 60_000);

    return () => {
      window.removeEventListener('focus', refreshWhenVisible);
      window.removeEventListener('online', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      window.clearInterval(interval);
    };
  }, [refresh]);

  // Re-check at the exact schedule boundary so a banner starts/ends on time;
  // the backend still makes the eligibility decision.
  useEffect(() => {
    if (!announcement) return;
    const delay = nextBoundaryDelay(announcement);
    if (delay === null) return;

    const timer = window.setTimeout(() => {
      void refresh();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [announcement, refresh]);

  const visible =
    announcement && !dismissedIds.includes(announcement.id)
      ? announcement
      : null;

  if (!visible) return null;

  const tone = TONE_BY_TYPE[visible.bannerType];
  const Icon = tone.Icon;

  const handleDismiss = () => {
    const id = visible.id;
    setDismissedIds(rememberDismissedId(id));
    setAnnouncement(null);

    if (accessToken) {
      void dismissPlatformAnnouncement(accessToken, id).catch(() => {
        // Local dismissal already hides the banner for this visitor.
      });
    }
  };

  return (
    <aside
      aria-label="Mavly platform announcement"
      className={`w-full border-b ${tone.container}`}
    >
      <div className="flex w-full items-start gap-3 px-4 py-2.5 sm:px-6">
        <span
          className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border bg-[var(--color-surface)] ${tone.icon}`}
        >
          <Icon className="h-3.5 w-3.5" strokeWidth={1.9} />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span
              className={`text-[10.5px] font-semibold uppercase tracking-[0.06em] ${tone.label}`}
            >
              {visible.bannerType}
            </span>
            <p className="text-[13px] font-semibold leading-[1.35] text-[var(--color-text-primary)]">
              {visible.heading}
            </p>
          </div>
          <p className="mt-0.5 text-[12.5px] leading-[1.5] text-[var(--color-text-secondary)]">
            {visible.message}
          </p>
        </div>

        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss announcement"
          title="Dismiss announcement"
          className="mt-0.5 flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] transition-colors duration-150 hover:bg-[var(--color-surface)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
        >
          <X className="h-3.5 w-3.5" strokeWidth={2} />
        </button>
      </div>
    </aside>
  );
};
