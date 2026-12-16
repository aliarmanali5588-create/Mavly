import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ExternalLink, Globe, Loader2, RefreshCw } from 'lucide-react';
import { MavlyButton } from '../MavlyButton';
import type { TotalumProjectSummary } from '../../services/totalumApi';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

interface DashboardRecentWebsitesPageProps {
  liveProjects: TotalumProjectSummary[];
  liveProjectsLoading: boolean;
  liveProjectsError: string | null;
  isSignedIn: boolean;
  onRefreshLiveProjects: () => void;
  onOpenLiveProject: (projectId: string) => void;
  onNavigateLogin: () => void;
  onNavigateHome: () => void;
}

export const DashboardRecentWebsitesPage: React.FC<DashboardRecentWebsitesPageProps> = ({
  liveProjects = [],
  liveProjectsLoading = false,
  liveProjectsError = null,
  isSignedIn = false,
  onRefreshLiveProjects,
  onOpenLiveProject,
  onNavigateLogin,
  onNavigateHome,
}) => {
  const shouldReduceMotion = useReducedMotion();

  // Reverse chronological order (newest first)
  const sortedProjects = [...liveProjects].sort((a, b) => {
    const timeA = new Date(a.createdAt || a.updatedAt || 0).getTime();
    const timeB = new Date(b.createdAt || b.updatedAt || 0).getTime();
    return timeB - timeA;
  });

  return (
    <div className="mx-auto w-full max-w-[1120px] px-4 pb-14 pt-6 sm:px-8 sm:pb-16 sm:pt-10">
      {/* Page Header */}
      <motion.div
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.32, ease: easeMinimal }}
        className="flex flex-col justify-between gap-5 border-b border-[var(--color-divider)] pb-6 sm:flex-row sm:items-end"
      >
        <div>
          <p className="text-[11.5px] font-medium tracking-[0.08em] uppercase text-[var(--color-accent)]">
            USER WEBSITES
          </p>
          <h1 className="mt-2 text-[24px] font-semibold leading-[1.15] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[28px]">
            Recent Websites
          </h1>
          <p className="mt-1.5 text-[14.5px] text-[var(--color-text-secondary)]">
            Your recently generated websites, all in one place.
          </p>
        </div>

        {isSignedIn && (
          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={onRefreshLiveProjects}
              disabled={liveProjectsLoading}
              aria-label="Refresh websites"
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px] font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${liveProjectsLoading ? 'animate-spin' : ''}`}
              />
              <span>Refresh</span>
            </button>
            <MavlyButton variant="primary" size="sm" onClick={onNavigateHome}>
              <span>Create website</span>
            </MavlyButton>
          </div>
        )}
      </motion.div>

      {liveProjectsError && (
        <div
          role="alert"
          className="mt-6 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-4 py-3 text-[13px] text-[var(--color-danger)]"
        >
          {liveProjectsError}
        </div>
      )}

      {!isSignedIn ? (
        <div className="mt-12 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-8 text-center shadow-[var(--color-shadow-card)]">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-accent)]">
            <Globe className="h-5 w-5" strokeWidth={1.8} />
          </div>
          <h2 className="mt-4 text-[17px] font-semibold text-[var(--color-text-primary)]">
            Sign in to view your recent websites
          </h2>
          <p className="mt-1.5 text-[13.5px] text-[var(--color-text-muted)]">
            Your generated websites are securely linked to your Mavly account.
          </p>
          <div className="mt-6">
            <MavlyButton variant="primary" size="md" onClick={onNavigateLogin}>
              <span>Sign in</span>
            </MavlyButton>
          </div>
        </div>
      ) : liveProjectsLoading && liveProjects.length === 0 ? (
        <div className="mt-12 flex items-center justify-center gap-2.5 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-12 text-[14px] text-[var(--color-text-muted)]">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--color-accent)]" />
          <span>Loading your recent websites…</span>
        </div>
      ) : sortedProjects.length === 0 ? (
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.35, ease: easeMinimal }}
          className="mt-12 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-10 text-center shadow-[var(--color-shadow-card)] sm:p-14"
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-accent)]">
            <Globe className="h-5 w-5" strokeWidth={1.8} />
          </div>
          <h2 className="mt-4 text-[18px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]">
            No websites generated yet
          </h2>
          <p className="mx-auto mt-1.5 max-w-[420px] text-[14px] leading-[1.6] text-[var(--color-text-muted)]">
            Your recently generated websites, all in one place. Start from the home composer to create your first website.
          </p>
          <div className="mt-7">
            <MavlyButton variant="primary" size="md" onClick={onNavigateHome}>
              <span>Create your first website</span>
            </MavlyButton>
          </div>
        </motion.div>
      ) : (
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.35, ease: easeMinimal }}
          className="mt-7 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
        >
          {sortedProjects.map((project) => {
            const liveUrl =
              project.productionProjectUrl ||
              project.productionUrl ||
              project.temporalDevelopmentProjectUrl ||
              project.previewUrl;

            const dateStr = project.createdAt
              ? new Date(project.createdAt).toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })
              : 'Recent build';

            return (
              <article
                key={project.projectId}
                onClick={() => onOpenLiveProject(project.projectId)}
                className="group flex flex-col justify-between cursor-pointer rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 transition-colors duration-200 hover:border-[var(--color-accent)]/55 hover:shadow-[var(--color-shadow-card)] sm:p-5"
              >
                <div>
                  {/* Thumbnail Preview */}
                  <div className="relative aspect-[16/10] w-full overflow-hidden rounded-xl border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] flex items-center justify-center">
                    {project.previewImageUrl ? (
                      <img
                        src={project.previewImageUrl}
                        alt={project.label}
                        className="h-full w-full object-cover object-top"
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center gap-2 p-4 text-center">
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-accent)]">
                          <Globe className="h-5 w-5" strokeWidth={1.8} />
                        </div>
                        <span className="text-[12px] font-medium text-[var(--color-text-secondary)] truncate max-w-[90%]">
                          {project.label}
                        </span>
                      </div>
                    )}
                    <div className="absolute inset-0 bg-black/0 transition-colors duration-200 group-hover:bg-black/5" />
                  </div>

                  {/* Project Info */}
                  <div className="mt-4 flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate text-[15px] font-semibold text-[var(--color-text-primary)] group-hover:text-[var(--color-accent)]">
                        {project.label}
                      </h3>
                      <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">
                        Created {dateStr} · {project.agentStatus || 'Ready'}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Footer action */}
                <div className="mt-5 flex items-center justify-between border-t border-[var(--color-divider)] pt-3 text-[12px] font-medium text-[var(--color-text-secondary)]">
                  <span className="flex items-center gap-1.5 text-[var(--color-accent)]">
                    <Globe className="h-3.5 w-3.5" strokeWidth={1.8} />
                    <span>Open workspace</span>
                  </span>
                  {liveUrl && (
                    <a
                      href={liveUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-1 text-[var(--color-text-muted)] hover:text-[var(--color-accent)]"
                    >
                      <span>Preview</span>
                      <ExternalLink className="h-3 w-3" strokeWidth={1.8} />
                    </a>
                  )}
                </div>
              </article>
            );
          })}
        </motion.div>
      )}
    </div>
  );
};
