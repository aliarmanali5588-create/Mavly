import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Archive,
  Check,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  Loader2,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { MavlyButton } from '../MavlyButton';
import type { DemoWebsiteProject } from './dashboardData';
import type { TotalumProjectSummary } from '../../services/totalumApi';
import { WebsiteMiniatureThumbnail } from './DashboardThumbnails';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

interface DashboardWebsitesPageProps {
  websites: DemoWebsiteProject[];
  liveProjects?: TotalumProjectSummary[];
  liveProjectsLoading?: boolean;
  liveProjectsError?: string | null;
  isSignedIn?: boolean;
  /** Server-side configured project limit for the user's plan, when any. */
  projectLimit?: number | null;
  planName?: string | null;
  onUpgradePlans?: () => void;
  onRefreshLiveProjects?: () => void;
  onRenameLiveProject?: (projectId: string, nextName: string) => Promise<void>;
  onOpenLiveProject?: (projectId: string) => void;
  onNavigateLogin?: () => void;
  highlightedWebsiteId: string | null;
  onClearHighlight: () => void;
  onRenameWebsite: (id: string, nextName: string) => void;
  onDuplicateWebsite: (id: string) => void;
  onArchiveWebsite: (id: string) => void;
  onRestoreSamples: () => void;
  onNavigateHome: () => void;
  onOpenWebsite?: (id: string) => void;
}

export const DashboardWebsitesPage: React.FC<DashboardWebsitesPageProps> = ({
  websites,
  liveProjects = [],
  liveProjectsLoading = false,
  liveProjectsError = null,
  isSignedIn = false,
  projectLimit = null,
  planName = null,
  onUpgradePlans,
  onRefreshLiveProjects,
  onRenameLiveProject,
  onOpenLiveProject,
  onNavigateLogin,
  highlightedWebsiteId,
  onClearHighlight,
  onRenameWebsite,
  onDuplicateWebsite,
  onArchiveWebsite,
  onRestoreSamples,
  onNavigateHome,
  onOpenWebsite,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const [searchQuery, setSearchQuery] = useState('');
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const menuContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenuId) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenuId(null);
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(`[data-project-menu="${openMenuId}"]`)) {
        setOpenMenuId(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, [openMenuId]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredLiveProjects = normalizedQuery
    ? liveProjects.filter(
        (p) =>
          p.label.toLowerCase().includes(normalizedQuery) ||
          p.projectId.toLowerCase().includes(normalizedQuery)
      )
    : liveProjects;

  const filteredWebsites = normalizedQuery
    ? websites.filter((project) =>
        project.name.toLowerCase().includes(normalizedQuery)
      )
    : websites;

  const highlightedProject = highlightedWebsiteId
    ? websites.find((p) => p.id === highlightedWebsiteId) ?? null
    : null;

  const [renamingLiveId, setRenamingLiveId] = useState<string | null>(null);
  const [renameLiveDraft, setRenameLiveDraft] = useState('');

  const startRename = (project: DemoWebsiteProject) => {
    setOpenMenuId(null);
    setRenamingId(project.id);
    setRenameDraft(project.name);
  };

  const commitRename = (id: string) => {
    if (renameDraft.trim()) {
      onRenameWebsite(id, renameDraft);
    }
    setRenamingId(null);
    setRenameDraft('');
  };

  const commitLiveRename = async (projectId: string) => {
    if (renameLiveDraft.trim() && onRenameLiveProject) {
      try {
        await onRenameLiveProject(projectId, renameLiveDraft);
      } catch {
        // Keep current label cleanly on rename error
      }
    }
    setRenamingLiveId(null);
    setRenameLiveDraft('');
  };

  return (
    <div
      ref={menuContainerRef}
      className="mx-auto w-full max-w-[1120px] px-4 pb-14 pt-6 sm:px-8 sm:pb-16 sm:pt-10"
    >
      {/* Page Header + Search Bar */}
      <div className="flex flex-col justify-between gap-5 border-b border-[var(--color-divider)] pb-6 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.15] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[28px]">
            All Websites
          </h1>
          <p className="mt-1.5 text-[14.5px] text-[var(--color-text-secondary)]">
            Manage and access your websites in one place.
          </p>
        </div>

        {/* Local Search Input */}
        <div className="relative w-full sm:w-[290px]">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--color-text-muted)]"
            strokeWidth={1.8}
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search websites..."
            aria-label="Search websites"
            className="h-10 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] pl-9 pr-9 text-[13.5px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] transition-colors duration-150 focus:border-[var(--color-accent)] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Highlight Indicator when opened from Sidebar Recent Websites */}
      {highlightedProject && (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent-tint-soft)] px-4 py-2.5 text-[13px] text-[var(--color-text-primary)]">
          <span>
            Highlighted from Recent Websites:{' '}
            <strong className="font-semibold">{highlightedProject.name}</strong>
          </span>
          <button
            type="button"
            onClick={onClearHighlight}
            className="cursor-pointer font-medium text-[var(--color-accent)] transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          >
            Clear highlight
          </button>
        </div>
      )}

      {/* Live Totalum Projects Section (User-Owned via Supabase) */}
      <section aria-labelledby="live-websites-heading" className="mt-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2
              id="live-websites-heading"
              className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
            >
              Your Live Websites
              {isSignedIn && projectLimit !== null && !liveProjectsLoading && (
                <span className="ml-2 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--color-text-secondary)]">
                  {liveProjects.length} / {projectLimit} Projects
                </span>
              )}
            </h2>
            <p className="mt-0.5 text-[13px] text-[var(--color-text-muted)]">
              {isSignedIn
                ? 'Private cloud websites owned by your signed-in account.'
                : 'Sign in with Google or GitHub to create and manage live websites.'}
            </p>
          </div>

          {isSignedIn ? (
            onRefreshLiveProjects && (
              <button
                type="button"
                onClick={onRefreshLiveProjects}
                disabled={liveProjectsLoading}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${liveProjectsLoading ? 'animate-spin' : ''}`}
                />
                <span>Refresh</span>
              </button>
            )
          ) : (
            onNavigateLogin && (
              <MavlyButton variant="secondary" size="sm" onClick={onNavigateLogin}>
                Sign in
              </MavlyButton>
            )
          )}
        </div>

        {liveProjectsError && (
          <div
            role="alert"
            className="mt-3 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-4 py-3 text-[13px] text-[var(--color-danger)]"
          >
            {liveProjectsError}
          </div>
        )}

        {/* Over-limit notice: grandfathered projects stay fully accessible;
            only new project creation is blocked server-side. */}
        {isSignedIn &&
          projectLimit !== null &&
          !liveProjectsLoading &&
          liveProjects.length > projectLimit && (
            <div
              role="status"
              className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-4 py-3 text-[13px] text-[var(--color-text-primary)]"
            >
              <span>
                You have {liveProjects.length} projects, above your{' '}
                {planName ?? 'current'} plan limit of {projectLimit}. Existing
                projects remain available; creating new ones is paused until
                usage is below the limit or you change plans.
              </span>
              {onUpgradePlans && (
                <button
                  type="button"
                  onClick={onUpgradePlans}
                  className="cursor-pointer font-medium text-[var(--color-accent)] transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  View plans
                </button>
              )}
            </div>
          )}

        {isSignedIn && liveProjectsLoading && liveProjects.length === 0 && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-6 text-[13.5px] text-[var(--color-text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--color-accent)]" />
            <span>Loading your live websites...</span>
          </div>
        )}

        {isSignedIn &&
          !liveProjectsLoading &&
          !liveProjectsError &&
          filteredLiveProjects.length === 0 && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-5 py-5">
              <p className="text-[13.5px] text-[var(--color-text-muted)]">
                {normalizedQuery
                  ? `No live websites match "${searchQuery}".`
                  : 'No live websites created yet. Start from Dashboard Home to launch your first app.'}
              </p>
              {!normalizedQuery && (
                <MavlyButton variant="primary" size="sm" onClick={onNavigateHome}>
                  Create website
                </MavlyButton>
              )}
            </div>
          )}

        {filteredLiveProjects.length > 0 && (
          <div className="mt-4 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {filteredLiveProjects.map((project) => {
              const liveUrl =
                project.productionProjectUrl ||
                project.productionUrl ||
                project.temporalDevelopmentProjectUrl ||
                project.previewUrl;
              const isRenamingLive = renamingLiveId === project.projectId;

              return (
                <article
                  key={project.projectId}
                  className="flex flex-col justify-between rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 transition-colors duration-200 hover:border-[var(--color-accent)]/55 hover:shadow-[var(--color-shadow-card)]"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        {isRenamingLive ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void commitLiveRename(project.projectId);
                            }}
                            className="flex items-center gap-1.5"
                          >
                            <input
                              type="text"
                              autoFocus
                              value={renameLiveDraft}
                              onChange={(e) => setRenameLiveDraft(e.target.value)}
                              className="h-7 min-w-0 flex-1 rounded-md border border-[var(--color-accent)] bg-[var(--color-background)] px-2 text-[13.5px] font-medium text-[var(--color-text-primary)] focus:outline-none"
                            />
                            <button
                              type="submit"
                              aria-label="Save project name"
                              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md bg-[var(--color-accent)] text-[var(--color-accent-contrast)]"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingLiveId(null)}
                              aria-label="Cancel rename"
                              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-[var(--color-border)] text-[var(--color-text-muted)]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </form>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onOpenLiveProject?.(project.projectId)}
                            className="block max-w-full cursor-pointer truncate text-left text-[15px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)] hover:text-[var(--color-accent)]"
                          >
                            {project.label}
                          </button>
                        )}
                        <p className="mt-1 truncate text-[12px] text-[var(--color-text-muted)]">
                          Live ·{' '}
                          {project.agentProcessStatus ?? project.agentStatus}
                          {project.productionUrl ? ' · Published' : ''}
                        </p>
                      </div>

                      <button
                        type="button"
                        aria-label={`Rename ${project.label}`}
                        onClick={() => {
                          setRenamingLiveId(project.projectId);
                          setRenameLiveDraft(project.label);
                        }}
                        className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--color-divider)] pt-3">
                    <button
                      type="button"
                      onClick={() => onOpenLiveProject?.(project.projectId)}
                      className="inline-flex cursor-pointer items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-accent)] hover:text-[var(--color-text-primary)]"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      <span>Open Workspace</span>
                    </button>

                    {liveUrl && (
                      <a
                        href={liveUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[12px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
                      >
                        <Globe className="h-3.5 w-3.5" />
                        <span>{project.productionUrl ? 'Live' : 'Preview'}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <div className="mt-9 border-t border-[var(--color-divider)] pt-7">
        <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]">
          Sample Showcase Projects (V1)
        </h2>
        <p className="mt-0.5 text-[13px] text-[var(--color-text-muted)]">
          Preserved frontend sample previews you can inspect anytime.
        </p>
      </div>

      {/* Empty State: No Websites Exist */}
      {websites.length === 0 ? (
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.3, ease: easeMinimal }}
          className="mt-10 flex flex-col items-center justify-center rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] px-6 py-16 text-center"
        >
          <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-accent)]">
            <FolderOpen className="h-5 w-5" strokeWidth={1.75} />
          </span>
          <h2 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
            No websites yet.
          </h2>
          <p className="mt-1.5 max-w-[38ch] text-[14px] leading-[1.55] text-[var(--color-text-muted)]">
            Start with an idea or choose a template to create your first
            website.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <MavlyButton variant="primary" size="md" onClick={onNavigateHome}>
              Start with an idea
            </MavlyButton>
            <MavlyButton
              variant="secondary"
              size="md"
              onClick={onRestoreSamples}
            >
              Restore sample projects
            </MavlyButton>
          </div>
        </motion.div>
      ) : filteredWebsites.length === 0 ? (
        /* Empty Search Results */
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.25, ease: easeMinimal }}
          className="mt-10 flex flex-col items-center justify-center rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] px-6 py-14 text-center"
        >
          <h2 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
            No websites match &ldquo;{searchQuery}&rdquo;.
          </h2>
          <p className="mt-1 text-[13.5px] text-[var(--color-text-muted)]">
            Try a different project name or clear your search filter.
          </p>
          <div className="mt-5">
            <MavlyButton
              variant="secondary"
              size="sm"
              onClick={() => setSearchQuery('')}
            >
              Clear search
            </MavlyButton>
          </div>
        </motion.div>
      ) : (
        /* Website Project Grid */
        <div className="mt-7 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
          <AnimatePresence mode="popLayout">
            {filteredWebsites.map((project, index) => {
              const isHighlighted = highlightedWebsiteId === project.id;
              const isMenuOpen = openMenuId === project.id;
              const isRenaming = renamingId === project.id;

              return (
                <motion.article
                  key={project.id}
                  layout={!shouldReduceMotion}
                  initial={shouldReduceMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                  transition={{
                    duration: 0.24,
                    delay: Math.min(index * 0.03, 0.15),
                    ease: easeMinimal,
                  }}
                  className={`relative flex flex-col rounded-xl border bg-[var(--color-surface)] transition-colors duration-200 ${
                    isHighlighted
                      ? 'border-[var(--color-accent)] shadow-[0_0_22px_rgba(87,106,90,0.14)]'
                      : 'border-[var(--color-border)] hover:border-[var(--color-accent)]/50 hover:shadow-[var(--color-shadow-card)]'
                  }`}
                >
                  {/* Website Thumbnail */}
                  <button
                    type="button"
                    onClick={() => onOpenWebsite?.(project.id)}
                    aria-label={`Open ${project.name} in workspace`}
                    className="group/thumb relative h-[164px] w-full cursor-pointer overflow-hidden rounded-t-[11px] border-b border-[var(--color-divider)] bg-[var(--color-background)] text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                  >
                    <WebsiteMiniatureThumbnail
                      kind={project.templateKind}
                      title={project.name}
                    />
                    <div className="hidden md:flex absolute inset-0 items-center justify-center bg-[#181C19]/0 transition-colors group-hover/thumb:bg-[#181C19]/15 [@media(hover:none)]:hidden">
                      <span className="rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-elevated)]/95 px-3 py-1.5 text-[12px] font-medium text-[var(--color-text-primary)] opacity-0 shadow-sm transition-opacity group-hover/thumb:opacity-100">
                        Open Workspace →
                      </span>
                    </div>
                  </button>

                  {/* Card Footer: Name + Sample Metadata + Three-Dot Menu */}
                  <div className="flex items-start justify-between gap-3 p-4">
                    <div className="min-w-0 flex-1">
                      {isRenaming ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            commitRename(project.id);
                          }}
                          className="flex items-center gap-1.5"
                        >
                          <input
                            type="text"
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                setRenamingId(null);
                              }
                            }}
                            aria-label="Rename project"
                            className="h-7 min-w-0 flex-1 rounded-md border border-[var(--color-accent)] bg-[var(--color-background)] px-2 text-[13.5px] font-medium text-[var(--color-text-primary)] focus:outline-none"
                          />
                          <button
                            type="submit"
                            aria-label="Save name"
                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md bg-[var(--color-accent)] text-[var(--color-accent-contrast)] transition-colors hover:bg-[var(--color-accent-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingId(null)}
                            aria-label="Cancel rename"
                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </form>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onOpenWebsite?.(project.id)}
                          className="block max-w-full cursor-pointer truncate text-left text-[15px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)] hover:text-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                        >
                          {project.name}
                        </button>
                      )}

                      <p className="mt-1 truncate text-[12px] text-[var(--color-text-muted)]">
                        {project.category} · {project.updatedLabel}
                      </p>
                    </div>

                    {/* Minimal Three-Dot Action Menu */}
                    <div
                      className="relative shrink-0"
                      data-project-menu={project.id}
                    >
                      <button
                        type="button"
                        aria-label={`Actions for ${project.name}`}
                        aria-expanded={isMenuOpen}
                        aria-haspopup="menu"
                        onClick={() =>
                          setOpenMenuId((prev) =>
                            prev === project.id ? null : project.id
                          )
                        }
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] transition-colors duration-150 hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>

                      <AnimatePresence>
                        {isMenuOpen && (
                          <motion.div
                            role="menu"
                            aria-label={`${project.name} options`}
                            initial={shouldReduceMotion ? false : { opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={
                              shouldReduceMotion ? undefined : { opacity: 0 }
                            }
                            transition={{ duration: 0.14, ease: easeMinimal }}
                            className="absolute right-0 top-full z-30 mt-1.5 w-44 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-1 shadow-[var(--color-shadow-popover)]"
                          >
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setOpenMenuId(null);
                                onOpenWebsite?.(project.id);
                              }}
                              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-accent-tint-soft)] focus:outline-none focus-visible:bg-[var(--color-accent-tint)]"
                            >
                              <FolderOpen className="h-3.5 w-3.5 text-[var(--color-accent)]" />
                              <span>Open Workspace</span>
                            </button>
                            <div className="my-1 border-t border-[var(--color-divider)]" />
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => startRename(project)}
                              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:bg-[var(--color-accent-tint)]"
                            >
                              <Pencil className="h-3.5 w-3.5 text-[var(--color-text-muted)]" />
                              <span>Rename</span>
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setOpenMenuId(null);
                                onDuplicateWebsite(project.id);
                              }}
                              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:bg-[var(--color-accent-tint)]"
                            >
                              <Copy className="h-3.5 w-3.5 text-[var(--color-text-muted)]" />
                              <span>Duplicate</span>
                            </button>
                            <div className="my-1 border-t border-[var(--color-divider)]" />
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setOpenMenuId(null);
                                onArchiveWebsite(project.id);
                              }}
                              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:bg-[var(--color-accent-tint)]"
                            >
                              <Archive className="h-3.5 w-3.5 text-[var(--color-text-muted)]" />
                              <span>Archive</span>
                            </button>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>
                </motion.article>
              );
            })}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
};
