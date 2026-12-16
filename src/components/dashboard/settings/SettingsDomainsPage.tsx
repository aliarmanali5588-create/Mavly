import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Globe, Loader2, RefreshCw } from 'lucide-react';
import type { TotalumProjectSummary } from '../../../services/totalumApi';
import { DomainsPanel } from '../../workspace/panels/DomainsPanel';

interface SettingsDomainsPageProps {
  accessToken: string | null;
  projects: TotalumProjectSummary[];
  loading: boolean;
  error: string | null;
  onOpenProject: (projectId: string) => void;
  onRefreshProjects: () => void;
}

export const SettingsDomainsPage: React.FC<SettingsDomainsPageProps> = ({
  accessToken,
  projects,
  loading,
  error,
  onOpenProject,
  onRefreshProjects,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const projectIds = useMemo(
    () => projects.map((project) => project.projectId).join('|'),
    [projects]
  );

  useEffect(() => {
    if (projects.length === 0) {
      setSelectedId(null);
      return;
    }
    setSelectedId((current) =>
      current && projects.some((project) => project.projectId === current)
        ? current
        : (projects[0]?.projectId ?? null)
    );
  }, [projects, projectIds]);

  const selected =
    projects.find((project) => project.projectId === selectedId) ?? null;

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-[22px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[25px]">
            Domains
          </h1>
          <p className="mt-1.5 text-[14.5px] text-[var(--color-text-secondary)]">
            Each published website has its own Vercel project. Select a project
            to manage its Mavly subdomain and custom domains.
          </p>
        </div>
        <button
          type="button"
          onClick={onRefreshProjects}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[12.5px] font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-60"
        >
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          Refresh projects
        </button>
      </div>

      {!accessToken ? (
        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-5 text-[13px] text-[var(--color-text-muted)]">
          Sign in to manage production domains for your projects.
        </div>
      ) : error ? (
        <div className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-4 py-3 text-[12.5px] text-[var(--color-danger)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{error}</p>
        </div>
      ) : loading && projects.length === 0 ? (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-5 text-[12.5px] text-[var(--color-text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading your projects...
        </div>
      ) : projects.length === 0 ? (
        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-5 text-[13px] text-[var(--color-text-muted)]">
          You do not have a project yet. Generate a website in the workspace to
          publish it and connect a domain.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3.5">
            <label className="min-w-[220px] flex-1">
              <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--color-text-secondary)]">
                Website project
              </span>
              <select
                value={selectedId ?? ''}
                onChange={(event) => setSelectedId(event.target.value)}
                className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[13px] text-[var(--color-text-primary)] outline-none focus:border-[var(--color-accent)]"
              >
                {projects.map((project) => (
                  <option key={project.projectId} value={project.projectId}>
                    {project.label || 'Untitled Mavly Project'}
                  </option>
                ))}
              </select>
            </label>
            {selected && (
              <button
                type="button"
                onClick={() => onOpenProject(selected.projectId)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[12.5px] font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)]"
              >
                <Globe className="h-3.5 w-3.5" />
                Open project workspace
              </button>
            )}
          </div>

          {selected && (
            <div className="overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]">
              <DomainsPanel
                accessToken={accessToken}
                projectId={selected.projectId}
                productionUrl={selected.productionUrl ?? null}
                onRefreshProject={onRefreshProjects}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
};
