import type { ServerConfig } from '../config.ts';
import { callTotalumApi } from '../totalumClient.ts';
import { omissionReason, isSafeRelativePath, type SourceFile } from './vercelFileManifest.ts';

/**
 * Reads the latest complete generated frontend for one Totalum project.
 *
 * The Mavly project row is the trusted owner mapping; the caller passes the
 * Totalum project id only after the existing ownership check. Files come from
 * Totalum's documented file-tree and file-content endpoints. A paginated tree
 * is treated as authoritative only when every page was read and the reported
 * totals agree: an incomplete sync must never look deployable.
 */

export interface TotalumTreeEntry {
  path: string;
  name?: string;
  type: 'file' | 'folder';
  size?: number;
  depth?: number;
}

export interface TotalumTreePage {
  entries: TotalumTreeEntry[];
  totalEntries: number | null;
  offset: number;
  limit: number;
  hasMore: boolean;
  filesCount: number | null;
  commitSha: string | null;
}

export interface TotalumFileContent {
  path: string;
  size: number | null;
  encoding: 'utf8' | 'base64';
  content: string;
}

export interface TotalumSourceAdapter {
  getTreePage(params: { offset: number; limit: number }): Promise<
    { ok: true; page: TotalumTreePage } | { ok: false; code: string; message: string; status?: number }
  >;
  getFile(path: string): Promise<
    { ok: true; file: TotalumFileContent } | { ok: false; code: string; message: string; status?: number }
  >;
}

export interface LoadedSource {
  files: SourceFile[];
  commitSha: string | null;
  omittedPaths: string[];
  treeFiles: number;
}

const TREE_PAGE_LIMIT = 1_000;
const MAX_TREE_PAGES = 25;
const MAX_SOURCE_FILES = 5_000;

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseTreePage(raw: Record<string, unknown>): TotalumTreePage {
  const entriesRaw = Array.isArray(raw.entries) ? raw.entries : [];
  const entries: TotalumTreeEntry[] = [];
  for (const entry of entriesRaw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const path = asString(record.path);
    if (!path) continue;
    entries.push({
      path,
      name: asString(record.name) ?? undefined,
      type: record.type === 'folder' ? 'folder' : 'file',
      size: asNumber(record.size) ?? undefined,
      depth: asNumber(record.depth) ?? undefined,
    });
  }
  return {
    entries,
    totalEntries: asNumber(raw.totalEntries),
    offset: asNumber(raw.offset) ?? 0,
    limit: asNumber(raw.limit) ?? TREE_PAGE_LIMIT,
    hasMore: raw.hasMore === true,
    filesCount: asNumber(raw.filesCount),
    commitSha: asString(raw.commitSha),
  };
}

/** Adapter that talks to the configured Totalum API for one project. */
export function createTotalumSourceAdapter(
  config: ServerConfig,
  totalumProjectId: string
): TotalumSourceAdapter {
  const base = `/projects/${encodeURIComponent(totalumProjectId)}`;
  return {
    async getTreePage({ offset, limit }) {
      const result = await callTotalumApi<Record<string, unknown>>(
        config,
        `${base}/files/tree?limit=${limit}&offset=${offset}`,
        { method: 'GET', timeoutMs: 30_000 }
      );
      if (!result.ok || !result.data) {
        return {
          ok: false,
          status: result.status,
          code: result.error?.errorCode ?? 'FILE_TREE_FAILED',
          message: result.error?.errorMessage ?? 'Unable to read the generated file tree.',
        };
      }
      return { ok: true, page: parseTreePage(result.data) };
    },
    async getFile(path) {
      const result = await callTotalumApi<Record<string, unknown>>(
        config,
        `${base}/files/content?path=${encodeURIComponent(path)}`,
        { method: 'GET', timeoutMs: 30_000 }
      );
      if (!result.ok || !result.data) {
        return {
          ok: false,
          status: result.status,
          code: result.error?.errorCode ?? 'FILE_READ_FAILED',
          message: result.error?.errorMessage ?? 'Unable to read a generated file.',
        };
      }
      const raw = result.data;
      const encoding = raw.encoding === 'base64' ? 'base64' : 'utf8';
      const content = typeof raw.content === 'string' ? raw.content : null;
      if (content === null) {
        return {
          ok: false,
          code: 'FILE_CONTENT_MISSING',
          message: 'Totalum returned a file without content.',
        };
      }
      return {
        ok: true,
        file: {
          path: asString(raw.path) ?? path,
          size: asNumber(raw.size),
          encoding,
          content,
        },
      };
    },
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await worker(items[index]!);
      }
    }
  );
  await Promise.all(runners);
  return results;
}

/**
 * Loads every generated file for the project. Excluded paths are never read,
 * so environment files and private keys do not even enter memory.
 */
export async function loadTotalumSource(
  adapter: TotalumSourceAdapter,
  options: { concurrency?: number; maxFileSizeBytes: number }
): Promise<
  { ok: true; source: LoadedSource } | { ok: false; code: string; message: string }
> {
  const entries: TotalumTreeEntry[] = [];
  let offset = 0;
  let reportedTotal: number | null = null;
  let reportedFiles: number | null = null;
  let commitSha: string | null = null;
  let pages = 0;

  while (true) {
    pages += 1;
    if (pages > MAX_TREE_PAGES) {
      return {
        ok: false,
        code: 'FILES_INCOMPLETE',
        message: 'The generated file tree has too many pages to synchronize.',
      };
    }
    const page = await adapter.getTreePage({ offset, limit: TREE_PAGE_LIMIT });
    if (!page.ok) {
      return { ok: false, code: page.code, message: page.message };
    }
    entries.push(...page.page.entries);
    reportedTotal = page.page.totalEntries ?? reportedTotal;
    reportedFiles = page.page.filesCount ?? reportedFiles;
    commitSha = page.page.commitSha ?? commitSha;

    if (!page.page.hasMore) {
      if (page.page.entries.length === 0 && reportedTotal && reportedTotal > 0) {
        return {
          ok: false,
          code: 'FILES_INCOMPLETE',
          message: 'The generated file tree ended early.',
        };
      }
      break;
    }
    const nextOffset = page.page.offset + page.page.entries.length;
    if (nextOffset <= offset) {
      return {
        ok: false,
        code: 'FILES_INCOMPLETE',
        message: 'The generated file tree did not advance.',
      };
    }
    offset = nextOffset;
  }

  if (reportedTotal !== null && entries.length !== reportedTotal) {
    return {
      ok: false,
      code: 'FILES_INCOMPLETE',
      message: `The generated file tree is incomplete (${entries.length} of ${reportedTotal} entries).`,
    };
  }
  if (entries.length === 0) {
    return {
      ok: false,
      code: 'NO_SOURCE_FILES',
      message: 'The generated project has no files to publish.',
    };
  }

  const fileEntries = entries.filter((entry) => entry.type === 'file');
  if (reportedFiles !== null && fileEntries.length !== reportedFiles) {
    return {
      ok: false,
      code: 'FILES_INCOMPLETE',
      message: `The generated file list is incomplete (${fileEntries.length} of ${reportedFiles} files).`,
    };
  }
  if (fileEntries.length > MAX_SOURCE_FILES) {
    return {
      ok: false,
      code: 'TOO_MANY_FILES',
      message: `The generated project has more than ${MAX_SOURCE_FILES} files.`,
    };
  }

  const omittedPaths: string[] = [];
  const readable: TotalumTreeEntry[] = [];
  for (const entry of fileEntries) {
    if (!isSafeRelativePath(entry.path)) {
      return {
        ok: false,
        code: 'UNSAFE_FILE_PATH',
        message: 'The generated project contains an unsafe file path.',
      };
    }
    if (omissionReason(entry.path)) {
      omittedPaths.push(entry.path);
      continue;
    }
    readable.push(entry);
  }
  if (readable.length === 0) {
    return {
      ok: false,
      code: 'NO_DEPLOYABLE_FILES',
      message: 'Every generated file was excluded from the deployment.',
    };
  }

  const loaded = await mapWithConcurrency(
    readable,
    options.concurrency ?? 6,
    async (entry) => {
      const result = await adapter.getFile(entry.path);
      if (!result.ok) {
        return { ok: false as const, code: result.code, message: result.message };
      }
      const raw = result.file;
      const content = Buffer.from(raw.content, raw.encoding);
      if (content.length > options.maxFileSizeBytes) {
        return {
          ok: false as const,
          code: 'FILE_TOO_LARGE',
          message: `The file ${entry.path} is larger than the Vercel upload limit.`,
        };
      }
      if (raw.size !== null && raw.size !== content.length) {
        return {
          ok: false as const,
          code: 'FILE_CONTENT_INCOMPLETE',
          message: `The file ${entry.path} was not synchronized completely.`,
        };
      }
      return {
        ok: true as const,
        file: { path: entry.path, content } satisfies SourceFile,
      };
    }
  );

  const failed = loaded.find((item) => !item.ok);
  if (failed && !failed.ok) {
    return { ok: false, code: failed.code, message: failed.message };
  }

  const files = loaded.flatMap((item) => (item.ok ? [item.file] : []));
  return {
    ok: true,
    source: { files, commitSha, omittedPaths, treeFiles: fileEntries.length },
  };
}
