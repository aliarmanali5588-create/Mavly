import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  DEMO_USER_PROFILE,
  INITIAL_DEMO_WEBSITES,
  type AccountProfileState,
  type DashboardRoute,
  type DemoWebsiteProject,
} from './dashboardData';
import { useAuth } from '../../context/AuthContext';
import { fetchEntitlements } from '../../services/entitlementsApi';
import {
  listTotalumProjects,
  renameTotalumProject,
  type TotalumProjectSummary,
} from '../../services/totalumApi';
import {
  fetchAccountProfile,
  type AccountProfileData,
} from '../../services/accountApi';
import { DashboardSidebar } from './DashboardSidebar';
import { DashboardTopBar } from './DashboardTopBar';
import {
  SettingsLayout,
  type SettingsRoute,
} from './settings/SettingsLayout';
import { PlatformAnnouncementBanner } from '../announcements/PlatformAnnouncementBanner';
import { useMavlyCheckout } from '../billing/MavlyCheckoutProvider';

const DashboardHomePage = lazy(() =>
  import('./DashboardHomePage').then((m) => ({ default: m.DashboardHomePage })),
);
const DashboardWebsitesPage = lazy(() =>
  import('./DashboardWebsitesPage').then((m) => ({
    default: m.DashboardWebsitesPage,
  })),
);
const DashboardCreditsPage = lazy(() =>
  import('./DashboardCreditsPage').then((m) => ({
    default: m.DashboardCreditsPage,
  })),
);
const DashboardInvitePage = lazy(() =>
  import('./DashboardInvitePage').then((m) => ({
    default: m.DashboardInvitePage,
  })),
);
const DashboardRecentWebsitesPage = lazy(() =>
  import('./DashboardRecentWebsitesPage').then((m) => ({
    default: m.DashboardRecentWebsitesPage,
  })),
);
const DashboardPricingPage = lazy(() =>
  import('./DashboardSecondaryPages').then((m) => ({
    default: m.DashboardPricingPage,
  })),
);
const DashboardDocsPage = lazy(() =>
  import('./DashboardSecondaryPages').then((m) => ({
    default: m.DashboardDocsPage,
  })),
);
const DashboardCommunityPage = lazy(() =>
  import('./DashboardSecondaryPages').then((m) => ({
    default: m.DashboardCommunityPage,
  })),
);
const TemplatesGalleryPage = lazy(() =>
  import('./templates/TemplatesGalleryPage').then((m) => ({
    default: m.TemplatesGalleryPage,
  })),
);
const TemplatePreviewPage = lazy(() =>
  import('./templates/TemplatePreviewPage').then((m) => ({
    default: m.TemplatePreviewPage,
  })),
);
const SettingsAccountPage = lazy(() =>
  import('./settings/SettingsAccountPage').then((m) => ({
    default: m.SettingsAccountPage,
  })),
);
const SettingsDomainsPage = lazy(() =>
  import('./settings/SettingsDomainsPage').then((m) => ({
    default: m.SettingsDomainsPage,
  })),
);
const SettingsBillingPage = lazy(() =>
  import('./settings/SettingsBillingPage').then((m) => ({
    default: m.SettingsBillingPage,
  })),
);
const SettingsInvoicesPage = lazy(() =>
  import('./settings/SettingsInvoicesPage').then((m) => ({
    default: m.SettingsInvoicesPage,
  })),
);

const DashboardPageFallback: React.FC = () => (
  <div
    aria-live="polite"
    className="flex flex-1 items-center justify-center p-10 text-[var(--color-text-muted)]"
  >
    <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin" strokeWidth={2} />
  </div>
);

interface DashboardLayoutProps {
  activeRoute: DashboardRoute;
  onNavigate: (path: string) => void;
}

function computeInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'M';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const DashboardLayout: React.FC<DashboardLayoutProps> = ({
  activeRoute,
  onNavigate,
}) => {
  const { user, accessToken } = useAuth();
  const checkout = useMavlyCheckout();
  // Falls back to the sign-in route when the provider is not mounted.
  const startCheckout = checkout?.startCheckout ?? (({ plan: _plan, cycle: _cycle }) => onNavigate('/login'));
  const startPlanChange =
    checkout?.startPlanChange ??
    (async ({ plan: _plan }) => {
      onNavigate('/login');
      return false;
    });
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileOverride, setProfileOverride] = useState<
    Partial<AccountProfileState>
  >({});
  const [websites, setWebsites] = useState<DemoWebsiteProject[]>(
    INITIAL_DEMO_WEBSITES
  );
  const [liveProjects, setLiveProjects] = useState<TotalumProjectSummary[]>([]);
  const [liveProjectsLoading, setLiveProjectsLoading] = useState(false);
  const [liveProjectsError, setLiveProjectsError] = useState<string | null>(
    null
  );
  // Server-side plan project limit (admin/plan-configured). null = no limit
  // configured for the effective plan; the resolver is the only source.
  const [projectLimit, setProjectLimit] = useState<number | null>(null);
  const [projectLimitPlanName, setProjectLimitPlanName] = useState<
    string | null
  >(null);
  const [highlightedWebsiteId, setHighlightedWebsiteId] = useState<
    string | null
  >(null);
  const [phaseNotice, setPhaseNotice] = useState<string | null>(null);

  const userProfile = useMemo<AccountProfileState>(() => {
    if (!user) {
      return { ...DEMO_USER_PROFILE, ...profileOverride };
    }
    const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
    const fullName =
      (typeof meta.full_name === 'string' && meta.full_name.trim()) ||
      (typeof meta.name === 'string' && meta.name.trim()) ||
      user.email?.split('@')[0] ||
      'Mavly Builder';
    const avatarUrl =
      (typeof meta.avatar_url === 'string' && meta.avatar_url.trim()) || null;
    const baseProfile: AccountProfileState = {
      initials: computeInitials(fullName),
      name: fullName,
      email: user.email ?? '',
      roleLabel: 'Signed in',
      avatarDataUrl: avatarUrl,
    };
    return { ...baseProfile, ...profileOverride };
  }, [user, profileOverride]);

  const refreshLiveProjects = useCallback(async () => {
    if (!accessToken) {
      setLiveProjects([]);
      setLiveProjectsError(null);
      setLiveProjectsLoading(false);
      return;
    }

    setLiveProjectsLoading(true);
    setLiveProjectsError(null);
    try {
      const items = await listTotalumProjects(accessToken);
      setLiveProjects(items);
    } catch (err) {
      setLiveProjectsError(
        err instanceof Error ? err.message : 'Unable to load your websites.'
      );
    } finally {
      setLiveProjectsLoading(false);
    }
  }, [accessToken]);

  useEffect(() => {
    if (!accessToken) return;
    let cancelled = false;
    void fetchAccountProfile(accessToken)
      .then((profile) => {
        if (cancelled) return;
        setProfileOverride({
          name: profile.fullName,
          initials: computeInitials(profile.fullName),
          avatarDataUrl: profile.avatarUrl,
        });
      })
      .catch(() => {
        // Keep auth metadata fallback if profile endpoint is unavailable.
      });

    const onProfileUpdated = (event: Event) => {
      const detail = (event as CustomEvent<AccountProfileData>).detail;
      if (!detail) return;
      setProfileOverride({
        name: detail.fullName,
        initials: computeInitials(detail.fullName),
        avatarDataUrl: detail.avatarUrl,
      });
    };
    window.addEventListener('mavly:profile-updated', onProfileUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('mavly:profile-updated', onProfileUpdated);
    };
  }, [accessToken]);

  useEffect(() => {
    void refreshLiveProjects();
  }, [refreshLiveProjects]);

  // The project limit comes from the authoritative entitlement resolver,
  // never from client-side inference. A failed read simply shows no limit.
  useEffect(() => {
    let cancelled = false;
    if (!accessToken) {
      setProjectLimit(null);
      setProjectLimitPlanName(null);
      return;
    }
    fetchEntitlements(accessToken)
      .then((entitlements) => {
        if (cancelled) return;
        const configured = entitlements.configuredLimits ?? [];
        const limit = configured.includes('projects')
          ? Number(entitlements.limits?.projects ?? NaN)
          : Number.NaN;
        setProjectLimit(Number.isFinite(limit) && limit >= 0 ? limit : null);
        setProjectLimitPlanName(
          typeof entitlements.planName === 'string' && entitlements.planName
            ? entitlements.planName
            : null
        );
      })
      .catch(() => {
        if (!cancelled) {
          setProjectLimit(null);
          setProjectLimitPlanName(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [accessToken]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleNavigateDashboard = (
    route: DashboardRoute,
    highlightId: string | null = null
  ) => {
    setHighlightedWebsiteId(highlightId);
    setPhaseNotice(null);
    onNavigate(route);
  };

  const handleUpdateProfile = (next: Partial<AccountProfileState>) => {
    setProfileOverride((prev) => ({ ...prev, ...next }));
  };

  const handleRenameLiveProject = async (projectId: string, nextName: string) => {
    if (!accessToken) return;
    const trimmed = nextName.trim();
    if (!trimmed) return;
    const updated = await renameTotalumProject(accessToken, projectId, trimmed);
    setLiveProjects((prev) =>
      prev.map((item) =>
        item.projectId === projectId ? { ...item, label: updated.label } : item
      )
    );
  };

  const handleRenameWebsite = (id: string, nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed) return;
    setWebsites((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, name: trimmed, updatedLabel: 'Sample project · Renamed' }
          : item
      )
    );
  };

  const handleDuplicateWebsite = (id: string) => {
    setWebsites((prev) => {
      const idx = prev.findIndex((item) => item.id === id);
      if (idx === -1) return prev;
      const source = prev[idx];
      const copy: DemoWebsiteProject = {
        ...source,
        id: `${source.id}-copy-${Date.now()}`,
        name: `${source.name} (Copy)`,
        updatedLabel: 'Sample project · Duplicated',
      };
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
  };

  const handleArchiveWebsite = (id: string) => {
    setWebsites((prev) => prev.filter((item) => item.id !== id));
    if (highlightedWebsiteId === id) {
      setHighlightedWebsiteId(null);
    }
  };

  const handleRestoreDemoWebsites = () => {
    setWebsites(INITIAL_DEMO_WEBSITES);
    setHighlightedWebsiteId(null);
  };

  const isSettingsRoute = activeRoute.startsWith('/dashboard/settings/');
  const isTemplatePreviewRoute =
    activeRoute.startsWith('/dashboard/templates/') &&
    activeRoute !== '/dashboard/templates';

  if (isTemplatePreviewRoute) {
    const rawRest = activeRoute
      .slice('/dashboard/templates/'.length)
      .replace(/^\/+|\/+$/g, '');
    const [templateId, ...restSegments] = rawRest.split('/');
    const subPage = restSegments.length > 0 ? restSegments.join('/') : 'home';

    return (
      <Suspense fallback={<DashboardPageFallback />}>
        <TemplatePreviewPage
          templateId={templateId}
          activeSubPage={subPage}
          onSubPageChange={(nextPage) => {
            const normalized = nextPage.trim().toLowerCase();
            const targetRoute =
              !normalized || normalized === 'home'
                ? `/dashboard/templates/${templateId}`
                : `/dashboard/templates/${templateId}/${normalized}`;
            handleNavigateDashboard(targetRoute as DashboardRoute, null);
          }}
          onBack={() => handleNavigateDashboard('/dashboard/templates', null)}
        />
      </Suspense>
    );
  }

  return (
    <div className="flex min-h-[100dvh] w-full flex-col bg-[var(--color-background)] text-[var(--color-text-primary)]">
      <PlatformAnnouncementBanner placement="dashboard" />

      <div className="flex min-h-0 w-full flex-1">
      <DashboardSidebar
        activeRoute={activeRoute}
        userProfile={userProfile}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed((prev) => !prev)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        websites={websites}
        liveProjects={liveProjects}
        highlightedWebsiteId={highlightedWebsiteId}
        onNavigateDashboard={handleNavigateDashboard}
        onNavigateExternalRoute={onNavigate}
        onShowPhaseNotice={(msg) => setPhaseNotice(msg)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <DashboardTopBar
          activeRoute={activeRoute}
          userProfile={userProfile}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onNavigateDashboard={(route) => handleNavigateDashboard(route, null)}
          phaseNotice={phaseNotice}
          onDismissPhaseNotice={() => setPhaseNotice(null)}
        />

        <main className="flex flex-1 flex-col">
          <Suspense fallback={<DashboardPageFallback />}>
          {activeRoute === '/dashboard' && (
            <DashboardHomePage
              onProjectLaunched={(projectId) => {
                void refreshLiveProjects();
                onNavigate(`/projectworkspace?project=${encodeURIComponent(projectId)}`);
              }}
              onNavigateLogin={() => onNavigate('/login')}
              onNavigateToPricing={() =>
                handleNavigateDashboard('/dashboard/pricing', null)
              }
              onNavigateToTemplates={() =>
                handleNavigateDashboard('/dashboard/templates', null)
              }
              onSelectTemplate={(id) =>
                handleNavigateDashboard(
                  `/dashboard/templates/${id}` as DashboardRoute,
                  null
                )
              }
            />
          )}

          {activeRoute === '/dashboard/templates' && (
            <TemplatesGalleryPage
              onSelectTemplate={(id) =>
                handleNavigateDashboard(
                  `/dashboard/templates/${id}` as DashboardRoute,
                  null
                )
              }
            />
          )}

          {activeRoute === '/dashboard/recent-websites' && (
            <DashboardRecentWebsitesPage
              liveProjects={liveProjects}
              liveProjectsLoading={liveProjectsLoading}
              liveProjectsError={liveProjectsError}
              isSignedIn={Boolean(accessToken)}
              onRefreshLiveProjects={() => void refreshLiveProjects()}
              onOpenLiveProject={(projectId) =>
                onNavigate(`/projectworkspace?project=${encodeURIComponent(projectId)}`)
              }
              onNavigateLogin={() => onNavigate('/login')}
              onNavigateHome={() => handleNavigateDashboard('/dashboard', null)}
            />
          )}

          {activeRoute === '/dashboard/websites' && (
            <DashboardWebsitesPage
              websites={websites}
              liveProjects={liveProjects}
              liveProjectsLoading={liveProjectsLoading}
              liveProjectsError={liveProjectsError}
              isSignedIn={Boolean(accessToken)}
              projectLimit={projectLimit}
              planName={projectLimitPlanName}
              onUpgradePlans={() =>
                handleNavigateDashboard('/dashboard/pricing', null)
              }
              onRefreshLiveProjects={() => void refreshLiveProjects()}
              onRenameLiveProject={handleRenameLiveProject}
              onOpenLiveProject={(projectId) =>
                onNavigate(`/projectworkspace?project=${encodeURIComponent(projectId)}`)
              }
              onNavigateLogin={() => onNavigate('/login')}
              highlightedWebsiteId={highlightedWebsiteId}
              onClearHighlight={() => setHighlightedWebsiteId(null)}
              onRenameWebsite={handleRenameWebsite}
              onDuplicateWebsite={handleDuplicateWebsite}
              onArchiveWebsite={handleArchiveWebsite}
              onRestoreSamples={handleRestoreDemoWebsites}
              onNavigateHome={() => handleNavigateDashboard('/dashboard', null)}
              onOpenWebsite={() => onNavigate('/projectworkspace')}
            />
          )}

          {activeRoute === '/dashboard/credits' && (
            <DashboardCreditsPage
              onExplorePlans={() =>
                handleNavigateDashboard('/dashboard/pricing', null)
              }
              onUpgrade={() =>
                handleNavigateDashboard('/dashboard/pricing', null)
              }
            />
          )}

          {activeRoute === '/dashboard/pricing' && (
            <DashboardPricingPage
              onNavigateToLogin={() => onNavigate('/login')}
              onSelectPlan={startCheckout}
              onChangePlan={startPlanChange}
              onManageBilling={() =>
                handleNavigateDashboard('/dashboard/settings/billing', null)
              }
              onResumeWork={(jobId, projectId) =>
                onNavigate(
                  `/projectworkspace?project=${encodeURIComponent(
                    projectId
                  )}&resumeJob=${encodeURIComponent(jobId)}`
                )
              }
            />
          )}

          {isSettingsRoute && (
            <SettingsLayout
              activeRoute={activeRoute as SettingsRoute}
              onNavigateSettings={(route) =>
                handleNavigateDashboard(route, null)
              }
            >
              {activeRoute === '/dashboard/settings/account' && (
                <SettingsAccountPage
                  profile={userProfile}
                  onUpdateProfile={handleUpdateProfile}
                />
              )}

              {activeRoute === '/dashboard/settings/domains' && (
                <SettingsDomainsPage
                  accessToken={accessToken}
                  projects={liveProjects}
                  loading={liveProjectsLoading}
                  error={liveProjectsError}
                  onOpenProject={(projectId) =>
                    onNavigate(
                      `/projectworkspace?project=${encodeURIComponent(projectId)}`
                    )
                  }
                  onRefreshProjects={() => void refreshLiveProjects()}
                />
              )}

              {activeRoute === '/dashboard/settings/billing' && (
                <SettingsBillingPage
                  onExplorePlans={() =>
                    handleNavigateDashboard('/dashboard/pricing', null)
                  }
                />
              )}

              {activeRoute === '/dashboard/settings/invoices' && (
                <SettingsInvoicesPage />
              )}
            </SettingsLayout>
          )}

          {activeRoute === '/dashboard/invite' && <DashboardInvitePage />}

          {activeRoute === '/dashboard/docs' && (
            <DashboardDocsPage
              onNavigateHome={() => handleNavigateDashboard('/dashboard', null)}
            />
          )}

          {activeRoute === '/dashboard/community' && <DashboardCommunityPage />}
          </Suspense>
        </main>
      </div>
      </div>
    </div>
  );
};
