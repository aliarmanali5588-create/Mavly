import React from 'react';
import { ChevronRight, LogOut, Menu, Moon, Sun } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import {
  ADMIN_ROUTES,
  type AdminDashboardRoute,
  type AdminSession,
} from './adminData';

const ROUTE_META: Record<
  AdminDashboardRoute,
  { title: string; breadcrumb: string }
> = {
  [ADMIN_ROUTES.overview]: { title: 'Overview', breadcrumb: 'Overview' },
  [ADMIN_ROUTES.users]: { title: 'Users', breadcrumb: 'Users' },
  [ADMIN_ROUTES.payments]: { title: 'Payments', breadcrumb: 'Payments' },
  [ADMIN_ROUTES.controls]: {
    title: 'Platform Controls',
    breadcrumb: 'Platform Controls',
  },
  [ADMIN_ROUTES.activity]: {
    title: 'Activity Log',
    breadcrumb: 'Activity Log',
  },
};

interface AdminHeaderProps {
  activeRoute: AdminDashboardRoute;
  session: AdminSession;
  onOpenMobileMenu: () => void;
  onNavigateRoute: (route: AdminDashboardRoute) => void;
  onSignOut: () => void;
}

export const AdminHeader: React.FC<AdminHeaderProps> = ({
  activeRoute,
  session,
  onOpenMobileMenu,
  onNavigateRoute,
  onSignOut,
}) => {
  const meta = ROUTE_META[activeRoute];
  const { theme, toggleTheme } = useTheme();
  const themeToggleLabel =
    theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode';

  return (
    <header className="sticky top-0 z-30 flex min-h-[60px] w-full shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 sm:min-h-[64px] sm:gap-4 sm:px-7 sm:py-2.5">
      {/* Left: Mobile trigger + Breadcrumbs & Current Page Title */}
      <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open admin menu"
          className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] text-[var(--color-text-primary)] transition-colors duration-150 hover:border-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] md:hidden"
        >
          <Menu className="h-4 w-4" strokeWidth={1.85} />
        </button>

        <div className="min-w-0">
          <nav
            aria-label="Admin breadcrumb"
            className="hidden items-center gap-1 text-[11.5px] text-[var(--color-text-muted)] sm:flex"
          >
            <button
              type="button"
              onClick={() => onNavigateRoute(ADMIN_ROUTES.overview)}
              className="cursor-pointer font-medium transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:underline"
            >
              Mavly Admin
            </button>
            <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate font-medium text-[var(--color-text-secondary)]">
              {meta.breadcrumb}
            </span>
          </nav>
          <h1 className="truncate text-[15.5px] font-semibold leading-[1.2] tracking-[-0.02em] text-[var(--color-text-primary)] sm:text-[16px]">
            {meta.title}
          </h1>
        </div>
      </div>

      {/* Right: Verified admin indicator + Admin Identity + Theme Toggle + Sign Out */}
      <div className="flex shrink-0 items-center gap-2 sm:gap-3.5">
        <span className="hidden rounded-md border border-[var(--color-accent)]/25 bg-[var(--color-accent-tint)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-accent)] whitespace-nowrap sm:inline-block">
          Verified Admin
        </span>

        <div className="flex items-center gap-2.5 border-l border-[var(--color-border)] pl-2 sm:pl-3.5">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--color-accent)]/25 bg-[var(--color-accent-tint)] text-[12px] font-semibold text-[var(--color-text-primary)]"
          >
            {session.initials}
          </span>
          <div className="hidden text-left lg:block">
            <p className="text-[13px] font-medium leading-[1.2] text-[var(--color-text-primary)] whitespace-nowrap">
              {session.name}
            </p>
            <p className="mt-0.5 text-[11px] leading-[1.2] text-[var(--color-text-muted)] whitespace-nowrap">
              {session.roleLabel}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={toggleTheme}
          aria-label={themeToggleLabel}
          title={themeToggleLabel}
          aria-pressed={theme === 'dark'}
          className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-accent)]/55 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
        >
          {theme === 'dark' ? (
            <Sun className="h-4 w-4 text-[var(--color-accent)]" strokeWidth={1.85} />
          ) : (
            <Moon className="h-4 w-4" strokeWidth={1.85} />
          )}
        </button>

        <button
          type="button"
          onClick={onSignOut}
          aria-label="Sign out of Mavly Admin"
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-elevated)] px-2.5 text-[12.5px] font-medium text-[var(--color-text-secondary)] whitespace-nowrap shrink-0 transition-colors duration-150 hover:border-[var(--color-accent)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] sm:px-3"
        >
          <LogOut className="h-3.5 w-3.5" strokeWidth={1.85} />
          <span className="hidden sm:inline">Sign Out</span>
        </button>
      </div>
    </header>
  );
};
