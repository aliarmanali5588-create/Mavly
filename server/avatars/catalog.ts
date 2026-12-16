import fs from 'node:fs';
import path from 'node:path';

export type AvatarCategory = 'male' | 'female';

export interface AvatarManifestEntry {
  file: string;
  gender: AvatarCategory;
  style?: string;
}

export interface MavlyAvatarItem {
  id: string;
  category: AvatarCategory;
  file: string;
  path: string;
  style: string;
}

export interface AvatarCatalog {
  avatars: MavlyAvatarItem[];
  byId: Map<string, MavlyAvatarItem>;
  maleCount: number;
  femaleCount: number;
}

const AVATAR_BASE_DIR = path.resolve(process.cwd(), 'public', 'mavly-avatars-100-svg');
const MANIFEST_PATH = path.join(AVATAR_BASE_DIR, 'avatars.json');

let cachedCatalog: AvatarCatalog | null = null;

function deriveAvatarId(file: string): string {
  const base = path.basename(file, '.svg');
  return base.replace(/^mavly-avatar-/, '');
}

export function loadServerAvatarCatalog(): AvatarCatalog {
  if (cachedCatalog) return cachedCatalog;

  const raw = fs.readFileSync(MANIFEST_PATH, 'utf8');
  const parsed = JSON.parse(raw) as AvatarManifestEntry[];
  if (!Array.isArray(parsed)) {
    throw new Error('avatars.json must be an array.');
  }

  const byId = new Map<string, MavlyAvatarItem>();
  const avatars: MavlyAvatarItem[] = [];
  let maleCount = 0;
  let femaleCount = 0;

  for (const entry of parsed) {
    if (!entry || typeof entry.file !== 'string') continue;
    if (entry.gender !== 'male' && entry.gender !== 'female') continue;

    const normalizedFile = entry.file.replace(/^\/+/, '');
    const fullPath = path.resolve(AVATAR_BASE_DIR, normalizedFile);
    if (!fullPath.startsWith(AVATAR_BASE_DIR + path.sep) || !fs.existsSync(fullPath)) {
      continue;
    }

    const id = deriveAvatarId(normalizedFile);
    if (byId.has(id)) continue;

    const item: MavlyAvatarItem = {
      id,
      category: entry.gender,
      file: normalizedFile,
      path: `/mavly-avatars-100-svg/${normalizedFile}`,
      style: typeof entry.style === 'string' ? entry.style : '',
    };

    byId.set(id, item);
    avatars.push(item);
    if (item.category === 'male') maleCount += 1;
    else femaleCount += 1;
  }

  cachedCatalog = { avatars, byId, maleCount, femaleCount };
  return cachedCatalog;
}

export function resolvePresetAvatar(avatarId: unknown): MavlyAvatarItem | null {
  if (typeof avatarId !== 'string') return null;
  const trimmed = avatarId.trim();
  if (!trimmed) return null;
  const catalog = loadServerAvatarCatalog();
  return catalog.byId.get(trimmed) ?? null;
}

/**
 * Validates image magic bytes so untrusted files or SVGs disguised with a
 * .jpg/.png/.webp extension are rejected server-side.
 */
export function detectImageFormat(buffer: Buffer): {
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  ext: 'jpg' | 'png' | 'webp';
} | null {
  if (buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }

  return null;
}
