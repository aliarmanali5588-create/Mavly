import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ClipboardList, RefreshCw, Search, X } from 'lucide-react';
import { MavlyButton } from '../MavlyButton';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import { AdminApiError } from './adminAnalyticsApi';
import {
  ACTIVITY_ACTION_LABELS,
  fetchAdminActivityFilters,
  fetchAdminActivityLog,
  fetchAdminActivityLogs,
  type ActivityActionType,
  type AdminActivityAdminOption,
  type AdminActivityEntry,
  type AdminActivityFilterOption,
} from './adminActivityApi';

const easeMinimal = [0.16, 1, 0.3, 1] as const;
const PAGE_SIZE = 25;

const FALLBACK_ACTION_TYPES: AdminActivityFilterOption[] = (
  Object.keys(ACTIVITY_ACTION_LABELS) as ActivityActionType[]
).map((value) => ({
  value,
  label: ACTIVITY_ACTION_LABELS[value],
  count: 0,
}));

type ActivityDateFilter = 'all' | 'today' | '7d' | '30d';

const DATE_FILTER_LABELS: Record<ActivityDateFilter, string> = {
  all: 'All Dates',
  today: 'Today',
  '7d': 'Last 7 Days',
  '30d': 'Last 30 Days',
};

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

function humanizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (char) => char.toUpperCase());
}

function formatDetailValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value.trim() || '—';
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => formatDetailValue(item)).join(', ');
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return '—';
    }
  }
  return String(value);
}

function summarizeDetails(details: Record<string, unknown>): string {
  const summary = details.summary;
  if (typeof summary === 'string' && summary.trim()) return summary.trim();

  const parts = Object.entries(details)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => `${humanizeKey(key)}: ${formatDetailValue(value)}`);

  return parts.length > 0 ? parts.slice(0, 4).join(' · ') : '—';
}

/**
 * Resolves a date preset to UTC instants. The start is local midnight converted
 * to UTC; `to` is exclusive. Display always formats back to local time.
 */
function resolveDateRange(filter: ActivityDateFilter): {
  from: string | null;
  to: string | null;
} {
  const now = new Date();
  if (filter === 'all') return { from: null, to: null };

  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  );

  if (filter === 'today') {
    const tomorrow = new Date(startOfToday);
    tomorrow.setDate(tomorrow.getDate() + 1);
    return {
      from: startOfToday.toISOString(),
      to: tomorrow.toISOString(),
    };
  }

  const days = filter === '7d' ? 7 : 30;
  const start = new Date(startOfToday);
  start.setDate(start.getDate() - (days - 1));

  return { from: start.toISOString(), to: null };
}

export const ActivityLogTable: React.FC = () => {
  const shouldReduceMotion = useReducedMotion();
  const { accessToken } = useAuth();

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [actionFilter, setActionFilter] = useState<'all' | ActivityActionType>(
    'all'
  );
  const [adminFilter, setAdminFilter] = useState<'all' | string>('all');
  const [dateFilter, setDateFilter] = useState<ActivityDateFilter>('all');
  const [offset, setOffset] = useState(0);

  const [entries, setEntries] = useState<AdminActivityEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [actionOptions, setActionOptions] =
    useState<AdminActivityFilterOption[]>(FALLBACK_ACTION_TYPES);
  const [adminOptions, setAdminOptions] = useState<AdminActivityAdminOption[]>(
    []
  );
  const [filtersKey, setFiltersKey] = useState(0);

  const [selectedEntry, setSelectedEntry] =
    useState<AdminActivityEntry | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setOffset(0);
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [searchInput]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedEntry(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Filters are derived from real rows, so the dropdowns only ever list
  // categories and administrators that actually produced audit records.
  useEffect(() => {
    if (!accessToken) return;
    const controller = new AbortController();

    fetchAdminActivityFilters(accessToken, controller.signal)
      .then((filters) => {
        setActionOptions(
          filters.actionTypes.length > 0
            ? filters.actionTypes
            : FALLBACK_ACTION_TYPES
        );
        setAdminOptions(filters.admins);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Keep the static category list; the table error state below reports
        // an unavailable audit source.
      });

    return () => controller.abort();
  }, [accessToken, filtersKey]);

  useEffect(() => {
    if (!accessToken) {
      setEntries([]);
      setTotal(0);
      setLoading(false);
      setError('Your administrator session could not be verified.');
      return;
    }

    const controller = new AbortController();
    const range = resolveDateRange(dateFilter);
    setLoading(true);

    fetchAdminActivityLogs(
      accessToken,
      {
        search: search || null,
        actionType: actionFilter === 'all' ? null : actionFilter,
        adminId: adminFilter === 'all' ? null : adminFilter,
        from: range.from,
        to: range.to,
        limit: PAGE_SIZE,
        offset,
        sort: 'desc',
      },
      controller.signal
    )
      .then((result) => {
        setEntries(result.entries);
        setTotal(result.total);
        setError(null);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setEntries([]);
        setTotal(0);
        setError(
          err instanceof AdminApiError
            ? err.message
            : 'The activity log could not be loaded.'
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [accessToken, search, actionFilter, adminFilter, dateFilter, offset, reloadKey]);

  // If rows shrink below the current page (for example a filter race), never
  // strand the table on an empty page.
  useEffect(() => {
    if (loading) return;
    if (total === 0 && offset !== 0) {
      setOffset(0);
      return;
    }
    if (total > 0 && offset >= total) {
      setOffset(Math.floor((total - 1) / PAGE_SIZE) * PAGE_SIZE);
    }
  }, [loading, total, offset]);

  // Live inserts. Page 1 refreshes in place; deeper pages stay stable and pick
  // up new rows when the administrator navigates. Reconnection and browser
  // focus also trigger a refetch as a fallback for a dropped socket.
  useEffect(() => {
    if (!accessToken) return;
    const client = supabase;
    if (!client) return;

    const channel = client
      .channel('admin-activity-log')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'admin_activity_logs',
        },
        () => {
          setFiltersKey((key) => key + 1);
          if (offset === 0) setReloadKey((key) => key + 1);
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          if (offset === 0) setReloadKey((key) => key + 1);
        }
      });

    return () => {
      void client.removeChannel(channel);
    };
  }, [accessToken, offset]);

  useEffect(() => {
    const refresh = () => {
      setReloadKey((key) => key + 1);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };

    const interval = window.setInterval(refresh, 60_000);
    window.addEventListener('online', refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('online', refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  const hasFilters =
    search !== '' ||
    actionFilter !== 'all' ||
    adminFilter !== 'all' ||
    dateFilter !== 'all';

  const resetFilters = () => {
    setSearchInput('');
    setSearch('');
    setActionFilter('all');
    setAdminFilter('all');
    setDateFilter('all');
    setOffset(0);
  };

  const openEntry = (entry: AdminActivityEntry) => {
    setSelectedEntry(entry);
    if (!accessToken) return;

    setDetailLoading(true);
    fetchAdminActivityLog(accessToken, entry.id)
      .then((full) => setSelectedEntry(full))
      .catch(() => {
        // The row itself is already an authoritative record; keep it visible.
      })
      .finally(() => setDetailLoading(false));
  };

  const categoryLabel = useMemo(() => {
    if (!selectedEntry) return '';
    return ACTIVITY_ACTION_LABELS[selectedEntry.actionType];
  }, [selectedEntry]);

  const detailsEntries = useMemo(() => {
    if (!selectedEntry) return [];
    return Object.entries(selectedEntry.details).filter(
      ([key, value]) => key !== 'summary' && value !== null && value !== undefined
    );
  }, [selectedEntry]);

  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const canGoBack = offset > 0 && !loading;
  const canGoForward = offset + PAGE_SIZE < total && !loading;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[22px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[24px]">
          Admin Activity Log
        </h2>
        <p className="mt-1 text-[13.5px] text-[var(--color-text-secondary)]">
          Persistent server-side audit trail of administrative actions across
          Users, Payments and Platform Controls.
        </p>
      </div>

      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-[12.5px] text-[var(--color-text-secondary)]">
        <span className="font-semibold text-[var(--color-text-primary)]">
          Server Audit Log:
        </span>{' '}
        Every entry is written by the Mavly backend and stored in Supabase.
        Records are append-only, timestamps are shown in your local timezone,
        and new activity appears here in real time.
      </div>

      <section
        aria-label="Administrative activity table"
        className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]"
      >
        {/* Filters */}
        <div className="flex flex-col gap-3 border-b border-[var(--color-divider)] p-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="relative min-w-0 flex-1 xl:max-w-[300px]">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--color-text-muted)]"
              strokeWidth={1.85}
            />
            <input
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search action, target, or details..."
              aria-label="Search activity log"
              className="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] pl-9 pr-3 text-[13px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-accent)] focus:bg-[var(--color-surface)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/20"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by action type"
              value={actionFilter}
              onChange={(event) => {
                setActionFilter(event.target.value as 'all' | ActivityActionType);
                setOffset(0);
              }}
              className="h-9 cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text-secondary)] focus:border-[var(--color-accent)] focus:outline-none"
            >
              <option value="all">All Action Types</option>
              {actionOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by admin"
              value={adminFilter}
              onChange={(event) => {
                setAdminFilter(event.target.value);
                setOffset(0);
              }}
              className="h-9 cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text-secondary)] focus:border-[var(--color-accent)] focus:outline-none"
            >
              <option value="all">All Admins</option>
              {adminOptions.map((admin) => (
                <option key={admin.id} value={admin.id}>
                  {admin.email ? `${admin.name} (${admin.email})` : admin.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by date range"
              value={dateFilter}
              onChange={(event) => {
                setDateFilter(event.target.value as ActivityDateFilter);
                setOffset(0);
              }}
              className="h-9 cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text-secondary)] focus:border-[var(--color-accent)] focus:outline-none"
            >
              {(Object.keys(DATE_FILTER_LABELS) as ActivityDateFilter[]).map(
                (value) => (
                  <option key={value} value={value}>
                    {DATE_FILTER_LABELS[value]}
                  </option>
                )
              )}
            </select>

            {hasFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="h-9 cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3 text-[12px] font-medium text-[var(--color-accent)] transition-colors hover:border-[var(--color-accent)]"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Activity Table */}
        {error ? (
          <div className="px-6 py-12 text-center">
            <p className="text-[14.5px] font-medium text-[var(--color-text-primary)]">
              Activity log unavailable
            </p>
            <p className="mx-auto mt-1 max-w-[560px] text-[13px] text-[var(--color-text-muted)]">
              {error}
            </p>
            <div className="mt-4">
              <MavlyButton
                variant="secondary"
                size="sm"
                onClick={() => setReloadKey((key) => key + 1)}
              >
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" strokeWidth={1.85} />
                Retry
              </MavlyButton>
            </div>
          </div>
        ) : loading && entries.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-[14.5px] font-medium text-[var(--color-text-primary)]">
              Loading activity…
            </p>
            <p className="mt-1 text-[13px] text-[var(--color-text-muted)]">
              Reading the server-side audit trail.
            </p>
          </div>
        ) : entries.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <ClipboardList className="mx-auto h-6 w-6 text-[var(--color-text-muted)]" />
            <p className="mt-2.5 text-[14.5px] font-medium text-[var(--color-text-primary)]">
              No matching activity entries
            </p>
            <p className="mt-1 text-[13px] text-[var(--color-text-muted)]">
              {hasFilters
                ? 'Try clearing your filters or widening the date range.'
                : 'No administrative activity has been recorded yet.'}
            </p>
            {hasFilters && (
              <div className="mt-4">
                <MavlyButton
                  variant="secondary"
                  size="sm"
                  onClick={resetFilters}
                >
                  Clear filters
                </MavlyButton>
              </div>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto overscroll-x-contain">
            <table className="w-full min-w-[780px] border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--color-divider)] bg-[var(--color-surface-subtle)] text-[11.5px] font-medium uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                  <th scope="col" className="px-4 py-3">
                    Timestamp
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Admin
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Action
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Target
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Details
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-divider)] text-[13px]">
                {entries.map((entry) => (
                  <tr
                    key={entry.id}
                    onClick={() => openEntry(entry)}
                    className="cursor-pointer transition-colors duration-150 hover:bg-[var(--color-surface-hover)]"
                  >
                    <td className="px-4 py-3 whitespace-nowrap text-[var(--color-text-muted)] tabular-nums">
                      {formatTimestamp(entry.createdAt)}
                    </td>
                    <td className="px-4 py-3 font-medium text-[var(--color-text-primary)]">
                      {entry.adminName}
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center rounded-md border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--color-text-secondary)]">
                        {entry.actionLabel}
                      </span>
                    </td>
                    <td className="max-w-[220px] truncate px-4 py-3 font-medium text-[var(--color-text-primary)]">
                      {entry.targetLabel ?? entry.targetId ?? '—'}
                    </td>
                    <td className="px-4 py-3 text-[var(--color-text-secondary)]">
                      {summarizeDetails(entry.details)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!error && (
          <div className="flex flex-col gap-3 border-t border-[var(--color-divider)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[12px] text-[var(--color-text-muted)] tabular-nums">
              {total === 0
                ? 'No activity entries'
                : `Showing ${offset + 1}–${Math.min(
                    offset + entries.length,
                    total
                  )} of ${total}`}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setOffset((value) => Math.max(0, value - PAGE_SIZE))
                }
                disabled={!canGoBack}
                className="inline-flex h-8 cursor-pointer items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-[12px] font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-accent)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-[var(--color-border)] disabled:hover:text-[var(--color-text-secondary)]"
              >
                Previous
              </button>
              <span className="text-[12px] text-[var(--color-text-muted)] tabular-nums">
                Page {currentPage} of {pageCount}
              </span>
              <button
                type="button"
                onClick={() => setOffset((value) => value + PAGE_SIZE)}
                disabled={!canGoForward}
                className="inline-flex h-8 cursor-pointer items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-[12px] font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-accent)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-[var(--color-border)] disabled:hover:text-[var(--color-text-secondary)]"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Activity Detail Drawer */}
      <AnimatePresence>
        {selectedEntry && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="activity-detail-title"
            className="fixed inset-0 z-40 flex justify-end"
          >
            <motion.div
              initial={shouldReduceMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={shouldReduceMotion ? undefined : { opacity: 0 }}
              transition={{ duration: 0.18, ease: easeMinimal }}
              onClick={() => setSelectedEntry(null)}
              className="fixed inset-0 bg-[var(--color-scrim)]"
            />

            <motion.aside
              initial={shouldReduceMotion ? false : { x: 400 }}
              animate={{ x: 0 }}
              exit={shouldReduceMotion ? undefined : { x: 400 }}
              transition={{ duration: 0.24, ease: easeMinimal }}
              className="relative z-10 flex h-full w-full max-w-[430px] flex-col border-l border-[var(--color-border)] bg-[var(--color-surface-elevated)] shadow-[var(--color-shadow-popover)]"
            >
              <div className="flex items-start justify-between gap-3 border-b border-[var(--color-divider)] px-4 py-4 sm:px-6 sm:py-5">
                <div>
                  <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-accent)]">
                    {categoryLabel}
                  </span>
                  <h3
                    id="activity-detail-title"
                    className="mt-1 text-[17px] font-semibold text-[var(--color-text-primary)]"
                  >
                    {selectedEntry.actionLabel}
                  </h3>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedEntry(null)}
                  aria-label="Close activity detail"
                  className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <X className="h-4 w-4" strokeWidth={1.85} />
                </button>
              </div>

              <div className="flex-1 space-y-5 overflow-y-auto overscroll-y-contain p-4 sm:p-6">
                <div className="rounded-lg border border-[var(--color-accent)]/25 bg-[var(--color-accent-tint-soft)] px-3.5 py-2.5 text-[12px] text-[var(--color-text-secondary)]">
                  <span className="font-semibold text-[var(--color-text-primary)]">
                    Server Audit Record:
                  </span>{' '}
                  {detailLoading
                    ? 'Loading the complete record from Supabase…'
                    : 'Stored in Supabase by verified backend code. This record cannot be edited or deleted from the console.'}
                </div>

                <dl className="space-y-4 rounded-xl border border-[var(--color-divider)] bg-[var(--color-surface)] p-4 text-[13px]">
                  <div>
                    <dt className="text-[11.5px] text-[var(--color-text-muted)]">
                      Action Performed
                    </dt>
                    <dd className="mt-0.5 font-semibold text-[var(--color-text-primary)]">
                      {selectedEntry.actionLabel}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11.5px] text-[var(--color-text-muted)]">
                      Target User or Resource
                    </dt>
                    <dd className="mt-0.5 font-medium text-[var(--color-text-primary)]">
                      {selectedEntry.targetLabel ??
                        selectedEntry.targetId ??
                        '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11.5px] text-[var(--color-text-muted)]">
                      Admin
                    </dt>
                    <dd className="mt-0.5 text-[var(--color-text-secondary)]">
                      {selectedEntry.adminName}
                      {selectedEntry.adminEmail
                        ? ` · ${selectedEntry.adminEmail}`
                        : ''}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11.5px] text-[var(--color-text-muted)]">
                      Timestamp
                    </dt>
                    <dd className="mt-0.5 text-[var(--color-text-secondary)] tabular-nums">
                      {formatTimestamp(selectedEntry.createdAt)}
                    </dd>
                  </div>
                  {detailsEntries.map(([key, value]) => (
                    <div key={key}>
                      <dt className="text-[11.5px] text-[var(--color-text-muted)]">
                        {humanizeKey(key)}
                      </dt>
                      <dd className="mt-0.5 break-words rounded-md border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-2.5 py-1.5 text-[12.5px] text-[var(--color-text-secondary)]">
                        {formatDetailValue(value)}
                      </dd>
                    </div>
                  ))}
                  <div>
                    <dt className="text-[11.5px] text-[var(--color-text-muted)]">
                      Summary
                    </dt>
                    <dd className="mt-0.5 text-[var(--color-text-secondary)]">
                      {summarizeDetails(selectedEntry.details)}
                    </dd>
                  </div>
                </dl>
              </div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};
