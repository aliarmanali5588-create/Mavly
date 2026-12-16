import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { CreditCard, FileText, Globe, User } from 'lucide-react';
import type { DashboardRoute } from '../dashboardData';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

export type SettingsRoute =
  | '/dashboard/settings/account'
  | '/dashboard/settings/domains'
  | '/dashboard/settings/billing'
  | '/dashboard/settings/invoices';

const SETTINGS_NAV_ITEMS: readonly {
  route: SettingsRoute;
  label: string;
  icon: React.FC<{ className?: string; strokeWidth?: number }>;
}[] = [
  {
    route: '/dashboard/settings/account',
    label: 'Account',
    icon: User,
  },
  {
    route: '/dashboard/settings/domains',
    label: 'Domains',
    icon: Globe,
  },
  {
    route: '/dashboard/settings/billing',
    label: 'Plans and Billing',
    icon: CreditCard,
  },
  {
    route: '/dashboard/settings/invoices',
    label: 'Invoices',
    icon: FileText,
  },
];

interface SettingsLayoutProps {
  activeRoute: SettingsRoute;
  onNavigateSettings: (route: DashboardRoute) => void;
  children: React.ReactNode;
}

export const SettingsLayout: React.FC<SettingsLayoutProps> = ({
  activeRoute,
  onNavigateSettings,
  children,
}) => {
  const shouldReduceMotion = useReducedMotion();

  return (
    <div className="mx-auto w-full max-w-[1120px] px-4 pb-14 pt-6 sm:px-8 sm:pb-16 sm:pt-10">
      <div className="border-b border-[var(--color-divider)] pb-5">
        <p className="text-[11.5px] font-medium tracking-[0.08em] uppercase text-[var(--color-accent)]">
          WORKSPACE SETTINGS
        </p>
        <p className="mt-1 text-[13.5px] text-[var(--color-text-muted)]">
          Account, project domains, plan details, and billing records for Mavly.
        </p>
      </div>

      {/* Mobile / Tablet Settings Navigation */}
      <nav
        aria-label="Settings sections"
        className="mt-5 flex flex-wrap gap-1.5 border-b border-[var(--color-divider)] pb-4 lg:hidden"
      >
        {SETTINGS_NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeRoute === item.route;

          return (
            <button
              key={item.route}
              type="button"
              aria-current={isActive ? 'page' : undefined}
              onClick={() => onNavigateSettings(item.route)}
              className={`relative inline-flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                isActive
                  ? 'bg-[var(--color-accent-tint)] text-[var(--color-text-primary)]'
                  : 'text-[var(--color-text-muted)] hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              <Icon
                className={`h-3.5 w-3.5 shrink-0 ${
                  isActive ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'
                }`}
                strokeWidth={1.85}
              />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Desktop Two-Column Settings Workspace */}
      <div className="mt-6 grid grid-cols-1 gap-8 lg:grid-cols-[224px_minmax(0,1fr)] lg:items-start">
        <aside className="hidden lg:sticky lg:top-[88px] lg:block">
          <nav
            aria-label="Settings navigation"
            className="space-y-1 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-2"
          >
            {SETTINGS_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeRoute === item.route;

              return (
                <button
                  key={item.route}
                  type="button"
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => onNavigateSettings(item.route)}
                  className={`relative flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13.5px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                    isActive
                      ? 'bg-[var(--color-accent-tint)] text-[var(--color-text-primary)]'
                      : 'text-[var(--color-text-muted)] hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId="settings-desktop-nav-indicator"
                      transition={
                        shouldReduceMotion
                          ? { duration: 0 }
                          : { duration: 0.22, ease: easeMinimal }
                      }
                      aria-hidden="true"
                      className="absolute left-0 top-1/2 h-4 w-[2.5px] -translate-y-1/2 rounded-full bg-[var(--color-accent)]"
                    />
                  )}
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      isActive ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'
                    }`}
                    strokeWidth={1.85}
                  />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <motion.div
          key={activeRoute}
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.24, ease: easeMinimal }}
          className="min-w-0"
        >
          {children}
        </motion.div>
      </div>
    </div>
  );
};
