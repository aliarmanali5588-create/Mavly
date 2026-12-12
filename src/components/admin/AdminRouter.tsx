import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { AdminApiError, fetchAdminSession } from './adminAnalyticsApi';
import { AdminAuthPage } from './AdminAuthPage';
import { AdminLayout } from './AdminLayout';
import {
  ADMIN_ROUTES,
  type AdminDashboardRoute,
  type AdminSession,
} from './adminData';

const DASHBOARD_ROUTES_LIST: readonly AdminDashboardRoute[] = [
  ADMIN_ROUTES.overview,
  ADMIN_ROUTES.users,
  ADMIN_ROUTES.payments,
  ADMIN_ROUTES.controls,
  ADMIN_ROUTES.security,
  ADMIN_ROUTES.activity,
];

type VerificationState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'authorized'; admin: AdminSession }
  | { status: 'denied'; message: string }
  | { status: 'error'; message: string };

interface AdminRouterProps {
  normalizedPath: string;
  onNavigate: (path: string) => void;
  onReplacePath: (path: string) => void;
}

export const AdminRouter: React.FC<AdminRouterProps> = ({
  normalizedPath,
  onNavigate,
  onReplacePath,
}) => {
  const { accessToken, status: authStatus, signOut } = useAuth();
  const [verification, setVerification] = useState<VerificationState>({
    status: 'idle',
  });
  const [deniedMessage, setDeniedMessage] = useState<string | null>(null);
  const handledDeniedRef = useRef<string | null>(null);

  const isAuthRoute = normalizedPath === ADMIN_ROUTES.auth;
  const isAuthLoading = authStatus === 'loading';

  // Verify the server session whenever the Supabase access token changes.
  // The browser never decides admin access on its own: /api/admin/session
  // validates the JWT and compares the confirmed email with the allowlist.
  useEffect(() => {
    if (isAuthLoading) return;

    if (!accessToken) {
      setVerification({ status: 'idle' });
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    // Keep an already-authorized console mounted while a refreshed token is
    // re-verified in the background; only the first check shows the splash.
    setVerification((previous) =>
      previous.status === 'authorized' ? previous : { status: 'checking' }
    );

    fetchAdminSession(accessToken, controller.signal)
      .then((data) => {
        if (cancelled) return;
        setDeniedMessage(null);
        setVerification({ status: 'authorized', admin: data.admin });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof AdminApiError) {
          if (error.status === 401 || error.status === 403) {
            setVerification({ status: 'denied', message: error.message });
            return;
          }
          setVerification((previous) =>
            previous.status === 'authorized'
              ? previous
              : { status: 'error', message: error.message }
          );
          return;
        }
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }
        setVerification((previous) =>
          previous.status === 'authorized'
            ? previous
            : {
                status: 'error',
                message: 'Administrator access could not be verified.',
              }
        );
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [accessToken, isAuthLoading]);

  // A signed-in but unauthorized Google account is signed out immediately and
  // returned to the single-button login screen with an explanation. This keeps
  // the login design unchanged and lets the user choose the right account.
  useEffect(() => {
    if (verification.status !== 'denied') return;
    if (!accessToken) return;
    if (handledDeniedRef.current === accessToken) return;
    handledDeniedRef.current = accessToken;
    setDeniedMessage(verification.message);
    void signOut();
  }, [verification, accessToken, signOut]);

  useEffect(() => {
    if (isAuthLoading) return;

    if (!accessToken) {
      if (!isAuthRoute) {
        onReplacePath(ADMIN_ROUTES.auth);
      }
      return;
    }

    if (verification.status === 'authorized') {
      if (isAuthRoute || normalizedPath === '/adminsh') {
        onReplacePath(ADMIN_ROUTES.overview);
      }
    }
  }, [
    accessToken,
    isAuthLoading,
    isAuthRoute,
    normalizedPath,
    verification.status,
    onReplacePath,
  ]);

  if (isAuthLoading) {
    return (
      <main className="flex min-h-[100dvh] w-full items-center justify-center bg-[var(--color-background)] px-4 py-10 text-[var(--color-text-primary)]">
        <p className="text-[13.5px] text-[var(--color-text-secondary)]">
          Checking your session…
        </p>
      </main>
    );
  }

  if (!accessToken) {
    return (
      <AdminAuthPage
        onNavigate={onNavigate}
        redirectedFromGuard={!isAuthRoute && !deniedMessage}
        errorMessage={deniedMessage}
      />
    );
  }

  if (verification.status === 'denied') {
    return (
      <AdminAuthPage
        onNavigate={onNavigate}
        redirectedFromGuard={false}
        errorMessage={verification.message}
      />
    );
  }

  if (verification.status === 'checking' || verification.status === 'idle') {
    return (
      <main className="flex min-h-[100dvh] w-full items-center justify-center bg-[var(--color-background)] px-4 py-10 text-[var(--color-text-primary)]">
        <p className="text-[13.5px] text-[var(--color-text-secondary)]">
          Verifying administrator access…
        </p>
      </main>
    );
  }

  if (verification.status === 'error') {
    return (
      <AdminAuthPage
        onNavigate={onNavigate}
        redirectedFromGuard={false}
        errorMessage={verification.message}
        onRetry={() => {
          // Re-run verification by nudging the effect with the same token.
          setVerification({ status: 'idle' });
          const retry = async () => {
            if (!accessToken) return;
            setVerification({ status: 'checking' });
            try {
              const data = await fetchAdminSession(accessToken);
              setVerification({ status: 'authorized', admin: data.admin });
            } catch (error) {
              setVerification({
                status: 'error',
                message:
                  error instanceof AdminApiError
                    ? error.message
                    : 'Administrator access could not be verified.',
              });
            }
          };
          void retry();
        }}
      />
    );
  }

  const resolvedRoute: AdminDashboardRoute = (
    DASHBOARD_ROUTES_LIST as readonly string[]
  ).includes(normalizedPath)
    ? (normalizedPath as AdminDashboardRoute)
    : ADMIN_ROUTES.overview;

  return (
    <AdminLayout
      activeRoute={resolvedRoute}
      session={verification.admin}
      onNavigate={onNavigate}
    />
  );
};
