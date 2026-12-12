import React, { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ActivityLogTable } from './ActivityLogTable';
import { AdminHeader } from './AdminHeader';
import { AdminOverviewPage } from './AdminOverviewPage';
import { AdminPaymentsPage } from './AdminPaymentsPage';
import { AdminDeviceSecurityPage } from './AdminDeviceSecurityPage';
import { AdminSidebar } from './AdminSidebar';
import { AdminUsersPage } from './AdminUsersPage';
import { BannerEditor } from './BannerEditor';
import { recordAdminLogout } from './adminActivityApi';
import { useAuth } from '../../context/AuthContext';
import {
  ADMIN_ROUTES,
  type AdminDashboardRoute,
  type AdminSession,
} from './adminData';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

interface AdminLayoutProps {
  activeRoute: AdminDashboardRoute;
  session: AdminSession;
  onNavigate: (path: string) => void;
}

export const AdminLayout: React.FC<AdminLayoutProps> = ({
  activeRoute,
  session,
  onNavigate,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const { signOut, accessToken } = useAuth();
  const mainScrollRef = useRef<HTMLDivElement>(null);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    mainScrollRef.current?.scrollTo({ top: 0 });
  }, [activeRoute]);

  const handleSignOut = async () => {
    if (accessToken) {
      // Best-effort audit of the sign-out while the token is still valid.
      await recordAdminLogout(accessToken);
    }
    await signOut();
    onNavigate(ADMIN_ROUTES.auth);
  };

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-[var(--color-background)] text-[var(--color-text-primary)]">
      <AdminSidebar
        activeRoute={activeRoute}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed((prev) => !prev)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onNavigateRoute={(route) => onNavigate(route)}
      />

      <div
        ref={mainScrollRef}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden overscroll-y-contain"
      >
        <AdminHeader
          activeRoute={activeRoute}
          session={session}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onNavigateRoute={(route) => onNavigate(route)}
          onSignOut={handleSignOut}
        />

        <main className="mx-auto w-full max-w-[1320px] flex-1 px-4 py-6 sm:px-7 sm:py-8">
          <motion.div
            key={activeRoute}
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.22, ease: easeMinimal }}
          >
            {activeRoute === ADMIN_ROUTES.overview && (
              <AdminOverviewPage />
            )}

            {activeRoute === ADMIN_ROUTES.users && <AdminUsersPage />}

            {activeRoute === ADMIN_ROUTES.payments && <AdminPaymentsPage />}

            {activeRoute === ADMIN_ROUTES.controls && <BannerEditor />}

            {activeRoute === ADMIN_ROUTES.security && (
              <AdminDeviceSecurityPage />
            )}

            {activeRoute === ADMIN_ROUTES.activity && <ActivityLogTable />}
          </motion.div>
        </main>
      </div>
    </div>
  );
};
