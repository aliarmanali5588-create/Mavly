import { createHash } from 'node:crypto';
import { sha1Hex } from './vercelClient.ts';

/**
 * Builds the immutable deployment file manifest for one customer website.
 *
 * Customer source is untrusted input. This module accepts only safe relative
 * POSIX paths, drops build output, VCS metadata and secret files, and records
 * a SHA1 digest plus exact byte size for each file so Vercel can verify it.
 */

export interface SourceFile {
  path: string;
  content: Buffer;
}

export interface ManifestFile {
  file: string;
  sha: string;
  size: number;
}

export interface FileManifest {
  files: ManifestFile[];
  omitted: string[];
  snapshotHash: string;
  totalBytes: number;
}

const OMITTED_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.astro',
  '.vercel',
  '.turbo',
  'dist',
  'build',
  'out',
  'coverage',
  '.cache',
]);

const OMITTED_FILES = new Set([
  '.ds_store',
  'thumbs.db',
  'npm-debug.log',
  'yarn-error.log',
  '.npmrc',
  '.netrc',
  '.git-credentials',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
]);

const OMITTED_EXTENSIONS = ['.log', '.pem', '.key', '.p12', '.pfx', '.keystore', '.mobileprovision'];

/** Returns true for a safe relative POSIX path with no traversal. */
export function isSafeRelativePath(value: string): boolean {
  if (!value || value.length > 500) return false;
  if (value.startsWith('/') || value.includes('\\') || value.includes('\0')) {
    return false;
  }
  if (/^[a-zA-Z]:/.test(value)) return false;
  const segments = value.split('/');
  return segments.every(
    (segment) => segment !== '' && segment !== '.' && segment !== '..'
  );
}

/**
 * Returns the reason a path must not be deployed, or null when it may be.
 * `.env*` files and private keys are always excluded, even if the generated
 * project would normally build with them.
 */
export function omissionReason(path: string): string | null {
  const lower = path.toLowerCase();
  const segments = lower.split('/');
  const name = segments[segments.length - 1] ?? '';

  if (segments.slice(0, -1).some((segment) => OMITTED_DIRECTORIES.has(segment))) {
    return 'build or dependency directory';
  }
  if (OMITTED_FILES.has(name)) return 'local or credential file';
  // `.env.example` is safe documentation; every other .env variant is not.
  if (name.startsWith('.env') && !name.endsWith('.example')) {
    return 'environment file';
  }
  if (name === '.envrc') return 'environment file';
  if (OMITTED_EXTENSIONS.some((ext) => name.endsWith(ext))) {
    return 'private key or log file';
  }
  if (/^\.(git|npm|yarn|pnpm)rc/.test(name)) return 'local tool configuration';
  return null;
}

/**
 * Builds the manifest. Duplicate paths, unsafe paths and files above the limit
 * are rejected instead of being silently dropped: a partial deployment is
 * never allowed to look successful.
 */
export function buildFileManifest(
  files: SourceFile[],
  options: { maxFileSizeBytes: number; maxFiles?: number }
): { ok: true; manifest: FileManifest } | { ok: false; code: string; message: string } {
  const maxFiles = options.maxFiles ?? 5_000;
  if (files.length === 0) {
    return {
      ok: false,
      code: 'NO_SOURCE_FILES',
      message: 'The generated project returned no deployable files.',
    };
  }
  if (files.length > maxFiles) {
    return {
      ok: false,
      code: 'TOO_MANY_FILES',
      message: `The generated project has more than ${maxFiles} files.`,
    };
  }

  const seen = new Set<string>();
  const included: ManifestFile[] = [];
  const omitted: string[] = [];
  const hashes: string[] = [];
  let totalBytes = 0;

  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));

  for (const file of sorted) {
    if (!isSafeRelativePath(file.path)) {
      return {
        ok: false,
        code: 'UNSAFE_FILE_PATH',
        message: 'The generated project contains an unsafe file path.',
      };
    }
    if (seen.has(file.path)) {
      return {
        ok: false,
        code: 'DUPLICATE_FILE_PATH',
        message: `The generated project contains the file twice: ${file.path}`,
      };
    }
    seen.add(file.path);

    if (omissionReason(file.path)) {
      omitted.push(file.path);
      continue;
    }
    if (file.content.length > options.maxFileSizeBytes) {
      return {
        ok: false,
        code: 'FILE_TOO_LARGE',
        message: `The file ${file.path} is larger than the Vercel upload limit.`,
      };
    }

    const sha = sha1Hex(file.content);
    totalBytes += file.content.length;
    hashes.push(`${sha}:${file.content.length}:${file.path}`);
    included.push({ file: file.path, sha, size: file.content.length });
  }

  if (included.length === 0) {
    return {
      ok: false,
      code: 'NO_DEPLOYABLE_FILES',
      message: 'Every generated file was excluded from the deployment.',
    };
  }

  const snapshotHash = createHash('sha256')
    .update(hashes.join('\n'))
    .digest('hex');

  return {
    ok: true,
    manifest: { files: included, omitted, snapshotHash, totalBytes },
  };
}
