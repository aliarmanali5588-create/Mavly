import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ShieldAlert, UserCheck, UserMinus, Users } from 'lucide-react';
import { MetricCard } from './MetricCard';
import { UserTable } from './UserTable';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import {
  fetchAdminUserDetail,
  fetchAdminUsers,
  reactivateAdminUser,
  suspendAdminUser,
} from './adminUsersApi';
import {
  adjustUserCredits as submitUserCreditAdjustment,
  assignUserPlan,
  clearUserPlanAssignment,
  fetchPlanAssignment,
  type AdminPlanAssignmentState,
  type AdminPlanKey,
} from './adminPlanApi';
import type {
  AdminUserDetail,
  AdminUserFilters,
  AdminUserRecord,
  AdminUsersSummary,
  AdminUserStatus,
  MavlyPlanTier,
} from './adminData';

const DEFAULT_FILTERS: AdminUserFilters = {
  search: '',
  plan: 'all',
  status: 'all',
  joinDate: 'all',
};

function describeAdminError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'The user directory could not be loaded.';
}

export const AdminUsersPage: React.FC = () => {
  const { accessToken } = useAuth();
  const [users, setUsers] = useState<AdminUserRecord[]>([]);
  const [summary, setSummary] = useState<AdminUsersSummary | null>(null);
  const [filters, setFilters] = useState<AdminUserFilters>(DEFAULT_FILTERS);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState({ total: 0, limit: 200 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSequence = useRef(0);

  const loadUsers = useCallback(
    async (
      nextFilters: AdminUserFilters,
      options: { showLoading?: boolean; offset?: number } = {}
    ): Promise<void> => {
      if (!accessToken) {
        setUsers([]);
        setSummary(null);
        setPage({ total: 0, limit: 200 });
        setLoading(false);
        setError('Your admin session has expired. Sign in again.');
        return;
      }

      const sequence = ++requestSequence.current;
      if (options.showLoading !== false) setLoading(true);
      setError(null);

      try {
        const result = await fetchAdminUsers(accessToken, nextFilters, {
          offset: options.offset,
        });
        if (sequence !== requestSequence.current) return;
        const requestedOffset = options.offset ?? 0;
        const lastPageOffset =
          result.total === 0
            ? 0
            : Math.floor((result.total - 1) / result.limit) * result.limit;
        if (requestedOffset > lastPageOffset) {
          setOffset(lastPageOffset);
          return;
        }
        setUsers(result.users);
        setSummary(result.summary);
        setPage({ total: result.total, limit: result.limit });
      } catch (err) {
        if (sequence !== requestSequence.current) return;
        setError(describeAdminError(err));
      } finally {
        if (sequence === requestSequence.current) setLoading(false);
      }
    },
    [accessToken]
  );

  useEffect(() => {
    // Debounce search typing and rapid filter changes while keeping every
    // filter combination server-side and authoritative.
    const timer = window.setTimeout(() => {
      void loadUsers(filters, { offset });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [filters, loadUsers, offset]);

  // Keep the latest filters and loader in refs so the Realtime channel below
  // subscribes exactly once per session instead of re-subscribing on every
  // keystroke, while still refreshing with the current filter set.
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  const loadUsersRef = useRef(loadUsers);
  loadUsersRef.current = loadUsers;

  const refreshQuietly = useCallback(() => {
    void loadUsersRef.current(filtersRef.current, {
      showLoading: false,
      offset: offsetRef.current,
    });
  }, []);

  useEffect(() => {
    const client = supabase;
    if (!client || !accessToken) return;

    // The admin has a SELECT policy on every status row, so Realtime keeps
    // the directory and summary cards synchronized without a page refresh.
    const channel = client
      .channel('admin-account-status-directory')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'mavly_account_status',
        },
        () => {
          refreshQuietly();
        }
      )
      .subscribe();

    return () => {
      void client.removeChannel(channel);
    };
  }, [accessToken, refreshQuietly]);

  useEffect(() => {
    const refreshVisibleDirectory = () => {
      if (document.visibilityState === 'visible') refreshQuietly();
    };
    window.addEventListener('focus', refreshVisibleDirectory);
    const interval = window.setInterval(refreshVisibleDirectory, 60_000);
    return () => {
      window.removeEventListener('focus', refreshVisibleDirectory);
      window.clearInterval(interval);
    };
  }, [refreshQuietly]);

  const handleFiltersChange = useCallback((nextFilters: AdminUserFilters) => {
    setFilters(nextFilters);
    setOffset(0);
  }, []);

  const handleToggleUserStatus = useCallback(
    async (
      userId: string,
      nextStatus: AdminUserStatus,
      reason?: string
    ): Promise<AdminUserDetail> => {
      if (!accessToken) {
        throw new Error('Your admin session has expired. Sign in again.');
      }

      const detail =
        nextStatus === 'Suspended'
          ? await suspendAdminUser(accessToken, userId, reason ?? '')
          : await reactivateAdminUser(accessToken, userId);

      setUsers((previous) =>
        previous.map((user) => (user.id === detail.user.id ? detail.user : user))
      );
      refreshQuietly();
      return detail;
    },
    [accessToken, refreshQuietly]
  );

  const handleSuspendUser = useCallback(
    (userId: string, reason: string) =>
      handleToggleUserStatus(userId, 'Suspended', reason),
    [handleToggleUserStatus]
  );

  const handleReactivateUser = useCallback(
    (userId: string) => handleToggleUserStatus(userId, 'Active'),
    [handleToggleUserStatus]
  );

  const handleLoadUserDetail = useCallback(
    async (userId: string): Promise<AdminUserDetail> => {
      if (!accessToken) {
        throw new Error('Your admin session has expired. Sign in again.');
      }
      return fetchAdminUserDetail(accessToken, userId);
    },
    [accessToken]
  );

  /**
   * Assign a plan. This calls the real admin endpoint: the server records an
   * administrator grant, provisions the plan's monthly allowance and writes an
   * audit entry. No Dodo subscription or payment record is touched.
   */
  const handleChangeUserPlan = useCallback(
    async (
      userId: string,
      nextPlan: MavlyPlanTier,
      options?: {
        durationDays: 7 | 30 | 90 | null;
        reason: string;
        idempotencyKey: string;
        custom?: {
          features: string[];
          creditAllocation: number | null;
          limits: Record<string, number>;
        } | null;
      }
    ) => {
      if (!accessToken) {
        throw new Error('Your admin session has expired. Sign in again.');
      }
      const planKey = nextPlan.toLowerCase() as AdminPlanKey;
      const result = await assignUserPlan(accessToken, userId, {
        planKey,
        durationDays: options?.durationDays ?? 30,
        reason: options?.reason ?? 'Administrator plan assignment',
        idempotencyKey:
          options?.idempotencyKey ?? `assign:${userId}:${crypto.randomUUID()}`,
        custom: options?.custom ?? null,
      });

      setUsers((previous) =>
        previous.map((user) =>
          user.id === userId ? { ...user, plan: nextPlan } : user
        )
      );

      return result;
    },
    [accessToken]
  );

  /** Revoke the active assignment and fall back to the verified plan. */
  const handleClearUserPlan = useCallback(
    async (userId: string, reason: string) => {
      if (!accessToken) {
        throw new Error('Your admin session has expired. Sign in again.');
      }
      const result = await clearUserPlanAssignment(accessToken, userId, reason);
      loadUsersRef.current(filtersRef.current, {
        offset: offsetRef.current,
      });
      return result;
    },
    [accessToken]
  );

  const handleLoadPlanAssignment = useCallback(
    async (userId: string): Promise<AdminPlanAssignmentState> => {
      if (!accessToken) {
        throw new Error('Your admin session has expired. Sign in again.');
      }
      return fetchPlanAssignment(accessToken, userId);
    },
    [accessToken]
  );

  const handleAdjustUserCredits = useCallback(
    async (
      userId: string,
      input: {
        amount: number;
        category: string;
        reason: string;
        reference?: string | null;
        idempotencyKey: string;
      }
    ) => {
      if (!accessToken) {
        throw new Error('Your admin session has expired. Sign in again.');
      }
      const result = await submitUserCreditAdjustment(
        accessToken,
        userId,
        input
      );
      loadUsersRef.current(filtersRef.current, {
        offset: offsetRef.current,
      });
      return result;
    },
    [accessToken]
  );

  const counts = useMemo(
    () => ({
      total: summary ? String(summary.total) : loading ? '…' : '—',
      free: summary ? String(summary.free) : loading ? '…' : '—',
      paid: summary ? String(summary.paid) : loading ? '…' : '—',
      suspended: summary ? String(summary.suspended) : loading ? '…' : '—',
    }),
    [loading, summary]
  );

  return (
    <div className="space-y-6">
      {/* Page Introduction */}
      <div>
        <h2 className="text-[22px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[24px]">
          Users
        </h2>
        <p className="mt-1 text-[13.5px] text-[var(--color-text-secondary)]">
          Manage Mavly accounts, subscriptions and account status.
        </p>
      </div>

      {/* 4 User Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Total Users"
          value={counts.total}
          helperText="Registered Mavly accounts"
          icon={Users}
        />
        <MetricCard
          label="Free Users"
          value={counts.free}
          helperText="Accounts on the Free tier"
          icon={UserMinus}
        />
        <MetricCard
          label="Paid Users"
          value={counts.paid}
          helperText="Accounts with active paid subscriptions"
          icon={UserCheck}
        />
        <MetricCard
          label="Suspended Users"
          value={counts.suspended}
          helperText="Accounts currently restricted"
          icon={ShieldAlert}
        />
      </div>

      {/* Interactive Search, Filters & User Table */}
      <UserTable
        users={users}
        total={page.total}
        pageOffset={offset}
        pageLimit={page.limit}
        onPageChange={setOffset}
        loading={loading}
        error={error}
        onFiltersChange={handleFiltersChange}
        onRetry={() => {
          void loadUsers(filters, { offset });
        }}
        onChangeUserPlan={handleChangeUserPlan}
        onClearUserPlan={handleClearUserPlan}
        onAdjustUserCredits={handleAdjustUserCredits}
        onLoadPlanAssignment={handleLoadPlanAssignment}
        onSuspendUser={handleSuspendUser}
        onReactivateUser={handleReactivateUser}
        onLoadUserDetail={handleLoadUserDetail}
      />
    </div>
  );
};
