export const DESIGN_SYSTEM_VERSION = 1;

export type ThemePresetId =
  | 'architectural-porcelain'
  | 'editorial-sharp'
  | 'soft-atelier'
  | 'structured-grid';

export type PalettePresetId =
  | 'verdant-sage'
  | 'nordic-slate'
  | 'terracotta-linen'
  | 'espresso-stone'
  | 'midnight-indigo'
  | 'custom';

export interface DesignColors {
  pageBackground: string;
  surfacePrimary: string;
  surfaceSecondary: string;
  sectionBackground: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accentPrimary: string;
  accentSecondary: string;
  accentHover: string;
  accentTint: string;
  borderPrimary: string;
  borderSecondary: string;
  inputBackground: string;
  focusRing: string;
  headingColor: string;
  linkColor: string;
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
}

export interface DesignLayout {
  layoutPreset: string;
  containerWidth: string;
  sectionSpacing: string;
  contentSpacing: string;
  gridColumns: number;
  gridGap: string;
  cardRadius: string;
  buttonRadius: string;
  inputRadius: string;
  borderWidth: string;
  shadowPreset: string;
  cardStyle: string;
  buttonStyle: string;
}

export interface ProjectDesignSystem {
  version: number;
  projectId: string;
  themePreset: ThemePresetId;
  colorPalette: PalettePresetId;
  colors: DesignColors;
  typography: DesignTypography;
  layout: DesignLayout;
  updatedAt: string;
  revision: number;
}

export interface FontOption {
  family: string;
  category: 'sans-serif' | 'serif' | 'display';
  weights: number[];
  stack: string;
}

export const FONT_CATALOG: readonly FontOption[] = [
  { family: 'DM Sans', category: 'sans-serif', weights: [400, 500, 600, 700], stack: "'DM Sans', ui-sans-serif, system-ui, sans-serif" },
  { family: 'Inter', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800], stack: "'Inter', ui-sans-serif, system-ui, sans-serif" },
  { family: 'Manrope', category: 'sans-serif', weights: [400, 500, 600, 700, 800], stack: "'Manrope', ui-sans-serif, system-ui, sans-serif" },
  { family: 'Public Sans', category: 'sans-serif', weights: [300, 400, 500, 600, 700], stack: "'Public Sans', ui-sans-serif, system-ui, sans-serif" },
  { family: 'Open Sans', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800], stack: "'Open Sans', ui-sans-serif, system-ui, sans-serif" },
  { family: 'Montserrat', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800], stack: "'Montserrat', ui-sans-serif, system-ui, sans-serif" },
  { family: 'Poppins', category: 'sans-serif', weights: [300, 400, 500, 600, 700], stack: "'Poppins', ui-sans-serif, system-ui, sans-serif" },
  { family: 'Work Sans', category: 'sans-serif', weights: [300, 400, 500, 600, 700], stack: "'Work Sans', ui-sans-serif, system-ui, sans-serif" },
  { family: 'Plus Jakarta Sans', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800], stack: "'Plus Jakarta Sans', ui-sans-serif, system-ui, sans-serif" },
  { family: 'Space Grotesk', category: 'sans-serif', weights: [300, 400, 500, 600, 700], stack: "'Space Grotesk', ui-sans-serif, system-ui, sans-serif" },
  { family: 'IBM Plex Sans', category: 'sans-serif', weights: [300, 400, 500, 600, 700], stack: "'IBM Plex Sans', ui-sans-serif, system-ui, sans-serif" },
  { family: 'Roboto', category: 'sans-serif', weights: [300, 400, 500, 700], stack: "'Roboto', ui-sans-serif, system-ui, sans-serif" },
  { family: 'Lora', category: 'serif', weights: [400, 500, 600, 700], stack: "'Lora', ui-serif, Georgia, serif" },
  { family: 'Playfair Display', category: 'display', weights: [400, 500, 600, 700, 800], stack: "'Playfair Display', ui-serif, Georgia, serif" },
  { family: 'Fraunces', category: 'display', weights: [400, 500, 600, 700], stack: "'Fraunces', ui-serif, Georgia, serif" },
  { family: 'Cormorant Garamond', category: 'serif', weights: [400, 500, 600, 700], stack: "'Cormorant Garamond', ui-serif, Georgia, serif" },
  { family: 'Libre Baskerville', category: 'serif', weights: [400, 700], stack: "'Libre Baskerville', ui-serif, Georgia, serif" },
  { family: 'Source Serif 4', category: 'serif', weights: [400, 500, 600, 700], stack: "'Source Serif 4', ui-serif, Georgia, serif" },
] as const;

export const FONT_BY_FAMILY: ReadonlyMap<string, FontOption> = new Map(
  FONT_CATALOG.map((font) => [font.family, font])
);

export interface FontCombination {
  id: string;
  label: string;
  headingFont: string;
  bodyFont: string;
}

export const FONT_COMBINATIONS: readonly FontCombination[] = [
  { id: 'dm-sans-inter', label: 'DM Sans + Inter', headingFont: 'DM Sans', bodyFont: 'Inter' },
  { id: 'inter-open-sans', label: 'Inter + Open Sans', headingFont: 'Inter', bodyFont: 'Open Sans' },
  { id: 'manrope-dm-sans', label: 'Manrope + DM Sans', headingFont: 'Manrope', bodyFont: 'DM Sans' },
  { id: 'public-sans-inter', label: 'Public Sans + Inter', headingFont: 'Public Sans', bodyFont: 'Inter' },
  { id: 'dm-sans-dm-sans', label: 'DM Sans + DM Sans', headingFont: 'DM Sans', bodyFont: 'DM Sans' },
] as const;

export function fontStack(family: string): string {
  return FONT_BY_FAMILY.get(family)?.stack ?? `'${family.replace(/[^A-Za-z0-9 -]/g, '')}', ui-sans-serif, system-ui, sans-serif`;
}

export function loadGoogleFontsStylesheet(fonts: Array<{ family: string; weights?: number[] }>): string | null {
  const unique = new Map<string, Set<number>>();
  for (const item of fonts) {
    const info = FONT_BY_FAMILY.get(item.family);
    if (!info) continue;
    const set = unique.get(info.family) ?? new Set<number>();
    for (const w of item.weights ?? [400, 600, 700]) {
      if (info.weights.includes(w)) set.add(w);
    }
    if (set.size === 0) set.add(400);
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

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace('#', '');
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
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

function makePalette(input: {
  background: string;
  surface: string;
  softSurface: string;
  accent: string;
  accentContrast: string;
  text: string;
  muted: string;
  border: string;
}): DesignColors {
  return {
    pageBackground: input.background,
    surfacePrimary: input.surface,
    surfaceSecondary: input.softSurface,
    sectionBackground: input.background,
    textPrimary: input.text,
    textSecondary: input.muted,
    textMuted: input.muted,
    accentPrimary: input.accent,
    accentSecondary: shadeHex(input.accent, -0.16),
    accentHover: shadeHex(input.accent, -0.22),
    accentTint: input.softSurface,
    borderPrimary: input.border,
    borderSecondary: shadeHex(input.border, -0.12),
    inputBackground: input.surface,
    focusRing: input.accent,
    headingColor: input.text,
    linkColor: input.accent,
  };
}

export interface PalettePresetConfig {
  id: Exclude<PalettePresetId, 'custom'>;
  name: string;
  description: string;
  accentContrast: string;
  colors: DesignColors;
  swatches: readonly { label: string; token: keyof DesignColors }[];
}

export const PALETTE_PRESETS: readonly PalettePresetConfig[] = [
  {
    id: 'verdant-sage',
    name: 'Verdant Sage',
    description: 'Porcelain canvas balanced with restrained forest tones',
    accentContrast: '#FFFFFF',
    colors: makePalette({ background: '#FAFAF8', surface: '#FFFFFF', softSurface: '#DEE5DD', accent: '#576A5A', accentContrast: '#FFFFFF', text: '#181C19', muted: '#6E776F', border: '#E1E1E0' }),
    swatches: [
      { label: 'Canvas', token: 'pageBackground' },
      { label: 'Surface', token: 'surfacePrimary' },
      { label: 'Accent', token: 'accentPrimary' },
      { label: 'Ink', token: 'textPrimary' },
      { label: 'Tint', token: 'accentTint' },
    ],
  },
  {
    id: 'nordic-slate',
    name: 'Nordic Slate',
    description: 'Architectural mist with deep coastal slate highlights',
    accentContrast: '#FFFFFF',
    colors: makePalette({ background: '#F6F8F9', surface: '#FFFFFF', softSurface: '#DCE5E9', accent: '#344E5C', accentContrast: '#FFFFFF', text: '#162026', muted: '#64727A', border: '#E2E5E6' }),
    swatches: [
      { label: 'Canvas', token: 'pageBackground' },
      { label: 'Surface', token: 'surfacePrimary' },
      { label: 'Accent', token: 'accentPrimary' },
      { label: 'Ink', token: 'textPrimary' },
      { label: 'Tint', token: 'accentTint' },
    ],
  },
  {
    id: 'terracotta-linen',
    name: 'Terracotta Linen',
    description: 'Warm gallery linen paired with kiln-fired clay',
    accentContrast: '#FFFFFF',
    colors: makePalette({ background: '#FAF7F3', surface: '#FFFFFF', softSurface: '#EFE2DA', accent: '#8D4F3E', accentContrast: '#FFFFFF', text: '#231A17', muted: '#7B6B65', border: '#E3E3E0' }),
    swatches: [
      { label: 'Canvas', token: 'pageBackground' },
      { label: 'Surface', token: 'surfacePrimary' },
      { label: 'Accent', token: 'accentPrimary' },
      { label: 'Ink', token: 'textPrimary' },
      { label: 'Tint', token: 'accentTint' },
    ],
  },
  {
    id: 'espresso-stone',
    name: 'Espresso Stone',
    description: 'Editorial parchment anchored by warm umber contrast',
    accentContrast: '#FFFFFF',
    colors: makePalette({ background: '#F8F6F2', surface: '#FFFFFF', softSurface: '#E8E1D8', accent: '#594838', accentContrast: '#FFFFFF', text: '#1D1814', muted: '#736A61', border: '#E0DEDA' }),
    swatches: [
      { label: 'Canvas', token: 'pageBackground' },
      { label: 'Surface', token: 'surfacePrimary' },
      { label: 'Accent', token: 'accentPrimary' },
      { label: 'Ink', token: 'textPrimary' },
      { label: 'Tint', token: 'accentTint' },
    ],
  },
  {
    id: 'midnight-indigo',
    name: 'Midnight Indigo',
    description: 'Crisp studio paper with measured Prussian indigo',
    accentContrast: '#FFFFFF',
    colors: makePalette({ background: '#F7F8FA', surface: '#FFFFFF', softSurface: '#DFE3EE', accent: '#3B456B', accentContrast: '#FFFFFF', text: '#141724', muted: '#666B7D', border: '#DEDFE2' }),
    swatches: [
      { label: 'Canvas', token: 'pageBackground' },
      { label: 'Surface', token: 'surfacePrimary' },
      { label: 'Accent', token: 'accentPrimary' },
      { label: 'Ink', token: 'textPrimary' },
      { label: 'Tint', token: 'accentTint' },
    ],
  },
] as const;

export interface ThemePresetConfig {
  id: ThemePresetId;
  name: string;
  subtitle: string;
  description: string;
  radiusClass: string;
  buttonRadiusClass: string;
  headingTracking: string;
  borderWidthClass: string;
  surfaceTint: string;
  layout: DesignLayout;
  headingWeight: number;
  bodyWeight: number;
  headingLineHeight: number;
  bodyLineHeight: number;
}

export const THEME_PRESETS_CONFIG: readonly ThemePresetConfig[] = [
  {
    id: 'architectural-porcelain',
    name: 'Architectural Porcelain',
    subtitle: 'Measured 1px borders and balanced editorial radii',
    description: 'Balanced editorial surfaces, restrained radii, subtle borders and even whitespace.',
    radiusClass: 'rounded-xl',
    buttonRadiusClass: 'rounded-lg',
    headingTracking: '-0.028em',
    borderWidthClass: 'border',
    surfaceTint: 'default',
    headingWeight: 600,
    bodyWeight: 400,
    headingLineHeight: 1.16,
    bodyLineHeight: 1.62,
    layout: {
      layoutPreset: 'balanced-editorial',
      containerWidth: '1120px',
      sectionSpacing: '96px',
      contentSpacing: '24px',
      gridColumns: 12,
      gridGap: '24px',
      cardRadius: '14px',
      buttonRadius: '10px',
      inputRadius: '10px',
      borderWidth: '1px',
      shadowPreset: 'soft',
      cardStyle: 'elevated',
      buttonStyle: 'solid',
    },
  },
  {
    id: 'editorial-sharp',
    name: 'Editorial Sharp',
    subtitle: 'Crisp geometric framing with minimal corner rounding',
    description: 'Crisp framing, minimal rounding, defined type hierarchy and stronger grid boundaries.',
    radiusClass: 'rounded-sm',
    buttonRadiusClass: 'rounded-sm',
    headingTracking: '-0.034em',
    borderWidthClass: 'border',
    surfaceTint: 'contrast',
    headingWeight: 700,
    bodyWeight: 400,
    headingLineHeight: 1.08,
    bodyLineHeight: 1.56,
    layout: {
      layoutPreset: 'sharp-editorial',
      containerWidth: '1200px',
      sectionSpacing: '88px',
      contentSpacing: '20px',
      gridColumns: 12,
      gridGap: '16px',
      cardRadius: '2px',
      buttonRadius: '2px',
      inputRadius: '2px',
      borderWidth: '1px',
      shadowPreset: 'none',
      cardStyle: 'outlined',
      buttonStyle: 'square',
    },
  },
  {
    id: 'soft-atelier',
    name: 'Soft Atelier',
    subtitle: 'Generous corner softness and gentle surface warmth',
    description: 'Generous rounding, gentle surfaces, soft separation and comfortable spacing.',
    radiusClass: 'rounded-2xl',
    buttonRadiusClass: 'rounded-xl',
    headingTracking: '-0.02em',
    borderWidthClass: 'border',
    surfaceTint: 'tinted',
    headingWeight: 600,
    bodyWeight: 400,
    headingLineHeight: 1.2,
    bodyLineHeight: 1.68,
    layout: {
      layoutPreset: 'soft-atelier',
      containerWidth: '1080px',
      sectionSpacing: '104px',
      contentSpacing: '28px',
      gridColumns: 12,
      gridGap: '28px',
      cardRadius: '24px',
      buttonRadius: '16px',
      inputRadius: '14px',
      borderWidth: '1px',
      shadowPreset: 'soft',
      cardStyle: 'soft',
      buttonStyle: 'pill',
    },
  },
  {
    id: 'structured-grid',
    name: 'Structured Grid',
    subtitle: 'Clean modular blocks with pronounced hairline grid lines',
    description: 'Modular grid alignment, consistent containers, hairline grid lines and coordinated boundaries.',
    radiusClass: 'rounded-md',
    buttonRadiusClass: 'rounded-md',
    headingTracking: '-0.024em',
    borderWidthClass: 'border-[1.5px]',
    surfaceTint: 'grid',
    headingWeight: 700,
    bodyWeight: 400,
    headingLineHeight: 1.14,
    bodyLineHeight: 1.6,
    layout: {
      layoutPreset: 'modular-grid',
      containerWidth: '1280px',
      sectionSpacing: '104px',
      contentSpacing: '24px',
      gridColumns: 12,
      gridGap: '20px',
      cardRadius: '6px',
      buttonRadius: '6px',
      inputRadius: '6px',
      borderWidth: '1.5px',
      shadowPreset: 'none',
      cardStyle: 'grid',
      buttonStyle: 'outlined',
    },
  },
] as const;

export function getThemePresetConfig(id: string): ThemePresetConfig {
  return THEME_PRESETS_CONFIG.find((p) => p.id === id) ?? THEME_PRESETS_CONFIG[0]!;
}

export function getPalettePreset(id: string): PalettePresetConfig | null {
  return PALETTE_PRESETS.find((p) => p.id === id) ?? null;
}

export function createDefaultDesignSystem(projectId = ''): ProjectDesignSystem {
  const theme = THEME_PRESETS_CONFIG[0]!;
  const palette = PALETTE_PRESETS[0]!;
  const combo = FONT_COMBINATIONS[0]!;
  return {
    version: DESIGN_SYSTEM_VERSION,
    projectId,
    themePreset: theme.id,
    colorPalette: palette.id,
    colors: { ...palette.colors },
    typography: {
      headingFontFamily: combo.headingFont,
      bodyFontFamily: combo.bodyFont,
      headingFontWeight: theme.headingWeight,
      bodyFontWeight: theme.bodyWeight,
      headingLineHeight: theme.headingLineHeight,
      bodyLineHeight: theme.bodyLineHeight,
      headingLetterSpacing: theme.headingTracking,
      bodyLetterSpacing: '0em',
    },
    layout: { ...theme.layout },
    updatedAt: new Date(0).toISOString(),
    revision: 0,
  };
}

export function applyThemePresetToDesign(
  design: ProjectDesignSystem,
  themeId: ThemePresetId
): ProjectDesignSystem {
  const theme = getThemePresetConfig(themeId);
  return {
    ...design,
    themePreset: theme.id,
    layout: { ...theme.layout },
    typography: {
      ...design.typography,
      headingFontWeight: theme.headingWeight,
      bodyFontWeight: theme.bodyWeight,
      headingLineHeight: theme.headingLineHeight,
      bodyLineHeight: theme.bodyLineHeight,
      headingLetterSpacing: theme.headingTracking,
    },
  };
}

export function applyPalettePresetToDesign(
  design: ProjectDesignSystem,
  paletteId: string
): ProjectDesignSystem {
  const palette = getPalettePreset(paletteId);
  if (!palette) return design;
  return {
    ...design,
    colorPalette: palette.id,
    colors: { ...palette.colors },
  };
}

export function applyFontCombinationToDesign(
  design: ProjectDesignSystem,
  headingFont: string,
  bodyFont: string
): ProjectDesignSystem {
  const heading = FONT_BY_FAMILY.has(headingFont) ? headingFont : 'DM Sans';
  const body = FONT_BY_FAMILY.has(bodyFont) ? bodyFont : 'Inter';
  return {
    ...design,
    typography: {
      ...design.typography,
      headingFontFamily: heading,
      bodyFontFamily: body,
    },
  };
}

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

function relativeLuminance(hex: string): number {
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

export function contrastWarnings(colors: DesignColors): string[] {
  const pairs: Array<[keyof DesignColors, keyof DesignColors, string, number]> = [
    ['textPrimary', 'pageBackground', 'Primary text on page background', 4.5],
    ['textPrimary', 'surfacePrimary', 'Primary text on surface', 4.5],
    ['textMuted', 'pageBackground', 'Muted text on page background', 3],
    ['accentPrimary', 'surfacePrimary', 'Accent on surface', 3],
    ['headingColor', 'pageBackground', 'Headings on page background', 3],
  ];
  const warnings: string[] = [];
  for (const [fg, bg, label, minimum] of pairs) {
    const ratio = contrastRatio(colors[fg], colors[bg]);
    if (ratio < minimum) {
      warnings.push(`${label} contrast is ${ratio.toFixed(2)}:1 (recommended ${minimum}:1).`);
    }
  }
  return warnings;
}

const COLOR_KEYS: Array<keyof DesignColors> = [
  'pageBackground', 'surfacePrimary', 'surfaceSecondary', 'sectionBackground',
  'textPrimary', 'textSecondary', 'textMuted', 'accentPrimary', 'accentSecondary',
  'accentHover', 'accentTint', 'borderPrimary', 'borderSecondary', 'inputBackground',
  'focusRing', 'headingColor', 'linkColor',
];

const ALLOWED_WEIGHTS = new Set([300, 400, 500, 600, 650, 700, 800]);
const SAFE_CSS_VALUE = /^(?:0|[0-9]+(?:\.[0-9]+)?)(?:px|rem|em|%|vw|vh)?$/;
const SAFE_LETTER_SPACING = /^-?(?:0|[0-9]+(?:\.[0-9]+)?)(?:em|px|rem)$/;

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function parseDesignSystemInput(
  raw: unknown,
  options: { projectId: string; revision?: number; fallback?: ProjectDesignSystem }
): { ok: true; value: ProjectDesignSystem } | { ok: false; errors: string[] } {
  const fallback = options.fallback ?? createDefaultDesignSystem(options.projectId);
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!record) return { ok: false, errors: ['Design system must be an object.'] };
  const errors: string[] = [];

  const themeId = asString(record.themePreset) ?? fallback.themePreset;
  const theme = getThemePresetConfig(themeId);
  if (!THEME_PRESETS_CONFIG.some((p) => p.id === themeId)) errors.push('Unknown theme preset.');

  const paletteInput = asString(record.colorPalette) ?? fallback.colorPalette;
  const palette = getPalettePreset(paletteInput);

  const rawColors = record.colors && typeof record.colors === 'object' ? (record.colors as Record<string, unknown>) : {};
  const colors = {} as DesignColors;
  for (const key of COLOR_KEYS) {
    const normalized = normalizeHexColor(rawColors[key]);
    if (!normalized) {
      errors.push(`colors.${key} must be a valid HEX color.`);
      colors[key] = fallback.colors[key];
    } else {
      colors[key] = normalized;
    }
  }

  const rawTypography = record.typography && typeof record.typography === 'object' ? (record.typography as Record<string, unknown>) : {};
  const headingFont = asString(rawTypography.headingFontFamily) ?? fallback.typography.headingFontFamily;
  const bodyFont = asString(rawTypography.bodyFontFamily) ?? fallback.typography.bodyFontFamily;
  if (!FONT_BY_FAMILY.has(headingFont)) errors.push('Unsupported heading font.');
  if (!FONT_BY_FAMILY.has(bodyFont)) errors.push('Unsupported body font.');
  const headingInfo = FONT_BY_FAMILY.get(headingFont) ?? FONT_BY_FAMILY.get(fallback.typography.headingFontFamily)!;
  const bodyInfo = FONT_BY_FAMILY.get(bodyFont) ?? FONT_BY_FAMILY.get(fallback.typography.bodyFontFamily)!;

  const readWeight = (value: unknown, allowed: number[], fieldName: string): number => {
    const num = asNumber(value);
    if (num === null || !ALLOWED_WEIGHTS.has(num) || !allowed.includes(num)) {
      if (value !== undefined) errors.push(`typography.${fieldName} is not supported by the selected font.`);
      return allowed.includes(fallback.typography[fieldName as 'headingFontWeight' | 'bodyFontWeight'])
        ? fallback.typography[fieldName as 'headingFontWeight' | 'bodyFontWeight']
        : allowed[0]!;
    }
    return num;
  };
  const readLineHeight = (value: unknown, fieldName: string): number => {
    const num = asNumber(value);
    if (num === null || num < 0.9 || num > 2.4) {
      if (value !== undefined) errors.push(`typography.${fieldName} must be between 0.9 and 2.4.`);
      return fallback.typography[fieldName as 'headingLineHeight' | 'bodyLineHeight'];
    }
    return num;
  };
  const readSpacing = (value: unknown, fieldName: string): string => {
    const str = asString(value);
    if (!str || !SAFE_LETTER_SPACING.test(str) || str.length > 16) {
      if (value !== undefined) errors.push(`typography.${fieldName} must be a valid letter spacing.`);
      return fallback.typography[fieldName as 'headingLetterSpacing' | 'bodyLetterSpacing'];
    }
    return str;
  };

  const typography: DesignTypography = {
    headingFontFamily: headingInfo.family,
    bodyFontFamily: bodyInfo.family,
    headingFontWeight: readWeight(rawTypography.headingFontWeight, headingInfo.weights, 'headingFontWeight'),
    bodyFontWeight: readWeight(rawTypography.bodyFontWeight, bodyInfo.weights, 'bodyFontWeight'),
    headingLineHeight: readLineHeight(rawTypography.headingLineHeight, 'headingLineHeight'),
    bodyLineHeight: readLineHeight(rawTypography.bodyLineHeight, 'bodyLineHeight'),
    headingLetterSpacing: readSpacing(rawTypography.headingLetterSpacing, 'headingLetterSpacing'),
    bodyLetterSpacing: readSpacing(rawTypography.bodyLetterSpacing, 'bodyLetterSpacing'),
  };

  const rawLayout = record.layout && typeof record.layout === 'object' ? (record.layout as Record<string, unknown>) : {};
  const readCssValue = (value: unknown, fieldName: string, fallbackValue: string, maxLength = 100): string => {
    const str = asString(value);
    if (!str || !SAFE_CSS_VALUE.test(str) || str.length > maxLength) {
      if (value !== undefined) errors.push(`layout.${fieldName} must be a safe CSS size value.`);
      return fallbackValue;
    }
    return str;
  };
  const readEnum = (value: unknown, allowed: readonly string[], fallbackValue: string, fieldName: string): string => {
    const str = asString(value);
    if (!str || !allowed.includes(str)) {
      if (value !== undefined) errors.push(`layout.${fieldName} is not supported.`);
      return fallbackValue;
    }
    return str;
  };
  const gridColumns = asNumber(rawLayout.gridColumns);
  const layout: DesignLayout = {
    layoutPreset: readEnum(rawLayout.layoutPreset, ['balanced-editorial', 'sharp-editorial', 'soft-atelier', 'modular-grid'], theme.layout.layoutPreset, 'layoutPreset'),
    containerWidth: readCssValue(rawLayout.containerWidth, 'containerWidth', theme.layout.containerWidth),
    sectionSpacing: readCssValue(rawLayout.sectionSpacing, 'sectionSpacing', theme.layout.sectionSpacing),
    contentSpacing: readCssValue(rawLayout.contentSpacing, 'contentSpacing', theme.layout.contentSpacing),
    gridColumns: gridColumns !== null && Number.isInteger(gridColumns) && gridColumns >= 1 && gridColumns <= 12 ? gridColumns : theme.layout.gridColumns,
    gridGap: readCssValue(rawLayout.gridGap, 'gridGap', theme.layout.gridGap),
    cardRadius: readCssValue(rawLayout.cardRadius, 'cardRadius', theme.layout.cardRadius),
    buttonRadius: readCssValue(rawLayout.buttonRadius, 'buttonRadius', theme.layout.buttonRadius),
    inputRadius: readCssValue(rawLayout.inputRadius, 'inputRadius', theme.layout.inputRadius),
    borderWidth: readCssValue(rawLayout.borderWidth, 'borderWidth', theme.layout.borderWidth),
    shadowPreset: readEnum(rawLayout.shadowPreset, ['none', 'soft', 'medium', 'strong'], theme.layout.shadowPreset, 'shadowPreset'),
    cardStyle: readEnum(rawLayout.cardStyle, ['elevated', 'outlined', 'soft', 'grid', 'flat'], theme.layout.cardStyle, 'cardStyle'),
    buttonStyle: readEnum(rawLayout.buttonStyle, ['solid', 'outlined', 'square', 'pill', 'rounded'], theme.layout.buttonStyle, 'buttonStyle'),
  };

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      version: DESIGN_SYSTEM_VERSION,
      projectId: options.projectId,
      themePreset: theme.id,
      colorPalette: palette ? palette.id : 'custom',
      colors,
      typography,
      layout,
      updatedAt: new Date().toISOString(),
      revision: options.revision ?? fallback.revision,
    },
  };
}

export function buildDesignSystemCss(design: ProjectDesignSystem): string {
  const c = design.colors;
  const t = design.typography;
  const l = design.layout;
  const headingFont = fontStack(t.headingFontFamily);
  const bodyFont = fontStack(t.bodyFontFamily);
  const fontUrl = loadGoogleFontsStylesheet([
    { family: t.headingFontFamily, weights: [t.headingFontWeight, 600, 700] },
    { family: t.bodyFontFamily, weights: [t.bodyFontWeight, 400, 500, 600] },
  ]);
  const shadow =
    l.shadowPreset === 'none'
      ? 'none'
      : l.shadowPreset === 'strong'
        ? '0 24px 64px rgba(0,0,0,0.16)'
        : l.shadowPreset === 'medium'
          ? '0 16px 40px rgba(0,0,0,0.10)'
          : '0 10px 30px rgba(0,0,0,0.06)';
  const gridLines = l.cardStyle === 'grid';
  const importLine = fontUrl ? `@import url('${fontUrl}');\n` : '';

  return `${importLine}/* mavly-design-system:${design.revision}:${design.projectId} */
:root {
  --mavly-color-page-background: ${c.pageBackground};
  --mavly-color-surface-primary: ${c.surfacePrimary};
  --mavly-color-surface-secondary: ${c.surfaceSecondary};
  --mavly-color-section-background: ${c.sectionBackground};
  --mavly-color-text-primary: ${c.textPrimary};
  --mavly-color-text-secondary: ${c.textSecondary};
  --mavly-color-text-muted: ${c.textMuted};
  --mavly-color-accent-primary: ${c.accentPrimary};
  --mavly-color-accent-secondary: ${c.accentSecondary};
  --mavly-color-accent-hover: ${c.accentHover};
  --mavly-color-accent-tint: ${c.accentTint};
  --mavly-color-border-primary: ${c.borderPrimary};
  --mavly-color-border-secondary: ${c.borderSecondary};
  --mavly-color-input-background: ${c.inputBackground};
  --mavly-color-focus-ring: ${c.focusRing};
  --mavly-color-heading: ${c.headingColor};
  --mavly-color-link: ${c.linkColor};
  --mavly-font-heading: ${headingFont};
  --mavly-font-body: ${bodyFont};
  --mavly-heading-weight: ${t.headingFontWeight};
  --mavly-body-weight: ${t.bodyFontWeight};
  --mavly-heading-line-height: ${t.headingLineHeight};
  --mavly-body-line-height: ${t.bodyLineHeight};
  --mavly-heading-letter-spacing: ${t.headingLetterSpacing};
  --mavly-body-letter-spacing: ${t.bodyLetterSpacing};
  --mavly-container-width: ${l.containerWidth};
  --mavly-section-spacing: ${l.sectionSpacing};
  --mavly-content-spacing: ${l.contentSpacing};
  --mavly-grid-gap: ${l.gridGap};
  --mavly-card-radius: ${l.cardRadius};
  --mavly-button-radius: ${l.buttonRadius};
  --mavly-input-radius: ${l.inputRadius};
  --mavly-border-width: ${l.borderWidth};
  --mavly-shadow: ${shadow};
  --mavly-card-style: ${l.cardStyle};
  --mavly-button-style: ${l.buttonStyle};

  /* Common framework aliases */
  --background: ${c.pageBackground};
  --foreground: ${c.textPrimary};
  --card: ${c.surfacePrimary};
  --card-foreground: ${c.textPrimary};
  --popover: ${c.surfacePrimary};
  --popover-foreground: ${c.textPrimary};
  --primary: ${c.accentPrimary};
  --primary-foreground: #FFFFFF;
  --secondary: ${c.surfaceSecondary};
  --secondary-foreground: ${c.textPrimary};
  --muted: ${c.surfaceSecondary};
  --muted-foreground: ${c.textMuted};
  --accent: ${c.accentTint};
  --accent-foreground: ${c.textPrimary};
  --destructive: #B42318;
  --border: ${c.borderPrimary};
  --input: ${c.inputBackground};
  --ring: ${c.focusRing};
  --radius: ${l.cardRadius};
  color-scheme: light;
}

html, body {
  background-color: var(--mavly-color-page-background) !important;
  color: var(--mavly-color-text-primary) !important;
  font-family: var(--mavly-font-body) !important;
  font-weight: var(--mavly-body-weight) !important;
  line-height: var(--mavly-body-line-height) !important;
  letter-spacing: var(--mavly-body-letter-spacing) !important;
}

body :where(p, li, a, button, input, textarea, select, label, table, th, td, blockquote, figcaption, small, strong, em) {
  font-family: var(--mavly-font-body) !important;
}

h1, h2, h3, h4, h5, h6,
[class*="heading"], [class*="headline"], [class*="hero-title"], [class*="section-title"], [class*="card-title"], [class*="title"] {
  font-family: var(--mavly-font-heading) !important;
  font-weight: var(--mavly-heading-weight) !important;
  line-height: var(--mavly-heading-line-height) !important;
  letter-spacing: var(--mavly-heading-letter-spacing) !important;
  color: var(--mavly-color-heading) !important;
}

a { color: var(--mavly-color-link); }
a:hover { color: var(--mavly-color-accent-hover); }
p, li, td, th, label, blockquote, figcaption { color: var(--mavly-color-text-primary); }
small, .muted, [class*="muted"], [class*="secondary-text"], [class*="text-gray"], [class*="text-slate"] { color: var(--mavly-color-text-muted) !important; }

header, nav, [role="navigation"] {
  background-color: var(--mavly-color-surface-primary) !important;
  border-color: var(--mavly-color-border-primary) !important;
}
footer { background-color: var(--mavly-color-surface-secondary) !important; border-color: var(--mavly-color-border-primary) !important; }
section { background-color: var(--mavly-color-section-background) !important; }
section:not(.hero):not([class*="hero"]) {
  padding-top: var(--mavly-section-spacing) !important;
  padding-bottom: var(--mavly-section-spacing) !important;
}
article, [class*="card"], [class*="panel"], [class*="box"], [class*="tile"] {
  border-radius: var(--mavly-card-radius) !important;
  border-color: var(--mavly-color-border-primary) !important;
  box-shadow: var(--mavly-shadow);
}
[class*="card"]:not([class*="accent"]):not([class*="primary"]) { background-color: var(--mavly-color-surface-primary) !important; }

button, [role="button"], input[type="submit"], input[type="button"], .btn, [class*="button"] {
  border-radius: var(--mavly-button-radius) !important;
  border-width: var(--mavly-border-width) !important;
  border-color: var(--mavly-color-border-primary) !important;
  font-family: var(--mavly-font-body) !important;
  transition: background-color 150ms ease, color 150ms ease, border-color 150ms ease;
}
button:hover, [role="button"]:hover, .btn:hover, [class*="button"]:hover {
  border-color: var(--mavly-color-accent-primary) !important;
}
a[class*="bg-"], button[class*="bg-"], [class*="btn-primary"], [class*="button-primary"] {
  background-color: var(--mavly-color-accent-primary) !important;
  color: #FFFFFF !important;
  border-color: var(--mavly-color-accent-primary) !important;
}
a[class*="bg-"]:hover, button[class*="bg-"]:hover, [class*="btn-primary"]:hover, [class*="button-primary"]:hover {
  background-color: var(--mavly-color-accent-hover) !important;
}

input, textarea, select, [role="textbox"], [role="combobox"] {
  background-color: var(--mavly-color-input-background) !important;
  color: var(--mavly-color-text-primary) !important;
  border-color: var(--mavly-color-border-primary) !important;
  border-radius: var(--mavly-input-radius) !important;
  border-width: var(--mavly-border-width) !important;
  font-family: var(--mavly-font-body) !important;
}
input:focus, textarea:focus, select:focus, button:focus-visible, a:focus-visible {
  outline: 2px solid var(--mavly-color-focus-ring) !important;
  outline-offset: 2px !important;
}

hr, [role="separator"] { border-color: var(--mavly-color-border-primary) !important; }
table, th, td { border-color: var(--mavly-color-border-primary) !important; }
th { color: var(--mavly-color-heading) !important; }
::selection { background: var(--mavly-color-accent-tint); color: var(--mavly-color-text-primary); }

section, main > div, [class*="container"] {
  --section-gap: var(--mavly-section-spacing);
}
[class*="container"], .container { max-width: var(--mavly-container-width) !important; }
[class*="grid"] { gap: var(--mavly-grid-gap) !important; }

html { scroll-behavior: smooth; }
${gridLines ? `
section, article, [class*="card"] { border-style: solid; border-width: var(--mavly-border-width) !important; }
` : ''}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; }
}
`;
}

export function buildGoogleFontsLinkTag(design: ProjectDesignSystem): string {
  const url = loadGoogleFontsStylesheet([
    { family: design.typography.headingFontFamily, weights: [design.typography.headingFontWeight, 600, 700] },
    { family: design.typography.bodyFontFamily, weights: [design.typography.bodyFontWeight, 400, 500, 600] },
  ]);
  if (!url) return '';
  return `<link rel="stylesheet" href="${url}" data-mavly-fonts="true">`;
}
