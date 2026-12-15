import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  fetchNotifications,
  markNotificationRead,
  type MavlyNotification,
} from '../../services/notificationsApi';
import type { DashboardRoute } from './dashboardData';

interface DashboardNotificationsBellProps {
  onNavigateDashboard: (route: DashboardRoute) => void;
}

/** In-app inbox for subscription lifecycle reminders and account notices. */
export const DashboardNotificationsBell: React.FC<
  DashboardNotificationsBellProps
> = ({ onNavigateDashboard }) => {
  const { accessToken, status } = useAuth();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<MavlyNotification[]>([]);
  const [loading, setLoading] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    if (!accessToken || status !== 'authenticated') return;
    setLoading(true);
    try {
      const rows = await fetchNotifications(accessToken);
      setItems(rows);
    } catch {
      // Keep the last known items; notifications never block the page.
    } finally {
      setLoading(false);
    }
  }, [accessToken, status]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const unread = items.filter((item) => !item.read_at).length;

  const handleSelect = async (item: MavlyNotification) => {
    if (!item.read_at && accessToken) {
      setItems((prev) =>
        prev.map((row) =>
          row.id === item.id
            ? { ...row, read_at: new Date().toISOString() }
            : row
        )
      );
      void markNotificationRead(accessToken, item.id).catch(() => undefined);
    }
    setOpen(false);
    if (item.link?.startsWith('/dashboard')) {
      onNavigateDashboard(item.link as DashboardRoute);
    }
  };

  if (status !== 'authenticated') return null;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((value) => !value);
          if (!open) void load();
        }}
        aria-label={
          unread > 0 ? `Notifications (${unread} unread)` : 'Notifications'
        }
        aria-expanded={open}
        className="relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-accent)]/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
      >
        <Bell className="h-4 w-4" strokeWidth={1.85} />
        {unread > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--color-accent)] px-1 text-[10px] font-semibold text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-40 mt-2 w-[320px] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] shadow-[var(--color-shadow-popover)]">
          <div className="flex items-center justify-between border-b border-[var(--color-divider)] px-3.5 py-2.5">
            <p className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">
              Notifications
            </p>
            {loading && (
              <span className="text-[11px] text-[var(--color-text-muted)]">
                Loading…
              </span>
            )}
          </div>
          {items.length === 0 ? (
            <p className="px-3.5 py-5 text-center text-[12.5px] text-[var(--color-text-muted)]">
              No notifications yet.
            </p>
          ) : (
            <ul className="max-h-[360px] overflow-y-auto">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => void handleSelect(item)}
                    className="block w-full cursor-pointer border-b border-[var(--color-divider)] px-3.5 py-3 text-left transition-colors last:border-b-0 hover:bg-[var(--color-accent-tint-soft)] focus:outline-none focus-visible:bg-[var(--color-accent-tint-soft)]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-[12.5px] font-medium text-[var(--color-text-primary)]">
                        {item.title}
                      </p>
                      {!item.read_at && (
                        <span
                          aria-label="Unread"
                          className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-accent)]"
                        />
                      )}
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">
                      {item.body}
                    </p>
                    <p className="mt-1.5 text-[10.5px] text-[var(--color-text-muted)]">
                      {new Date(item.created_at).toLocaleDateString(undefined, {
                        year: 'numeric',
                        month: 'short',
                        day: 'numeric',
                      })}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
