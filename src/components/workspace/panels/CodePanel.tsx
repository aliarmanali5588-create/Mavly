import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Highlight, themes, type Language } from 'prism-react-renderer';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileArchive,
  FileCode2,
  FileWarning,
  Folder,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import {
  downloadProjectSource,
  getProjectFileTree,
  readProjectFile,
  type ProjectFileContent,
  type ProjectFileEntry,
  type ProjectFileTree,
} from '../../../services/totalumWorkspaceApi';
import { TotalumApiClientError } from '../../../services/totalumApi';
import { useTheme } from '../../../context/ThemeContext';

interface CodePanelProps {
  accessToken: string | null;
  projectId: string | null;
  /** Incremented by the workspace when an agent run finishes. */
  refreshSignal?: number;
  agentRunning?: boolean;
}

const TREE_PAGE_SIZE = 5000;

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  tsx: 'tsx',
  ts: 'typescript',
  jsx: 'jsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'markup',
  htm: 'markup',
  svg: 'markup',
  xml: 'markup',
  md: 'markdown',
  mdx: 'markdown',
  sql: 'sql',
  yml: 'yaml',
  yaml: 'yaml',
  sh: 'bash',
  bash: 'bash',
  py: 'python',
  graphql: 'graphql',
  gql: 'graphql',
  diff: 'diff',
  prisma: 'clike',
};

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
};

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function languageForPath(path: string): string | null {
  return LANGUAGE_BY_EXTENSION[extensionOf(path)] ?? null;
}

function describeError(err: unknown, fallback: string): string {
  if (err instanceof TotalumApiClientError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function describeTreeError(err: unknown): string {
  if (err instanceof TotalumApiClientError) {
    if (err.errorCode === 'PROJECT_TOO_LARGE') {
      return 'This project is too large to browse through the API. Download the source archive instead.';
    }
    if (err.errorCode === 'PROJECT_NOT_READY') {
      return 'This project is still being provisioned. Try again in a moment.';
    }
    if (err.errorCode === 'ENGINE_NOT_SUPPORTED') {
      return 'This project runs on the legacy engine, so project files are unavailable.';
    }
    return err.message;
  }
  return describeError(err, 'Unable to load project files.');
}

function describeFileError(err: unknown): string {
  if (err instanceof TotalumApiClientError) {
    if (err.errorCode === 'FILE_TOO_LARGE') {
      return 'This file is larger than the 1 MB content-read limit. Download the project source archive to read it.';
    }
    if (err.errorCode === 'FILE_NOT_FOUND') {
      return 'No file exists at this path in the current project version.';
    }
    if (err.errorCode === 'PROJECT_TOO_LARGE') {
      return 'This project is too large to browse through the API. Download the source archive instead.';
    }
    return err.message;
  }
  return describeError(err, 'Unable to read this file.');
}

function describeDownloadError(err: unknown): string {
  if (err instanceof TotalumApiClientError) {
    if (err.errorCode === 'PLATFORM_CAPABILITY_QUOTA_REACHED') {
      const details = err.errorDetails as { upgradePlan?: unknown } | undefined;
      const plan =
        details && typeof details.upgradePlan === 'string'
          ? ` Upgrade to ${details.upgradePlan} to download the archive.`
          : '';
      return `Source download is not included on your current Totalum plan.${plan}`;
    }
    if (
      err.errorCode === 'INSUFFICIENT_CREDITS' ||
      err.errorCode === 'VCAAS_INSUFFICIENT_CREDITS'
    ) {
      return 'Not enough Totalum credits to download the source archive (2 credits). Add credits and try again.';
    }
    return err.message;
  }
  return describeError(err, 'Unable to prepare the source archive.');
}

function formatBytes(value: number | undefined): string {
  if (value === undefined || value === null || value < 0) return '';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerAnchorDownload(url: string, filename?: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.rel = 'noopener';
  if (filename) anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  triggerAnchorDownload(url, filename);
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function base64ToBlob(content: string, type: string): Blob {
  const binary = window.atob(content);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type });
}

export const CodePanel: React.FC<CodePanelProps> = ({
  accessToken,
  projectId,
  refreshSignal = 0,
  agentRunning = false,
}) => {
  const { theme } = useTheme();
  const prismTheme = theme === 'dark' ? themes.vsDark : themes.vsLight;

  const [tree, setTree] = useState<ProjectFileTree | null>(null);
  const [treeLoading, setTreeLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [treeVersion, setTreeVersion] = useState(0);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [file, setFile] = useState<ProjectFileContent | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const [downloadingSource, setDownloadingSource] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [sourceNotice, setSourceNotice] = useState<string | null>(null);
  const sourceDownloadInFlightRef = useRef(false);
  const loadedProjectIdRef = useRef<string | null>(null);

  const entries = tree?.entries ?? [];

  useEffect(() => {
    if (!accessToken || !projectId) {
      loadedProjectIdRef.current = null;
      setTree(null);
      setTreeError(null);
      setSelectedPath(null);
      setFile(null);
      return;
    }

    if (loadedProjectIdRef.current !== projectId) {
      loadedProjectIdRef.current = projectId;
      setTree(null);
      setSelectedPath(null);
      setFile(null);
      setFileError(null);
    }

    let cancelled = false;
    setTreeLoading(true);
    setTreeError(null);

    void getProjectFileTree(accessToken, projectId, {
      limit: TREE_PAGE_SIZE,
    })
      .then((next) => {
        if (cancelled) return;
        setTree(next);
        setSelectedPath((current) => {
          if (
            current &&
            next.entries.some(
              (entry) => entry.path === current && entry.type === 'file'
            )
          ) {
            return current;
          }
          return next.entries.find((entry) => entry.type === 'file')?.path ?? null;
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setTree(null);
        setSelectedPath(null);
        setTreeError(describeTreeError(err));
      })
      .finally(() => {
        if (!cancelled) setTreeLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken, projectId, refreshSignal, treeVersion]);

  useEffect(() => {
    if (!accessToken || !projectId || !selectedPath) {
      setFile(null);
      setFileError(null);
      return;
    }

    let cancelled = false;
    setFileLoading(true);
    setFileError(null);

    void readProjectFile(accessToken, projectId, selectedPath)
      .then((next) => {
        if (!cancelled) setFile(next);
      })
      .catch((err) => {
        if (!cancelled) {
          setFile(null);
          setFileError(describeFileError(err));
        }
      })
      .finally(() => {
        if (!cancelled) setFileLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken, projectId, selectedPath, refreshSignal]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const visibleEntries = useMemo(() => {
    const hidden = new Set<string>();
    const result: ProjectFileEntry[] = [];
    for (const entry of entries) {
      const parent = entry.path.includes('/')
        ? entry.path.slice(0, entry.path.lastIndexOf('/'))
        : '';
      if (parent && hidden.has(parent)) {
        if (entry.type === 'folder') hidden.add(entry.path);
        continue;
      }
      result.push(entry);
      if (entry.type === 'folder' && collapsed[entry.path]) {
        hidden.add(entry.path);
      }
    }
    return result;
  }, [entries, collapsed]);

  const handleLoadMore = async () => {
    if (!accessToken || !projectId || !tree || loadingMore) return;
    setLoadingMore(true);
    setTreeError(null);
    try {
      const more = await getProjectFileTree(accessToken, projectId, {
        limit: TREE_PAGE_SIZE,
        offset: tree.entries.length,
      });
      setTree((current) =>
        current
          ? { ...more, entries: [...current.entries, ...more.entries] }
          : more
      );
    } catch (err) {
      setTreeError(describeTreeError(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const handleRefresh = () => {
    setTreeVersion((value) => value + 1);
  };

  const handleCopy = async () => {
    if (!file || file.encoding !== 'utf8') return;
    try {
      if (!navigator.clipboard) {
        throw new Error('Clipboard access is unavailable.');
      }
      await navigator.clipboard.writeText(file.content);
    } catch {
      setFileError('Clipboard access failed. You can still select and copy the source text.');
      return;
    }
    setFileError(null);
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1800);
  };

  const handleDownloadFile = () => {
    if (!file) return;
    try {
      if (file.encoding === 'base64') {
        const mime =
          IMAGE_MIME_BY_EXTENSION[extensionOf(file.path)] ??
          'application/octet-stream';
        saveBlob(base64ToBlob(file.content, mime), file.name || 'file');
      } else {
        saveBlob(
          new Blob([file.content], { type: 'text/plain;charset=utf-8' }),
          file.name || 'file.txt'
        );
      }
      setFileError(null);
    } catch {
      setFileError('This file could not be decoded for download.');
    }
  };

  const handleDownloadSource = useCallback(async () => {
    if (!accessToken || !projectId || sourceDownloadInFlightRef.current) return;
    sourceDownloadInFlightRef.current = true;
    setDownloadingSource(true);
    setSourceError(null);
    setSourceNotice(null);

    try {
      const archive = await downloadProjectSource(accessToken, projectId);
      if (!archive.downloadUrl) {
        setSourceError('Totalum did not return a source archive link.');
        return;
      }
      const suffix =
        archive.format === 'tar.gz'
          ? 'tar.gz'
          : archive.format === 'zip'
            ? 'zip'
            : 'archive';
      triggerAnchorDownload(archive.downloadUrl, `${projectId}-source.${suffix}`);
      const count =
        archive.filesCount === null ? 'all files' : `${archive.filesCount} files`;
      const commit = archive.lastCommitSha
        ? ` · commit ${archive.lastCommitSha.slice(0, 7)}`
        : '';
      setSourceNotice(
        `Download started · ${count} · ${archive.format}${commit}. The link expires in a few minutes.`
      );
    } catch (err) {
      setSourceError(describeDownloadError(err));
    } finally {
      sourceDownloadInFlightRef.current = false;
      setDownloadingSource(false);
    }
  }, [accessToken, projectId]);

  const binaryImageUri = useMemo(() => {
    if (!file || file.encoding !== 'base64') return null;
    const mime = IMAGE_MIME_BY_EXTENSION[extensionOf(file.path)];
    if (!mime) return null;
    return `data:${mime};base64,${file.content}`;
  }, [file]);

  const linesLanguage = file ? languageForPath(file.path) : null;

  return (
    <div className="mx-auto max-w-[960px] space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
            Code
          </h1>
          <p className="mt-1 text-[14px] text-[var(--color-text-muted)]">
            Browse and download your website&apos;s real project source.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-text-muted)]">
            {tree
              ? `${tree.filesCount} files${tree.commitSha ? ` · ${tree.commitSha.slice(0, 7)}` : ''} · Read-only`
              : projectId
                ? 'Totalum V2'
                : 'No live project'}
          </span>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={!accessToken || !projectId || treeLoading}
            aria-label="Refresh project files"
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${treeLoading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadSource()}
            disabled={!accessToken || !projectId || downloadingSource}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-2.5 text-[12px] font-medium text-[var(--color-accent-contrast)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {downloadingSource ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            {downloadingSource ? 'Preparing…' : 'Download Source Code'}
          </button>
        </div>
      </div>

      <p className="text-[11.5px] leading-[1.6] text-[var(--color-text-muted)]">
        Totalum returns the source archive in its actual format. Standard
        downloads use 2 Totalum credits; availability depends on your plan.
      </p>

      {agentRunning && (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent-tint)] px-3.5 py-2.5 text-[12px] text-[var(--color-text-secondary)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--color-accent)]" />
          The agent is generating code. The file tree refreshes automatically
          when the run finishes.
        </div>
      )}

      {treeError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--color-danger)]"
        >
          <span className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            {treeError}
          </span>
          <button
            type="button"
            onClick={handleRefresh}
            className="cursor-pointer font-medium underline"
          >
            Retry
          </button>
        </div>
      )}

      {sourceError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--color-danger)]"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          {sourceError}
        </div>
      )}

      {sourceNotice && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent-tint)] px-3.5 py-2.5 text-[12.5px] text-[var(--color-text-secondary)]"
        >
          <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]" />
          {sourceNotice}
        </div>
      )}

      <div className="grid min-h-[380px] grid-cols-1 overflow-hidden rounded-2xl border border-[var(--color-border-strong)] bg-[var(--color-surface-elevated)] sm:min-h-[470px] lg:grid-cols-[240px_1fr]">
        <aside
          aria-label="Project file explorer"
          className="flex min-h-0 flex-col border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3 lg:border-b-0 lg:border-r"
        >
          <div className="flex items-center justify-between px-2 pb-2">
            <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[var(--color-text-muted)]">
              Explorer
            </p>
            <span className="text-[10.5px] tabular-nums text-[var(--color-text-muted)]">
              {entries.length}
              {tree && tree.totalEntries > entries.length
                ? ` / ${tree.totalEntries}`
                : ''}
            </span>
          </div>

          {!accessToken || !projectId ? (
            <p className="px-2 py-6 text-[12px] leading-[1.6] text-[var(--color-text-muted)]">
              Open a live project to browse its source files.
            </p>
          ) : treeLoading && entries.length === 0 ? (
            <div className="flex items-center gap-2 px-2 py-6 text-[12px] text-[var(--color-text-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading files…
            </div>
          ) : entries.length === 0 && !treeError ? (
            <p className="px-2 py-6 text-[12px] leading-[1.6] text-[var(--color-text-muted)]">
              This project has no files yet.
            </p>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
              {visibleEntries.map((entry) => {
                const isFolder = entry.type === 'folder';
                const isSelected = !isFolder && entry.path === selectedPath;
                return (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => {
                      if (isFolder) {
                        setCollapsed((prev) => ({
                          ...prev,
                          [entry.path]: !prev[entry.path],
                        }));
                        return;
                      }
                      setSelectedPath(entry.path);
                    }}
                    style={{ paddingLeft: `${8 + entry.depth * 12}px` }}
                    className={`flex w-full cursor-pointer items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left text-[12px] transition-colors hover:bg-[var(--color-accent-tint-soft)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                      isSelected
                        ? 'bg-[var(--color-accent-tint)] font-medium text-[var(--color-text-primary)]'
                        : 'text-[var(--color-text-secondary)]'
                    }`}
                  >
                    {isFolder ? (
                      <>
                        {collapsed[entry.path] ? (
                          <ChevronRight className="h-3 w-3 shrink-0 text-[var(--color-text-muted)]" />
                        ) : (
                          <ChevronDown className="h-3 w-3 shrink-0 text-[var(--color-text-muted)]" />
                        )}
                        <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)]" />
                      </>
                    ) : (
                      <FileCode2 className="ml-[18px] h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)]" />
                    )}
                    <span className="min-w-0 flex-1 truncate font-mono">
                      {entry.name}
                    </span>
                    {!isFolder && entry.size !== undefined && (
                      <span className="shrink-0 text-[10px] tabular-nums text-[var(--color-text-muted)]">
                        {formatBytes(entry.size)}
                      </span>
                    )}
                  </button>
                );
              })}

              {tree?.hasMore && (
                <button
                  type="button"
                  onClick={() => void handleLoadMore()}
                  disabled={loadingMore}
                  className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] px-2 py-1.5 text-[11.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {loadingMore && <Loader2 className="h-3 w-3 animate-spin" />}
                  {loadingMore ? 'Loading' : 'Load more files'}
                </button>
              )}
            </div>
          )}
        </aside>

        <div className="flex min-w-0 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] px-4 py-2.5">
            <div className="min-w-0">
              <span className="block truncate font-mono text-[11.5px] text-[var(--color-text-secondary)]">
                {selectedPath ?? 'No file selected'}
              </span>
              {file && (
                <span className="mt-0.5 block text-[10.5px] text-[var(--color-text-muted)]">
                  {formatBytes(file.size)} · {file.encoding}
                  {file.commitSha ? ` · ${file.commitSha.slice(0, 7)}` : ''}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void handleCopy()}
                disabled={!file || file.encoding !== 'utf8'}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                onClick={handleDownloadFile}
                disabled={!file}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" />
                File
              </button>
            </div>
          </div>

          {fileError && (
            <div
              role="alert"
              className="m-4 flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2 text-[12px] text-[var(--color-danger)]"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {fileError}
            </div>
          )}

          {fileLoading ? (
            <div className="flex items-center justify-center gap-2 px-4 py-16 text-[12.5px] text-[var(--color-text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin" /> Reading file…
            </div>
          ) : !file ? (
            <div className="px-4 py-16 text-center text-[12.5px] text-[var(--color-text-muted)]">
              Select a file to read its contents.
            </div>
          ) : file.encoding === 'base64' ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center">
              {binaryImageUri ? (
                <img
                  src={binaryImageUri}
                  alt={file.name}
                  className="max-h-[240px] max-w-full rounded-lg border border-[var(--color-divider)] object-contain"
                />
              ) : (
                <span className="flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-muted)]">
                  <FileWarning className="h-6 w-6" strokeWidth={1.75} />
                </span>
              )}
              <div>
                <p className="flex items-center justify-center gap-1.5 text-[13px] font-medium text-[var(--color-text-primary)]">
                  {binaryImageUri ? (
                    <ImageIcon className="h-3.5 w-3.5" />
                  ) : (
                    <FileArchive className="h-3.5 w-3.5" />
                  )}
                  Binary file
                </p>
                <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">
                  {file.name} · {formatBytes(file.size)} · base64
                </p>
              </div>
              <button
                type="button"
                onClick={handleDownloadFile}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-[12px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
              >
                <Download className="h-3.5 w-3.5" />
                Download file
              </button>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
              <Highlight
                theme={prismTheme}
                code={file.content}
                language={(linesLanguage ?? 'plain') as Language}
              >
                {({ tokens, getLineProps, getTokenProps }) => (
                  <pre
                    className="table w-max min-w-full border-collapse p-0 font-mono text-[12px] leading-[1.6]"
                    style={{ background: 'transparent' }}
                  >
                    {tokens.map((line, lineIndex) => {
                      const lineProps = getLineProps({ line });
                      return (
                        <div
                          key={lineIndex}
                          {...lineProps}
                          style={{ ...lineProps.style, display: 'table-row' }}
                        >
                          <span className="table-cell w-[52px] select-none border-r border-[var(--color-divider)] px-2 py-0 text-right align-top tabular-nums text-[var(--color-text-muted)]">
                            {lineIndex + 1}
                          </span>
                          <span className="table-cell whitespace-pre px-3 align-top">
                            {line.length === 0
                              ? '\u00A0'
                              : line.map((token, tokenIndex) => (
                                  <span
                                    key={tokenIndex}
                                    {...getTokenProps({ token })}
                                  />
                                ))}
                          </span>
                        </div>
                      );
                    })}
                  </pre>
                )}
              </Highlight>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
