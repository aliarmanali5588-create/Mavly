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

export interface ClientAvatarCatalog {
  male: MavlyAvatarItem[];
  female: MavlyAvatarItem[];
  all: MavlyAvatarItem[];
  byId: Map<string, MavlyAvatarItem>;
}

const MANIFEST_URL = '/mavly-avatars-100-svg/avatars.json';

let cachedCatalog: ClientAvatarCatalog | null = null;
let inFlightPromise: Promise<ClientAvatarCatalog> | null = null;

function deriveAvatarId(file: string): string {
  const filename = file.split('/').pop() ?? file;
  return filename.replace(/\.svg$/i, '').replace(/^mavly-avatar-/, '');
}

export async function loadAvatarCatalog(): Promise<ClientAvatarCatalog> {
  if (cachedCatalog) return cachedCatalog;
  if (inFlightPromise) return inFlightPromise;

  inFlightPromise = (async () => {
    const response = await fetch(MANIFEST_URL, { cache: 'force-cache' });
    if (!response.ok) {
      throw new Error('Could not load the Mavly avatar collection.');
    }

    const parsed = (await response.json()) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error('Avatar manifest is invalid.');
    }

    const male: MavlyAvatarItem[] = [];
    const female: MavlyAvatarItem[] = [];
    const all: MavlyAvatarItem[] = [];
    const byId = new Map<string, MavlyAvatarItem>();

    for (const raw of parsed) {
      if (!raw || typeof raw !== 'object') continue;
      const entry = raw as Partial<AvatarManifestEntry>;
      if (typeof entry.file !== 'string') continue;
      if (entry.gender !== 'male' && entry.gender !== 'female') continue;

      const cleanFile = entry.file.replace(/^\/+/, '');
      const id = deriveAvatarId(cleanFile);
      if (!id || byId.has(id)) continue;

      const item: MavlyAvatarItem = {
        id,
        category: entry.gender,
        file: cleanFile,
        path: `/mavly-avatars-100-svg/${cleanFile}`,
        style: typeof entry.style === 'string' ? entry.style : '',
      };

      byId.set(id, item);
      all.push(item);
      if (item.category === 'male') male.push(item);
      else female.push(item);
    }

    if (all.length === 0) {
      throw new Error('No avatars were found in the catalog.');
    }

    const catalog: ClientAvatarCatalog = { male, female, all, byId };
    cachedCatalog = catalog;
    return catalog;
  })().finally(() => {
    inFlightPromise = null;
  });

  return inFlightPromise;
}
