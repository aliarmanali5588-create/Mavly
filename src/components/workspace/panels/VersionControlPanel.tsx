import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ExternalLink,
  GitBranch,
  Github,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Upload,
} from 'lucide-react';
import {
  compareGitHubVersions,
  createGitHubRepository,
  deployGitHubVersion,
  getGitHubInstallUrl,
  getGitHubStatus,
  getGitHubVersionDetail,
  getGitHubVersions,
  restoreGitHubVersion,
  revertGitHubVersion,
  rollbackGitHubProduction,
  syncGitHubSource,
  type GitHubProjectStatus,
  type GitHubVersion,
} from '../../../services/githubApi';
import { TotalumApiClientError } from '../../../services/totalumApi';

interface VersionControlPanelProps {
  accessToken: string | null;
  projectId: string | null;
  productionUrl: string | null;
  onRefreshProject: () => void;
}

function describeError(err: unknown, fallback: string): string {
  if (err instanceof TotalumApiClientError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function shortSha(value: string | null | undefined): string {
  return value ? value.slice(0, 7) : '—';
}

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

function syncLabel(status: string | undefined): string {
  switch (status) {
    case 'synced':
      return 'Synced';
    case 'changes_pending':
      return 'Changes pending';
    case 'conflict_detected':
      return 'Conflict detected';
    case 'commit_failed':
      return 'Commit failed';
    case 'not_connected':
      return 'Not connected';
    default:
      return status || 'Not connected';
  }
}

function versionTone(version: GitHubVersion): string {
  if (version.deployment?.state === 'published') {
    return 'border-[var(--color-accent)]/35 bg-[var(--color-accent-tint)] text-[var(--color-accent)]';
  }
  if (version.deployment?.state === 'failed') {
    return 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]';
  }
  return 'border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-muted)]';
}

export const VersionControlPanel: React.FC<VersionControlPanelProps> = ({
  accessToken,
  projectId,
  productionUrl,
  onRefreshProject,
}) => {
  const [status, setStatus] = useState<GitHubProjectStatus | null>(null);
  const [versions, setVersions] = useState<GitHubVersion[]>([]);
  const [repositoryUrl, setRepositoryUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ownerInput, setOwnerInput] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [detail, setDetail] = useState<
    Array<{ filename: string; status: string; additions: number; deletions: number }>
  >([]);
  const [refreshKey, setRefreshKey] = useState(0);

  const load = useCallback(async () => {
    if (!accessToken || !projectId) return;
    setLoading(true);
    setError(null);
    try {
      const [nextStatus, history] = await Promise.all([
        getGitHubStatus(accessToken, projectId),
        getGitHubVersions(accessToken, projectId),
      ]);
      setStatus(nextStatus);
      setVersions(history.versions);
      setRepositoryUrl(history.repositoryUrl);
      if (nextStatus.connection.accountLogin) {
        setOwnerInput((prev) => prev || nextStatus.connection.accountLogin || '');
      }
    } catch (err) {
      setError(describeError(err, 'Unable to load version control.'));
    } finally {
      setLoading(false);
    }
  }, [accessToken, projectId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(describeError(err, 'The action failed.'));
    } finally {
      setBusy(null);
    }
  };

  const handleConnect = () =>
    run('connect', async () => {
      if (!accessToken) return;
      const { url } = await getGitHubInstallUrl(accessToken);
      window.open(url, '_blank', 'noopener,noreferrer');
      setNotice(
        'Finish the GitHub installation in the new window, then press Refresh.'
      );
    });

  const handleCreateRepository = () =>
    run('create', async () => {
      if (!accessToken || !projectId) return;
      await createGitHubRepository(accessToken, projectId, {
        owner: ownerInput.trim() || undefined,
      });
      setNotice('Private repository created and the initial source was committed.');
      setRefreshKey((value) => value + 1);
    });

  const handleSync = () =>
    run('sync', async () => {
      if (!accessToken || !projectId) return;
      const result = await syncGitHubSource(accessToken, projectId, {
        message: 'AI website update',
      });
      setNotice(
        result.changed
          ? `Committed ${shortSha(result.commitSha)} to GitHub.`
          : 'No source changes to commit.'
      );
      setRefreshKey((value) => value + 1);
    });

  const handleToggleDetail = (version: GitHubVersion) =>
    run(`detail-${version.commitSha}`, async () => {
      if (expanded === version.commitSha) {
        setExpanded(null);
        return;
      }
      if (!accessToken || !projectId) return;
      const detailResult = await getGitHubVersionDetail(
        accessToken,
        projectId,
        version.commitSha
      );
      setDetail(detailResult.files);
      setExpanded(version.commitSha);
    });

  const handleCompare = (version: GitHubVersion) =>
    run(`compare-${version.commitSha}`, async () => {
      if (!accessToken || !projectId || !version.parentCommitSha) {
        setError('This version has no previous version to compare with.');
        return;
      }
      const comparison = await compareGitHubVersions(
        accessToken,
        projectId,
        version.parentCommitSha,
        version.commitSha
      );
      setDetail(
        comparison.files.map((file) => ({
          filename: String(file.filename ?? ''),
          status: String(file.status ?? 'changed'),
          additions: Number(file.additions ?? 0),
          deletions: Number(file.deletions ?? 0),
        }))
      );
      setExpanded(version.commitSha);
    });

  const handleRevert = (version: GitHubVersion) =>
    run(`revert-${version.commitSha}`, async () => {
      if (!accessToken || !projectId) return;
      if (
        !window.confirm(
          `Revert ${shortSha(version.commitSha)}? Mavly creates a new commit and keeps all later commits.`
        )
      ) {
        return;
      }
      const result = await revertGitHubVersion(accessToken, projectId, version.commitSha);
      setNotice(`Revert committed as ${shortSha(result.commitSha)}. Publish when ready.`);
      setRefreshKey((value) => value + 1);
      onRefreshProject();
    });

  const handleRestore = (version: GitHubVersion) =>
    run(`restore-${version.commitSha}`, async () => {
      if (!accessToken || !projectId) return;
      if (
        !window.confirm(
          `Restore the complete source of ${shortSha(version.commitSha)}? This creates a new commit and keeps history.`
        )
      ) {
        return;
      }
      const result = await restoreGitHubVersion(accessToken, projectId, version.commitSha);
      setNotice(`Restored source committed as ${shortSha(result.commitSha)}.`);
      setRefreshKey((value) => value + 1);
      onRefreshProject();
    });

  const handleDeployVersion = (version: GitHubVersion) =>
    run(`deploy-${version.commitSha}`, async () => {
      if (!accessToken || !projectId) return;
      if (
        !window.confirm(
          `Deploy version ${shortSha(version.commitSha)} to production? Future publishes still use the newest source.`
        )
      ) {
        return;
      }
      const result = await deployGitHubVersion(accessToken, projectId, version.commitSha);
      setNotice(`Deployment started (${result.status}).`);
      setRefreshKey((value) => value + 1);
      onRefreshProject();
    });

  const handleProductionRollback = (version: GitHubVersion) =>
    run(`rollback-${version.commitSha}`, async () => {
      if (!accessToken || !projectId || !version.deployment?.deploymentId) return;
      if (
        !window.confirm(
          `Roll production back to ${shortSha(version.commitSha)} and restore that source on GitHub?`
        )
      ) {
        return;
      }
      const result = await rollbackGitHubProduction(
        accessToken,
        projectId,
        version.deployment.deploymentId
      );
      setNotice(
        `Production rolled back. ${
          result.restoredCommitSha
            ? `GitHub now shows ${shortSha(result.restoredCommitSha)}.`
            : ''
        }`
      );
      setRefreshKey((value) => value + 1);
      onRefreshProject();
    });

  const productionVersions = versions.filter(
    (version) => version.deployment?.state === 'published'
  );

  const disabled = !accessToken || !projectId;
  const isConnected = Boolean(status?.connection.connected);
  const repository = status?.repository;

  return (
    <div className="mx-auto max-w-[860px] space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
            Version Control
          </h1>
          <p className="mt-1 text-[14px] text-[var(--color-text-muted)]">
            Your website source is stored in a private GitHub repository. Vercel
            deploys the version you choose.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setRefreshKey((value) => value + 1)}
          disabled={disabled || loading}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text-primary)] hover:border-[var(--color-accent)] disabled:opacity-50"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          Refresh
        </button>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2 text-[12.5px] text-[var(--color-danger)]"
        >
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent-tint-soft)] px-3 py-2 text-[12.5px] text-[var(--color-text-primary)]">
          {notice}
        </p>
      )}

      <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--color-text-primary)]">
          <Github className="h-4 w-4" /> GitHub
        </div>

        {!status?.enabled ? (
          <p className="mt-2 flex items-start gap-2 text-[12.5px] text-[var(--color-text-muted)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            GitHub version control is not enabled on this server.
          </p>
        ) : !isConnected ? (
          <div className="mt-2 space-y-2">
            <p className="text-[12.5px] text-[var(--color-text-muted)]">
              Connect a GitHub account or organization. Mavly requests only the
              permissions it needs to create a private repository and write source.
            </p>
            <button
              type="button"
              onClick={() => void handleConnect()}
              disabled={disabled || busy === 'connect'}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-3 text-[12.5px] font-medium text-white disabled:opacity-50"
            >
              {busy === 'connect' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Github className="h-3.5 w-3.5" />}
              Connect GitHub
            </button>
          </div>
        ) : (
          <div className="mt-2 space-y-2 text-[12.5px] text-[var(--color-text-secondary)]">
            <p>
              Connected as{' '}
              <span className="font-medium text-[var(--color-text-primary)]">
                {status.connection.accountLogin}
              </span>{' '}
              ({status.connection.accountType ?? 'account'})
            </p>

            {!repository?.connected ? (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={ownerInput}
                  onChange={(event) => setOwnerInput(event.target.value)}
                  placeholder="GitHub owner or organization"
                  className="h-8 min-w-[220px] rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-2.5 text-[12.5px] text-[var(--color-text-primary)] outline-none focus:border-[var(--color-accent)]"
                />
                <button
                  type="button"
                  onClick={() => void handleCreateRepository()}
                  disabled={disabled || busy === 'create'}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-3 text-[12.5px] font-medium text-white disabled:opacity-50"
                >
                  {busy === 'create' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitBranch className="h-3.5 w-3.5" />}
                  Create private repository
                </button>
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-[var(--color-text-primary)]">
                    {repository.owner}/{repository.name}
                  </span>
                  <a
                    href={repository.url ?? repositoryUrl ?? '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[var(--color-accent)] hover:underline"
                  >
                    Open repository <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                <p>
                  Branch {repository.defaultBranch} · Last commit{' '}
                  <code className="rounded bg-[var(--color-surface-subtle)] px-1">
                    {shortSha(repository.currentCommitSha)}
                  </code>{' '}
                  · {syncLabel(repository.syncStatus)}
                </p>
                <button
                  type="button"
                  onClick={() => void handleSync()}
                  disabled={disabled || busy === 'sync'}
                  className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text-primary)] hover:border-[var(--color-accent)] disabled:opacity-50"
                >
                  {busy === 'sync' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                  Sync to GitHub
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {isConnected && repository?.connected && (
        <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--color-text-primary)]">
            <History className="h-4 w-4" /> Version history
          </div>
          {versions.length === 0 ? (
            <p className="mt-2 text-[12.5px] text-[var(--color-text-muted)]">
              No source versions yet. Sync to create the first commit.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {versions.map((version) => (
                <li
                  key={version.commitSha}
                  className="rounded-xl border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-[var(--color-text-primary)]">
                        {version.message}
                      </p>
                      <p className="mt-0.5 text-[11.5px] text-[var(--color-text-muted)]">
                        {shortSha(version.commitSha)} · {formatDate(version.committedAt)} ·{' '}
                        {version.filesAdded} added · {version.filesModified} modified ·{' '}
                        {version.filesDeleted} deleted
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-md border px-2 py-0.5 text-[10.5px] font-medium uppercase tracking-[0.04em] ${versionTone(version)}`}
                    >
                      {version.deployment?.state ?? 'not deployed'}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleToggleDetail(version)}
                      className="rounded-md border border-[var(--color-border)] px-2 py-1 text-[11.5px] text-[var(--color-text-primary)] hover:border-[var(--color-accent)]"
                    >
                      {expanded === version.commitSha ? 'Hide changes' : 'View changes'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCompare(version)}
                      disabled={!version.parentCommitSha}
                      className="rounded-md border border-[var(--color-border)] px-2 py-1 text-[11.5px] text-[var(--color-text-primary)] hover:border-[var(--color-accent)] disabled:opacity-40"
                    >
                      Compare previous
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRevert(version)}
                      disabled={busy === `revert-${version.commitSha}`}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] px-2 py-1 text-[11.5px] text-[var(--color-text-primary)] hover:border-[var(--color-accent)] disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" /> Revert
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRestore(version)}
                      disabled={busy === `restore-${version.commitSha}`}
                      className="rounded-md border border-[var(--color-border)] px-2 py-1 text-[11.5px] text-[var(--color-text-primary)] hover:border-[var(--color-accent)] disabled:opacity-50"
                    >
                      Restore version
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeployVersion(version)}
                      disabled={busy === `deploy-${version.commitSha}`}
                      className="rounded-md border border-[var(--color-border)] px-2 py-1 text-[11.5px] text-[var(--color-text-primary)] hover:border-[var(--color-accent)] disabled:opacity-50"
                    >
                      Deploy version
                    </button>
                    <button
                      type="button"
                      onClick={() => void navigator.clipboard.writeText(version.commitSha)}
                      className="rounded-md px-2 py-1 text-[11.5px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
                    >
                      Copy SHA
                    </button>
                    {version.htmlUrl && (
                      <a
                        href={version.htmlUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-[var(--color-accent)] hover:underline"
                      >
                        GitHub <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>

                  {expanded === version.commitSha && detail.length > 0 && (
                    <ul className="mt-2 space-y-1 rounded-lg border border-[var(--color-divider)] bg-[var(--color-background)] p-2">
                      {detail.map((file) => (
                        <li
                          key={file.filename}
                          className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--color-text-secondary)]"
                        >
                          <span className="truncate">{file.filename}</span>
                          <span className="shrink-0 text-[var(--color-text-muted)]">
                            {file.status} +{file.additions} -{file.deletions}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {isConnected && productionVersions.length > 0 && (
        <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--color-text-primary)]">
            <GitBranch className="h-4 w-4" /> Production history
          </div>
          {productionUrl && (
            <a
              href={productionUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 inline-flex items-center gap-1 text-[12px] text-[var(--color-accent)] hover:underline"
            >
              Open live website <ExternalLink className="h-3 w-3" />
            </a>
          )}
          <ul className="mt-2 space-y-2">
            {productionVersions.map((version) => (
              <li
                key={`prod-${version.commitSha}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] p-3"
              >
                <div>
                  <p className="text-[12.5px] font-medium text-[var(--color-text-primary)]">
                    {shortSha(version.commitSha)} · {version.message}
                  </p>
                  <p className="text-[11.5px] text-[var(--color-text-muted)]">
                    {formatDate(version.committedAt)} · Published
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleProductionRollback(version)}
                  disabled={busy === `rollback-${version.commitSha}`}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] px-2 py-1 text-[11.5px] font-medium text-[var(--color-text-primary)] hover:border-[var(--color-accent)] disabled:opacity-50"
                >
                  {busy === `rollback-${version.commitSha}` ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Check className="h-3 w-3" />
                  )}
                  Roll back production
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-[var(--color-text-muted)]">
            A rollback restores the Vercel deployment and commits that same source
            version to GitHub. Newer history is kept.
          </p>
        </section>
      )}
    </div>
  );
};
