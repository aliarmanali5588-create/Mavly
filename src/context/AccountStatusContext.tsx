import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useAuth } from './AuthContext';
import { supabase } from '../lib/supabaseClient';
import { recordDeviceSession } from '../lib/deviceFingerprint';

export type AccountAccessStatus =
  | 'loading'
  | 'active'
  | 'suspended'
  | 'unknown';

interface AccountStatusSnapshot {
  status: AccountAccessStatus;
  reason: string | null;
  suspendedAt: string | null;
  available: boolean;
}

interface AccountStatusContextValue extends AccountStatusSnapshot {
  refresh: () => void;
}

const AccountStatusContext = createContext<AccountStatusContextValue | null>(
  null
);

const INITIAL_SNAPSHOT: AccountStatusSnapshot = {
  status: 'loading',
  reason: null,
  suspendedAt: null,
  available: false,
};

const REVALIDATE_INTERVAL_MS = 60_000;

interface AccountStatusPayload {
  status?: unknown;
  reason?: unknown;
  suspendedAt?: unknown;
  available?: unknown;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export const AccountStatusProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { user, accessToken, status: authStatus } = useAuth();
  const [snapshot, setSnapshot] =
    useState<AccountStatusSnapshot>(INITIAL_SNAPSHOT);
  const recordedUserRef = useRef<string | null>(null);
  const userRef = useRef(user);
  const accessTokenRef = useRef(accessToken);
  userRef.current = user;
  accessTokenRef.current = accessToken;

  const applyPayload = useCallback((payload: AccountStatusPayload) => {
    const status =
      typeof payload.status === 'string' &&
      payload.status.toLowerCase() === 'suspended'
        ? 'suspended'
        : 'active';
    setSnapshot({
      status,
      reason: status === 'suspended' ? readString(payload.reason) : null,
      suspendedAt:
        status === 'suspended' ? readString(payload.suspendedAt) : null,
      available: payload.available !== false,
    });
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    const token = accessTokenRef.current;
    const currentUser = userRef.current;
    if (!token || !currentUser) return;

    try {
      const response = await fetch('/api/account/status', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        cache: 'no-store',
      });

      if (response.status === 401) {
        setSnapshot((previous) => ({
          ...previous,
          status: 'unknown',
          reason: null,
          suspendedAt: null,
        }));
        return;
      }

      if (!response.ok) return;

      const payload = (await response.json()) as {
        data?: AccountStatusPayload | null;
      };
      if (!payload?.data) return;
      applyPayload(payload.data);
    } catch {
      // Keep the last known state. The server remains authoritative and every
      // protected request performs its own suspension check.
    }
  }, [applyPayload]);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    if (authStatus === 'loading') {
      recordedUserRef.current = null;
      setSnapshot((previous) =>
        previous.status === 'suspended' ? previous : INITIAL_SNAPSHOT
      );
      return;
    }

    if (authStatus !== 'authenticated' || !user || !accessToken) {
      recordedUserRef.current = null;
      setSnapshot({
        status: 'unknown',
        reason: null,
        suspendedAt: null,
        available: false,
      });
      return;
    }

    void refresh();
    if (recordedUserRef.current !== user.id) {
      recordedUserRef.current = user.id;
      const provider =
        typeof user.app_metadata?.provider === 'string'
          ? user.app_metadata.provider
          : 'session';
      void recordDeviceSession({ accessToken, authProvider: provider })
        .then((result) => {
          if (!result.allowed) {
            console.warn(
              '[device-security] existing login activity was not recorded:',
              result.errorCode ?? result.errorMessage
            );
          }
        })
        .catch((error: unknown) => {
          console.warn(
            '[device-security] existing login activity could not be recorded:',
            error
          );
        });
    }
  }, [authStatus, user, accessToken, refresh]);

  useEffect(() => {
    const client = supabase;
    if (!client || !user?.id || !accessToken) return;

    const channel = client
      .channel(`account-status:${user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'mavly_account_status',
          filter: `user_id=eq.${user.id}`,
        },
        (payload) => {
          const row = (payload.new ?? {}) as Record<string, unknown>;
          applyPayload({
            status: row.account_status,
            reason: row.suspension_reason,
            suspendedAt: row.suspended_at,
            available: true,
          });
        }
      )
      .subscribe((status) => {
        if (
          status === 'CHANNEL_ERROR' ||
          status === 'TIMED_OUT' ||
          status === 'CLOSED'
        ) {
          // Realtime is a delivery optimization, never the security boundary.
          // Revalidate against the server when the socket cannot deliver.
          void refreshRef.current();
        }
      });

    return () => {
      void client.removeChannel(channel);
    };
  }, [accessToken, applyPayload, user?.id]);

  useEffect(() => {
    const revalidate = () => {
      if (document.visibilityState === 'visible') {
        void refreshRef.current();
      }
    };

    window.addEventListener('focus', revalidate);
    document.addEventListener('visibilitychange', revalidate);
    const interval = window.setInterval(revalidate, REVALIDATE_INTERVAL_MS);

    return () => {
      window.removeEventListener('focus', revalidate);
      document.removeEventListener('visibilitychange', revalidate);
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    const handleSuspendedEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ reason?: unknown }>).detail;
      setSnapshot({
        status: 'suspended',
        reason: readString(detail?.reason),
        suspendedAt: null,
        available: true,
      });
    };

    window.addEventListener('mavly:account-suspended', handleSuspendedEvent);
    return () => {
      window.removeEventListener('mavly:account-suspended', handleSuspendedEvent);
    };
  }, []);

  const value: AccountStatusContextValue = {
    ...snapshot,
    refresh: () => {
      void refresh();
    },
  };

  return (
    <AccountStatusContext.Provider value={value}>
      {children}
    </AccountStatusContext.Provider>
  );
};

export function useAccountStatus(): AccountStatusContextValue {
  const context = useContext(AccountStatusContext);
  if (!context) {
    throw new Error('useAccountStatus must be used inside AccountStatusProvider');
  }
  return context;
}
