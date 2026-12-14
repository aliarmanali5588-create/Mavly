import { createHash } from 'node:crypto';
import type { GitHubClient, GitHubTreeEntry } from './githubClient.ts';
import type { SourceFile } from '../vercel/vercelFileManifest.ts';
import { omissionReason, isSafeRelativePath } from '../vercel/vercelFileManifest.ts';

/**
 * Git source synchronization for one Mavly website.
 *
 * Uses GitHub's documented Git Data API. Every write is guarded by the parent
 * commit that was read first: a stale branch is rejected, never force-pushed.
 * A snapshot with no content change creates no commit.
 */

export type SyncClient = Pick<
  GitHubClient,
  | 'getRef'
  | 'createRef'
  | 'updateRef'
  | 'getCommit'
  | 'getTree'
  | 'createTree'
  | 'createCommit'
  | 'createBlob'
  | 'getBlob'
>;

export interface SyncRepo {
  installationId: string;
  owner: string;
  repo: string;
  branch: string;
}

export interface SecretFinding {
  path: string;
  rule: string;
}

export interface ChangeCounts {
  added: number;
  modified: number;
  deleted: number;
}

export interface SnapshotCommitResult {
  ok: true;
  commitSha: string;
  changed: boolean;
  counts: ChangeCounts;
  baseSha: string | null;
  manifestHash: string;
}

export type SyncFailure = {
  ok: false;
  code: string;
  message: string;
  conflicts?: string[];
  findings?: SecretFinding[];
  details?: unknown;
};

const SECRET_RULES: Array<{ rule: string; pattern: RegExp }> = [
  { rule: 'private_key', pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  {
    rule: 'server_secret_assignment',
    pattern:
      /(?:SUPABASE_SERVICE_ROLE_KEY|VERCEL_TOKEN|TOTALUM_API_KEY|DODO_PAYMENTS_API_KEY|DODO_PAYMENTS_WEBHOOK_KEY|HMAC_SECRET|GITHUB_APP_PRIVATE_KEY|GITHUB_WEBHOOK_SECRET)\s*=\s*\S+/,
  },
  { rule: 'github_token', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { rule: 'stripe_live_key', pattern: /\bsk_live_[A-Za-z0-9]{10,}/ },
  { rule: 'dodo_live_key', pattern: /\bdodo_live_[A-Za-z0-9]{10,}/ },
  { rule: 'aws_access_key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
];

/** Canonical git blob SHA1: sha1("blob <size>\0" + content). */
export function gitBlobSha(content: Buffer): string {
  return createHash('sha1')
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest('hex');
}

function isProbablyText(content: Buffer): boolean {
  if (content.length > 1_000_000) return false;
  const sample = content.subarray(0, 4_096);
  return !sample.includes(0);
}

/** Scans every deployable file before a commit. Secrets block the commit. */
export function scanFilesForSecrets(files: SourceFile[]): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const file of files) {
    if (!isProbablyText(file.content)) continue;
    const text = file.content.toString('utf8');
    for (const rule of SECRET_RULES) {
      if (rule.pattern.test(text)) {
        findings.push({ path: file.path, rule: rule.rule });
      }
    }
  }
  return findings;
}

/** Filters a source snapshot to safe, non-secret, deployable paths. */
export function filterSnapshot(files: SourceFile[]): {
  files: SourceFile[];
  omitted: string[];
} {
  const included: SourceFile[] = [];
  const omitted: string[] = [];
  for (const file of files) {
    if (!isSafeRelativePath(file.path) || omissionReason(file.path)) {
      omitted.push(file.path);
      continue;
    }
    included.push(file);
  }
  return { files: included, omitted };
}

function manifestHash(files: SourceFile[]): string {
  const text = [...files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((file) => `${gitBlobSha(file.content)}:${file.content.length}:${file.path}`)
    .join('\n');
  return createHash('sha256').update(text).digest('hex');
}

function blobEntries(tree: GitHubTreeEntry[]): Map<string, GitHubTreeEntry> {
  const map = new Map<string, GitHubTreeEntry>();
  for (const entry of tree) {
    if (entry.type === 'blob') map.set(entry.path, entry);
  }
  return map;
}

function countsFor(
  added: string[],
  modified: string[],
  deleted: string[]
): ChangeCounts {
  return { added: added.length, modified: modified.length, deleted: deleted.length };
}

async function readBranchHead(
  client: SyncClient,
  repo: SyncRepo
): Promise<{ sha: string; tree: string; entries: Map<string, GitHubTreeEntry> } | null> {
  const ref = await client.getRef(
    repo.installationId,
    repo.owner,
    repo.repo,
    repo.branch
  );
  if (!ref.ok || !ref.data) return null;
  const sha = ref.data.object.sha;
  const commit = await client.getCommit(
    repo.installationId,
    repo.owner,
    repo.repo,
    sha
  );
  if (!commit.ok || !commit.data) return null;
  const treeSha = commit.data.tree.sha;
  const tree = await client.getTree(
    repo.installationId,
    repo.owner,
    repo.repo,
    treeSha
  );
  if (!tree.ok || !tree.data) {
    return { sha, tree: treeSha, entries: new Map() };
  }
  return { sha, tree: treeSha, entries: blobEntries(tree.data.tree) };
}

/**
 * Commits a complete snapshot to one branch.
 *
 * `expectedHeadSha` pins the parent the caller read. When GitHub reports the
 * branch moved, the write fails with STALE_BRANCH and changes are preserved.
 */
export async function commitSnapshot(params: {
  client: SyncClient;
  repo: SyncRepo;
  files: SourceFile[];
  message: string;
  expectedHeadSha?: string | null;
}): Promise<SnapshotCommitResult | SyncFailure> {
  const { client, repo } = params;
  const filtered = filterSnapshot(params.files);
  if (filtered.files.length === 0) {
    return {
      ok: false,
      code: 'NO_SOURCE_FILES',
      message: 'The source snapshot has no committable files.',
    };
  }
  const findings = scanFilesForSecrets(filtered.files);
  if (findings.length > 0) {
    return {
      ok: false,
      code: 'SECRET_DETECTED',
      message: 'The source snapshot contains a secret and was not committed.',
      findings,
    };
  }

  const local = new Map<string, SourceFile>();
  for (const file of filtered.files) local.set(file.path, file);
  const hash = manifestHash(filtered.files);

  const head = await readBranchHead(client, repo);
  if (!head) {
    // First commit for an empty repository.
    const blobs = await uploadBlobs(client, repo, filtered.files);
    if (!blobs.ok) return blobs;
    const tree = await client.createTree(
      repo.installationId,
      repo.owner,
      repo.repo,
      filtered.files.map((file) => ({
        path: file.path,
        mode: '100644',
        type: 'blob',
        sha: blobs.shas.get(file.path)!,
      }))
    );
    if (!tree.ok || !tree.data) return treeFailure(tree.status);
    const commit = await client.createCommit(
      repo.installationId,
      repo.owner,
      repo.repo,
      { message: params.message, tree: tree.data.sha, parents: [] }
    );
    if (!commit.ok || !commit.data) return treeFailure(commit.status);
    const ref = await client.createRef(
      repo.installationId,
      repo.owner,
      repo.repo,
      repo.branch,
      commit.data.sha
    );
    if (!ref.ok) {
      if (ref.status === 422 || ref.status === 409) return staleFailure();
      return treeFailure(ref.status);
    }
    return {
      ok: true,
      commitSha: commit.data.sha,
      changed: true,
      counts: countsFor(
        filtered.files.map((file) => file.path),
        [],
        []
      ),
      baseSha: null,
      manifestHash: hash,
    };
  }

  if (params.expectedHeadSha && params.expectedHeadSha !== head.sha) {
    return staleFailure();
  }

  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  const changedFiles: SourceFile[] = [];

  for (const file of filtered.files) {
    const base = head.entries.get(file.path);
    const sha = gitBlobSha(file.content);
    if (!base) {
      added.push(file.path);
      changedFiles.push(file);
    } else if (base.sha !== sha) {
      modified.push(file.path);
      changedFiles.push(file);
    }
  }
  for (const path of head.entries.keys()) {
    if (!local.has(path)) deleted.push(path);
  }

  if (added.length + modified.length + deleted.length === 0) {
    return {
      ok: true,
      commitSha: head.sha,
      changed: false,
      counts: countsFor([], [], []),
      baseSha: head.sha,
      manifestHash: hash,
    };
  }

  const blobs = await uploadBlobs(client, repo, changedFiles);
  if (!blobs.ok) return blobs;

  const overrides: Array<Record<string, unknown>> = [
    ...added.map((path) => ({
      path,
      mode: '100644',
      type: 'blob',
      sha: blobs.shas.get(path)!,
    })),
    ...modified.map((path) => ({
      path,
      mode: '100644',
      type: 'blob',
      sha: blobs.shas.get(path)!,
    })),
    ...deleted.map((path) => ({ path, mode: '100644', type: 'blob', sha: null })),
  ];

  const tree = await client.createTree(
    repo.installationId,
    repo.owner,
    repo.repo,
    overrides,
    head.tree
  );
  if (!tree.ok || !tree.data) return treeFailure(tree.status);

  const commit = await client.createCommit(
    repo.installationId,
    repo.owner,
    repo.repo,
    { message: params.message, tree: tree.data.sha, parents: [head.sha] }
  );
  if (!commit.ok || !commit.data) return treeFailure(commit.status);

  const ref = await client.updateRef(
    repo.installationId,
    repo.owner,
    repo.repo,
    repo.branch,
    commit.data.sha
  );
  if (!ref.ok) {
    if (ref.status === 422 || ref.status === 409) return staleFailure();
    return treeFailure(ref.status);
  }

  return {
    ok: true,
    commitSha: commit.data.sha,
    changed: true,
    counts: countsFor(added, modified, deleted),
    baseSha: head.sha,
    manifestHash: hash,
  };
}

async function uploadBlobs(
  client: SyncClient,
  repo: SyncRepo,
  files: SourceFile[]
): Promise<{ ok: true; shas: Map<string, string> } | SyncFailure> {
  const shas = new Map<string, string>();
  for (const file of files) {
    const blob = await client.createBlob(
      repo.installationId,
      repo.owner,
      repo.repo,
      file.content
    );
    if (!blob.ok || !blob.data?.sha) {
      return {
        ok: false,
        code: 'BLOB_CREATE_FAILED',
        message: 'GitHub could not store a source file.',
      };
    }
    shas.set(file.path, blob.data.sha);
  }
  return { ok: true, shas };
}

function staleFailure(): SyncFailure {
  return {
    ok: false,
    code: 'STALE_BRANCH',
    message:
      'The GitHub branch changed since this operation started. Sync again to keep both sets of changes.',
  };
}

function treeFailure(status: number): SyncFailure {
  return {
    ok: false,
    code: status === 404 ? 'REPOSITORY_NOT_FOUND' : 'GITHUB_WRITE_FAILED',
    message: 'GitHub could not write the source change. Please retry.',
  };
}

/** Reads the full file tree of one commit and returns its files. */
export async function materializeCommit(params: {
  client: SyncClient;
  repo: SyncRepo;
  commitSha: string;
  maxFiles?: number;
}): Promise<{ ok: true; files: SourceFile[]; treeSha: string } | SyncFailure> {
  const { client, repo } = params;
  const commit = await client.getCommit(
    repo.installationId,
    repo.owner,
    repo.repo,
    params.commitSha
  );
  if (!commit.ok || !commit.data) {
    return { ok: false, code: 'COMMIT_NOT_FOUND', message: 'That source version was not found.' };
  }
  const tree = await client.getTree(
    repo.installationId,
    repo.owner,
    repo.repo,
    commit.data.tree.sha
  );
  if (!tree.ok || !tree.data) {
    return { ok: false, code: 'TREE_READ_FAILED', message: 'GitHub could not read the source tree.' };
  }
  if (tree.data.truncated) {
    return {
      ok: false,
      code: 'TREE_TRUNCATED',
      message: 'The source tree is too large to read in one request.',
    };
  }
  const blobs = tree.data.tree.filter(
    (entry) => entry.type === 'blob' && isSafeRelativePath(entry.path) && !omissionReason(entry.path)
  );
  if (blobs.length > (params.maxFiles ?? 5_000)) {
    return { ok: false, code: 'TOO_MANY_FILES', message: 'The source tree has too many files.' };
  }

  const files: SourceFile[] = [];
  for (const entry of blobs) {
    const blob = await client.getBlob(
      repo.installationId,
      repo.owner,
      repo.repo,
      entry.sha
    );
    if (!blob.ok || !blob.data) {
      return { ok: false, code: 'BLOB_READ_FAILED', message: 'GitHub could not read a source file.' };
    }
    const content =
      blob.data.encoding === 'base64'
        ? Buffer.from(blob.data.content, 'base64')
        : Buffer.from(blob.data.content, 'utf8');
    files.push({ path: entry.path, content });
  }
  return { ok: true, files, treeSha: commit.data.tree.sha };
}

/**
 * Reverts one commit by creating a new commit with the inverse changes.
 * Later commits are preserved. A conflicting later edit stops the operation.
 */
export async function revertCommit(params: {
  client: SyncClient;
  repo: SyncRepo;
  commitSha: string;
  message?: string;
}): Promise<SnapshotCommitResult | SyncFailure> {
  const { client, repo } = params;
  const target = await client.getCommit(
    repo.installationId,
    repo.owner,
    repo.repo,
    params.commitSha
  );
  if (!target.ok || !target.data) {
    return { ok: false, code: 'COMMIT_NOT_FOUND', message: 'That source version was not found.' };
  }
  const parentSha = target.data.parents[0]?.sha;
  if (!parentSha) {
    return {
      ok: false,
      code: 'ROOT_COMMIT_REVERT_UNSUPPORTED',
      message: 'The first source version has no previous version to restore.',
    };
  }
  const targetTree = await client.getTree(
    repo.installationId,
    repo.owner,
    repo.repo,
    target.data.tree.sha
  );
  const parent = await client.getCommit(
    repo.installationId,
    repo.owner,
    repo.repo,
    parentSha
  );
  if (!targetTree.ok || !targetTree.data || !parent.ok || !parent.data) {
    return { ok: false, code: 'TREE_READ_FAILED', message: 'GitHub could not read the source history.' };
  }
  const parentTree = await client.getTree(
    repo.installationId,
    repo.owner,
    repo.repo,
    parent.data.tree.sha
  );
  if (!parentTree.ok || !parentTree.data) {
    return { ok: false, code: 'TREE_READ_FAILED', message: 'GitHub could not read the previous source tree.' };
  }

  const head = await readBranchHead(client, repo);
  if (!head) {
    return { ok: false, code: 'BRANCH_NOT_FOUND', message: 'The source branch was not found.' };
  }

  const targetEntries = blobEntries(targetTree.data.tree);
  const parentEntries = blobEntries(parentTree.data.tree);
  const currentEntries = head.entries;
  const changedPaths = new Set<string>([
    ...targetEntries.keys(),
    ...parentEntries.keys(),
  ]);

  const conflicts: string[] = [];
  const overrides: Array<Record<string, unknown>> = [];

  for (const path of changedPaths) {
    const targetEntry = targetEntries.get(path);
    const parentEntry = parentEntries.get(path);
    if (targetEntry?.sha === parentEntry?.sha) continue;

    const current = currentEntries.get(path);
    if ((current?.sha ?? null) !== (targetEntry?.sha ?? null)) {
      conflicts.push(path);
      continue;
    }
    if (parentEntry) {
      overrides.push({
        path,
        mode: parentEntry.mode,
        type: 'blob',
        sha: parentEntry.sha,
      });
    } else {
      overrides.push({ path, mode: '100644', type: 'blob', sha: null });
    }
  }

  if (conflicts.length > 0) {
    return {
      ok: false,
      code: 'REVERT_CONFLICT',
      message: 'Later changes conflict with this revert. Resolve them before reverting.',
      conflicts,
    };
  }
  if (overrides.length === 0) {
    return {
      ok: true,
      commitSha: head.sha,
      changed: false,
      counts: countsFor([], [], []),
      baseSha: head.sha,
      manifestHash: manifestHash([]),
    };
  }

  const tree = await client.createTree(
    repo.installationId,
    repo.owner,
    repo.repo,
    overrides,
    head.tree
  );
  if (!tree.ok || !tree.data) return treeFailure(tree.status);
  const commit = await client.createCommit(
    repo.installationId,
    repo.owner,
    repo.repo,
    {
      message: params.message ?? `Reverted ${params.commitSha.slice(0, 7)}`,
      tree: tree.data.sha,
      parents: [head.sha],
    }
  );
  if (!commit.ok || !commit.data) return treeFailure(commit.status);
  const ref = await client.updateRef(
    repo.installationId,
    repo.owner,
    repo.repo,
    repo.branch,
    commit.data.sha
  );
  if (!ref.ok) {
    if (ref.status === 422 || ref.status === 409) return staleFailure();
    return treeFailure(ref.status);
  }
  return {
    ok: true,
    commitSha: commit.data.sha,
    changed: true,
    counts: countsFor([], overrides.map((entry) => String(entry.path)), []),
    baseSha: head.sha,
    manifestHash: '',
  };
}

/**
 * Restores the complete source tree of an older version as a new commit.
 * Git history is preserved; the branch is never force-pushed.
 */
export async function restoreVersion(params: {
  client: SyncClient;
  repo: SyncRepo;
  commitSha: string;
  message?: string;
}): Promise<SnapshotCommitResult | SyncFailure> {
  const { client, repo } = params;
  const old = await client.getCommit(
    repo.installationId,
    repo.owner,
    repo.repo,
    params.commitSha
  );
  if (!old.ok || !old.data) {
    return { ok: false, code: 'COMMIT_NOT_FOUND', message: 'That source version was not found.' };
  }
  const head = await readBranchHead(client, repo);
  if (!head) {
    return { ok: false, code: 'BRANCH_NOT_FOUND', message: 'The source branch was not found.' };
  }

  const restored = await materializeCommit({
    client,
    repo,
    commitSha: params.commitSha,
  });
  if (!restored.ok) return restored;
  const findings = scanFilesForSecrets(restored.files);
  if (findings.length > 0) {
    return {
      ok: false,
      code: 'SECRET_DETECTED',
      message: 'That version contains a secret and cannot be restored.',
      findings,
    };
  }

  const commit = await client.createCommit(
    repo.installationId,
    repo.owner,
    repo.repo,
    {
      message:
        params.message ??
        `Restored version ${params.commitSha.slice(0, 7)}`,
      tree: old.data.tree.sha,
      parents: [head.sha],
    }
  );
  if (!commit.ok || !commit.data) return treeFailure(commit.status);
  const ref = await client.updateRef(
    repo.installationId,
    repo.owner,
    repo.repo,
    repo.branch,
    commit.data.sha
  );
  if (!ref.ok) {
    if (ref.status === 422 || ref.status === 409) return staleFailure();
    return treeFailure(ref.status);
  }
  return {
    ok: true,
    commitSha: commit.data.sha,
    changed: true,
    counts: countsFor([], restored.files.map((file) => file.path), []),
    baseSha: head.sha,
    manifestHash: manifestHash(restored.files),
  };
}
