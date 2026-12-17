/**
 * Mavly Design Intelligence Engine — deterministic, local, zero-AI design
 * primitives shared by browser preview, workspace UI, server validation and
 * published website injection.
 */

export type DesignMode = 'light' | 'dark';

export const COLOR_TOKEN_KEYS = [
  'background',
  'backgroundSecondary',
  'backgroundTertiary',
  'surface',
  'surfaceElevated',
  'surfaceMuted',
  'textPrimary',
  'textSecondary',
  'textMuted',
  'textInverse',
  'primary',
  'primaryHover',
  'primaryActive',
  'primaryForeground',
  'secondary',
  'secondaryHover',
  'accent',
  'accentForeground',
  'border',
  'borderSubtle',
  'borderStrong',
  'inputBorder',
  'inputFocus',
  'success',
  'successBackground',
  'warning',
  'warningBackground',
  'error',
  'errorBackground',
  'info',
  'infoBackground',
  'selection',
  'focusRing',
  'overlay',
  'shadowColor',
] as const;

export type ColorTokenKey = (typeof COLOR_TOKEN_KEYS)[number];

export type ColorTokens = Record<ColorTokenKey, string>;

export const COLOR_TOKEN_LABELS: Record<ColorTokenKey, string> = {
  background: 'Background',
  backgroundSecondary: 'Background secondary',
  backgroundTertiary: 'Background tertiary',
  surface: 'Surface',
  surfaceElevated: 'Surface elevated',
  surfaceMuted: 'Surface muted',
  textPrimary: 'Primary text',
  textSecondary: 'Secondary text',
  textMuted: 'Muted text',
  textInverse: 'Inverse text',
  primary: 'Primary brand',
  primaryHover: 'Primary hover',
  primaryActive: 'Primary active',
  primaryForeground: 'Primary foreground',
  secondary: 'Secondary brand',
  secondaryHover: 'Secondary hover',
  accent: 'Accent',
  accentForeground: 'Accent foreground',
  border: 'Border',
  borderSubtle: 'Border subtle',
  borderStrong: 'Border strong',
  inputBorder: 'Input border',
  inputFocus: 'Input focus',
  success: 'Success',
  successBackground: 'Success background',
  warning: 'Warning',
  warningBackground: 'Warning background',
  error: 'Error',
  errorBackground: 'Error background',
  info: 'Info',
  infoBackground: 'Info background',
  selection: 'Selection',
  focusRing: 'Focus ring',
  overlay: 'Overlay',
  shadowColor: 'Shadow color',
};

export const COLOR_TOKEN_GROUPS: ReadonlyArray<{
  id: string;
  label: string;
  keys: readonly ColorTokenKey[];
}> = [
  {
    id: 'foundation',
    label: 'Foundation',
    keys: [
      'background',
      'backgroundSecondary',
      'backgroundTertiary',
      'surface',
      'surfaceElevated',
      'surfaceMuted',
    ],
  },
  {
    id: 'typography',
    label: 'Typography',
    keys: ['textPrimary', 'textSecondary', 'textMuted', 'textInverse'],
  },
  {
    id: 'brand',
    label: 'Brand',
    keys: [
      'primary',
      'primaryHover',
      'primaryActive',
      'primaryForeground',
      'secondary',
      'secondaryHover',
      'accent',
      'accentForeground',
    ],
  },
  {
    id: 'borders',
    label: 'Borders',
    keys: ['border', 'borderSubtle', 'borderStrong', 'inputBorder', 'inputFocus'],
  },
  {
    id: 'feedback',
    label: 'Feedback',
    keys: [
      'success',
      'successBackground',
      'warning',
      'warningBackground',
      'error',
      'errorBackground',
      'info',
      'infoBackground',
    ],
  },
  {
    id: 'additional',
    label: 'Additional',
    keys: ['selection', 'focusRing', 'overlay', 'shadowColor'],
  },
];

/* -------------------------------------------------------------------------- */
/* Color utilities                                                            */
/* -------------------------------------------------------------------------- */

export function normalizeHexColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return `#${trimmed
      .slice(1)
      .split('')
      .map((c) => c + c)
      .join('')
      .toUpperCase()}`;
  }
  return null;
}

export function isHexColor(value: unknown): value is string {
  return normalizeHexColor(value) !== null;
}

export function hexToRgb(hex: string): [number, number, number] {
  const normalized = normalizeHexColor(hex) ?? '#000000';
  const value = normalized.slice(1);
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

export function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((channel) =>
      Math.max(0, Math.min(255, Math.round(channel)))
        .toString(16)
        .padStart(2, '0')
    )
    .join('')
    .toUpperCase()}`;
}

export function hexToRgbString(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return `${r}, ${g}, ${b}`;
}

export function shadeHex(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  const target = amount < 0 ? 0 : 255;
  const ratio = Math.abs(amount);
  return rgbToHex(
    r + (target - r) * ratio,
    g + (target - g) * ratio,
    b + (target - b) * ratio
  );
}

export function mixHex(a: string, b: string, weight: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  const w = Math.max(0, Math.min(1, weight));
  return rgbToHex(ar + (br - ar) * w, ag + (bg - ag) * w, ab + (bb - ab) * w);
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foreground: string, background: string): number {
  const fg = normalizeHexColor(foreground);
  const bg = normalizeHexColor(background);
  if (!fg || !bg) return 1;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const light = clamp(l, 0, 1);
  if (sat === 0) {
    const v = Math.round(light * 255);
    return [v, v, v];
  }
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  const channel = (offset: number) => {
    let t = (offset + hue / 360) % 1;
    if (t < 0) t += 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [channel(1 / 3) * 255, channel(0) * 255, channel(-1 / 3) * 255];
}

export function hslToHex(h: number, s: number, l: number): string {
  const [r, g, b] = hslToRgb(h, s, l);
  return rgbToHex(r, g, b);
}

function hexToHsl(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHsl(r, g, b);
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Moves a color away from `background` until it reaches the target contrast. */
export function ensureContrast(
  colorHex: string,
  backgroundHex: string,
  minRatio: number,
  direction: 'darker' | 'lighter' = 'darker'
): string {
  const normalized = normalizeHexColor(colorHex) ?? '#000000';
  if (contrastRatio(normalized, backgroundHex) >= minRatio) return normalized;
  const [h, s, l] = hexToHsl(normalized);
  for (let step = 1; step <= 100; step += 1) {
    const nextL =
      direction === 'darker'
        ? clamp(l - step / 100, 0, 1)
        : clamp(l + step / 100, 0, 1);
    const candidate = hslToHex(h, s, nextL);
    if (contrastRatio(candidate, backgroundHex) >= minRatio) return candidate;
  }
  return direction === 'darker' ? '#0A0A0A' : '#FFFFFF';
}

function pickForeground(backgroundHex: string): string {
  const whiteRatio = contrastRatio('#FFFFFF', backgroundHex);
  const darkRatio = contrastRatio('#0B0D10', backgroundHex);
  return whiteRatio >= darkRatio ? '#FFFFFF' : '#0B0D10';
}

function accessibleActionColor(
  hue: number,
  saturation: number,
  lightness: number,
  mode: DesignMode,
  backgroundHex?: string
): { color: string; foreground: string } {
  let l = lightness;
  let color = hslToHex(hue, saturation, l / 100);
  let foreground = pickForeground(color);
  const direction = mode === 'light' ? -1 : 1;
  for (let step = 0; step < 60; step += 1) {
    if (
      contrastRatio(foreground, color) >= 4.5 &&
      (!backgroundHex || contrastRatio(color, backgroundHex) >= 3)
    ) {
      return { color, foreground };
    }
    l = clamp(l + direction * 1, 6, 94);
    color = hslToHex(hue, saturation, l / 100);
    foreground = pickForeground(color);
  }
  return { color, foreground };
}

/* -------------------------------------------------------------------------- */
/* Deterministic palette engine                                               */
/* -------------------------------------------------------------------------- */

export type PaletteHarmony =
  | 'monochromatic'
  | 'analogous'
  | 'complementary'
  | 'split-complementary'
  | 'triadic';

const PALETTE_HARMONIES: readonly PaletteHarmony[] = [
  'monochromatic',
  'analogous',
  'complementary',
  'split-complementary',
  'triadic',
];

const HARMONY_LABELS: Record<PaletteHarmony, string> = {
  monochromatic: 'Monochromatic',
  analogous: 'Analogous',
  complementary: 'Complementary',
  'split-complementary': 'Split-complementary',
  triadic: 'Triadic',
};

interface PaletteFamily {
  name: string;
  baseHue: number;
  baseSaturation: number;
  baseLightness: number;
  scheme: PaletteHarmony;
  description: string;
}

const PALETTE_FAMILIES: readonly PaletteFamily[] = [
  { name: 'Verdant Sage', baseHue: 142, baseSaturation: 0.28, baseLightness: 0.44, scheme: 'analogous', description: 'Porcelain canvas balanced with restrained forest tones' },
  { name: 'Nordic Slate', baseHue: 206, baseSaturation: 0.32, baseLightness: 0.42, scheme: 'complementary', description: 'Architectural mist with deep coastal slate highlights' },
  { name: 'Terracotta Linen', baseHue: 18, baseSaturation: 0.42, baseLightness: 0.44, scheme: 'analogous', description: 'Warm gallery linen paired with kiln-fired clay' },
  { name: 'Espresso Stone', baseHue: 28, baseSaturation: 0.32, baseLightness: 0.4, scheme: 'monochromatic', description: 'Editorial parchment anchored by warm umber contrast' },
  { name: 'Midnight Indigo', baseHue: 232, baseSaturation: 0.34, baseLightness: 0.42, scheme: 'split-complementary', description: 'Crisp studio paper with measured Prussian indigo' },
  { name: 'Porcelain Forest', baseHue: 152, baseSaturation: 0.34, baseLightness: 0.4, scheme: 'triadic', description: 'Quiet porcelain surfaces with botanical depth' },
  { name: 'Champagne Minimal', baseHue: 42, baseSaturation: 0.3, baseLightness: 0.51, scheme: 'monochromatic', description: 'Soft champagne neutrals with refined warmth' },
  { name: 'Oceanic Blue', baseHue: 202, baseSaturation: 0.5, baseLightness: 0.42, scheme: 'analogous', description: 'Clear coastal blues over cool mineral paper' },
  { name: 'Graphite Luxury', baseHue: 220, baseSaturation: 0.16, baseLightness: 0.38, scheme: 'monochromatic', description: 'Graphite precision with restrained metallic accents' },
  { name: 'Rosewood Editorial', baseHue: 350, baseSaturation: 0.38, baseLightness: 0.44, scheme: 'split-complementary', description: 'Deep rosewood paired with editorial cream' },
  { name: 'Arctic Frost', baseHue: 198, baseSaturation: 0.26, baseLightness: 0.54, scheme: 'complementary', description: 'Icy airy surfaces with crisp winter contrast' },
  { name: 'Desert Sand', baseHue: 34, baseSaturation: 0.4, baseLightness: 0.5, scheme: 'analogous', description: 'Sunlit sand and earthen neutrals for calm layouts' },
  { name: 'Modern Monochrome', baseHue: 220, baseSaturation: 0.08, baseLightness: 0.36, scheme: 'monochromatic', description: 'Clean monochrome contrast with modern restraint' },
  { name: 'Emerald Architecture', baseHue: 164, baseSaturation: 0.46, baseLightness: 0.4, scheme: 'complementary', description: 'Deep emerald structure with architectural clarity' },
  { name: 'Coastal Minimalism', baseHue: 186, baseSaturation: 0.34, baseLightness: 0.46, scheme: 'analogous', description: 'Open coastal minimalism with soft sea glass tones' },
  { name: 'Crimson Editorial', baseHue: 356, baseSaturation: 0.52, baseLightness: 0.42, scheme: 'complementary', description: 'Bold editorial crimson with paper-white calm' },
  { name: 'Amber Studio', baseHue: 30, baseSaturation: 0.56, baseLightness: 0.46, scheme: 'triadic', description: 'Amber warmth and studio neutrals for creative work' },
  { name: 'Violet Atelier', baseHue: 270, baseSaturation: 0.38, baseLightness: 0.44, scheme: 'split-complementary', description: 'Violet atelier sophistication with balanced neutrals' },
  { name: 'Sage Technology', baseHue: 128, baseSaturation: 0.3, baseLightness: 0.42, scheme: 'split-complementary', description: 'Technical clarity softened by sage green neutrals' },
  { name: 'Slate Corporate', baseHue: 216, baseSaturation: 0.28, baseLightness: 0.4, scheme: 'analogous', description: 'Trustworthy slate tones for professional services' },
];

export const CURATED_PALETTE_IDS = [
  'verdant-sage',
  'nordic-slate',
  'terracotta-linen',
  'espresso-stone',
  'midnight-indigo',
  'porcelain-forest',
  'champagne-minimal',
  'oceanic-blue',
  'graphite-luxury',
  'rosewood-editorial',
  'arctic-frost',
  'desert-sand',
  'modern-monochrome',
  'emerald-architecture',
  'coastal-minimalism',
  'crimson-editorial',
  'amber-studio',
  'violet-atelier',
  'sage-technology',
  'slate-corporate',
] as const;

export const INITIAL_PALETTE_IDS = CURATED_PALETTE_IDS.slice(0, 5);

/** Number of deterministic base seeds across families and hue variants. */
export const MAX_PALETTE_SEED = PALETTE_FAMILIES.length * 72 * 5;
export const PALETTE_COMBINATION_COUNT = MAX_PALETTE_SEED * 2; // light + dark

const GENERATED_PALETTE_PATTERN = /^mavly-p-(\d+)$/;
const CURATED_INDEX_BY_ID = new Map<string, number>(
  CURATED_PALETTE_IDS.map((id, index) => [id, index])
);

function paletteSeedFromId(id: string): number | null {
  const curatedIndex = CURATED_INDEX_BY_ID.get(id);
  if (curatedIndex !== undefined) return curatedIndex;
  const match = GENERATED_PALETTE_PATTERN.exec(id);
  if (!match) return null;
  const seed = Number(match[1]);
  if (!Number.isInteger(seed) || seed < 0 || seed >= MAX_PALETTE_SEED) return null;
  return seed;
}

export function isSupportedPaletteId(id: string): boolean {
  return paletteSeedFromId(id) !== null;
}

interface PaletteParams {
  family: PaletteFamily;
  familyIndex: number;
  hueShift: number;
  baseHue: number;
  saturation: number;
  harmony: PaletteHarmony;
  variant: number;
  seed: number;
}

function paletteParamsFromSeed(seed: number): PaletteParams {
  const familyCount = PALETTE_FAMILIES.length;
  const familyIndex = seed % familyCount;
  const family = PALETTE_FAMILIES[familyIndex]!;
  const variant = Math.floor(seed / familyCount);
  const hueIndex = variant % 72;
  const hueShift = hueIndex - 36;
  const group = Math.floor(variant / 72);
  const harmony =
    group === 0
      ? family.scheme
      : PALETTE_HARMONIES[(group + familyIndex) % PALETTE_HARMONIES.length]!;
  const satShift = ((group % 3) - 1) * 0.05;
  return {
    family,
    familyIndex,
    hueShift,
    baseHue: family.baseHue + hueShift,
    saturation: clamp(family.baseSaturation + satShift, 0.08, 0.7),
    harmony,
    variant,
    seed,
  };
}

function harmonyHues(baseHue: number, harmony: PaletteHarmony) {
  switch (harmony) {
    case 'complementary':
      return { secondary: baseHue + 180, accent: baseHue + 180 };
    case 'analogous':
      return { secondary: baseHue + 28, accent: baseHue + 48 };
    case 'triadic':
      return { secondary: baseHue + 120, accent: baseHue + 240 };
    case 'split-complementary':
      return { secondary: baseHue + 150, accent: baseHue + 210 };
    case 'monochromatic':
    default:
      return { secondary: baseHue, accent: baseHue + 8 };
  }
}

function buildTokens(params: PaletteParams, mode: DesignMode): ColorTokens {
  const baseHue = ((params.baseHue % 360) + 360) % 360;
  const s = params.saturation;
  const hues = harmonyHues(baseHue, params.harmony);
  const isLight = mode === 'light';

  const bgL = isLight ? 97.5 : 8;
  const surfaceL = isLight ? 99.5 : 11.5;
  const background = hslToHex(baseHue, s * 0.2, bgL / 100);
  const backgroundSecondary = hslToHex(baseHue, s * 0.22, (isLight ? 94.5 : 10.5) / 100);
  const backgroundTertiary = hslToHex(baseHue, s * 0.26, (isLight ? 90.5 : 13.5) / 100);
  const surface = hslToHex(baseHue, s * 0.1, surfaceL / 100);
  const surfaceElevated = hslToHex(baseHue, s * 0.06, (isLight ? 100 : 15) / 100);
  const surfaceMuted = hslToHex(baseHue, s * 0.28, (isLight ? 92.5 : 18.5) / 100);

  const textDirection: 'darker' | 'lighter' = isLight ? 'darker' : 'lighter';
  const textPrimary = ensureContrast(
    hslToHex(baseHue, s * 0.32, isLight ? 9 : 95),
    background,
    4.5,
    textDirection
  );
  const textSecondary = ensureContrast(
    hslToHex(baseHue, s * 0.24, isLight ? 28 : 82),
    background,
    4.5,
    textDirection
  );
  const textMuted = ensureContrast(
    hslToHex(baseHue, s * 0.18, isLight ? 42 : 68),
    background,
    4.5,
    textDirection
  );
  const textInverse = isLight ? '#FFFFFF' : hslToHex(baseHue, s * 0.25, 0.08);

  const primaryBase = accessibleActionColor(
    baseHue,
    clamp(s * 1.7, 0.36, 0.8),
    isLight ? 34 : 64,
    mode,
    background
  );
  let primary = ensureContrast(primaryBase.color, background, 3, textDirection);
  let primaryForeground = pickForeground(primary);
  if (contrastRatio(primaryForeground, primary) < 4.5) {
    primary = ensureContrast(primary, primaryForeground, 4.5, textDirection);
    primaryForeground = pickForeground(primary);
  }
  const primaryHover = ensureContrast(
    hslToHex(
      hexToHsl(primary)[0],
      hexToHsl(primary)[1],
      clamp(hexToHsl(primary)[2] + (isLight ? -0.06 : 0.06), 0.05, 0.95)
    ),
    primaryForeground,
    4.5,
    isLight ? 'darker' : 'lighter'
  );
  const primaryActive = ensureContrast(
    hslToHex(
      hexToHsl(primary)[0],
      hexToHsl(primary)[1],
      clamp(hexToHsl(primary)[2] + (isLight ? -0.1 : 0.1), 0.05, 0.95)
    ),
    primaryForeground,
    4.5,
    isLight ? 'darker' : 'lighter'
  );

  const secondaryBase = accessibleActionColor(
    hues.secondary,
    clamp(s * 1.25, 0.3, 0.68),
    isLight ? 36 : 62,
    mode
  );
  const secondary = secondaryBase.color;
  const secondaryHover = ensureContrast(
    hslToHex(
      hexToHsl(secondary)[0],
      hexToHsl(secondary)[1],
      clamp(hexToHsl(secondary)[2] + (isLight ? -0.06 : 0.06), 0.05, 0.95)
    ),
    secondaryBase.foreground,
    4.5,
    isLight ? 'darker' : 'lighter'
  );

  const accentBase = accessibleActionColor(
    hues.accent,
    clamp(s * 1.8, 0.4, 0.86),
    isLight ? 38 : 63,
    mode,
    background
  );
  let accent = ensureContrast(accentBase.color, background, 3, textDirection);
  let accentForeground = pickForeground(accent);
  if (contrastRatio(accentForeground, accent) < 4.5) {
    accent = ensureContrast(accent, accentForeground, 4.5, textDirection);
    accentForeground = pickForeground(accent);
  }
  if (contrastRatio(accent, background) < 3) {
    accent = ensureContrast(accent, background, 3, textDirection);
    accentForeground = pickForeground(accent);
  }

  const borderSubtle = hslToHex(baseHue, s * 0.16, (isLight ? 89 : 20) / 100);
  const border = hslToHex(baseHue, s * 0.16, (isLight ? 82 : 27) / 100);
  const borderStrong = ensureContrast(
    hslToHex(baseHue, s * 0.18, isLight ? 66 : 40),
    surface,
    3,
    textDirection
  );
  const inputBorder = ensureContrast(
    hslToHex(baseHue, s * 0.2, isLight ? 58 : 48),
    surface,
    3,
    textDirection
  );
  const inputFocus = ensureContrast(primary, surface, 3, textDirection);
  const focusRing = ensureContrast(primary, background, 3, textDirection);

  const feedback = (hue: number, target: number, bgL: number, bgS: number) => {
    const color = ensureContrast(
      hslToHex(hue, 0.62, target / 100),
      background,
      3,
      textDirection
    );
    const backgroundTone = hslToHex(hue, bgS, bgL / 100);
    return { color, background: backgroundTone };
  };
  const success = feedback(148, isLight ? 31 : 66, isLight ? 92 : 20, 0.36);
  const warning = feedback(38, isLight ? 32 : 68, isLight ? 92 : 21, 0.5);
  const error = feedback(2, isLight ? 39 : 66, isLight ? 93 : 20, 0.5);
  const info = feedback(214, isLight ? 37 : 66, isLight ? 93 : 20, 0.42);

  const selection = hslToHex(baseHue, s * 0.5, isLight ? 86 : 28);
  const overlay = isLight ? '#0B0D10' : '#000000';
  const shadowColor = isLight ? hslToHex(baseHue, s * 0.2, 0.08) : '#000000';

  return {
    background,
    backgroundSecondary,
    backgroundTertiary,
    surface,
    surfaceElevated,
    surfaceMuted,
    textPrimary,
    textSecondary,
    textMuted,
    textInverse,
    primary,
    primaryHover,
    primaryActive,
    primaryForeground,
    secondary,
    secondaryHover,
    accent,
    accentForeground,
    border,
    borderSubtle,
    borderStrong,
    inputBorder,
    inputFocus,
    success: success.color,
    successBackground: success.background,
    warning: warning.color,
    warningBackground: warning.background,
    error: error.color,
    errorBackground: error.background,
    info: info.color,
    infoBackground: info.background,
    selection,
    focusRing,
    overlay,
    shadowColor,
  };
}

export interface PaletteDefinition {
  id: string;
  name: string;
  description: string;
  family: string;
  harmony: PaletteHarmony;
  mode: DesignMode;
  tokens: ColorTokens;
  swatches: ReadonlyArray<{ label: string; hex: string; token: ColorTokenKey }>;
}

const GENERATED_NAME_SUFFIXES = [
  'Mist',
  'Studio',
  'Atelier',
  'Noir',
  'Haze',
  'Blend',
  'Edition',
  'Signature',
  'Light',
  'Paper',
];

function paletteName(params: PaletteParams, curatedId: string | null): string {
  if (curatedId) return params.family.name;
  if (params.variant === 0) return params.family.name;
  const suffix =
    GENERATED_NAME_SUFFIXES[(params.variant + params.familyIndex) % GENERATED_NAME_SUFFIXES.length];
  return `${params.family.name} ${suffix}`;
}

export function resolvePalette(id: string, mode: DesignMode = 'light'): PaletteDefinition {
  const seed = paletteSeedFromId(id);
  const curatedId = seed !== null && CURATED_INDEX_BY_ID.has(id) ? id : null;
  if (seed === null) {
    return resolvePalette(CURATED_PALETTE_IDS[0], mode);
  }
  const params = paletteParamsFromSeed(seed);
  const tokens = buildTokens(params, mode);
  const name = paletteName(params, curatedId);
  return {
    id,
    name,
    description: `${params.family.description}. ${HARMONY_LABELS[params.harmony]} harmony.`,
    family: params.family.name,
    harmony: params.harmony,
    mode,
    tokens,
    swatches: [
      { label: 'Background', hex: tokens.background, token: 'background' },
      { label: 'Surface', hex: tokens.surface, token: 'surface' },
      { label: 'Primary', hex: tokens.primary, token: 'primary' },
      { label: 'Dark', hex: tokens.textPrimary, token: 'textPrimary' },
      { label: 'Accent', hex: tokens.accent, token: 'accent' },
    ],
  };
}

export function validateTokenStructure(
  raw: unknown
): { ok: true; tokens: ColorTokens } | { ok: false; errors: string[] } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, errors: ['Palette tokens must be an object.'] };
  }
  const record = raw as Record<string, unknown>;
  const errors: string[] = [];
  const tokens = {} as ColorTokens;
  for (const key of COLOR_TOKEN_KEYS) {
    const value = normalizeHexColor(record[key]);
    if (!value) {
      errors.push(`palette.tokens.${key} must be a valid HEX color.`);
      tokens[key] = '#000000';
    } else {
      tokens[key] = value;
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, tokens };
}

export interface PaletteContrastIssue {
  pair: string;
  ratio: number;
  minimum: number;
}

export function validatePaletteContrast(tokens: ColorTokens): PaletteContrastIssue[] {
  const requirements: Array<[ColorTokenKey, ColorTokenKey, string, number]> = [
    ['textPrimary', 'background', 'Primary text on background', 4.5],
    ['textPrimary', 'surface', 'Primary text on surface', 4.5],
    ['textSecondary', 'background', 'Secondary text on background', 4.5],
    ['textSecondary', 'surface', 'Secondary text on surface', 4.5],
    ['textMuted', 'background', 'Muted text on background', 4.5],
    ['textMuted', 'surface', 'Muted text on surface', 4.5],
    ['primaryForeground', 'primary', 'Primary button text', 4.5],
    ['accentForeground', 'accent', 'Accent button text', 4.5],
    ['primary', 'background', 'Primary on background', 3],
    ['accent', 'background', 'Accent on background', 3],
    ['borderStrong', 'surface', 'Strong border on surface', 3],
    ['inputBorder', 'surface', 'Input border on surface', 3],
    ['inputFocus', 'background', 'Input focus on background', 3],
    ['focusRing', 'background', 'Focus ring on background', 3],
    ['success', 'background', 'Success on background', 3],
    ['warning', 'background', 'Warning on background', 3],
    ['error', 'background', 'Error on background', 3],
    ['info', 'background', 'Info on background', 3],
  ];
  const issues: PaletteContrastIssue[] = [];
  for (const [fg, bg, pair, minimum] of requirements) {
    const ratio = contrastRatio(tokens[fg], tokens[bg]);
    if (ratio < minimum) {
      issues.push({ pair, ratio, minimum });
    }
  }
  return issues;
}

export function validatePaletteTokens(raw: unknown): {
  ok: boolean;
  tokens?: ColorTokens;
  errors: string[];
} {
  const structure = validateTokenStructure(raw);
  if (!structure.ok) return { ok: false, errors: structure.errors };
  const issues = validatePaletteContrast(structure.tokens);
  if (issues.length > 0) {
    return {
      ok: false,
      tokens: structure.tokens,
      errors: issues.map(
        (issue) =>
          `${issue.pair} contrast is ${issue.ratio.toFixed(2)}:1 (minimum ${issue.minimum}:1).`
      ),
    };
  }
  return { ok: true, tokens: structure.tokens, errors: [] };
}

export interface GeneratePaletteBatchInput {
  seed: number | string;
  cursor: number;
  excludeIds?: Iterable<string>;
  count?: number;
  mode?: DesignMode;
}

export interface GeneratedPaletteBatch {
  palettes: PaletteDefinition[];
  nextCursor: number;
}

/**
 * Generates a deterministic batch of unique, contrast-validated palettes.
 * The returned IDs resolve identically in any later session.
 */
export function generatePaletteBatch(
  input: GeneratePaletteBatchInput
): GeneratedPaletteBatch {
  const count = input.count ?? 5;
  const mode = input.mode ?? 'light';
  const seedBase = typeof input.seed === 'number' ? input.seed : hashString(input.seed);
  const excluded = new Set<string>(input.excludeIds ?? []);
  const signatures = new Set<string>();
  const palettes: PaletteDefinition[] = [];
  let cursor = input.cursor;
  let guard = 0;

  while (palettes.length < count && guard < 2000) {
    const candidateSeed = ((seedBase + Math.imul(cursor + 1, 2654435761)) >>> 0) % MAX_PALETTE_SEED;
    const id = `mavly-p-${candidateSeed}`;
    cursor += 1;
    guard += 1;
    if (excluded.has(id)) continue;
    const definition = resolvePalette(id, mode);
    const signature = COLOR_TOKEN_KEYS.map((key) => definition.tokens[key]).join('');
    if (signatures.has(signature)) continue;
    // Reject any candidate that produces a duplicate identity or contrast issue.
    const issues = validatePaletteContrast(definition.tokens);
    if (issues.length > 0) continue;
    signatures.add(signature);
    excluded.add(id);
    palettes.push(definition);
  }

  return { palettes, nextCursor: cursor };
}

export function createInitialPaletteBatch(mode: DesignMode = 'light'): PaletteDefinition[] {
  return INITIAL_PALETTE_IDS.map((id) => resolvePalette(id, mode));
}

/* -------------------------------------------------------------------------- */
/* Typography library                                                         */
/* -------------------------------------------------------------------------- */

export type FontCategory =
  | 'Modern Sans Serif'
  | 'Editorial Serif'
  | 'Geometric Sans'
  | 'Minimalist'
  | 'Luxury'
  | 'Corporate'
  | 'Creative'
  | 'Technical'
  | 'Display';

export interface FontOption {
  family: string;
  category: FontCategory;
  weights: number[];
  stack: string;
}

function stackFor(family: string, fallback: 'sans' | 'serif' | 'mono'): string {
  const generic =
    fallback === 'serif'
      ? 'ui-serif, Georgia, serif'
      : fallback === 'mono'
        ? 'ui-monospace, SFMono-Regular, Menlo, monospace'
        : 'ui-sans-serif, system-ui, sans-serif';
  return `'${family}', ${generic}`;
}

export const FONT_CATALOG: readonly FontOption[] = [
  // Modern / geometric / minimalist sans
  { family: 'Inter', category: 'Modern Sans Serif', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Inter', 'sans') },
  { family: 'DM Sans', category: 'Modern Sans Serif', weights: [400, 500, 600, 700], stack: stackFor('DM Sans', 'sans') },
  { family: 'Manrope', category: 'Modern Sans Serif', weights: [400, 500, 600, 700, 800], stack: stackFor('Manrope', 'sans') },
  { family: 'Plus Jakarta Sans', category: 'Geometric Sans', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Plus Jakarta Sans', 'sans') },
  { family: 'Outfit', category: 'Geometric Sans', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Outfit', 'sans') },
  { family: 'Sora', category: 'Geometric Sans', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Sora', 'sans') },
  { family: 'Space Grotesk', category: 'Technical', weights: [300, 400, 500, 600, 700], stack: stackFor('Space Grotesk', 'sans') },
  { family: 'Geist', category: 'Modern Sans Serif', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Geist', 'sans') },
  { family: 'IBM Plex Sans', category: 'Corporate', weights: [300, 400, 500, 600, 700], stack: stackFor('IBM Plex Sans', 'sans') },
  { family: 'Lato', category: 'Minimalist', weights: [300, 400, 700, 900], stack: stackFor('Lato', 'sans') },
  { family: 'Poppins', category: 'Geometric Sans', weights: [300, 400, 500, 600, 700], stack: stackFor('Poppins', 'sans') },
  { family: 'Montserrat', category: 'Corporate', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Montserrat', 'sans') },
  { family: 'Roboto', category: 'Modern Sans Serif', weights: [300, 400, 500, 700, 900], stack: stackFor('Roboto', 'sans') },
  { family: 'Open Sans', category: 'Minimalist', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Open Sans', 'sans') },
  { family: 'Work Sans', category: 'Corporate', weights: [300, 400, 500, 600, 700], stack: stackFor('Work Sans', 'sans') },
  { family: 'Public Sans', category: 'Corporate', weights: [300, 400, 500, 600, 700], stack: stackFor('Public Sans', 'sans') },
  { family: 'Figtree', category: 'Modern Sans Serif', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Figtree', 'sans') },
  { family: 'Nunito Sans', category: 'Minimalist', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Nunito Sans', 'sans') },
  { family: 'Karla', category: 'Creative', weights: [300, 400, 500, 600, 700], stack: stackFor('Karla', 'sans') },
  { family: 'Rubik', category: 'Geometric Sans', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Rubik', 'sans') },
  { family: 'Urbanist', category: 'Geometric Sans', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Urbanist', 'sans') },
  { family: 'Barlow', category: 'Corporate', weights: [300, 400, 500, 600, 700], stack: stackFor('Barlow', 'sans') },
  { family: 'Mulish', category: 'Minimalist', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Mulish', 'sans') },
  { family: 'Raleway', category: 'Luxury', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Raleway', 'sans') },
  { family: 'Quicksand', category: 'Creative', weights: [300, 400, 500, 600, 700], stack: stackFor('Quicksand', 'sans') },
  { family: 'Josefin Sans', category: 'Creative', weights: [300, 400, 500, 600, 700], stack: stackFor('Josefin Sans', 'sans') },
  { family: 'Albert Sans', category: 'Modern Sans Serif', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Albert Sans', 'sans') },
  { family: 'Red Hat Display', category: 'Display', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Red Hat Display', 'sans') },
  { family: 'Onest', category: 'Modern Sans Serif', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Onest', 'sans') },
  { family: 'Instrument Sans', category: 'Modern Sans Serif', weights: [400, 500, 600, 700], stack: stackFor('Instrument Sans', 'sans') },
  { family: 'Schibsted Grotesk', category: 'Modern Sans Serif', weights: [400, 500, 600, 700, 800], stack: stackFor('Schibsted Grotesk', 'sans') },
  { family: 'Bricolage Grotesque', category: 'Creative', weights: [400, 500, 600, 700, 800], stack: stackFor('Bricolage Grotesque', 'sans') },
  // Editorial / luxury / display serif
  { family: 'Playfair Display', category: 'Editorial Serif', weights: [400, 500, 600, 700, 800, 900], stack: stackFor('Playfair Display', 'serif') },
  { family: 'Lora', category: 'Editorial Serif', weights: [400, 500, 600, 700], stack: stackFor('Lora', 'serif') },
  { family: 'Merriweather', category: 'Editorial Serif', weights: [300, 400, 700, 900], stack: stackFor('Merriweather', 'serif') },
  { family: 'DM Serif Display', category: 'Display', weights: [400], stack: stackFor('DM Serif Display', 'serif') },
  { family: 'Libre Baskerville', category: 'Editorial Serif', weights: [400, 700], stack: stackFor('Libre Baskerville', 'serif') },
  { family: 'Cormorant Garamond', category: 'Luxury', weights: [300, 400, 500, 600, 700], stack: stackFor('Cormorant Garamond', 'serif') },
  { family: 'Source Serif 4', category: 'Editorial Serif', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Source Serif 4', 'serif') },
  { family: 'Fraunces', category: 'Display', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Fraunces', 'serif') },
  { family: 'Newsreader', category: 'Editorial Serif', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Newsreader', 'serif') },
  { family: 'Spectral', category: 'Editorial Serif', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('Spectral', 'serif') },
  { family: 'Crimson Pro', category: 'Editorial Serif', weights: [300, 400, 500, 600, 700, 800, 900], stack: stackFor('Crimson Pro', 'serif') },
  { family: 'EB Garamond', category: 'Luxury', weights: [400, 500, 600, 700, 800], stack: stackFor('EB Garamond', 'serif') },
  { family: 'Libre Caslon Text', category: 'Editorial Serif', weights: [400, 700], stack: stackFor('Libre Caslon Text', 'serif') },
  { family: 'Instrument Serif', category: 'Display', weights: [400], stack: stackFor('Instrument Serif', 'serif') },
  { family: 'Bitter', category: 'Corporate', weights: [300, 400, 500, 600, 700], stack: stackFor('Bitter', 'serif') },
  { family: 'Zilla Slab', category: 'Creative', weights: [300, 400, 500, 600, 700], stack: stackFor('Zilla Slab', 'serif') },
  { family: 'Domine', category: 'Editorial Serif', weights: [400, 500, 600, 700], stack: stackFor('Domine', 'serif') },
  { family: 'Noto Serif', category: 'Editorial Serif', weights: [300, 400, 500, 600, 700], stack: stackFor('Noto Serif', 'serif') },
  { family: 'PT Serif', category: 'Corporate', weights: [400, 700], stack: stackFor('PT Serif', 'serif') },
  { family: 'Bodoni Moda', category: 'Luxury', weights: [400, 500, 600, 700, 800, 900], stack: stackFor('Bodoni Moda', 'serif') },
  { family: 'Prata', category: 'Luxury', weights: [400], stack: stackFor('Prata', 'serif') },
  { family: 'Italiana', category: 'Luxury', weights: [400], stack: stackFor('Italiana', 'serif') },
  // Technical / monospace
  { family: 'JetBrains Mono', category: 'Technical', weights: [300, 400, 500, 600, 700, 800], stack: stackFor('JetBrains Mono', 'mono') },
  { family: 'IBM Plex Mono', category: 'Technical', weights: [300, 400, 500, 600, 700], stack: stackFor('IBM Plex Mono', 'mono') },
  { family: 'Space Mono', category: 'Technical', weights: [400, 700], stack: stackFor('Space Mono', 'mono') },
  { family: 'Roboto Mono', category: 'Technical', weights: [300, 400, 500, 600, 700], stack: stackFor('Roboto Mono', 'mono') },
  { family: 'Fira Code', category: 'Technical', weights: [300, 400, 500, 600, 700], stack: stackFor('Fira Code', 'mono') },
  { family: 'Source Code Pro', category: 'Technical', weights: [300, 400, 500, 600, 700], stack: stackFor('Source Code Pro', 'mono') },
  { family: 'DM Mono', category: 'Technical', weights: [300, 400, 500], stack: stackFor('DM Mono', 'mono') },
] as const;

export const FONT_BY_FAMILY: ReadonlyMap<string, FontOption> = new Map(
  FONT_CATALOG.map((font) => [font.family, font])
);

export const FONT_CATEGORIES: readonly FontCategory[] = [
  'Modern Sans Serif',
  'Editorial Serif',
  'Geometric Sans',
  'Minimalist',
  'Luxury',
  'Corporate',
  'Creative',
  'Technical',
  'Display',
];

export function fontStack(family: string): string {
  return (
    FONT_BY_FAMILY.get(family)?.stack ??
    `'${family.replace(/[^A-Za-z0-9 -]/g, '')}', ui-sans-serif, system-ui, sans-serif`
  );
}

export interface FontPairing {
  id: 'recommended' | 'editorial' | 'modern' | 'luxury' | 'corporate' | 'minimal';
  name: string;
  description: string;
  headingFont: string;
  bodyFont: string;
  headingWeight: number;
  bodyWeight: number;
  headingLetterSpacing: string;
  headingLineHeight: number;
  bodyLineHeight: number;
  headingSizeScale: number;
  bodySize: number;
}

export const FONT_PAIRINGS: readonly FontPairing[] = [
  {
    id: 'recommended',
    name: 'Recommended Pairing',
    description: 'Balanced modern heading with a highly readable body face.',
    headingFont: 'DM Sans',
    bodyFont: 'Inter',
    headingWeight: 600,
    bodyWeight: 400,
    headingLetterSpacing: '-0.028em',
    headingLineHeight: 1.16,
    bodyLineHeight: 1.62,
    headingSizeScale: 1,
    bodySize: 16,
  },
  {
    id: 'editorial',
    name: 'Editorial Pairing',
    description: 'Expressive serif headings with a calm editorial voice.',
    headingFont: 'Playfair Display',
    bodyFont: 'Lora',
    headingWeight: 700,
    bodyWeight: 400,
    headingLetterSpacing: '-0.02em',
    headingLineHeight: 1.08,
    bodyLineHeight: 1.68,
    headingSizeScale: 1.12,
    bodySize: 17,
  },
  {
    id: 'modern',
    name: 'Modern Pairing',
    description: 'Geometric display type with a clean neutral body.',
    headingFont: 'Space Grotesk',
    bodyFont: 'DM Sans',
    headingWeight: 700,
    bodyWeight: 400,
    headingLetterSpacing: '-0.03em',
    headingLineHeight: 1.1,
    bodyLineHeight: 1.58,
    headingSizeScale: 1.08,
    bodySize: 16,
  },
  {
    id: 'luxury',
    name: 'Luxury Pairing',
    description: 'Refined high-contrast serif with airy spacing.',
    headingFont: 'Cormorant Garamond',
    bodyFont: 'Manrope',
    headingWeight: 600,
    bodyWeight: 400,
    headingLetterSpacing: '0.01em',
    headingLineHeight: 1.12,
    bodyLineHeight: 1.7,
    headingSizeScale: 1.16,
    bodySize: 16,
  },
  {
    id: 'corporate',
    name: 'Corporate Pairing',
    description: 'Trustworthy institutional framing with clear body text.',
    headingFont: 'IBM Plex Sans',
    bodyFont: 'Inter',
    headingWeight: 600,
    bodyWeight: 400,
    headingLetterSpacing: '-0.022em',
    headingLineHeight: 1.18,
    bodyLineHeight: 1.6,
    headingSizeScale: 1,
    bodySize: 16,
  },
  {
    id: 'minimal',
    name: 'Minimal Pairing',
    description: 'One restrained sans family for a quiet unified system.',
    headingFont: 'Inter',
    bodyFont: 'Inter',
    headingWeight: 600,
    bodyWeight: 400,
    headingLetterSpacing: '-0.026em',
    headingLineHeight: 1.14,
    bodyLineHeight: 1.62,
    headingSizeScale: 0.96,
    bodySize: 16,
  },
] as const;

export function getFontPairing(id: string): FontPairing | null {
  return FONT_PAIRINGS.find((pairing) => pairing.id === id) ?? null;
}

export function loadGoogleFontsStylesheet(
  fonts: Array<{ family: string; weights?: number[] }>
): string | null {
  const unique = new Map<string, Set<number>>();
  for (const item of fonts) {
    const info = FONT_BY_FAMILY.get(item.family);
    if (!info) continue;
    const set = unique.get(info.family) ?? new Set<number>();
    for (const weight of item.weights ?? [400, 600, 700]) {
      if (info.weights.includes(weight)) set.add(weight);
    }
    if (set.size === 0) set.add(info.weights[0] ?? 400);
    unique.set(info.family, set);
  }
  if (unique.size === 0) return null;
  const parts = [...unique.entries()].map(([family, weights]) => {
    const name = family.trim().replace(/\s+/g, '+');
    const list = [...weights].sort((a, b) => a - b).join(';');
    return `family=${name}:wght@${list}`;
  });
  return `https://fonts.googleapis.com/css2?${parts.join('&')}&display=swap`;
}

/* -------------------------------------------------------------------------- */
/* Typography configuration                                                   */
/* -------------------------------------------------------------------------- */

export type TextTransformOption = 'none' | 'uppercase' | 'lowercase' | 'capitalize';

export interface TypographyRoleConfig {
  fontFamily: string; // 'inherit' or a catalog family
  fontWeight: number;
  fontSize: string; // safe CSS size
  letterSpacing: string;
  textTransform: TextTransformOption;
}

export interface DesignTypography {
  headingFontFamily: string;
  bodyFontFamily: string;
  headingFontWeight: number;
  bodyFontWeight: number;
  headingLineHeight: number;
  bodyLineHeight: number;
  headingLetterSpacing: string;
  bodyLetterSpacing: string;
  // Phase 2 extensions
  pairing: string;
  headingSizeScale: number;
  bodySize: number;
  button: TypographyRoleConfig;
  nav: TypographyRoleConfig;
  caption: TypographyRoleConfig;
  label: TypographyRoleConfig;
}

export const DEFAULT_TYPOGRAPHY: DesignTypography = {
  headingFontFamily: 'DM Sans',
  bodyFontFamily: 'Inter',
  headingFontWeight: 600,
  bodyFontWeight: 400,
  headingLineHeight: 1.16,
  bodyLineHeight: 1.62,
  headingLetterSpacing: '-0.028em',
  bodyLetterSpacing: '0em',
  pairing: 'recommended',
  headingSizeScale: 1,
  bodySize: 16,
  button: {
    fontFamily: 'inherit',
    fontWeight: 600,
    fontSize: '14px',
    letterSpacing: '0em',
    textTransform: 'none',
  },
  nav: {
    fontFamily: 'inherit',
    fontWeight: 500,
    fontSize: '14px',
    letterSpacing: '0em',
    textTransform: 'none',
  },
  caption: {
    fontFamily: 'inherit',
    fontWeight: 400,
    fontSize: '12px',
    letterSpacing: '0.01em',
    textTransform: 'none',
  },
  label: {
    fontFamily: 'inherit',
    fontWeight: 600,
    fontSize: '11px',
    letterSpacing: '0.04em',
    textTransform: 'uppercase',
  },
};

/* -------------------------------------------------------------------------- */
/* Visual styles                                                              */
/* -------------------------------------------------------------------------- */

export type ShadowIntensity = 'none' | 'subtle' | 'soft' | 'medium' | 'strong';
export type SurfaceTreatment =
  | 'flat'
  | 'outlined'
  | 'elevated'
  | 'soft'
  | 'grid'
  | 'glass'
  | 'neumorphic'
  | 'clay'
  | 'brutal';
export type CardAppearance =
  | 'elevated'
  | 'outlined'
  | 'soft'
  | 'grid'
  | 'flat'
  | 'glass'
  | 'clay'
  | 'brutal';
export type ButtonAppearance =
  | 'solid'
  | 'outlined'
  | 'square'
  | 'pill'
  | 'rounded'
  | 'soft';
export type InputAppearance = 'outlined' | 'filled' | 'soft' | 'underline' | 'brutal';
export type OverlayAppearance = 'elevated' | 'flat' | 'glass' | 'brutal' | 'outlined';
export type NavAppearance = 'minimal' | 'solid' | 'floating' | 'glass' | 'bordered';
export type HoverBehavior = 'subtle' | 'lift' | 'scale' | 'underline' | 'none' | 'glow';
export type FocusBehavior = 'ring' | 'outline' | 'underline' | 'offset-ring';
export type TransitionBehavior = 'none' | 'fast' | 'balanced' | 'smooth';

export interface VisualStyleState {
  id: string;
  name: string;
  cardRadius: string;
  buttonRadius: string;
  inputRadius: string;
  imageRadius: string;
  borderWidth: string;
  shadowIntensity: ShadowIntensity;
  surfaceTreatment: SurfaceTreatment;
  cardAppearance: CardAppearance;
  buttonAppearance: ButtonAppearance;
  inputAppearance: InputAppearance;
  sectionSpacing: string;
  containerWidth: string;
  gridGap: string;
  navAppearance: NavAppearance;
  modalAppearance: OverlayAppearance;
  dropdownAppearance: OverlayAppearance;
  hoverBehavior: HoverBehavior;
  focusBehavior: FocusBehavior;
  transitionBehavior: TransitionBehavior;
}

export interface VisualStyleDefinition extends VisualStyleState {
  description: string;
  layoutPreset: string;
  contentSpacing: string;
  shadowPreset: 'none' | 'soft' | 'medium' | 'strong';
  cardStyle: 'elevated' | 'outlined' | 'soft' | 'grid' | 'flat';
  buttonStyle: 'solid' | 'outlined' | 'square' | 'pill' | 'rounded';
}

function styleDefinition(input: Omit<VisualStyleDefinition, 'shadowPreset' | 'cardStyle' | 'buttonStyle' | 'layoutPreset' | 'contentSpacing'> & {
  shadowPreset: VisualStyleDefinition['shadowPreset'];
  cardStyle: VisualStyleDefinition['cardStyle'];
  buttonStyle: VisualStyleDefinition['buttonStyle'];
  layoutPreset: string;
  contentSpacing?: string;
}): VisualStyleDefinition {
  return {
    ...input,
    contentSpacing: input.contentSpacing ?? '24px',
  };
}

export const VISUAL_STYLES: readonly VisualStyleDefinition[] = [
  styleDefinition({
    id: 'architectural-minimal',
    name: 'Architectural Minimal',
    description: 'Hairline borders, measured radii and restrained architectural surfaces.',
    cardRadius: '8px', buttonRadius: '6px', inputRadius: '6px', imageRadius: '8px',
    borderWidth: '1px', shadowIntensity: 'subtle', surfaceTreatment: 'outlined',
    cardAppearance: 'outlined', buttonAppearance: 'solid', inputAppearance: 'outlined',
    sectionSpacing: '96px', containerWidth: '1120px', gridGap: '24px',
    navAppearance: 'bordered', modalAppearance: 'elevated', dropdownAppearance: 'elevated',
    hoverBehavior: 'subtle', focusBehavior: 'ring', transitionBehavior: 'balanced',
    layoutPreset: 'balanced-editorial', contentSpacing: '24px', shadowPreset: 'soft',
    cardStyle: 'outlined', buttonStyle: 'rounded',
  }),
  styleDefinition({
    id: 'modern-saas',
    name: 'Modern SaaS',
    description: 'Clean product surfaces, friendly radii and clear hierarchy.',
    cardRadius: '16px', buttonRadius: '10px', inputRadius: '10px', imageRadius: '14px',
    borderWidth: '1px', shadowIntensity: 'soft', surfaceTreatment: 'elevated',
    cardAppearance: 'elevated', buttonAppearance: 'rounded', inputAppearance: 'filled',
    sectionSpacing: '88px', containerWidth: '1200px', gridGap: '24px',
    navAppearance: 'solid', modalAppearance: 'elevated', dropdownAppearance: 'elevated',
    hoverBehavior: 'lift', focusBehavior: 'ring', transitionBehavior: 'balanced',
    layoutPreset: 'balanced-editorial', contentSpacing: '24px', shadowPreset: 'soft',
    cardStyle: 'elevated', buttonStyle: 'rounded',
  }),
  styleDefinition({
    id: 'editorial-luxury',
    name: 'Editorial Luxury',
    description: 'Refined serif-led layout with generous whitespace and fine lines.',
    cardRadius: '2px', buttonRadius: '0px', inputRadius: '0px', imageRadius: '0px',
    borderWidth: '1px', shadowIntensity: 'none', surfaceTreatment: 'flat',
    cardAppearance: 'outlined', buttonAppearance: 'square', inputAppearance: 'underline',
    sectionSpacing: '120px', containerWidth: '1080px', gridGap: '32px',
    navAppearance: 'minimal', modalAppearance: 'flat', dropdownAppearance: 'outlined',
    hoverBehavior: 'underline', focusBehavior: 'underline', transitionBehavior: 'smooth',
    layoutPreset: 'sharp-editorial', contentSpacing: '32px', shadowPreset: 'none',
    cardStyle: 'flat', buttonStyle: 'square',
  }),
  styleDefinition({
    id: 'swiss-design',
    name: 'Swiss Design',
    description: 'Strict grid, crisp corners, strong typographic alignment.',
    cardRadius: '0px', buttonRadius: '0px', inputRadius: '0px', imageRadius: '0px',
    borderWidth: '1px', shadowIntensity: 'none', surfaceTreatment: 'grid',
    cardAppearance: 'grid', buttonAppearance: 'square', inputAppearance: 'outlined',
    sectionSpacing: '88px', containerWidth: '1200px', gridGap: '16px',
    navAppearance: 'bordered', modalAppearance: 'flat', dropdownAppearance: 'outlined',
    hoverBehavior: 'subtle', focusBehavior: 'outline', transitionBehavior: 'fast',
    layoutPreset: 'sharp-editorial', contentSpacing: '20px', shadowPreset: 'none',
    cardStyle: 'grid', buttonStyle: 'square',
  }),
  styleDefinition({
    id: 'glassmorphism',
    name: 'Glassmorphism',
    description: 'Translucent layered surfaces with luminous borders and soft depth.',
    cardRadius: '20px', buttonRadius: '12px', inputRadius: '12px', imageRadius: '18px',
    borderWidth: '1px', shadowIntensity: 'medium', surfaceTreatment: 'glass',
    cardAppearance: 'glass', buttonAppearance: 'rounded', inputAppearance: 'filled',
    sectionSpacing: '96px', containerWidth: '1200px', gridGap: '24px',
    navAppearance: 'glass', modalAppearance: 'glass', dropdownAppearance: 'glass',
    hoverBehavior: 'glow', focusBehavior: 'ring', transitionBehavior: 'smooth',
    layoutPreset: 'soft-atelier', contentSpacing: '24px', shadowPreset: 'medium',
    cardStyle: 'soft', buttonStyle: 'pill',
  }),
  styleDefinition({
    id: 'neumorphism',
    name: 'Neumorphism',
    description: 'Soft extruded controls and low-contrast tactile surfaces.',
    cardRadius: '20px', buttonRadius: '14px', inputRadius: '14px', imageRadius: '20px',
    borderWidth: '0px', shadowIntensity: 'medium', surfaceTreatment: 'neumorphic',
    cardAppearance: 'soft', buttonAppearance: 'rounded', inputAppearance: 'soft',
    sectionSpacing: '88px', containerWidth: '1120px', gridGap: '24px',
    navAppearance: 'minimal', modalAppearance: 'elevated', dropdownAppearance: 'elevated',
    hoverBehavior: 'subtle', focusBehavior: 'ring', transitionBehavior: 'balanced',
    layoutPreset: 'soft-atelier', contentSpacing: '24px', shadowPreset: 'medium',
    cardStyle: 'soft', buttonStyle: 'pill',
  }),
  styleDefinition({
    id: 'claymorphism',
    name: 'Claymorphism',
    description: 'Playful puffy surfaces with rounded corners and pastel depth.',
    cardRadius: '28px', buttonRadius: '20px', inputRadius: '18px', imageRadius: '24px',
    borderWidth: '0px', shadowIntensity: 'medium', surfaceTreatment: 'clay',
    cardAppearance: 'clay', buttonAppearance: 'pill', inputAppearance: 'soft',
    sectionSpacing: '88px', containerWidth: '1120px', gridGap: '28px',
    navAppearance: 'floating', modalAppearance: 'elevated', dropdownAppearance: 'elevated',
    hoverBehavior: 'scale', focusBehavior: 'ring', transitionBehavior: 'smooth',
    layoutPreset: 'soft-atelier', contentSpacing: '24px', shadowPreset: 'medium',
    cardStyle: 'soft', buttonStyle: 'pill',
  }),
  styleDefinition({
    id: 'brutalist',
    name: 'Brutalist',
    description: 'Raw structure, heavy borders, sharp corners and direct hierarchy.',
    cardRadius: '0px', buttonRadius: '0px', inputRadius: '0px', imageRadius: '0px',
    borderWidth: '2px', shadowIntensity: 'strong', surfaceTreatment: 'brutal',
    cardAppearance: 'brutal', buttonAppearance: 'square', inputAppearance: 'brutal',
    sectionSpacing: '80px', containerWidth: '1280px', gridGap: '24px',
    navAppearance: 'bordered', modalAppearance: 'brutal', dropdownAppearance: 'brutal',
    hoverBehavior: 'none', focusBehavior: 'outline', transitionBehavior: 'none',
    layoutPreset: 'modular-grid', contentSpacing: '24px', shadowPreset: 'strong',
    cardStyle: 'grid', buttonStyle: 'square',
  }),
  styleDefinition({
    id: 'organic-minimal',
    name: 'Organic Minimal',
    description: 'Soft natural forms, open spacing and quiet surfaces.',
    cardRadius: '24px', buttonRadius: '999px', inputRadius: '999px', imageRadius: '28px',
    borderWidth: '1px', shadowIntensity: 'subtle', surfaceTreatment: 'soft',
    cardAppearance: 'soft', buttonAppearance: 'pill', inputAppearance: 'soft',
    sectionSpacing: '104px', containerWidth: '1080px', gridGap: '28px',
    navAppearance: 'minimal', modalAppearance: 'elevated', dropdownAppearance: 'elevated',
    hoverBehavior: 'lift', focusBehavior: 'ring', transitionBehavior: 'smooth',
    layoutPreset: 'soft-atelier', contentSpacing: '28px', shadowPreset: 'soft',
    cardStyle: 'soft', buttonStyle: 'pill',
  }),
  styleDefinition({
    id: 'corporate-professional',
    name: 'Corporate Professional',
    description: 'Structured, dependable surfaces built for clear information.',
    cardRadius: '8px', buttonRadius: '6px', inputRadius: '6px', imageRadius: '6px',
    borderWidth: '1px', shadowIntensity: 'subtle', surfaceTreatment: 'elevated',
    cardAppearance: 'elevated', buttonAppearance: 'solid', inputAppearance: 'outlined',
    sectionSpacing: '88px', containerWidth: '1200px', gridGap: '24px',
    navAppearance: 'solid', modalAppearance: 'elevated', dropdownAppearance: 'elevated',
    hoverBehavior: 'subtle', focusBehavior: 'ring', transitionBehavior: 'fast',
    layoutPreset: 'balanced-editorial', contentSpacing: '24px', shadowPreset: 'soft',
    cardStyle: 'elevated', buttonStyle: 'rounded',
  }),
  styleDefinition({
    id: 'modern-ecommerce',
    name: 'Modern E-commerce',
    description: 'Product-first cards, confident buttons and lively spacing.',
    cardRadius: '14px', buttonRadius: '10px', inputRadius: '10px', imageRadius: '12px',
    borderWidth: '1px', shadowIntensity: 'soft', surfaceTreatment: 'elevated',
    cardAppearance: 'elevated', buttonAppearance: 'solid', inputAppearance: 'filled',
    sectionSpacing: '80px', containerWidth: '1280px', gridGap: '20px',
    navAppearance: 'solid',
    modalAppearance: 'elevated', dropdownAppearance: 'elevated',
    hoverBehavior: 'lift', focusBehavior: 'ring', transitionBehavior: 'balanced',
    layoutPreset: 'modular-grid', contentSpacing: '24px', shadowPreset: 'soft',
    cardStyle: 'elevated', buttonStyle: 'rounded',
  }),
  styleDefinition({
    id: 'creative-portfolio',
    name: 'Creative Portfolio',
    description: 'Expressive asymmetry, generous imagery and deliberate motion.',
    cardRadius: '12px', buttonRadius: '999px', inputRadius: '10px', imageRadius: '16px',
    borderWidth: '1px', shadowIntensity: 'soft', surfaceTreatment: 'flat',
    cardAppearance: 'flat', buttonAppearance: 'pill', inputAppearance: 'underline',
    sectionSpacing: '112px', containerWidth: '1240px', gridGap: '32px',
    navAppearance: 'floating', modalAppearance: 'elevated', dropdownAppearance: 'elevated',
    hoverBehavior: 'scale', focusBehavior: 'offset-ring', transitionBehavior: 'smooth',
    layoutPreset: 'sharp-editorial', contentSpacing: '28px', shadowPreset: 'soft',
    cardStyle: 'flat', buttonStyle: 'pill',
  }),
  styleDefinition({
    id: 'editorial-magazine',
    name: 'Editorial Magazine',
    description: 'Dense editorial rhythm with strong headlines and clear columns.',
    cardRadius: '0px', buttonRadius: '0px', inputRadius: '0px', imageRadius: '0px',
    borderWidth: '1px', shadowIntensity: 'none', surfaceTreatment: 'flat',
    cardAppearance: 'outlined', buttonAppearance: 'outlined', inputAppearance: 'underline',
    sectionSpacing: '96px', containerWidth: '1240px', gridGap: '20px',
    navAppearance: 'bordered', modalAppearance: 'flat', dropdownAppearance: 'outlined',
    hoverBehavior: 'underline', focusBehavior: 'underline', transitionBehavior: 'fast',
    layoutPreset: 'sharp-editorial', contentSpacing: '20px', shadowPreset: 'none',
    cardStyle: 'outlined', buttonStyle: 'square',
  }),
  styleDefinition({
    id: 'soft-minimalism',
    name: 'Soft Minimalism',
    description: 'Gentle corners, quiet contrast and comfortable breathing room.',
    cardRadius: '20px', buttonRadius: '14px', inputRadius: '12px', imageRadius: '18px',
    borderWidth: '1px', shadowIntensity: 'subtle', surfaceTreatment: 'soft',
    cardAppearance: 'soft', buttonAppearance: 'pill', inputAppearance: 'soft',
    sectionSpacing: '104px', containerWidth: '1080px', gridGap: '28px',
    navAppearance: 'minimal', modalAppearance: 'elevated', dropdownAppearance: 'elevated',
    hoverBehavior: 'subtle', focusBehavior: 'ring', transitionBehavior: 'smooth',
    layoutPreset: 'soft-atelier', contentSpacing: '28px', shadowPreset: 'soft',
    cardStyle: 'soft', buttonStyle: 'pill',
  }),
  styleDefinition({
    id: 'premium-technology',
    name: 'Premium Technology',
    description: 'Precise dark-ready surfaces with refined highlights and motion.',
    cardRadius: '12px', buttonRadius: '8px', inputRadius: '8px', imageRadius: '12px',
    borderWidth: '1px', shadowIntensity: 'medium', surfaceTreatment: 'glass',
    cardAppearance: 'elevated', buttonAppearance: 'rounded', inputAppearance: 'filled',
    sectionSpacing: '88px', containerWidth: '1200px', gridGap: '24px',
    navAppearance: 'glass', modalAppearance: 'glass', dropdownAppearance: 'elevated',
    hoverBehavior: 'glow', focusBehavior: 'offset-ring', transitionBehavior: 'balanced',
    layoutPreset: 'balanced-editorial', contentSpacing: '24px', shadowPreset: 'medium',
    cardStyle: 'elevated', buttonStyle: 'rounded',
  }),
] as const;

export const LEGACY_THEME_ALIASES: Record<string, string> = {
  'architectural-porcelain': 'architectural-minimal',
  'editorial-sharp': 'swiss-design',
  'soft-atelier': 'soft-minimalism',
  'structured-grid': 'modern-saas',
  'structured-mono': 'modern-saas',
};

export const VISUAL_STYLE_IDS = VISUAL_STYLES.map((style) => style.id);

export function resolveVisualStyleId(id: string): string | null {
  if (VISUAL_STYLES.some((style) => style.id === id)) return id;
  return LEGACY_THEME_ALIASES[id] ?? null;
}

export function getVisualStyle(id: string): VisualStyleDefinition {
  const resolved = resolveVisualStyleId(id) ?? VISUAL_STYLES[0]!.id;
  return VISUAL_STYLES.find((style) => style.id === resolved) ?? VISUAL_STYLES[0]!;
}

export function visualStyleStateFrom(style: VisualStyleDefinition): VisualStyleState {
  const { description, layoutPreset, contentSpacing, shadowPreset, cardStyle, buttonStyle, ...state } = style;
  void description;
  void layoutPreset;
  void contentSpacing;
  void shadowPreset;
  void cardStyle;
  void buttonStyle;
  return { ...state };
}

/* -------------------------------------------------------------------------- */
/* Component theme contract                                                   */
/* -------------------------------------------------------------------------- */

export interface ComponentThemeConfig {
  buttons: {
    variant: 'solid' | 'outlined' | 'soft' | 'ghost';
    radius: string;
    borderWidth: string;
    fontWeight: number;
    paddingX: string;
    paddingY: string;
    shadow: boolean;
    uppercase: boolean;
  };
  cards: {
    variant: 'elevated' | 'outlined' | 'soft' | 'flat' | 'glass';
    radius: string;
    borderWidth: string;
    padding: string;
    shadow: boolean;
  };
  inputs: {
    variant: 'outlined' | 'filled' | 'soft' | 'underline';
    radius: string;
    borderWidth: string;
    paddingX: string;
    paddingY: string;
  };
  navigation: {
    variant: NavAppearance;
    height: string;
    sticky: boolean;
  };
  badges: {
    radius: string;
    fontWeight: number;
    textTransform: 'none' | 'uppercase';
  };
}

export function defaultComponentsForStyle(style: VisualStyleState): ComponentThemeConfig {
  const buttonVariant: ComponentThemeConfig['buttons']['variant'] =
    style.buttonAppearance === 'outlined' || style.buttonAppearance === 'square'
      ? 'outlined'
      : style.buttonAppearance === 'soft'
        ? 'soft'
        : 'solid';
  const inputVariant: ComponentThemeConfig['inputs']['variant'] =
    style.inputAppearance === 'filled'
      ? 'filled'
      : style.inputAppearance === 'soft'
        ? 'soft'
        : style.inputAppearance === 'underline'
          ? 'underline'
          : 'outlined';
  const cardVariant: ComponentThemeConfig['cards']['variant'] =
    style.cardAppearance === 'flat'
      ? 'flat'
      : style.cardAppearance === 'outlined' || style.cardAppearance === 'grid' || style.cardAppearance === 'brutal'
        ? 'outlined'
        : style.cardAppearance === 'glass'
          ? 'glass'
          : style.cardAppearance === 'soft' || style.cardAppearance === 'clay'
            ? 'soft'
            : 'elevated';
  return {
    buttons: {
      variant: buttonVariant,
      radius: style.buttonRadius,
      borderWidth: style.borderWidth,
      fontWeight: 600,
      paddingX: '18px',
      paddingY: '10px',
      shadow: style.shadowIntensity === 'soft' || style.shadowIntensity === 'medium',
      uppercase: false,
    },
    cards: {
      variant: cardVariant,
      radius: style.cardRadius,
      borderWidth: style.borderWidth,
      padding: '24px',
      shadow: style.shadowIntensity !== 'none',
    },
    inputs: {
      variant: inputVariant,
      radius: style.inputRadius,
      borderWidth: style.borderWidth,
      paddingX: '12px',
      paddingY: '10px',
    },
    navigation: {
      variant: style.navAppearance,
      height: '64px',
      sticky: true,
    },
    badges: {
      radius: style.buttonRadius === '999px' ? '999px' : style.buttonRadius,
      fontWeight: 600,
      textTransform: 'uppercase',
    },
  };
}

export function defaultVisualStyleState(): VisualStyleState {
  return visualStyleStateFrom(VISUAL_STYLES[0]!);
}
