import React from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  CreditCard,
  LayoutGrid,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import mainLogoUrl from '../../../Mainlogo.png';
import { ADMIN_ROUTES, type AdminDashboardRoute } from './adminData';

const easeSlide = [0.4, 0, 0.2, 1] as const;

export const ADMIN_NAV_ITEMS: readonly {
  route: AdminDashboardRoute;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}[] = [
  { route: ADMIN_ROUTES.overview, label: 'Overview', icon: LayoutGrid },
  { route: ADMIN_ROUTES.users, label: 'Users', icon: Users },
  { route: ADMIN_ROUTES.payments, label: 'Payments', icon: CreditCard },
  {
    route: ADMIN_ROUTES.controls,
    label: 'Platform Controls',
    icon: SlidersHorizontal,
  },
  { route: ADMIN_ROUTES.security, label: 'Device Security', icon: ShieldCheck },
  { route: ADMIN_ROUTES.activity, label: 'Activity Log', icon: ClipboardList },
];

interface AdminSidebarProps {
  activeRoute: AdminDashboardRoute;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onNavigateRoute: (route: AdminDashboardRoute) => void;
}

export const AdminSidebar: React.FC<AdminSidebarProps> = ({
  activeRoute,
  isCollapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  onNavigateRoute,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const [tooltip, setTooltip] = React.useState<{
    label: string;
    top: number;
    left: number;
  } | null>(null);

  const showCollapsedTooltip = (
    el: HTMLElement,
    label: string,
    collapsed: boolean,
    isMobile: boolean
  ) => {
    if (!collapsed || isMobile) return;
    const rect = el.getBoundingClientRect();
    setTooltip({
      label,
      top: rect.top + rect.height / 2,
      left: rect.right + 10,
    });
  };

  const renderNavList = (collapsed: boolean, isMobile = false) => (
    <nav aria-label="Admin navigation" className="flex flex-col gap-1 px-2.5">
      {ADMIN_NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const isActive = activeRoute === item.route;

        return (
          <div key={item.route} className="relative">
            <button
              type="button"
              aria-current={isActive ? 'page' : undefined}
              aria-label={collapsed ? item.label : undefined}
              title={collapsed ? item.label : undefined}
              onMouseEnter={(e) =>
                showCollapsedTooltip(
                  e.currentTarget,
                  item.label,
                  collapsed,
                  isMobile
                )
              }
              onMouseLeave={() => setTooltip(null)}
              onFocus={(e) =>
                showCollapsedTooltip(
                  e.currentTarget,
                  item.label,
                  collapsed,
                  isMobile
                )
              }
              onBlur={() => setTooltip(null)}
              onClick={() => {
                setTooltip(null);
                onNavigateRoute(item.route);
                if (isMobile) onCloseMobile();
              }}
              className={`relative flex w-full cursor-pointer items-center rounded-lg transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                isMobile ? 'h-11' : 'h-10'
              } ${
                collapsed ? 'justify-center px-0' : 'gap-3 px-3'
              } ${
                isActive
                  ? 'text-[var(--color-text-primary)]'
                  : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              {isActive && (
                <motion.span
                  layoutId={
                    isMobile
                      ? 'admin-sidebar-active-mobile'
                      : 'admin-sidebar-active-desktop'
                  }
                  transition={
                    shouldReduceMotion
                      ? { duration: 0 }
                      : { duration: 0.24, ease: easeSlide }
                  }
                  aria-hidden="true"
                  className="absolute inset-0 z-0 rounded-lg border border-[var(--color-accent)]/25 bg-[var(--color-accent-tint)]"
                />
              )}

              <Icon
                className={`relative z-10 h-[17px] w-[17px] shrink-0 transition-colors duration-150 ${
                  isActive ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'
                }`}
                strokeWidth={1.85}
              />

              {!collapsed && (
                <span className="relative z-10 truncate text-[13.5px] font-medium whitespace-nowrap">
                  {item.label}
                </span>
              )}
            </button>
          </div>
        );
      })}
    </nav>
  );

  return (
    <>
      {/* Desktop Persistent Collapsible Sidebar */}
      <motion.aside
        aria-label="Mavly Admin sidebar"
        initial={false}
        animate={{ width: isCollapsed ? 72 : 244 }}
        transition={
          shouldReduceMotion
            ? { duration: 0 }
            : { duration: 0.24, ease: easeSlide }
        }
        className="hidden h-[100dvh] shrink-0 flex-col overflow-y-auto overscroll-y-contain border-r border-[var(--color-border)] bg-[var(--color-surface)] md:flex"
      >
        <div
          className={`flex h-[64px] shrink-0 items-center border-b border-[var(--color-divider)] ${
            isCollapsed ? 'justify-center px-2' : 'justify-between px-4'
          }`}
        >
          {!isCollapsed ? (
            <div className="flex min-w-0 items-center gap-2">
              <img
                src={mainLogoUrl}
                alt="Mavly"
                className="mavly-logo-img h-[22px] w-auto shrink-0"
                decoding="async"
              />
              <span className="truncate text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--color-accent)]">
                MAVLY ADMIN
              </span>
            </div>
          ) : (
            <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[12px] font-semibold text-[var(--color-text-primary)]">
              M
            </span>
          )}

          {!isCollapsed && (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="Collapse admin sidebar"
              title="Collapse sidebar"
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--color-text-muted)] transition-colors duration-150 hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={1.85} />
            </button>
          )}
        </div>

        <div className="flex-1 py-4">
          {!isCollapsed && (
            <p className="px-5 pb-2 text-[11px] font-medium uppercase tracking-[0.07em] text-[var(--color-text-muted)]">
              Control Center
            </p>
          )}
          {renderNavList(isCollapsed)}
        </div>

        <div className="border-t border-[var(--color-divider)] p-3">
          {isCollapsed ? (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="Expand admin sidebar"
              title="Expand sidebar"
              className="mx-auto flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-accent)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <ChevronRight className="h-4 w-4" strokeWidth={1.85} />
            </button>
          ) : (
            <div className="rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3 py-2.5 text-[11.5px] leading-[1.45] text-[var(--color-text-muted)]">
              <p className="font-medium text-[var(--color-text-primary)]">Admin Console</p>
              <p className="mt-0.5">All records shown are live platform data.</p>
            </div>
          )}
        </div>
      </motion.aside>

      {/* Mobile Slide-In Drawer */}
      <AnimatePresence>
        {mobileOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Admin navigation drawer"
            className="fixed inset-0 z-50 flex md:hidden"
          >
            <motion.div
              initial={shouldReduceMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={shouldReduceMotion ? undefined : { opacity: 0 }}
              transition={{ duration: 0.18, ease: easeSlide }}
              onClick={onCloseMobile}
              className="fixed inset-0 bg-[var(--color-scrim)]"
            />

            <motion.aside
              initial={shouldReduceMotion ? false : { x: -260 }}
              animate={{ x: 0 }}
              exit={shouldReduceMotion ? undefined : { x: -260 }}
              transition={{ duration: 0.24, ease: easeSlide }}
              className="relative z-10 flex h-full w-[264px] max-w-[82vw] flex-col border-r border-[var(--color-border)] bg-[var(--color-surface)]"
            >
              <div className="flex h-[64px] items-center justify-between border-b border-[var(--color-divider)] px-4">
                <div className="flex items-center gap-2">
                  <img
                    src={mainLogoUrl}
                    alt="Mavly"
                    className="mavly-logo-img h-[22px] w-auto"
                    decoding="async"
                  />
                  <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--color-accent)]">
                    MAVLY ADMIN
                  </span>
                </div>

                <button
                  type="button"
                  onClick={onCloseMobile}
                  aria-label="Close navigation menu"
                  className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <X className="h-4 w-4" strokeWidth={1.85} />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto py-4">
                {renderNavList(false, true)}
              </div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {isCollapsed && tooltip && (
        <span
          role="tooltip"
          style={{ top: tooltip.top, left: tooltip.left }}
          className="pointer-events-none fixed z-50 hidden -translate-y-1/2 whitespace-nowrap rounded-md border border-[var(--color-border-strong)] bg-[var(--color-text-primary)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-background)] md:inline-block"
        >
          {tooltip.label}
        </span>
      )}
    </>
  );
};
