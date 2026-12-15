import React from 'react';
import { Menu, Plus, X } from 'lucide-react';
import { MavlyButton } from '../MavlyButton';
import { DashboardNotificationsBell } from './DashboardNotificationsBell';
import {
  type AccountProfileState,
  type DashboardRoute,
} from './dashboardData';
import { getTemplateMetadataById } from '../../../templates/registry';

interface DashboardTopBarProps {
  activeRoute: DashboardRoute;
  userProfile: AccountProfileState;
  onOpenMobileMenu: () => void;
  onNavigateDashboard: (route: DashboardRoute) => void;
  phaseNotice: string | null;
  onDismissPhaseNotice: () => void;
}

const ROUTE_TITLES: Partial<Record<DashboardRoute, string>> = {
  '/dashboard': 'Home',
  '/dashboard/templates': 'Templates',
  '/dashboard/websites': 'All Websites',
  '/dashboard/credits': 'Credits',
  '/dashboard/pricing': 'Pricing',
  '/dashboard/settings/account': 'Account',
  '/dashboard/settings/domains': 'Domains',
  '/dashboard/settings/billing': 'Plans & Billing',
  '/dashboard/settings/invoices': 'Invoices',
  '/dashboard/invite': 'Invite Friends',
  '/dashboard/docs': 'Documentation',
  '/dashboard/community': 'Community',
};

export const DashboardTopBar: React.FC<DashboardTopBarProps> = ({
  activeRoute,
  userProfile,
  onOpenMobileMenu,
  onNavigateDashboard,
  phaseNotice,
  onDismissPhaseNotice,
}) => {
  const isTemplatesPreview =
    activeRoute.startsWith('/dashboard/templates/') &&
    activeRoute !== '/dashboard/templates';
  const templateId = isTemplatesPreview
    ? activeRoute.replace('/dashboard/templates/', '').split('/')[0]
    : null;
  const templateMeta = templateId ? getTemplateMetadataById(templateId) : null;
  const pageTitle = templateMeta
    ? templateMeta.name
    : isTemplatesPreview
      ? 'Template Preview'
      : (ROUTE_TITLES[activeRoute] ?? 'Home');
  const isSettingsRoute = activeRoute.startsWith('/dashboard/settings/');

  return (
    <header className="sticky top-0 z-20 w-full border-b border-[var(--color-border)] bg-[var(--color-surface)]/95 backdrop-blur-sm">
      <div className="mx-auto flex h-[64px] max-w-[1200px] items-center justify-between gap-2 px-3.5 sm:gap-4 sm:px-8">
        {/* Left: Mobile Menu Trigger + Breadcrumb */}
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open dashboard navigation"
            className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-primary)] transition-colors duration-150 hover:border-[var(--color-accent)]/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] md:hidden"
          >
            <Menu className="h-4 w-4" strokeWidth={1.85} />
          </button>

          <nav
            aria-label="Breadcrumb"
            className="flex min-w-0 items-center gap-2 text-[13.5px]"
          >
            <button
              type="button"
              onClick={() => onNavigateDashboard('/dashboard')}
              className="hidden cursor-pointer rounded text-[var(--color-text-muted)] transition-colors duration-150 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] whitespace-nowrap sm:inline-flex"
            >
              Dashboard
            </button>
            {isSettingsRoute && (
              <>
                <span aria-hidden="true" className="hidden text-[var(--color-text-muted)]/60 sm:inline">
                  /
                </span>
                <button
                  type="button"
                  onClick={() => onNavigateDashboard('/dashboard/settings/account')}
                  className="hidden cursor-pointer rounded text-[var(--color-text-muted)] transition-colors duration-150 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] whitespace-nowrap sm:inline-flex"
                >
                  Settings
                </button>
              </>
            )}
            {isTemplatesPreview && (
              <>
                <span aria-hidden="true" className="hidden text-[var(--color-text-muted)]/60 sm:inline">
                  /
                </span>
                <button
                  type="button"
                  onClick={() => onNavigateDashboard('/dashboard/templates')}
                  className="hidden cursor-pointer rounded text-[var(--color-text-muted)] transition-colors duration-150 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] whitespace-nowrap sm:inline-flex"
                >
                  Templates
                </button>
              </>
            )}
            <span aria-hidden="true" className="hidden text-[var(--color-text-muted)]/60 sm:inline">
              /
            </span>
            <span className="truncate font-medium text-[var(--color-text-primary)]">
              {pageTitle}
            </span>
          </nav>
        </div>

        {/* Right: Utility Actions */}
        <div className="flex shrink-0 items-center gap-2.5 sm:gap-3">
          <DashboardNotificationsBell
            onNavigateDashboard={onNavigateDashboard}
          />

          {activeRoute !== '/dashboard' && (
            <MavlyButton
              variant="primary"
              size="sm"
              onClick={() => onNavigateDashboard('/dashboard')}
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={2} />
              <span>
                New<span className="hidden min-[380px]:inline"> Website</span>
              </span>
            </MavlyButton>
          )}

          {userProfile.avatarDataUrl ? (
            <img
              src={userProfile.avatarDataUrl}
              alt={userProfile.name}
              title={`${userProfile.name} (${userProfile.roleLabel})`}
              className="h-8 w-8 rounded-full border border-[var(--color-border)] object-cover md:hidden"
            />
          ) : (
            <span
              aria-label={userProfile.name}
              title={`${userProfile.name} (${userProfile.roleLabel})`}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-accent-tint)] text-[11.5px] font-semibold text-[var(--color-text-primary)] md:hidden"
            >
              {userProfile.initials}
            </span>
          )}
        </div>
      </div>

      {/* Restrained Phase-1 Informational Banner (for deferred profile actions) */}
      {phaseNotice && (
        <div className="border-t border-[var(--color-divider)] bg-[var(--color-background)] px-3.5 py-2.5 sm:px-8">
          <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-4 text-[12.5px] text-[var(--color-text-secondary)]">
            <span>{phaseNotice}</span>
            <button
              type="button"
              onClick={onDismissPhaseNotice}
              aria-label="Dismiss notice"
              className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </header>
  );
};
