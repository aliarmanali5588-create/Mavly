import React, { useEffect, useState } from 'react';
import { AlertCircle, Check, Loader2, RefreshCw } from 'lucide-react';
import {
  getProjectSettings,
  updateProjectSettings,
  type ProjectSettings,
} from '../../../services/totalumWorkspaceApi';
import { TotalumApiClientError } from '../../../services/totalumApi';
import type { TotalumProjectSummary } from '../../../services/totalumApi';

interface SiteSettingsPanelProps {
  accessToken: string | null;
  projectId: string | null;
  project: TotalumProjectSummary | null;
  onRefreshProject: () => void;
}

function describeError(err: unknown, fallback: string): string {
  if (err instanceof TotalumApiClientError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function formatDate(value: unknown): string {
  if (typeof value !== 'string' || !value) return '—';
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? value : new Date(parsed).toLocaleString();
}

function valueOrDash(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

export const SiteSettingsPanel: React.FC<SiteSettingsPanelProps> = ({
  accessToken,
  projectId,
  project,
  onRefreshProject,
}) => {
  const [settings, setSettings] = useState<ProjectSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!accessToken || !projectId) {
      setSettings(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    void getProjectSettings(accessToken, projectId)
      .then((next) => {
        if (cancelled) return;
        setSettings(next);
        setLabel(typeof next.label === 'string' ? next.label : '');
        setDescription(
          typeof next.description === 'string' ? next.description : ''
        );
      })
      .catch((err) => {
        if (!cancelled) {
          setSettings(null);
          setError(describeError(err, 'Unable to load project settings.'));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken, projectId, refreshKey]);

  const initialLabel = typeof settings?.label === 'string' ? settings.label : '';
  const initialDescription =
    typeof settings?.description === 'string' ? settings.description : '';
  const hasChanges =
    label !== initialLabel ||
    description !== initialDescription;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !projectId || saving || !hasChanges) return;

    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      await updateProjectSettings(accessToken, projectId, {
        label: label.trim(),
        description: description.trim() ? description.trim() : null,
      });
      setRefreshKey((key) => key + 1);
      setSaved(true);
      onRefreshProject();
      window.setTimeout(() => setSaved(false), 2400);
    } catch (err) {
      setSaveError(describeError(err, 'Unable to save project settings.'));
    } finally {
      setSaving(false);
    }
  };

  const engineState =
    typeof settings?.engineState === 'string'
      ? settings.engineState
      : project?.state ?? null;
  const lifecycleState =
    settings?.lifecycle && typeof settings.lifecycle.state === 'string'
      ? settings.lifecycle.state
      : null;
  const previewUrl =
    typeof settings?.preview?.url === 'string'
      ? settings.preview.url
      : typeof settings?.temporalDevelopmentProjectUrl === 'string'
        ? settings.temporalDevelopmentProjectUrl
        : project?.previewUrl ?? null;
  // Totalum `productionProjectUrl` is preview/runtime hosting. Only the
  // Vercel-confirmed production URL supplied by the workspace is shown.
  const productionUrl = project?.productionUrl ?? null;
  const createdAt =
    typeof settings?.createdAt === 'string'
      ? settings.createdAt
      : project?.createdAt ?? null;

  return (
    <div className="mx-auto max-w-[820px] space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
            Site Settings
          </h1>
          <p className="mt-1 text-[14px] text-[var(--color-text-muted)]">
            Real project metadata reported by Totalum.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`rounded-lg border px-2.5 py-1 text-[11.5px] font-medium ${
              hasChanges
                ? 'border-[var(--color-accent)]/45 bg-[var(--color-accent-tint)] text-[var(--color-text-primary)]'
                : 'border-[var(--color-border)] bg-[var(--color-surface-elevated)] text-[var(--color-text-muted)]'
            }`}
          >
            {saved ? 'Saved to Totalum' : hasChanges ? 'Unsaved changes' : 'Synced with Totalum'}
          </span>
          <button
            type="button"
            onClick={() => setRefreshKey((key) => key + 1)}
            disabled={!accessToken || !projectId || loading}
            aria-label="Refresh project settings"
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {!accessToken || !projectId ? (
        <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-5 py-10 text-center">
          <p className="text-[13.5px] font-medium text-[var(--color-text-primary)]">
            Open a live project to view its settings.
          </p>
          <p className="mx-auto mt-1 max-w-[420px] text-[12.5px] text-[var(--color-text-muted)]">
            Project configuration is read from Totalum for the project you own.
          </p>
        </section>
      ) : (
        <>
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--color-danger)]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              {error}
            </div>
          )}

          <form onSubmit={handleSave} className="space-y-5">
            <section className="space-y-5 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-4 sm:p-6">
              <div>
                <label
                  htmlFor="workspace-project-label"
                  className="block text-[13px] font-semibold text-[var(--color-text-primary)]"
                >
                  Project label
                </label>
                <input
                  id="workspace-project-label"
                  type="text"
                  value={label}
                  maxLength={80}
                  onChange={(e) => {
                    setLabel(e.target.value);
                    setSaved(false);
                  }}
                  disabled={loading || !settings}
                  className="mt-2 h-10 w-full rounded-xl border border-[var(--color-border-strong)] bg-[var(--color-surface-subtle)] px-3.5 text-[13.5px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-accent)] focus:bg-[var(--color-surface-elevated)] focus:outline-none disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="workspace-project-description"
                  className="block text-[13px] font-semibold text-[var(--color-text-primary)]"
                >
                  Description
                </label>
                <textarea
                  id="workspace-project-description"
                  rows={3}
                  value={description}
                  maxLength={500}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    setSaved(false);
                  }}
                  disabled={loading || !settings}
                  className="mt-2 w-full resize-y rounded-xl border border-[var(--color-border-strong)] bg-[var(--color-surface-subtle)] px-3.5 py-2.5 text-[13.5px] leading-[1.55] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-accent)] focus:bg-[var(--color-surface-elevated)] focus:outline-none disabled:opacity-60"
                />
              </div>

              {saveError && (
                <p className="text-[12px] font-medium text-[var(--color-danger)]">
                  {saveError}
                </p>
              )}

              <div className="flex items-center justify-between gap-3 border-t border-[var(--color-divider)] pt-4">
                <p className="text-[11.5px] text-[var(--color-text-muted)]">
                  Only label and description are writable through the Totalum API.
                </p>
                <button
                  type="submit"
                  disabled={!hasChanges || saving || loading}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--color-accent-contrast)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  {saving ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </section>
          </form>

          <section className="overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)]">
            <div className="border-b border-[var(--color-divider)] px-4 py-3 sm:px-5">
              <h2 className="text-[13.5px] font-semibold text-[var(--color-text-primary)]">
                Project information
              </h2>
              <p className="mt-0.5 text-[11.5px] text-[var(--color-text-muted)]">
                Read-only values from GET project{loading ? ' · refreshing…' : ''}
              </p>
            </div>

            <dl className="divide-y divide-[var(--color-divider)] text-[12.5px]">
              {[
                ['Project ID', projectId],
                ['Engine version', valueOrDash(settings?.engineVersion ?? project?.engineVersion)],
                ['Engine state', valueOrDash(engineState)],
                ['Lifecycle', valueOrDash(lifecycleState)],
                ['Development preview', previewUrl ?? '—'],
                ['Production URL', productionUrl ?? 'Not published'],
                ['Hosting provider', 'Vercel'],
                ['Created', formatDate(createdAt)],
                [
                  'Development credit cap',
                  valueOrDash(
                    settings?.creditLimits?.maxDevelopmentCreditsPerMonth ??
                      project?.creditLimits?.maxDevelopmentCreditsPerMonth
                  ),
                ],
                [
                  'Infrastructure credit cap',
                  valueOrDash(
                    settings?.creditLimits?.maxInfrastructureCreditsPerMonth ??
                      project?.creditLimits?.maxInfrastructureCreditsPerMonth
                  ),
                ],
              ].map(([term, value]) => (
                <div
                  key={term}
                  className="flex flex-wrap items-start justify-between gap-2 px-4 py-2.5 sm:px-5"
                >
                  <dt className="text-[var(--color-text-muted)]">{term}</dt>
                  <dd className="max-w-[70%] break-all text-right font-mono text-[12px] text-[var(--color-text-secondary)]">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-4 py-3.5 sm:px-5">
            <p className="text-[12px] leading-[1.6] text-[var(--color-text-muted)]">
              Attribution, favicon and social image are not project settings in
              the Totalum V2 API. They belong to the generated app&apos;s code and
              are changed through the AI agent or the Code workspace.
            </p>
          </section>
        </>
      )}
    </div>
  );
};
