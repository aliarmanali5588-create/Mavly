import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  ChartNoAxesColumn,
  Code2,
  Database,
  GitBranch,
  Globe,
  Plug,
  Settings,
} from 'lucide-react';
import { AnalyticsPanel } from './panels/AnalyticsPanel';
import { CodePanel } from './panels/CodePanel';
import { ConnectorsPanel } from './panels/ConnectorsPanel';
import { DatabasePanel } from './panels/DatabasePanel';
import { DomainsPanel } from './panels/DomainsPanel';
import { SiteSettingsPanel } from './panels/SiteSettingsPanel';
import { VersionControlPanel } from './panels/VersionControlPanel';
import { useEntitlements } from '../../hooks/useEntitlements';
import type { TotalumProjectSummary } from '../../services/totalumApi';
import type { MavlyFeatureId } from '../../services/entitlementsApi';
import {
  blockedFeatureForTab,
  REQUIRED_PLAN_LABEL,
} from './workspaceEntitlements';
import type { WorkspaceDashboardTab } from './workspaceData';

const easeSlide = [0.4, 0, 0.2, 1] as const;

interface WorkspaceDashboardPaneProps {
  activeTab: WorkspaceDashboardTab;
  onSelectTab: (tab: WorkspaceDashboardTab) => void;
  accessToken: string | null;
  projectId: string | null;
  project: TotalumProjectSummary | null;
  productionUrl: string | null;
  onRefreshProject: () => void;
  codeRefreshSignal: number;
  agentRunning: boolean;
}

const DASHBOARD_NAV_ITEMS: readonly {
  id: WorkspaceDashboardTab;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  /** Pro-gated sections stay visible with an upgrade notice, never hidden. */
  requiresFeature?: MavlyFeatureId;
}[] = [
  { id: 'database', label: 'Database', icon: Database, requiresFeature: 'explorer.database' },
  { id: 'domains', label: 'Domains', icon: Globe },
  { id: 'versions', label: 'Versions', icon: GitBranch, requiresFeature: 'github.integration' },
  { id: 'analytics', label: 'Analytics', icon: ChartNoAxesColumn },
  { id: 'code', label: 'Code', icon: Code2, requiresFeature: 'explorer.code' },
  { id: 'connectors', label: 'Connectors', icon: Plug },
  { id: 'settings', label: 'Site Settings', icon: Settings },
];

export const WorkspaceDashboardPane: React.FC<WorkspaceDashboardPaneProps> = ({
  activeTab,
  onSelectTab,
  accessToken,
  projectId,
  project,
  productionUrl,
  onRefreshProject,
  codeRefreshSignal,
  agentRunning,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const { entitlements } = useEntitlements();

  // A restricted section renders an upgrade notice instead of calling a
  // Pro-only endpoint. The server still enforces the same restriction, so this
  // only changes what the user sees, never what they may do.
  const activeItem = DASHBOARD_NAV_ITEMS.find((item) => item.id === activeTab);
  const blockedFeature = blockedFeatureForTab(activeTab, entitlements);
  const requiredPlan = blockedFeature
    ? REQUIRED_PLAN_LABEL[blockedFeature]
    : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--color-background)] md:flex-row">
      {/* Project Dashboard Internal Navigation Column — Exact 6 items */}
      <aside
        aria-label="Project dashboard sections"
        className="shrink-0 border-b border-[var(--color-border)] bg-[var(--color-surface)] p-2.5 sm:p-3 md:w-[228px] md:border-b-0 md:border-r md:p-4"
      >
        <p className="hidden px-2.5 pb-2.5 text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)] md:block">
          Project Dashboard
        </p>

        <div className="hidden border-t border-[var(--color-divider)] md:mb-2.5 md:block" />

        <nav className="flex gap-1.5 overflow-x-auto overscroll-x-contain pb-0.5 md:flex-col md:overflow-visible md:pb-0">
          {DASHBOARD_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;

            return (
              <button
                key={item.id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onSelectTab(item.id)}
                className={`relative flex h-9 shrink-0 cursor-pointer items-center gap-2.5 rounded-xl px-3 text-left text-[13.5px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                  isActive
                    ? 'text-[var(--color-text-primary)]'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {isActive && (
                  <motion.span
                    layoutId="workspace-dash-nav-indicator"
                    transition={
                      shouldReduceMotion
                        ? { duration: 0 }
                        : { duration: 0.24, ease: easeSlide }
                    }
                    aria-hidden="true"
                    className="absolute inset-0 z-0 rounded-xl border border-[var(--color-accent)]/25 bg-[var(--color-accent-tint)]"
                  />
                )}
                <Icon
                  className={`relative z-10 h-4 w-4 shrink-0 transition-colors duration-150 ${
                    isActive ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'
                  }`}
                  strokeWidth={1.85}
                />
                <span className="relative z-10 whitespace-nowrap">
                  {item.label}
                </span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Scrollable Dashboard Content Area */}
      <div className="min-w-0 flex-1 overflow-y-auto overscroll-y-contain p-4 sm:p-8">
        <motion.div
          key={activeTab}
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.2, ease: easeSlide }}
        >
          {blockedFeature ? (
            <section
              role="alert"
              className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-5 py-10 text-center"
            >
              <p className="text-[15px] font-semibold text-[var(--color-text-primary)]">
                {activeItem?.label} is a {requiredPlan} feature
              </p>
              <p className="mx-auto mt-1.5 max-w-[46ch] text-[13px] leading-[1.55] text-[var(--color-text-muted)]">
                Your current plan does not include {activeItem?.label}. Your
                project, preview and generation keep working normally.
              </p>
              <button
                type="button"
                onClick={() => onSelectTab('domains')}
                className="mt-4 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-accent)]"
              >
                Back to included features
              </button>
            </section>
          ) : (
            <>
          {activeTab === 'database' && (
            <DatabasePanel accessToken={accessToken} projectId={projectId} />
          )}
          {activeTab === 'domains' && (
            <DomainsPanel
              accessToken={accessToken}
              projectId={projectId}
              productionUrl={productionUrl}
              onRefreshProject={onRefreshProject}
            />
          )}
          {activeTab === 'versions' && (
            <VersionControlPanel
              accessToken={accessToken}
              projectId={projectId}
              productionUrl={productionUrl}
              onRefreshProject={onRefreshProject}
            />
          )}
          {activeTab === 'analytics' && (
            <AnalyticsPanel
              accessToken={accessToken}
              projectId={projectId}
              onManageDomains={() => onSelectTab('domains')}
            />
          )}
          {activeTab === 'code' && (
            <CodePanel
              accessToken={accessToken}
              projectId={projectId}
              refreshSignal={codeRefreshSignal}
              agentRunning={agentRunning}
            />
          )}
          {activeTab === 'connectors' && (
            <ConnectorsPanel projectId={projectId} />
          )}
          {activeTab === 'settings' && (
            <SiteSettingsPanel
              accessToken={accessToken}
              projectId={projectId}
              project={project}
              onRefreshProject={onRefreshProject}
            />
          )}
            </>
          )}
        </motion.div>
      </div>
    </div>
  );
};
