import React, { useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  BookOpen,
  ChevronUp,
  CreditCard,
  Folder,
  Globe,
  House,
  LayoutTemplate,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Users,
  X,
} from 'lucide-react';
import mainLogoUrl from '../../../Mainlogo.png';
import {
  type AccountProfileState,
  type DashboardRoute,
  type DemoWebsiteProject,
} from './dashboardData';
import {
  MavlyCreditCard,
  MavlyCreditCompactTile,
} from '../credits/MavlyCreditWidget';
import { ProfileDropdown } from './ProfileDropdown';
import { useTheme } from '../../context/ThemeContext';
import { useCreditBalance } from '../../hooks/useCreditBalance';
import { useEntitlements } from '../../hooks/useEntitlements';
import { formatCredits } from '../../services/creditsApi';
import type { TotalumProjectSummary } from '../../services/totalumApi';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

interface DashboardSidebarProps {
  activeRoute: DashboardRoute;
  userProfile: AccountProfileState;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  websites: DemoWebsiteProject[];
  liveProjects?: TotalumProjectSummary[];
  highlightedWebsiteId: string | null;
  onNavigateDashboard: (
    route: DashboardRoute,
    highlightId?: string | null
  ) => void;
  onNavigateExternalRoute: (path: string) => void;
  onShowPhaseNotice: (message: string) => void;
}

const PRIMARY_NAV = [
  { id: 'home', label: 'Home', icon: House, route: '/dashboard' as DashboardRoute },
  { id: 'templates', label: 'Templates', icon: LayoutTemplate, route: '/dashboard/templates' as DashboardRoute },
  {
    id: 'websites',
    label: 'All Websites',
    icon: Folder,
    route: '/dashboard/websites' as DashboardRoute,
  },
] as const;

const SECONDARY_NAV = [
  {
    id: 'pricing',
    label: 'Pricing',
    icon: CreditCard,
    route: '/dashboard/pricing' as DashboardRoute,
  },
  {
    id: 'docs',
    label: 'Documentation',
    icon: BookOpen,
    route: '/dashboard/docs' as DashboardRoute,
  },
  {
    id: 'community',
    label: 'Community',
    icon: Users,
    route: '/dashboard/community' as DashboardRoute,
  },
] as const;

export const DashboardSidebar: React.FC<DashboardSidebarProps> = ({
  activeRoute,
  userProfile,
  isCollapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  websites,
  liveProjects = [],
  highlightedWebsiteId,
  onNavigateDashboard,
  onNavigateExternalRoute,
  onShowPhaseNotice,
}) => {
  const { theme } = useTheme();
  const shouldReduceMotion = useReducedMotion();
  const { summary: creditSummary, loading: creditLoading, error: creditError } = useCreditBalance();
  const { entitlements } = useEntitlements();
  const [profileOpen, setProfileOpen] = useState(false);

  const creditIsLive = Boolean(creditSummary);
  const subscriptionCredits = creditSummary
    ? Number(creditSummary.subscriptionCredits)
    : 0;
  const adminPlanCredits = creditSummary
    ? Number(creditSummary.adminPlanCredits)
    : 0;
  const purchasedCredits = creditSummary
    ? Number(creditSummary.purchasedCredits)
    : 0;
  const referralCredits = creditSummary
    ? Number(creditSummary.availableReferralCredits ?? 0)
    : 0;
  const creditTotal = creditSummary
    ? Number(creditSummary.periodAllocatedCredits)
    : 0;
  const creditRemaining = creditSummary
    ? Number(creditSummary.totalAvailableCredits)
    : 0;
  const creditUsed = creditSummary
    ? Number(creditSummary.periodUsedCredits)
    : 0;
  const creditNote = creditSummary
    ? creditSummary.pendingSettlement
      ? 'Settlement pending confirmation'
      : creditSummary.latestUsage
        ? `Last use ${formatCredits(creditSummary.latestUsage.mavlyCredits)} credits`
        : 'Verified balance'
    : creditError
      ? 'Balance unavailable'
      : 'Loading balance';
  const desktopProfileTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileProfileTriggerRef = useRef<HTMLButtonElement>(null);

  const recentLiveProjects = liveProjects.slice(0, 3);
  const recentWebsites = websites.slice(0, 3);

  const renderSidebarContent = (
    collapsed: boolean,
    isMobileDrawer: boolean
  ) => (
    <div className="flex h-full w-full flex-col justify-between bg-[var(--color-surface)]">
      {/* Top Section: Header + Primary Nav + Recent Websites */}
      <div className="flex min-h-0 flex-1 flex-col">
        {/* A. Sidebar Header */}
        <div
          className={`flex h-[64px] shrink-0 items-center border-b border-[var(--color-divider)] ${
            collapsed ? 'justify-center gap-1.5 px-2' : 'justify-between px-4'
          }`}
        >
          {collapsed ? (
            <div className="flex items-center gap-1">
              <a
                href="/dashboard"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigateExternalRoute('/dashboard');
                }}
                aria-label="Mavly homepage"
                className="flex h-8 w-8 items-center justify-center rounded-lg transition-colors duration-150 hover:bg-[var(--color-accent-tint-soft)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                <img
                  src={theme === 'dark' ? '/light.ico' : '/dark.ico'}
                  alt="Mavly"
                  className="h-5 w-5 object-contain"
                />
              </a>
              <button
                type="button"
                onClick={onToggleCollapse}
                aria-label="Expand sidebar"
                title="Expand sidebar"
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] transition-colors duration-150 hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                <PanelLeftOpen className="h-4 w-4" strokeWidth={1.8} />
              </button>
            </div>
          ) : (
            <>
              <a
                href="/dashboard"
                onClick={(e) => {
                  e.preventDefault();
                  if (isMobileDrawer) onCloseMobile();
                  onNavigateExternalRoute('/dashboard');
                }}
                aria-label="Mavly homepage"
                className="inline-flex items-center rounded-md py-1 transition-opacity duration-150 hover:opacity-85 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                <img
                  src={mainLogoUrl}
                  alt="Mavly"
                  className="mavly-logo-img h-[26px] w-auto"
                  decoding="async"
                />
              </a>

              {isMobileDrawer ? (
                <button
                  type="button"
                  onClick={onCloseMobile}
                  aria-label="Close navigation menu"
                  className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] transition-colors duration-150 hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <X className="h-4 w-4" strokeWidth={1.8} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onToggleCollapse}
                  aria-label="Collapse sidebar"
                  title="Collapse sidebar"
                  className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] transition-colors duration-150 hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <PanelLeftClose className="h-4 w-4" strokeWidth={1.8} />
                </button>
              )}
            </>
          )}
        </div>

        {/* Scrollable Nav Body */}
        <div
          className={`flex-1 py-4 ${
            collapsed
              ? 'overflow-visible px-2.5'
              : 'overflow-y-auto overscroll-y-contain px-3'
          }`}
        >
          {/* B. Primary Navigation */}
          <nav aria-label="Dashboard primary navigation" className="space-y-1">
            {PRIMARY_NAV.map((item) => {
              const Icon = item.icon;
              const isActive =
                activeRoute === item.route ||
                (item.route === '/dashboard/templates' &&
                  activeRoute.startsWith('/dashboard/templates/'));

              return (
                <div key={item.id} className="group/nav relative">
                  <button
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => {
                      onNavigateDashboard(item.route, null);
                      if (isMobileDrawer) onCloseMobile();
                    }}
                    className={`relative flex w-full cursor-pointer items-center rounded-lg text-[13.5px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                      collapsed
                        ? 'h-10 justify-center px-0'
                        : 'h-11 gap-3 px-3 md:h-10'
                    } ${
                      isActive
                        ? 'bg-[var(--color-accent-tint)] text-[var(--color-text-primary)]'
                        : 'text-[var(--color-text-muted)] hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)]'
                    }`}
                  >
                    {isActive && !collapsed && (
                      <motion.span
                        layoutId={
                          isMobileDrawer
                            ? 'dashboard-mobile-nav-indicator'
                            : 'dashboard-desktop-nav-indicator'
                        }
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
                      className={`h-[17px] w-[17px] shrink-0 transition-colors duration-150 ${
                        isActive
                          ? 'text-[var(--color-accent)]'
                          : 'text-[var(--color-text-muted)] group-hover/nav:text-[var(--color-text-secondary)]'
                      }`}
                      strokeWidth={1.85}
                    />

                    {!collapsed && (
                      <motion.span
                        initial={false}
                        animate={{ opacity: 1 }}
                        transition={{ duration: 0.16, ease: easeMinimal }}
                        className="truncate whitespace-nowrap"
                      >
                        {item.label}
                      </motion.span>
                    )}
                  </button>

                  {collapsed && (
                    <span
                      role="tooltip"
                      className="pointer-events-none absolute left-full top-1/2 z-50 ml-2.5 -translate-y-1/2 whitespace-nowrap rounded-md bg-[var(--color-text-primary)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-background)] opacity-0 transition-opacity duration-150 group-hover/nav:opacity-100 group-focus-within/nav:opacity-100"
                    >
                      {item.label}
                    </span>
                  )}
                </div>
              );
            })}
          </nav>

          {/* C. Recent Websites */}
          {!collapsed ? (
            <div className="mt-6 border-t border-[var(--color-divider)] pt-4">
              <div className="mb-2 flex items-center justify-between px-2">
                <span className="text-[11px] font-medium tracking-[0.06em] uppercase text-[var(--color-text-muted)]">
                  Recent Websites
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onNavigateDashboard('/dashboard');
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  aria-label="Start new website prompt"
                  title="Start new website"
                  className="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--color-text-muted)] transition-colors duration-150 hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                </button>
              </div>

              {recentLiveProjects.length > 0 ? (
                <div className="space-y-1">
                  {recentLiveProjects.map((project) => (
                    <button
                      key={project.projectId}
                      type="button"
                      onClick={() => {
                        onNavigateExternalRoute(
                          `/projectworkspace?project=${encodeURIComponent(
                            project.projectId
                          )}`
                        );
                        if (isMobileDrawer) onCloseMobile();
                      }}
                      className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--color-text-secondary)] transition-colors duration-150 hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      <Globe
                        className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]"
                        strokeWidth={1.8}
                      />
                      <span className="truncate">{project.label}</span>
                    </button>
                  ))}
                </div>
              ) : recentWebsites.length === 0 ? (
                <p className="px-2 py-2 text-[12px] text-[var(--color-text-muted)]">
                  No websites yet.
                </p>
              ) : (
                <div className="space-y-1">
                  {recentWebsites.map((project) => {
                    const isHighlighted =
                      activeRoute === '/dashboard/websites' &&
                      highlightedWebsiteId === project.id;
                    return (
                      <button
                        key={project.id}
                        type="button"
                        onClick={() => {
                          onNavigateDashboard('/dashboard/websites', project.id);
                          if (isMobileDrawer) onCloseMobile();
                        }}
                        className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                          isHighlighted
                            ? 'bg-[var(--color-accent-tint)] font-medium text-[var(--color-text-primary)]'
                            : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)]'
                        }`}
                      >
                        <Globe
                          className={`h-3.5 w-3.5 shrink-0 ${
                            isHighlighted ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'
                          }`}
                          strokeWidth={1.8}
                        />
                        <span className="truncate">{project.name}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="my-4 border-t border-[var(--color-divider)]" />
          )}
        </div>
      </div>

      {/* Bottom Section: Credits Widget + Secondary Nav + Profile Row */}
      <div className="shrink-0">
        {/* D. Credits Widget */}
        <div className={collapsed ? 'px-2.5 pb-2' : 'px-3 pb-3'}>
          {collapsed ? (
            <MavlyCreditCompactTile
              remaining={Number(formatCredits(creditRemaining))}
              total={Number(formatCredits(creditTotal))}
              isLive={creditIsLive}
              isActive={activeRoute === '/dashboard/credits'}
              onClick={() => onNavigateDashboard('/dashboard/credits')}
            />
          ) : (
            <MavlyCreditCard
              remaining={Number(formatCredits(creditRemaining))}
              used={Number(formatCredits(creditUsed))}
              total={Number(formatCredits(creditTotal))}
              planName={
                entitlements?.planName ?? creditSummary?.planName ?? 'No plan'
              }
              note={creditNote}
              isLive={creditIsLive}
              isLoading={creditLoading && !creditIsLive}
              pending={creditSummary?.pendingSettlement ?? false}
              subscriptionCredits={Number(formatCredits(subscriptionCredits))}
              adminPlanCredits={Number(formatCredits(adminPlanCredits))}
              purchasedCredits={Number(formatCredits(purchasedCredits))}
              referralCredits={Number(formatCredits(referralCredits))}
              isActive={activeRoute === '/dashboard/credits'}
              variant="sidebar"
              onOpenCredits={() => {
                onNavigateDashboard('/dashboard/credits');
                if (isMobileDrawer) onCloseMobile();
              }}
              onUpgrade={() => {
                onNavigateDashboard('/dashboard/pricing');
                if (isMobileDrawer) onCloseMobile();
              }}
            />
          )}
        </div>

        {/* E. Secondary Navigation */}
        <nav
          aria-label="Dashboard resources navigation"
          className={`space-y-0.5 border-t border-[var(--color-divider)] py-2.5 ${
            collapsed ? 'px-2.5' : 'px-3'
          }`}
        >
          {SECONDARY_NAV.map((item) => {
            const Icon = item.icon;
            const isActive = activeRoute === item.route;

            return (
              <div key={item.id} className="group/sec relative">
                <button
                  type="button"
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => {
                    onNavigateDashboard(item.route);
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className={`relative flex w-full cursor-pointer items-center rounded-lg text-[13px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                    collapsed ? 'h-9 justify-center px-0' : 'h-10 gap-3 px-3 md:h-9'
                  } ${
                    isActive
                      ? 'bg-[var(--color-accent-tint)] text-[var(--color-text-primary)]'
                      : 'text-[var(--color-text-muted)] hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  {isActive && !collapsed && (
                    <motion.span
                      layoutId={
                        isMobileDrawer
                          ? 'dashboard-mobile-nav-indicator'
                          : 'dashboard-desktop-nav-indicator'
                      }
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
                    strokeWidth={1.8}
                  />
                  {!collapsed && (
                    <span className="truncate whitespace-nowrap">
                      {item.label}
                    </span>
                  )}
                </button>

                {collapsed && (
                  <span
                    role="tooltip"
                    className="pointer-events-none absolute left-full top-1/2 z-50 ml-2.5 -translate-y-1/2 whitespace-nowrap rounded-md bg-[var(--color-text-primary)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-background)] opacity-0 transition-opacity duration-150 group-hover/sec:opacity-100 group-focus-within/sec:opacity-100"
                  >
                    {item.label}
                  </span>
                )}
              </div>
            );
          })}
        </nav>

        {/* F. Bottom Profile Area */}
        <div className="relative border-t border-[var(--color-divider)] p-2.5">
          <ProfileDropdown
            isOpen={profileOpen}
            onClose={() => setProfileOpen(false)}
            activeRoute={activeRoute}
            userProfile={userProfile}
            onNavigateDashboard={(route) => {
              onNavigateDashboard(route);
              if (isMobileDrawer) onCloseMobile();
            }}
            onNavigateExternalRoute={(path) => {
              if (isMobileDrawer) onCloseMobile();
              onNavigateExternalRoute(path);
            }}
            onShowPhaseNotice={onShowPhaseNotice}
            triggerRef={
              isMobileDrawer ? mobileProfileTriggerRef : desktopProfileTriggerRef
            }
          />

          <button
            ref={
              isMobileDrawer ? mobileProfileTriggerRef : desktopProfileTriggerRef
            }
            type="button"
            aria-expanded={profileOpen}
            aria-haspopup="menu"
            onClick={() => setProfileOpen((prev) => !prev)}
            className={`flex w-full cursor-pointer items-center rounded-lg transition-colors duration-150 hover:bg-[var(--color-accent-tint-soft)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
              collapsed ? 'justify-center p-1.5' : 'justify-between gap-2.5 p-2'
            } ${
              profileOpen ||
              activeRoute.startsWith('/dashboard/settings/') ||
              activeRoute === '/dashboard/invite'
                ? 'bg-[var(--color-accent-tint-soft)]'
                : ''
            }`}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              {userProfile.avatarDataUrl ? (
                <img
                  src={userProfile.avatarDataUrl}
                  alt={userProfile.name}
                  className="h-8 w-8 shrink-0 rounded-full border border-[var(--color-border)] object-cover"
                />
              ) : (
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-tint)] text-[12px] font-semibold text-[var(--color-text-primary)]">
                  {userProfile.initials}
                </span>
              )}

              {!collapsed && (
                <div className="min-w-0 text-left">
                  <p className="truncate text-[13px] font-medium text-[var(--color-text-primary)]">
                    {userProfile.name}
                  </p>
                  <p className="truncate text-[11px] text-[var(--color-text-muted)]">
                    {userProfile.roleLabel}
                  </p>
                </div>
              )}
            </div>

            {!collapsed && (
              <ChevronUp
                className={`h-4 w-4 shrink-0 text-[var(--color-text-muted)] transition-transform duration-150 ${
                  profileOpen ? 'rotate-180' : ''
                }`}
                strokeWidth={1.8}
              />
            )}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Persistent Collapsible Sidebar */}
      <motion.aside
        aria-label="Dashboard sidebar"
        initial={false}
        animate={{ width: isCollapsed ? 76 : 248 }}
        transition={
          shouldReduceMotion
            ? { duration: 0 }
            : { duration: 0.24, ease: easeMinimal }
        }
        className="relative z-30 hidden h-[100dvh] shrink-0 border-r border-[var(--color-border)] bg-[var(--color-surface)] md:sticky md:top-0 md:flex"
      >
        {renderSidebarContent(isCollapsed, false)}
      </motion.aside>

      {/* Mobile Slide-In Navigation Drawer */}
      <AnimatePresence>
        {mobileOpen && (
          <div className="fixed inset-0 z-50 flex md:hidden">
            <motion.div
              aria-hidden="true"
              initial={shouldReduceMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={shouldReduceMotion ? undefined : { opacity: 0 }}
              transition={{ duration: 0.2, ease: easeMinimal }}
              onClick={onCloseMobile}
              className="fixed inset-0 bg-[var(--color-scrim)]"
            />

            <motion.aside
              aria-label="Mobile dashboard navigation"
              initial={shouldReduceMotion ? false : { x: -264 }}
              animate={{ x: 0 }}
              exit={shouldReduceMotion ? undefined : { x: -264 }}
              transition={{ duration: 0.24, ease: easeMinimal }}
              className="relative z-10 flex h-full w-[264px] max-w-[82vw] flex-col border-r border-[var(--color-border)] bg-[var(--color-surface)]"
            >
              {renderSidebarContent(false, true)}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </>
  );
};
