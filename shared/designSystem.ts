import {
  COLOR_TOKEN_GROUPS,
  COLOR_TOKEN_KEYS,
  COLOR_TOKEN_LABELS,
  CURATED_PALETTE_IDS,
  DEFAULT_TYPOGRAPHY,
  FONT_BY_FAMILY,
  FONT_CATALOG,
  FONT_CATEGORIES,
  FONT_PAIRINGS,
  INITIAL_PALETTE_IDS,
  LEGACY_THEME_ALIASES,
  MAX_PALETTE_SEED,
  PALETTE_COMBINATION_COUNT,
  VISUAL_STYLES,
  VISUAL_STYLE_IDS,
  contrastRatio,
  createInitialPaletteBatch,
  ensureContrast,
  fontStack,
  generatePaletteBatch,
  getFontPairing,
  getVisualStyle,
  hexToRgb,
  hexToRgbString,
  hslToHex,
  isHexColor,
  isSupportedPaletteId,
  loadGoogleFontsStylesheet,
  mixHex,
  normalizeHexColor,
  relativeLuminance,
  resolvePalette,
  resolveVisualStyleId,
  rgbToHex,
  shadeHex,
  validatePaletteContrast,
  validatePaletteTokens,
  validateTokenStructure,
  visualStyleStateFrom,
  defaultComponentsForStyle,
  defaultVisualStyleState,
  type CardAppearance,
  type ColorTokenKey,
  type ColorTokens,
  type ComponentThemeConfig,
  type DesignMode,
  type DesignTypography,
  type FontCategory,
  type FontOption,
  type HoverBehavior,
  type InputAppearance,
  type NavAppearance,
  type OverlayAppearance,
  type PaletteDefinition,
  type SurfaceTreatment,
  type TextTransformOption,
  type TransitionBehavior,
  type TypographyRoleConfig,
  type VisualStyleDefinition,
  type VisualStyleState,
} from './designEngine.ts';

export {
  COLOR_TOKEN_GROUPS,
  COLOR_TOKEN_KEYS,
  COLOR_TOKEN_LABELS,
  CURATED_PALETTE_IDS,
  DEFAULT_TYPOGRAPHY,
  FONT_BY_FAMILY,
  FONT_CATALOG,
  FONT_CATEGORIES,
  FONT_PAIRINGS,
  INITIAL_PALETTE_IDS,
  LEGACY_THEME_ALIASES,
  MAX_PALETTE_SEED,
  PALETTE_COMBINATION_COUNT,
  VISUAL_STYLES,
  VISUAL_STYLE_IDS,
  contrastRatio,
  createInitialPaletteBatch,
  ensureContrast,
  fontStack,
  generatePaletteBatch,
  getFontPairing,
  getVisualStyle,
  hexToRgb,
  hexToRgbString,
  hslToHex,
  isHexColor,
  isSupportedPaletteId,
  loadGoogleFontsStylesheet,
  mixHex,
  normalizeHexColor,
  relativeLuminance,
  resolvePalette,
  resolveVisualStyleId,
  rgbToHex,
  shadeHex,
  validatePaletteContrast,
  validatePaletteTokens,
  validateTokenStructure,
  visualStyleStateFrom,
  defaultComponentsForStyle,
  defaultVisualStyleState,
};

export type {
  ColorTokenKey,
  ColorTokens,
  ComponentThemeConfig,
  DesignMode,
  DesignTypography,
  FontCategory,
  FontOption,
  TextTransformOption,
  TypographyRoleConfig,
  VisualStyleState,
};

export const DESIGN_SYSTEM_VERSION = 2;

export type ThemePresetId = string;
export type PalettePresetId = string;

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

export interface DesignPaletteMeta {
  id: string;
  name: string;
  description: string;
}

export interface CustomPaletteTokens {
  light: ColorTokens;
  dark: ColorTokens;
}

export interface ProjectDesignSystem {
  version: number;
  projectId: string;
  mode: DesignMode;
  palette: DesignPaletteMeta;
  customPalette: CustomPaletteTokens | null;
  typography: DesignTypography;
  visualStyle: VisualStyleState;
  components: ComponentThemeConfig;
  // Legacy v1 compatibility fields kept in sync for existing components.
  themePreset: ThemePresetId;
  colorPalette: PalettePresetId;
  colors: DesignColors;
  layout: DesignLayout;
  updatedAt: string;
  revision: number;
}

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
];

export interface PalettePresetConfig {
  id: string;
  name: string;
  description: string;
  accentContrast: string;
  colors: DesignColors;
  swatches: readonly { label: string; token: keyof DesignColors }[];
}

export interface ThemePresetConfig {
  id: string;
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

const SWATCH_TOKENS: Array<{ label: string; token: keyof DesignColors }> = [
  { label: 'Canvas', token: 'pageBackground' },
  { label: 'Surface', token: 'surfacePrimary' },
  { label: 'Accent', token: 'accentPrimary' },
  { label: 'Ink', token: 'textPrimary' },
  { label: 'Tint', token: 'accentTint' },
];

/* -------------------------------------------------------------------------- */
/* Token/legacy color conversions                                             */
/* -------------------------------------------------------------------------- */

export function legacyColorsFromTokens(tokens: ColorTokens): DesignColors {
  return {
    pageBackground: tokens.background,
    surfacePrimary: tokens.surface,
    surfaceSecondary: tokens.surfaceMuted,
    sectionBackground: tokens.backgroundSecondary,
    textPrimary: tokens.textPrimary,
    textSecondary: tokens.textSecondary,
    textMuted: tokens.textMuted,
    accentPrimary: tokens.primary,
    accentSecondary: tokens.secondary,
    accentHover: tokens.primaryHover,
    accentTint: tokens.surfaceMuted,
    borderPrimary: tokens.border,
    borderSecondary: tokens.borderSubtle,
    inputBackground: tokens.surfaceElevated,
    focusRing: tokens.focusRing,
    headingColor: tokens.textPrimary,
    linkColor: tokens.primary,
  };
}

export function tokensFromLegacyColors(colors: DesignColors): ColorTokens {
  const fallbackDark = resolvePalette('verdant-sage', 'dark').tokens;
  return {
    background: colors.pageBackground,
    backgroundSecondary: colors.sectionBackground,
    backgroundTertiary: colors.surfaceSecondary,
    surface: colors.surfacePrimary,
    surfaceElevated: colors.inputBackground,
    surfaceMuted: colors.surfaceSecondary,
    textPrimary: colors.textPrimary,
    textSecondary: colors.textSecondary,
    textMuted: colors.textMuted,
    textInverse: contrastRatio('#FFFFFF', colors.textPrimary) >= 4.5 ? '#FFFFFF' : '#0B0D10',
    primary: colors.accentPrimary,
    primaryHover: colors.accentHover,
    primaryActive: shadeHex(colors.accentHover, -0.08),
    primaryForeground:
      contrastRatio('#FFFFFF', colors.accentPrimary) >=
      contrastRatio('#0B0D10', colors.accentPrimary)
        ? '#FFFFFF'
        : '#0B0D10',
    secondary: colors.accentSecondary,
    secondaryHover: colors.accentHover,
    accent: colors.accentPrimary,
    accentForeground:
      contrastRatio('#FFFFFF', colors.accentPrimary) >=
      contrastRatio('#0B0D10', colors.accentPrimary)
        ? '#FFFFFF'
        : '#0B0D10',
    border: colors.borderPrimary,
    borderSubtle: colors.borderSecondary,
    borderStrong: colors.borderSecondary,
    inputBorder: colors.borderSecondary,
    inputFocus: colors.focusRing,
    success: fallbackDark.success,
    successBackground: colors.accentTint,
    warning: fallbackDark.warning,
    warningBackground: colors.accentTint,
    error: '#B42318',
    errorBackground: '#FEE4E2',
    info: fallbackDark.info,
    infoBackground: colors.accentTint,
    selection: colors.accentTint,
    focusRing: colors.focusRing,
    overlay: '#0B0D10',
    shadowColor: '#0B0D10',
  };
}

const LEGACY_COLOR_TO_TOKEN: Partial<Record<keyof DesignColors, ColorTokenKey>> = {
  pageBackground: 'background',
  surfacePrimary: 'surface',
  surfaceSecondary: 'surfaceMuted',
  sectionBackground: 'backgroundSecondary',
  textPrimary: 'textPrimary',
  textSecondary: 'textSecondary',
  textMuted: 'textMuted',
  accentPrimary: 'primary',
  accentSecondary: 'secondary',
  accentHover: 'primaryHover',
  accentTint: 'surfaceMuted',
  borderPrimary: 'border',
  borderSecondary: 'borderSubtle',
  inputBackground: 'surfaceElevated',
  focusRing: 'focusRing',
  headingColor: 'textPrimary',
  linkColor: 'primary',
};

/* -------------------------------------------------------------------------- */
/* Visual style helpers                                                       */
/* -------------------------------------------------------------------------- */

function layoutFromVisualStyle(style: VisualStyleDefinition): DesignLayout {
  return {
    layoutPreset: style.layoutPreset,
    containerWidth: style.containerWidth,
    sectionSpacing: style.sectionSpacing,
    contentSpacing: style.contentSpacing,
    gridColumns: 12,
    gridGap: style.gridGap,
    cardRadius: style.cardRadius,
    buttonRadius: style.buttonRadius,
    inputRadius: style.inputRadius,
    borderWidth: style.borderWidth,
    shadowPreset: style.shadowPreset,
    cardStyle: style.cardStyle,
    buttonStyle: style.buttonStyle,
  };
}

function themePresetFromStyle(style: VisualStyleState): ThemePresetConfig {
  const definition = getVisualStyle(style.id);
  const layout = layoutFromVisualStyle(definition);
  return {
    id: definition.id,
    name: definition.name,
    subtitle: definition.description,
    description: definition.description,
    radiusClass: radiusClassFor(definition.cardRadius),
    buttonRadiusClass: radiusClassFor(definition.buttonRadius),
    headingTracking: '-0.026em',
    borderWidthClass: definition.borderWidth === '0px' ? 'border-0' : 'border',
    surfaceTint:
      definition.surfaceTreatment === 'soft' || definition.surfaceTreatment === 'clay'
        ? 'tinted'
        : definition.surfaceTreatment === 'grid'
          ? 'grid'
          : 'default',
    layout,
    headingWeight: 600,
    bodyWeight: 400,
    headingLineHeight: 1.16,
    bodyLineHeight: 1.62,
  };
}

export function radiusClassFor(radius: string): string {
  const value = parseFloat(radius);
  if (!Number.isFinite(value) || value <= 0) return 'rounded-none';
  if (value <= 3) return 'rounded-sm';
  if (value <= 7) return 'rounded-md';
  if (value <= 11) return 'rounded-lg';
  if (value <= 16) return 'rounded-xl';
  if (value <= 24) return 'rounded-2xl';
  if (value >= 500) return 'rounded-full';
  return 'rounded-3xl';
}

const LEGACY_THEME_IDS = ['architectural-porcelain', 'editorial-sharp', 'soft-atelier', 'structured-grid', 'structured-mono'];
const ALLOWED_THEME_PRESET_IDS = new Set<string>([...VISUAL_STYLE_IDS, ...LEGACY_THEME_IDS, ...Object.keys(LEGACY_THEME_ALIASES)]);

export const THEME_PRESETS_CONFIG: readonly ThemePresetConfig[] = [
  ...LEGACY_THEME_IDS.filter((id) => id !== 'structured-mono').map((legacyId) => {
    const style = getVisualStyle(legacyId);
    const config = themePresetFromStyle(visualStyleStateFrom(style));
    const legacyTypography: Record<string, { weight: number; lh: number; tracking: string }> = {
      'architectural-porcelain': { weight: 600, lh: 1.16, tracking: '-0.028em' },
      'editorial-sharp': { weight: 700, lh: 1.08, tracking: '-0.034em' },
      'soft-atelier': { weight: 600, lh: 1.2, tracking: '-0.02em' },
      'structured-grid': { weight: 700, lh: 1.14, tracking: '-0.024em' },
    };
    const typo = legacyTypography[legacyId]!;
    return {
      ...config,
      id: legacyId,
      headingWeight: typo.weight,
      headingLineHeight: typo.lh,
      headingTracking: typo.tracking,
      layout: {
        ...config.layout,
        layoutPreset:
          legacyId === 'architectural-porcelain'
            ? 'balanced-editorial'
            : legacyId === 'editorial-sharp'
              ? 'sharp-editorial'
              : legacyId === 'soft-atelier'
                ? 'soft-atelier'
                : 'modular-grid',
        cardRadius:
          legacyId === 'architectural-porcelain'
            ? '14px'
            : legacyId === 'editorial-sharp'
              ? '2px'
              : legacyId === 'soft-atelier'
                ? '24px'
                : '6px',
        buttonRadius:
          legacyId === 'architectural-porcelain'
            ? '10px'
            : legacyId === 'editorial-sharp'
              ? '2px'
              : legacyId === 'soft-atelier'
                ? '16px'
                : '6px',
        inputRadius:
          legacyId === 'architectural-porcelain'
            ? '10px'
            : legacyId === 'editorial-sharp'
              ? '2px'
              : legacyId === 'soft-atelier'
                ? '14px'
                : '6px',
        borderWidth: legacyId === 'structured-grid' ? '1.5px' : '1px',
        shadowPreset:
          legacyId === 'architectural-porcelain' || legacyId === 'soft-atelier' ? 'soft' : 'none',
        cardStyle:
          legacyId === 'architectural-porcelain'
            ? 'elevated'
            : legacyId === 'editorial-sharp'
              ? 'outlined'
              : legacyId === 'soft-atelier'
                ? 'soft'
                : 'grid',
        buttonStyle:
          legacyId === 'architectural-porcelain'
            ? 'solid'
            : legacyId === 'editorial-sharp'
              ? 'square'
              : legacyId === 'soft-atelier'
                ? 'pill'
                : 'outlined',
      },
    };
  }),
  ...VISUAL_STYLES.map((style) => themePresetFromStyle(visualStyleStateFrom(style))),
];

export function getThemePresetConfig(id: string): ThemePresetConfig {
  const resolved = resolveVisualStyleId(id) ?? VISUAL_STYLES[0]!.id;
  const legacy = THEME_PRESETS_CONFIG.find((preset) => preset.id === id);
  if (legacy) return legacy;
  const match = THEME_PRESETS_CONFIG.find((preset) => preset.id === resolved);
  return match ?? THEME_PRESETS_CONFIG[0]!;
}

export const PALETTE_PRESETS: readonly PalettePresetConfig[] = CURATED_PALETTE_IDS.map((id) => {
  const def = resolvePalette(id, 'light');
  return {
    id,
    name: def.name,
    description: def.description,
    accentContrast: def.tokens.primaryForeground,
    colors: legacyColorsFromTokens(def.tokens),
    swatches: SWATCH_TOKENS,
  };
});

export function getPalettePreset(id: string): PalettePresetConfig | null {
  if (!isSupportedPaletteId(id)) return null;
  const def = resolvePalette(id, 'light');
  return {
    id,
    name: def.name,
    description: def.description,
    accentContrast: def.tokens.primaryForeground,
    colors: legacyColorsFromTokens(def.tokens),
    swatches: SWATCH_TOKENS,
  };
}

/* -------------------------------------------------------------------------- */
/* Resolving active tokens                                                    */
/* -------------------------------------------------------------------------- */

export function resolveDesignTokens(
  design: Pick<ProjectDesignSystem, 'palette' | 'customPalette' | 'mode'>,
  modeOverride?: DesignMode
): ColorTokens {
  const mode = modeOverride ?? design.mode;
  if (design.customPalette) {
    return design.customPalette[mode];
  }
  const paletteId = isSupportedPaletteId(design.palette.id)
    ? design.palette.id
    : CURATED_PALETTE_IDS[0];
  return resolvePalette(paletteId, mode).tokens;
}

export function resolveDesignPalette(
  design: Pick<ProjectDesignSystem, 'palette' | 'customPalette' | 'mode'>,
  modeOverride?: DesignMode
): PaletteDefinition {
  const mode = modeOverride ?? design.mode;
  const tokens = resolveDesignTokens(design, mode);
  const base =
    design.palette.id === 'custom'
      ? null
      : resolvePalette(
          isSupportedPaletteId(design.palette.id) ? design.palette.id : CURATED_PALETTE_IDS[0],
          mode
        );
  return {
    id: design.palette.id,
    name: design.palette.name,
    description: design.palette.description,
    family: base?.family ?? 'Custom',
    harmony: base?.harmony ?? 'monochromatic',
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

export function contrastWarnings(colors: DesignColors): string[] {
  return tokenContrastWarnings(tokensFromLegacyColors(colors));
}

export function tokenContrastWarnings(tokens: ColorTokens): string[] {
  const issues = validatePaletteContrast(tokens);
  const warnings = issues.map(
    (issue) =>
      `${issue.pair} contrast is ${issue.ratio.toFixed(2)}:1 (recommended ${issue.minimum}:1).`
  );
  const warningAgainstBackground = contrastRatio(tokens.warning, tokens.warningBackground);
  if (warningAgainstBackground < 3) {
    warnings.push(
      `Warning text contrast is ${warningAgainstBackground.toFixed(2)}:1 (recommended 3:1).`
    );
  }
  return warnings;
}

/* -------------------------------------------------------------------------- */
/* Defaults and mutation helpers                                              */
/* -------------------------------------------------------------------------- */

function defaultPaletteMeta(id: string): DesignPaletteMeta {
  const resolved = isSupportedPaletteId(id) ? resolvePalette(id, 'light') : resolvePalette(CURATED_PALETTE_IDS[0], 'light');
  return { id, name: resolved.name, description: resolved.description };
}

export function createDefaultDesignSystem(projectId = ''): ProjectDesignSystem {
  const paletteId = INITIAL_PALETTE_IDS[0] ?? CURATED_PALETTE_IDS[0];
  const palette = resolvePalette(paletteId, 'light');
  const styleDef = getVisualStyle('architectural-minimal');
  const visualStyle = visualStyleStateFrom(styleDef);
  const layout = {
    ...layoutFromVisualStyle(styleDef),
    // Preserve the established default layout for existing projects.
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
  };
  return {
    version: DESIGN_SYSTEM_VERSION,
    projectId,
    mode: 'light',
    palette: {
      id: palette.id,
      name: palette.name,
      description: palette.description,
    },
    customPalette: null,
    typography: {
      ...DEFAULT_TYPOGRAPHY,
      headingFontFamily: 'DM Sans',
      bodyFontFamily: 'Inter',
      pairing: 'recommended',
      button: { ...DEFAULT_TYPOGRAPHY.button },
      nav: { ...DEFAULT_TYPOGRAPHY.nav },
      caption: { ...DEFAULT_TYPOGRAPHY.caption },
      label: { ...DEFAULT_TYPOGRAPHY.label },
    },
    visualStyle: {
      ...visualStyle,
      cardRadius: '14px',
      buttonRadius: '10px',
      inputRadius: '10px',
      shadowIntensity: 'soft',
      surfaceTreatment: 'elevated',
      cardAppearance: 'elevated',
    },
    components: defaultComponentsForStyle({
      ...visualStyle,
      cardRadius: '14px',
      buttonRadius: '10px',
      inputRadius: '10px',
    }),
    themePreset: 'architectural-porcelain',
    colorPalette: palette.id,
    colors: legacyColorsFromTokens(palette.tokens),
    layout,
    updatedAt: new Date(0).toISOString(),
    revision: 0,
  };
}

function withSyncedColors(design: ProjectDesignSystem): ProjectDesignSystem {
  const tokens = resolveDesignTokens(design);
  return {
    ...design,
    colors: legacyColorsFromTokens(tokens),
    colorPalette: design.palette.id,
    typography: { ...design.typography },
    visualStyle: { ...design.visualStyle },
    components: {
      buttons: { ...design.components.buttons },
      cards: { ...design.components.cards },
      inputs: { ...design.components.inputs },
      navigation: { ...design.components.navigation },
      badges: { ...design.components.badges },
    },
    layout: { ...design.layout },
  };
}

export function applyGeneratedPaletteToDesign(
  design: ProjectDesignSystem,
  paletteId: string
): ProjectDesignSystem {
  if (!isSupportedPaletteId(paletteId)) return design;
  const def = resolvePalette(paletteId, design.mode);
  return withSyncedColors({
    ...design,
    palette: { id: def.id, name: def.name, description: def.description },
    customPalette: null,
    colorPalette: def.id,
  });
}

export function applyPalettePresetToDesign(
  design: ProjectDesignSystem,
  paletteId: string
): ProjectDesignSystem {
  return applyGeneratedPaletteToDesign(design, paletteId);
}

export function applyThemePresetToDesign(
  design: ProjectDesignSystem,
  themeId: string
): ProjectDesignSystem {
  const style = getVisualStyle(themeId);
  const config = getThemePresetConfig(themeId);
  const isLegacy = LEGACY_THEME_ALIASES[themeId] !== undefined;
  let state = visualStyleStateFrom(style);
  if (isLegacy) {
    state = {
      ...state,
      cardRadius: config.layout.cardRadius,
      buttonRadius: config.layout.buttonRadius,
      inputRadius: config.layout.inputRadius,
      imageRadius: config.layout.cardRadius,
      borderWidth: config.layout.borderWidth,
      cardAppearance:
        config.layout.cardStyle === 'grid'
          ? 'grid'
          : config.layout.cardStyle === 'outlined'
            ? 'outlined'
            : config.layout.cardStyle === 'soft'
              ? 'soft'
              : 'elevated',
    };
  }
  const typo = isLegacy
    ? {
        headingFontWeight: config.headingWeight,
        headingLineHeight: config.headingLineHeight,
        bodyLineHeight: config.bodyLineHeight,
        headingLetterSpacing: config.headingTracking,
      }
    : null;
  return withSyncedColors({
    ...design,
    themePreset: themeId,
    visualStyle: state,
    components: defaultComponentsForStyle(state),
    layout: isLegacy ? { ...config.layout, gridColumns: design.layout.gridColumns } : layoutFromVisualStyle(style),
    typography: typo
      ? { ...design.typography, ...typo }
      : design.typography,
  });
}

export function applyVisualStyleToDesign(
  design: ProjectDesignSystem,
  styleId: string
): ProjectDesignSystem {
  const style = getVisualStyle(styleId);
  const state = visualStyleStateFrom(style);
  return withSyncedColors({
    ...design,
    themePreset: style.id,
    visualStyle: state,
    components: defaultComponentsForStyle(state),
    layout: { ...layoutFromVisualStyle(style), gridColumns: design.layout.gridColumns },
  });
}

export function applyVisualStylePatch(
  design: ProjectDesignSystem,
  patch: Partial<VisualStyleState>
): ProjectDesignSystem {
  const visualStyle: VisualStyleState = { ...design.visualStyle, ...patch };
  const components: ComponentThemeConfig = {
    ...design.components,
    buttons: {
      ...design.components.buttons,
      ...(patch.buttonRadius !== undefined ? { radius: patch.buttonRadius } : {}),
      ...(patch.borderWidth !== undefined ? { borderWidth: patch.borderWidth } : {}),
      ...(patch.buttonAppearance !== undefined
        ? {
            variant:
              patch.buttonAppearance === 'outlined' || patch.buttonAppearance === 'square'
                ? 'outlined'
                : patch.buttonAppearance === 'soft'
                  ? 'soft'
                  : 'solid',
          }
        : {}),
    },
    cards: {
      ...design.components.cards,
      ...(patch.cardRadius !== undefined ? { radius: patch.cardRadius } : {}),
      ...(patch.borderWidth !== undefined ? { borderWidth: patch.borderWidth } : {}),
    },
    inputs: {
      ...design.components.inputs,
      ...(patch.inputRadius !== undefined ? { radius: patch.inputRadius } : {}),
      ...(patch.borderWidth !== undefined ? { borderWidth: patch.borderWidth } : {}),
    },
  };
  const layout: DesignLayout = {
    ...design.layout,
    ...(patch.containerWidth !== undefined ? { containerWidth: patch.containerWidth } : {}),
    ...(patch.sectionSpacing !== undefined ? { sectionSpacing: patch.sectionSpacing } : {}),
    ...(patch.gridGap !== undefined ? { gridGap: patch.gridGap } : {}),
    ...(patch.cardRadius !== undefined ? { cardRadius: patch.cardRadius } : {}),
    ...(patch.buttonRadius !== undefined ? { buttonRadius: patch.buttonRadius } : {}),
    ...(patch.inputRadius !== undefined ? { inputRadius: patch.inputRadius } : {}),
    ...(patch.borderWidth !== undefined ? { borderWidth: patch.borderWidth } : {}),
  };
  return withSyncedColors({
    ...design,
    visualStyle,
    components,
    layout,
    themePreset: visualStyle.id,
  });
}

export function applyComponentsPatch(
  design: ProjectDesignSystem,
  patch: Partial<{
    buttons: Partial<ComponentThemeConfig['buttons']>;
    cards: Partial<ComponentThemeConfig['cards']>;
    inputs: Partial<ComponentThemeConfig['inputs']>;
    navigation: Partial<ComponentThemeConfig['navigation']>;
    badges: Partial<ComponentThemeConfig['badges']>;
  }>
): ProjectDesignSystem {
  const components: ComponentThemeConfig = {
    buttons: { ...design.components.buttons, ...(patch.buttons ?? {}) },
    cards: { ...design.components.cards, ...(patch.cards ?? {}) },
    inputs: { ...design.components.inputs, ...(patch.inputs ?? {}) },
    navigation: { ...design.components.navigation, ...(patch.navigation ?? {}) },
    badges: { ...design.components.badges, ...(patch.badges ?? {}) },
  };
  const layout: DesignLayout = {
    ...design.layout,
    cardRadius: components.cards.radius,
    buttonRadius: components.buttons.radius,
    inputRadius: components.inputs.radius,
  };
  return withSyncedColors({ ...design, components, layout });
}

export function applyFontCombinationToDesign(
  design: ProjectDesignSystem,
  headingFont: string,
  bodyFont: string
): ProjectDesignSystem {
  const heading = FONT_BY_FAMILY.has(headingFont) ? headingFont : 'DM Sans';
  const body = FONT_BY_FAMILY.has(bodyFont) ? bodyFont : 'Inter';
  const pairing = FONT_PAIRINGS.find(
    (item) => item.headingFont === heading && item.bodyFont === body
  );
  return withSyncedColors({
    ...design,
    typography: {
      ...design.typography,
      headingFontFamily: heading,
      bodyFontFamily: body,
      pairing: pairing?.id ?? 'custom',
    },
  });
}

export function applyTypographyPairingToDesign(
  design: ProjectDesignSystem,
  pairingId: string
): ProjectDesignSystem {
  const pairing = getFontPairing(pairingId);
  if (!pairing) return design;
  return withSyncedColors({
    ...design,
    typography: {
      ...design.typography,
      headingFontFamily: pairing.headingFont,
      bodyFontFamily: pairing.bodyFont,
      headingFontWeight: pairing.headingWeight,
      bodyFontWeight: pairing.bodyWeight,
      headingLetterSpacing: pairing.headingLetterSpacing,
      bodyLetterSpacing: design.typography.bodyLetterSpacing,
      headingLineHeight: pairing.headingLineHeight,
      bodyLineHeight: pairing.bodyLineHeight,
      headingSizeScale: pairing.headingSizeScale,
      bodySize: pairing.bodySize,
      pairing: pairing.id,
    },
  });
}

export function setDesignMode(
  design: ProjectDesignSystem,
  mode: DesignMode
): ProjectDesignSystem {
  return withSyncedColors({ ...design, mode });
}

export function withCustomColorToken(
  design: ProjectDesignSystem,
  tokenKey: ColorTokenKey,
  value: string,
  mode: DesignMode = design.mode
): ProjectDesignSystem {
  const normalized = normalizeHexColor(value);
  if (!normalized) return design;
  const lightBase = design.customPalette?.light ?? resolveDesignTokens(design, 'light');
  const darkBase = design.customPalette?.dark ?? resolveDesignTokens(design, 'dark');
  const nextLight = { ...lightBase };
  const nextDark = { ...darkBase };
  if (mode === 'light') nextLight[tokenKey] = normalized;
  else nextDark[tokenKey] = normalized;
  return withSyncedColors({
    ...design,
    palette: {
      id: 'custom',
      name: 'Custom Palette',
      description: 'Custom semantic colors applied across the website',
    },
    customPalette: { light: nextLight, dark: nextDark },
    colorPalette: 'custom',
  });
}

export function withCustomLegacyColor(
  design: ProjectDesignSystem,
  legacyKey: keyof DesignColors,
  value: string
): ProjectDesignSystem {
  const normalized = normalizeHexColor(value);
  if (!normalized) return design;
  const tokenKey = LEGACY_COLOR_TO_TOKEN[legacyKey];
  if (!tokenKey) return design;
  let next = withCustomColorToken(design, tokenKey, normalized, design.mode);
  // Keep a few legacy aliases in sync.
  if (legacyKey === 'headingColor' && tokenKey !== 'textPrimary') {
    next = withCustomColorToken(next, 'textPrimary', normalized, design.mode);
  }
  if (legacyKey === 'linkColor' && tokenKey !== 'primary') {
    next = withCustomColorToken(next, 'primary', normalized, design.mode);
  }
  return next;
}

/* -------------------------------------------------------------------------- */
/* Font collection and CSS                                                    */
/* -------------------------------------------------------------------------- */

const ALLOWED_WEIGHTS = new Set([300, 400, 500, 600, 700, 800]);
const SAFE_CSS_VALUE = /^(?:0|[0-9]+(?:\.[0-9]+)?)(?:px|rem|em|%|vw|vh)?$/;
const SAFE_LETTER_SPACING = /^-?(?:0|[0-9]+(?:\.[0-9]+)?)(?:em|px|rem)$/;
const TEXT_TRANSFORMS: readonly TextTransformOption[] = ['none', 'uppercase', 'lowercase', 'capitalize'];

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function collectDesignFonts(design: ProjectDesignSystem): Array<{ family: string; weights: number[] }> {
  const t = design.typography;
  const specs: Array<{ family: string; weights: number[] }> = [
    { family: t.headingFontFamily, weights: [t.headingFontWeight, 600, 700] },
    { family: t.bodyFontFamily, weights: [t.bodyFontWeight, 400, 500, 600] },
  ];
  for (const role of [t.button, t.nav, t.caption, t.label]) {
    if (role && role.fontFamily !== 'inherit' && FONT_BY_FAMILY.has(role.fontFamily)) {
      specs.push({ family: role.fontFamily, weights: [role.fontWeight] });
    }
  }
  return specs;
}

export function buildGoogleFontsLinkTag(design: ProjectDesignSystem): string {
  const url = loadGoogleFontsStylesheet(collectDesignFonts(design));
  if (!url) return '';
  return `<link rel="stylesheet" href="${url}" data-mavly-fonts="true">`;
}

function kebab(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function shadowFor(intensity: string, rgb: string): string {
  switch (intensity) {
    case 'none':
      return 'none';
    case 'strong':
      return `0 24px 60px rgba(${rgb}, 0.18)`;
    case 'medium':
      return `0 16px 40px rgba(${rgb}, 0.12)`;
    case 'subtle':
      return `0 2px 10px rgba(${rgb}, 0.06)`;
    case 'soft':
    default:
      return `0 10px 30px rgba(${rgb}, 0.08)`;
  }
}

export function buildDesignSystemCss(design: ProjectDesignSystem): string {
  const tokens = resolveDesignTokens(design);
  const c = design.colors;
  const t = design.typography;
  const l = design.layout;
  const vs = design.visualStyle;
  const comp = design.components;
  const headingFont = fontStack(t.headingFontFamily);
  const bodyFont = fontStack(t.bodyFontFamily);
  const roleFont = (role: TypographyRoleConfig) =>
    role.fontFamily === 'inherit' ? bodyFont : fontStack(role.fontFamily);
  const fontUrl = loadGoogleFontsStylesheet(collectDesignFonts(design));
  const shadowRgb = hexToRgbString(tokens.shadowColor);
  const surfaceRgb = hexToRgbString(tokens.surface);
  const shadow = shadowFor(vs.shadowIntensity, shadowRgb);
  const cardShadow =
    vs.cardAppearance === 'brutal'
      ? `4px 4px 0 ${tokens.borderStrong}`
      : vs.cardAppearance === 'clay'
        ? `0 10px 24px rgba(${shadowRgb}, 0.16), inset 0 -4px 10px rgba(${shadowRgb}, 0.08), inset 0 4px 10px rgba(255,255,255,0.5)`
        : vs.cardAppearance === 'glass'
          ? `0 12px 40px rgba(${shadowRgb}, 0.12)`
          : comp.cards.shadow
            ? shadow
            : 'none';
  const glassSurface = `rgba(${surfaceRgb}, 0.72)`;
  const overlayColor = `rgba(${hexToRgbString(tokens.overlay)}, 0.56)`;
  const transitionMs =
    vs.transitionBehavior === 'none'
      ? '0ms'
      : vs.transitionBehavior === 'fast'
        ? '120ms'
        : vs.transitionBehavior === 'smooth'
          ? '320ms'
          : '200ms';
  const hoverTransform =
    vs.hoverBehavior === 'lift'
      ? 'translateY(-2px)'
      : vs.hoverBehavior === 'scale'
        ? 'scale(1.02)'
        : 'none';
  const focusStyle =
    vs.focusBehavior === 'outline'
      ? `outline: 2px solid ${tokens.focusRing} !important; outline-offset: 2px !important;`
      : vs.focusBehavior === 'underline'
        ? `outline: none !important; text-decoration: underline !important; text-underline-offset: 3px;`
        : vs.focusBehavior === 'offset-ring'
          ? `outline: 3px solid ${tokens.focusRing} !important; outline-offset: 4px !important;`
          : `outline: 2px solid ${tokens.focusRing} !important; outline-offset: 2px !important;`;
  const importLine = fontUrl ? `@import url('${fontUrl}');\n` : '';

  const tokenVariables = COLOR_TOKEN_KEYS.map(
    (key) => `  --mavly-color-${kebab(key)}: ${tokens[key]};`
  ).join('\n');

  return `${importLine}/* mavly-design-system:${design.revision}:${design.projectId} */
:root {
${tokenVariables}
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

  --mavly-surface-glass: ${glassSurface};
  --mavly-overlay-color: ${overlayColor};
  --mavly-shadow-rgb: ${shadowRgb};
  --mavly-mode: ${design.mode};

  --mavly-font-heading: ${headingFont};
  --mavly-font-body: ${bodyFont};
  --mavly-font-button: ${roleFont(t.button)};
  --mavly-font-nav: ${roleFont(t.nav)};
  --mavly-font-caption: ${roleFont(t.caption)};
  --mavly-font-label: ${roleFont(t.label)};
  --mavly-heading-weight: ${t.headingFontWeight};
  --mavly-body-weight: ${t.bodyFontWeight};
  --mavly-heading-line-height: ${t.headingLineHeight};
  --mavly-body-line-height: ${t.bodyLineHeight};
  --mavly-heading-letter-spacing: ${t.headingLetterSpacing};
  --mavly-body-letter-spacing: ${t.bodyLetterSpacing};
  --mavly-heading-scale: ${t.headingSizeScale};
  --mavly-body-size: ${t.bodySize}px;
  --mavly-button-weight: ${t.button.fontWeight};
  --mavly-button-size: ${t.button.fontSize};
  --mavly-button-tracking: ${t.button.letterSpacing};
  --mavly-button-transform: ${t.button.textTransform};
  --mavly-nav-weight: ${t.nav.fontWeight};
  --mavly-nav-size: ${t.nav.fontSize};
  --mavly-nav-tracking: ${t.nav.letterSpacing};
  --mavly-nav-transform: ${t.nav.textTransform};
  --mavly-caption-weight: ${t.caption.fontWeight};
  --mavly-caption-size: ${t.caption.fontSize};
  --mavly-caption-tracking: ${t.caption.letterSpacing};
  --mavly-caption-transform: ${t.caption.textTransform};
  --mavly-label-weight: ${t.label.fontWeight};
  --mavly-label-size: ${t.label.fontSize};
  --mavly-label-tracking: ${t.label.letterSpacing};
  --mavly-label-transform: ${t.label.textTransform};

  --mavly-container-width: ${vs.containerWidth || l.containerWidth};
  --mavly-section-spacing: ${vs.sectionSpacing || l.sectionSpacing};
  --mavly-content-spacing: ${l.contentSpacing};
  --mavly-grid-gap: ${vs.gridGap || l.gridGap};
  --mavly-card-radius: ${comp.cards.radius || vs.cardRadius || l.cardRadius};
  --mavly-button-radius: ${comp.buttons.radius || vs.buttonRadius || l.buttonRadius};
  --mavly-input-radius: ${comp.inputs.radius || vs.inputRadius || l.inputRadius};
  --mavly-image-radius: ${vs.imageRadius};
  --mavly-border-width: ${vs.borderWidth || l.borderWidth};
  --mavly-card-border-width: ${comp.cards.borderWidth || vs.borderWidth};
  --mavly-button-border-width: ${comp.buttons.borderWidth || vs.borderWidth};
  --mavly-input-border-width: ${comp.inputs.borderWidth || vs.borderWidth};
  --mavly-shadow: ${shadow};
  --mavly-card-shadow: ${cardShadow};
  --mavly-overlay-shadow: ${vs.modalAppearance === 'flat' ? 'none' : shadow};
  --mavly-transition: ${transitionMs};
  --mavly-hover-transform: ${hoverTransform};
  --mavly-card-style: ${l.cardStyle};
  --mavly-button-style: ${l.buttonStyle};
  --mavly-surface-treatment: ${vs.surfaceTreatment};
  --mavly-card-padding: ${comp.cards.padding};
  --mavly-button-padding-x: ${comp.buttons.paddingX};
  --mavly-button-padding-y: ${comp.buttons.paddingY};
  --mavly-button-font-weight: ${comp.buttons.fontWeight};
  --mavly-input-padding-x: ${comp.inputs.paddingX};
  --mavly-input-padding-y: ${comp.inputs.paddingY};
  --mavly-nav-height: ${comp.navigation.height};
  --mavly-badge-radius: ${comp.badges.radius};
  --mavly-badge-weight: ${comp.badges.fontWeight};
  --mavly-badge-transform: ${comp.badges.textTransform};

  /* Common framework aliases */
  --background: ${tokens.background};
  --foreground: ${tokens.textPrimary};
  --card: ${tokens.surface};
  --card-foreground: ${tokens.textPrimary};
  --popover: ${tokens.surfaceElevated};
  --popover-foreground: ${tokens.textPrimary};
  --primary: ${tokens.primary};
  --primary-foreground: ${tokens.primaryForeground};
  --secondary: ${tokens.secondary};
  --secondary-foreground: ${tokens.textInverse};
  --muted: ${tokens.surfaceMuted};
  --muted-foreground: ${tokens.textMuted};
  --accent: ${tokens.accent};
  --accent-foreground: ${tokens.accentForeground};
  --destructive: ${tokens.error};
  --border: ${tokens.border};
  --input: ${tokens.inputBorder};
  --ring: ${tokens.focusRing};
  --radius: var(--mavly-card-radius);
  color-scheme: ${design.mode};
}

html, body {
  background-color: var(--mavly-color-background) !important;
  color: var(--mavly-color-text-primary) !important;
  font-family: var(--mavly-font-body) !important;
  font-weight: var(--mavly-body-weight) !important;
  font-size: var(--mavly-body-size) !important;
  line-height: var(--mavly-body-line-height) !important;
  letter-spacing: var(--mavly-body-letter-spacing) !important;
  transition: background-color var(--mavly-transition), color var(--mavly-transition);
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
h1 { font-size: calc(2.5rem * var(--mavly-heading-scale)) !important; }
h2 { font-size: calc(1.9rem * var(--mavly-heading-scale)) !important; }
h3 { font-size: calc(1.4rem * var(--mavly-heading-scale)) !important; }
h4 { font-size: calc(1.15rem * var(--mavly-heading-scale)) !important; }

a { color: var(--mavly-color-link); transition: color var(--mavly-transition); }
a:hover { color: var(--mavly-color-primary-hover); }
p, li, td, th, label, blockquote, figcaption { color: var(--mavly-color-text-primary); }
small, .muted, [class*="muted"], [class*="secondary-text"], [class*="text-gray"], [class*="text-slate"] { color: var(--mavly-color-text-muted) !important; }

header, nav, [role="navigation"] {
  background-color: var(--mavly-color-surface) !important;
  border-color: var(--mavly-color-border) !important;
  min-height: var(--mavly-nav-height);
  transition: background-color var(--mavly-transition), border-color var(--mavly-transition);
}
${vs.navAppearance === 'glass' ? `header, nav, [role="navigation"] { background-color: var(--mavly-surface-glass) !important; backdrop-filter: blur(18px); }` : ''}
${vs.navAppearance === 'minimal' ? `header, nav, [role="navigation"] { background-color: transparent !important; box-shadow: none; }` : ''}
footer { background-color: var(--mavly-color-background-secondary) !important; border-color: var(--mavly-color-border) !important; color: var(--mavly-color-text-primary) !important; }
section { background-color: var(--mavly-color-background) !important; }
section:nth-of-type(even) { background-color: var(--mavly-color-background-secondary) !important; }
section[class*="hero"], [class*="hero-section"], [class*="hero-banner"] {
  background-color: var(--mavly-color-section-background) !important;
  color: var(--mavly-color-text-primary) !important;
}
section:not(.hero):not([class*="hero"]) {
  padding-top: var(--mavly-section-spacing) !important;
  padding-bottom: var(--mavly-section-spacing) !important;
}
article, [class*="card"], [class*="panel"], [class*="box"], [class*="tile"] {
  border-radius: var(--mavly-card-radius) !important;
  border-color: var(--mavly-color-border) !important;
  border-width: var(--mavly-card-border-width) !important;
  box-shadow: var(--mavly-card-shadow);
  transition: transform var(--mavly-transition), box-shadow var(--mavly-transition), border-color var(--mavly-transition);
}
article:hover, [class*="card"]:hover, [class*="panel"]:hover, [class*="box"]:hover, [class*="tile"]:hover {
  transform: var(--mavly-hover-transform);
}
[class*="card"]:not([class*="accent"]):not([class*="primary"]) { background-color: ${vs.cardAppearance === 'glass' ? 'var(--mavly-surface-glass)' : 'var(--mavly-color-surface)'} !important; backdrop-filter: ${vs.cardAppearance === 'glass' ? 'blur(18px)' : 'none'}; }
${vs.cardAppearance === 'brutal' ? `article, [class*="card"], [class*="panel"], [class*="box"], [class*="tile"] { border-style: solid; border-width: max(2px, var(--mavly-card-border-width)) !important; }` : ''}
${vs.surfaceTreatment === 'neumorphic' ? `article, [class*="card"], [class*="panel"], [class*="box"], [class*="tile"] { box-shadow: 8px 8px 20px rgba(var(--mavly-shadow-rgb), 0.12), -8px -8px 20px rgba(255, 255, 255, 0.55); }` : ''}
[class*="pricing"], [class*="price-card"], [class*="plan-card"] {
  color: var(--mavly-color-text-primary) !important;
  font-family: var(--mavly-font-body) !important;
}
[class*="price"] [class*="amount"], [class*="pricing"] [class*="price"], [class*="plan-price"] {
  color: var(--mavly-color-heading) !important;
  font-family: var(--mavly-font-heading) !important;
}
[class*="pricing"] [class*="featured"], [class*="plan-card"][class*="featured"], [class*="price-card"][class*="popular"] {
  border-color: var(--mavly-color-primary) !important;
}

button, [role="button"], input[type="submit"], input[type="button"], .btn, [class*="button"], [class*="btn"] {
  border-radius: var(--mavly-button-radius) !important;
  border-width: var(--mavly-button-border-width) !important;
  border-color: var(--mavly-color-border) !important;
  font-family: var(--mavly-font-button) !important;
  font-weight: var(--mavly-button-font-weight) !important;
  font-size: var(--mavly-button-size) !important;
  letter-spacing: var(--mavly-button-tracking) !important;
  text-transform: var(--mavly-button-transform) !important;
  transition: background-color var(--mavly-transition), color var(--mavly-transition), border-color var(--mavly-transition), transform var(--mavly-transition), box-shadow var(--mavly-transition);
}
button:hover, [role="button"]:hover, .btn:hover, [class*="button"]:hover, [class*="btn"]:hover {
  border-color: var(--mavly-color-primary) !important;
  transform: var(--mavly-hover-transform);
}
a[class*="bg-"], button[class*="bg-"], [class*="btn-primary"], [class*="button-primary"] {
  background-color: var(--mavly-color-primary) !important;
  color: var(--mavly-color-primary-foreground) !important;
  border-color: var(--mavly-color-primary) !important;
}
a[class*="bg-"]:hover, button[class*="bg-"]:hover, [class*="btn-primary"]:hover, [class*="button-primary"]:hover {
  background-color: var(--mavly-color-primary-hover) !important;
}
${comp.buttons.variant === 'outlined' ? `[class*="btn-primary"], [class*="button-primary"] { background-color: transparent !important; color: var(--mavly-color-primary) !important; }` : ''}
${comp.buttons.variant === 'soft' ? `[class*="btn-primary"], [class*="button-primary"] { background-color: var(--mavly-color-surface-muted) !important; color: var(--mavly-color-primary) !important; }` : ''}
${comp.buttons.uppercase ? `button, [role="button"], .btn, [class*="button"] { text-transform: uppercase !important; }` : ''}

input, textarea, select, [role="textbox"], [role="combobox"] {
  background-color: ${comp.inputs.variant === 'filled' ? 'var(--mavly-color-surface-muted)' : comp.inputs.variant === 'soft' ? 'var(--mavly-color-surface-muted)' : 'var(--mavly-color-surface-elevated)'} !important;
  color: var(--mavly-color-text-primary) !important;
  border-color: ${comp.inputs.variant === 'underline' ? 'transparent' : 'var(--mavly-color-input-border)'} !important;
  border-radius: var(--mavly-input-radius) !important;
  border-width: var(--mavly-input-border-width) !important;
  padding-left: var(--mavly-input-padding-x) !important;
  padding-top: var(--mavly-input-padding-y) !important;
  padding-bottom: var(--mavly-input-padding-y) !important;
  font-family: var(--mavly-font-body) !important;
  transition: border-color var(--mavly-transition), box-shadow var(--mavly-transition), background-color var(--mavly-transition);
}
${comp.inputs.variant === 'underline' ? `input, textarea, select { border-bottom-width: max(1px, var(--mavly-input-border-width)) !important; border-bottom-color: var(--mavly-color-input-border) !important; }` : ''}
input:focus, textarea:focus, select:focus, button:focus-visible, a:focus-visible, [tabindex]:focus-visible {
  ${focusStyle}
}
form, [class*="form-"], [class*="form_"], [class*="contact-form"] {
  color: var(--mavly-color-text-primary) !important;
  font-family: var(--mavly-font-body) !important;
}
form label, [class*="form-group"] label, [class*="form-field"] label {
  color: var(--mavly-color-text-secondary) !important;
  font-family: var(--mavly-font-label) !important;
  font-size: var(--mavly-label-size) !important;
  font-weight: var(--mavly-label-weight) !important;
  letter-spacing: var(--mavly-label-tracking) !important;
  text-transform: var(--mavly-label-transform) !important;
}
form [role="alert"], [class*="form-"] [role="alert"], [class*="form-error"] {
  color: var(--mavly-color-error) !important;
  font-family: var(--mavly-font-caption) !important;
  font-size: var(--mavly-caption-size) !important;
}
select option { background-color: var(--mavly-color-surface-elevated) !important; color: var(--mavly-color-text-primary) !important; }
input::placeholder, textarea::placeholder { color: var(--mavly-color-text-muted) !important; }
input:disabled, textarea:disabled, select:disabled, button:disabled { opacity: 0.55; cursor: not-allowed; }

::backdrop, [class*="backdrop"], [class*="overlay"] {
  background-color: var(--mavly-overlay-color) !important;
}
[role="dialog"], dialog, [class*="modal"], [class*="dialog"] {
  background-color: ${vs.modalAppearance === 'glass' ? 'var(--mavly-surface-glass)' : 'var(--mavly-color-surface-elevated)'} !important;
  color: var(--mavly-color-text-primary) !important;
  border-radius: var(--mavly-card-radius) !important;
  border-color: var(--mavly-color-border) !important;
  box-shadow: var(--mavly-overlay-shadow);
  backdrop-filter: ${vs.modalAppearance === 'glass' ? 'blur(22px)' : 'none'};
}
[role="menu"], [role="listbox"], [class*="dropdown"], [class*="popover"] {
  background-color: ${vs.dropdownAppearance === 'glass' ? 'var(--mavly-surface-glass)' : 'var(--mavly-color-surface-elevated)'} !important;
  color: var(--mavly-color-text-primary) !important;
  border-radius: var(--mavly-card-radius) !important;
  border-color: var(--mavly-color-border) !important;
  box-shadow: var(--mavly-overlay-shadow);
}
[role="tooltip"] { background-color: var(--mavly-color-text-primary) !important; color: var(--mavly-color-text-inverse) !important; border-radius: var(--mavly-button-radius) !important; }

[class*="badge"], [class*="tag"], [class*="chip"], [class*="pill"] {
  border-radius: var(--mavly-badge-radius) !important;
  font-weight: var(--mavly-badge-weight) !important;
  text-transform: var(--mavly-badge-transform) !important;
  border-color: var(--mavly-color-border-subtle) !important;
}
[class*="badge"], [class*="tag"], [class*="chip"], [class*="pill"] {
  background-color: var(--mavly-color-surface-muted) !important;
  color: var(--mavly-color-text-secondary) !important;
}
[role="alert"], [class*="alert"], [class*="error"] {
  background-color: var(--mavly-color-error-background) !important;
  color: var(--mavly-color-error) !important;
  border-color: var(--mavly-color-error) !important;
  border-radius: var(--mavly-card-radius) !important;
}
[class*="success"] { color: var(--mavly-color-success) !important; }
[class*="warning"] { color: var(--mavly-color-warning) !important; }
[role="status"], [class*="toast"], [class*="notification"], [class*="snackbar"] {
  background-color: var(--mavly-color-surface-elevated) !important;
  color: var(--mavly-color-text-primary) !important;
  border-color: var(--mavly-color-border) !important;
  border-radius: var(--mavly-card-radius) !important;
  box-shadow: var(--mavly-overlay-shadow);
  font-family: var(--mavly-font-body) !important;
}
[class*="toast"][class*="success"], [class*="notification"][class*="success"], [class*="alert"][class*="success"] {
  background-color: var(--mavly-color-success-background) !important;
  color: var(--mavly-color-success) !important;
  border-color: var(--mavly-color-success) !important;
}
[class*="toast"][class*="warning"], [class*="notification"][class*="warning"], [class*="alert"][class*="warning"] {
  background-color: var(--mavly-color-warning-background) !important;
  color: var(--mavly-color-warning) !important;
  border-color: var(--mavly-color-warning) !important;
}

hr, [role="separator"] { border-color: var(--mavly-color-border) !important; }
table { background-color: var(--mavly-color-surface) !important; color: var(--mavly-color-text-primary) !important; border-color: var(--mavly-color-border) !important; border-radius: var(--mavly-card-radius); }
thead, th { background-color: var(--mavly-color-surface-muted) !important; color: var(--mavly-color-heading) !important; font-family: var(--mavly-font-label) !important; }
td, th { border-color: var(--mavly-color-border) !important; color: var(--mavly-color-text-primary) !important; }
tbody tr:nth-child(even) { background-color: var(--mavly-color-background-secondary) !important; }
::selection { background: var(--mavly-color-selection); color: var(--mavly-color-text-primary); }
img, video, [class*="image"], [class*="gallery"] img { border-radius: var(--mavly-image-radius); }

section, main > div, [class*="container"] {
  --section-gap: var(--mavly-section-spacing);
}
[class*="container"], .container { max-width: var(--mavly-container-width) !important; }
[class*="grid"] { gap: var(--mavly-grid-gap) !important; }

html { scroll-behavior: smooth; }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; }
}
`;
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

interface ParseOptions {
  projectId: string;
  revision?: number;
  fallback?: ProjectDesignSystem;
}

type ParseResult =
  | { ok: true; value: ProjectDesignSystem }
  | { ok: false; errors: string[] };

function parseLegacyColors(
  rawColors: Record<string, unknown>,
  fallback: DesignColors,
  errors: string[],
  requireAll: boolean
): DesignColors {
  const colors = {} as DesignColors;
  for (const key of Object.keys(fallback) as Array<keyof DesignColors>) {
    if (rawColors[key] === undefined) {
      if (requireAll) errors.push(`colors.${key} must be a valid HEX color.`);
      colors[key] = fallback[key];
      continue;
    }
    const normalized = normalizeHexColor(rawColors[key]);
    if (!normalized) {
      errors.push(`colors.${key} must be a valid HEX color.`);
      colors[key] = fallback[key];
    } else {
      colors[key] = normalized;
    }
  }
  return colors;
}

function parseTypography(
  raw: unknown,
  fallback: DesignTypography,
  errors: string[]
): DesignTypography {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const headingFont = asString(record.headingFontFamily) ?? fallback.headingFontFamily;
  const bodyFont = asString(record.bodyFontFamily) ?? fallback.bodyFontFamily;
  if (!FONT_BY_FAMILY.has(headingFont)) errors.push('Unsupported heading font.');
  if (!FONT_BY_FAMILY.has(bodyFont)) errors.push('Unsupported body font.');
  const headingInfo = FONT_BY_FAMILY.get(headingFont) ?? FONT_BY_FAMILY.get(fallback.headingFontFamily)!;
  const bodyInfo = FONT_BY_FAMILY.get(bodyFont) ?? FONT_BY_FAMILY.get(fallback.bodyFontFamily)!;

  const readWeight = (value: unknown, allowed: number[], fieldName: string): number => {
    const num = asNumber(value);
    if (num === null || !ALLOWED_WEIGHTS.has(num) || !allowed.includes(num)) {
      if (value !== undefined) errors.push(`typography.${fieldName} is not supported by the selected font.`);
      const fallbackValue = fallback[fieldName as 'headingFontWeight' | 'bodyFontWeight'];
      return allowed.includes(fallbackValue) ? fallbackValue : allowed[0]!;
    }
    return num;
  };
  const readLineHeight = (value: unknown, fieldName: string): number => {
    const num = asNumber(value);
    if (num === null || num < 0.9 || num > 2.4) {
      if (value !== undefined) errors.push(`typography.${fieldName} must be between 0.9 and 2.4.`);
      return fallback[fieldName as 'headingLineHeight' | 'bodyLineHeight'];
    }
    return num;
  };
  const readSpacing = (value: unknown, fieldName: string): string => {
    const str = asString(value);
    if (!str || !SAFE_LETTER_SPACING.test(str) || str.length > 16) {
      if (value !== undefined) errors.push(`typography.${fieldName} must be a valid letter spacing.`);
      return fallback[fieldName as 'headingLetterSpacing' | 'bodyLetterSpacing'];
    }
    return str;
  };

  const pairingRaw = asString(record.pairing);
  let pairing = fallback.pairing;
  if (pairingRaw) {
    if (pairingRaw === 'custom' || getFontPairing(pairingRaw)) pairing = pairingRaw;
    else errors.push('Unknown typography pairing.');
  } else {
    const matched = FONT_PAIRINGS.find(
      (item) => item.headingFont === headingInfo.family && item.bodyFont === bodyInfo.family
    );
    pairing = matched?.id ?? 'custom';
  }

  const readScale = (value: unknown, field: string, fallbackValue: number, min: number, max: number): number => {
    const num = asNumber(value);
    if (num === null || num < min || num > max) {
      if (value !== undefined) errors.push(`typography.${field} is out of range.`);
      return fallbackValue;
    }
    return num;
  };

  const readRole = (rawRole: unknown, fallbackRole: TypographyRoleConfig, field: string): TypographyRoleConfig => {
    const role = rawRole && typeof rawRole === 'object' ? (rawRole as Record<string, unknown>) : {};
    let fontFamily = fallbackRole.fontFamily;
    if (role.fontFamily !== undefined) {
      const value = asString(role.fontFamily);
      if (value === 'inherit' || (value && FONT_BY_FAMILY.has(value))) fontFamily = value!;
      else errors.push(`typography.${field}.fontFamily is not supported.`);
    }
    let fontWeight = fallbackRole.fontWeight;
    if (role.fontWeight !== undefined) {
      const num = asNumber(role.fontWeight);
      if (num !== null && ALLOWED_WEIGHTS.has(num)) fontWeight = num;
      else errors.push(`typography.${field}.fontWeight is not supported.`);
    }
    let fontSize = fallbackRole.fontSize;
    if (role.fontSize !== undefined) {
      const value = asString(role.fontSize);
      if (value && SAFE_CSS_VALUE.test(value) && value.length <= 12) fontSize = value;
      else errors.push(`typography.${field}.fontSize must be a safe CSS size.`);
    }
    let letterSpacing = fallbackRole.letterSpacing;
    if (role.letterSpacing !== undefined) {
      const value = asString(role.letterSpacing);
      if (value && SAFE_LETTER_SPACING.test(value)) letterSpacing = value;
      else errors.push(`typography.${field}.letterSpacing must be a valid letter spacing.`);
    }
    let textTransform = fallbackRole.textTransform;
    if (role.textTransform !== undefined) {
      const value = asString(role.textTransform) as TextTransformOption | null;
      if (value && TEXT_TRANSFORMS.includes(value)) textTransform = value;
      else errors.push(`typography.${field}.textTransform is not supported.`);
    }
    return { fontFamily, fontWeight, fontSize, letterSpacing, textTransform };
  };

  return {
    headingFontFamily: headingInfo.family,
    bodyFontFamily: bodyInfo.family,
    headingFontWeight: readWeight(record.headingFontWeight, headingInfo.weights, 'headingFontWeight'),
    bodyFontWeight: readWeight(record.bodyFontWeight, bodyInfo.weights, 'bodyFontWeight'),
    headingLineHeight: readLineHeight(record.headingLineHeight, 'headingLineHeight'),
    bodyLineHeight: readLineHeight(record.bodyLineHeight, 'bodyLineHeight'),
    headingLetterSpacing: readSpacing(record.headingLetterSpacing, 'headingLetterSpacing'),
    bodyLetterSpacing: readSpacing(record.bodyLetterSpacing, 'bodyLetterSpacing'),
    pairing,
    headingSizeScale: readScale(record.headingSizeScale, 'headingSizeScale', fallback.headingSizeScale, 0.8, 1.4),
    bodySize: readScale(record.bodySize, 'bodySize', fallback.bodySize, 12, 24),
    button: readRole(record.button, fallback.button, 'button'),
    nav: readRole(record.nav, fallback.nav, 'nav'),
    caption: readRole(record.caption, fallback.caption, 'caption'),
    label: readRole(record.label, fallback.label, 'label'),
  };
}

const SHADOW_INTENSITIES: ReadonlyArray<VisualStyleState['shadowIntensity']> = ['none', 'subtle', 'soft', 'medium', 'strong'];
const SURFACE_TREATMENTS: ReadonlyArray<SurfaceTreatment> = ['flat', 'outlined', 'elevated', 'soft', 'grid', 'glass', 'neumorphic', 'clay', 'brutal'];
const CARD_APPEARANCES: ReadonlyArray<CardAppearance> = ['elevated', 'outlined', 'soft', 'grid', 'flat', 'glass', 'clay', 'brutal'];
const BUTTON_APPEARANCES: ReadonlyArray<VisualStyleState['buttonAppearance']> = ['solid', 'outlined', 'square', 'pill', 'rounded', 'soft'];
const INPUT_APPEARANCES: ReadonlyArray<InputAppearance> = ['outlined', 'filled', 'soft', 'underline', 'brutal'];
const OVERLAY_APPEARANCES: ReadonlyArray<OverlayAppearance> = ['elevated', 'flat', 'glass', 'brutal', 'outlined'];
const NAV_APPEARANCES: ReadonlyArray<NavAppearance> = ['minimal', 'solid', 'floating', 'glass', 'bordered'];
const HOVER_BEHAVIORS: ReadonlyArray<HoverBehavior> = ['subtle', 'lift', 'scale', 'underline', 'none', 'glow'];
const FOCUS_BEHAVIORS: ReadonlyArray<VisualStyleState['focusBehavior']> = ['ring', 'outline', 'underline', 'offset-ring'];
const TRANSITION_BEHAVIORS: ReadonlyArray<TransitionBehavior> = ['none', 'fast', 'balanced', 'smooth'];

function parseVisualStyle(
  raw: unknown,
  fallback: VisualStyleState,
  errors: string[]
): VisualStyleState {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  let base = fallback;
  const rawId = asString(record.id);
  if (rawId) {
    const resolved = resolveVisualStyleId(rawId);
    if (!resolved) {
      errors.push('Unknown visual style.');
    } else {
      base = visualStyleStateFrom(getVisualStyle(resolved));
    }
  }
  const readEnum = <T extends string>(value: unknown, allowed: ReadonlyArray<T>, fallbackValue: T, field: string): T => {
    if (value === undefined) return fallbackValue;
    const str = asString(value) as T | null;
    if (!str || !allowed.includes(str)) {
      errors.push(`visualStyle.${field} is not supported.`);
      return fallbackValue;
    }
    return str;
  };
  const readSize = (value: unknown, fallbackValue: string, field: string): string => {
    if (value === undefined) return fallbackValue;
    const str = asString(value);
    if (!str || !SAFE_CSS_VALUE.test(str) || str.length > 12) {
      errors.push(`visualStyle.${field} must be a safe CSS size.`);
      return fallbackValue;
    }
    return str;
  };
  return {
    id: base.id,
    name: base.name,
    cardRadius: readSize(record.cardRadius, base.cardRadius, 'cardRadius'),
    buttonRadius: readSize(record.buttonRadius, base.buttonRadius, 'buttonRadius'),
    inputRadius: readSize(record.inputRadius, base.inputRadius, 'inputRadius'),
    imageRadius: readSize(record.imageRadius, base.imageRadius, 'imageRadius'),
    borderWidth: readSize(record.borderWidth, base.borderWidth, 'borderWidth'),
    shadowIntensity: readEnum(record.shadowIntensity, SHADOW_INTENSITIES, base.shadowIntensity, 'shadowIntensity'),
    surfaceTreatment: readEnum(record.surfaceTreatment, SURFACE_TREATMENTS, base.surfaceTreatment, 'surfaceTreatment'),
    cardAppearance: readEnum(record.cardAppearance, CARD_APPEARANCES, base.cardAppearance, 'cardAppearance'),
    buttonAppearance: readEnum(record.buttonAppearance, BUTTON_APPEARANCES, base.buttonAppearance, 'buttonAppearance'),
    inputAppearance: readEnum(record.inputAppearance, INPUT_APPEARANCES, base.inputAppearance, 'inputAppearance'),
    sectionSpacing: readSize(record.sectionSpacing, base.sectionSpacing, 'sectionSpacing'),
    containerWidth: readSize(record.containerWidth, base.containerWidth, 'containerWidth'),
    gridGap: readSize(record.gridGap, base.gridGap, 'gridGap'),
    navAppearance: readEnum(record.navAppearance, NAV_APPEARANCES, base.navAppearance, 'navAppearance'),
    modalAppearance: readEnum(record.modalAppearance, OVERLAY_APPEARANCES, base.modalAppearance, 'modalAppearance'),
    dropdownAppearance: readEnum(record.dropdownAppearance, OVERLAY_APPEARANCES, base.dropdownAppearance, 'dropdownAppearance'),
    hoverBehavior: readEnum(record.hoverBehavior, HOVER_BEHAVIORS, base.hoverBehavior, 'hoverBehavior'),
    focusBehavior: readEnum(record.focusBehavior, FOCUS_BEHAVIORS, base.focusBehavior, 'focusBehavior'),
    transitionBehavior: readEnum(record.transitionBehavior, TRANSITION_BEHAVIORS, base.transitionBehavior, 'transitionBehavior'),
  };
}

function parseComponents(
  raw: unknown,
  defaults: ComponentThemeConfig,
  errors: string[]
): ComponentThemeConfig {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const section = (key: keyof ComponentThemeConfig) => {
    const value = record[key];
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  };
  const readStringEnum = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, field: string): T => {
    if (value === undefined) return fallback;
    const str = asString(value) as T | null;
    if (!str || !allowed.includes(str)) {
      errors.push(`components.${field} is not supported.`);
      return fallback;
    }
    return str;
  };
  const readSize = (value: unknown, fallback: string, field: string): string => {
    if (value === undefined) return fallback;
    const str = asString(value);
    if (!str || !SAFE_CSS_VALUE.test(str) || str.length > 12) {
      errors.push(`components.${field} must be a safe CSS size.`);
      return fallback;
    }
    return str;
  };
  const readNumber = (value: unknown, fallback: number, field: string): number => {
    if (value === undefined) return fallback;
    const num = asNumber(value);
    if (num === null || !ALLOWED_WEIGHTS.has(num)) {
      errors.push(`components.${field} is not supported.`);
      return fallback;
    }
    return num;
  };
  const readBoolean = (value: unknown, fallback: boolean, field: string): boolean => {
    if (value === undefined) return fallback;
    if (typeof value !== 'boolean') {
      errors.push(`components.${field} must be a boolean.`);
      return fallback;
    }
    return value;
  };
  const buttons = section('buttons');
  const cards = section('cards');
  const inputs = section('inputs');
  const navigation = section('navigation');
  const badges = section('badges');
  return {
    buttons: {
      variant: readStringEnum(buttons.variant, ['solid', 'outlined', 'soft', 'ghost'], defaults.buttons.variant, 'buttons.variant'),
      radius: readSize(buttons.radius, defaults.buttons.radius, 'buttons.radius'),
      borderWidth: readSize(buttons.borderWidth, defaults.buttons.borderWidth, 'buttons.borderWidth'),
      fontWeight: readNumber(buttons.fontWeight, defaults.buttons.fontWeight, 'buttons.fontWeight'),
      paddingX: readSize(buttons.paddingX, defaults.buttons.paddingX, 'buttons.paddingX'),
      paddingY: readSize(buttons.paddingY, defaults.buttons.paddingY, 'buttons.paddingY'),
      shadow: readBoolean(buttons.shadow, defaults.buttons.shadow, 'buttons.shadow'),
      uppercase: readBoolean(buttons.uppercase, defaults.buttons.uppercase, 'buttons.uppercase'),
    },
    cards: {
      variant: readStringEnum(cards.variant, ['elevated', 'outlined', 'soft', 'flat', 'glass'], defaults.cards.variant, 'cards.variant'),
      radius: readSize(cards.radius, defaults.cards.radius, 'cards.radius'),
      borderWidth: readSize(cards.borderWidth, defaults.cards.borderWidth, 'cards.borderWidth'),
      padding: readSize(cards.padding, defaults.cards.padding, 'cards.padding'),
      shadow: readBoolean(cards.shadow, defaults.cards.shadow, 'cards.shadow'),
    },
    inputs: {
      variant: readStringEnum(inputs.variant, ['outlined', 'filled', 'soft', 'underline'], defaults.inputs.variant, 'inputs.variant'),
      radius: readSize(inputs.radius, defaults.inputs.radius, 'inputs.radius'),
      borderWidth: readSize(inputs.borderWidth, defaults.inputs.borderWidth, 'inputs.borderWidth'),
      paddingX: readSize(inputs.paddingX, defaults.inputs.paddingX, 'inputs.paddingX'),
      paddingY: readSize(inputs.paddingY, defaults.inputs.paddingY, 'inputs.paddingY'),
    },
    navigation: {
      variant: readStringEnum(navigation.variant, NAV_APPEARANCES, defaults.navigation.variant, 'navigation.variant'),
      height: readSize(navigation.height, defaults.navigation.height, 'navigation.height'),
      sticky: readBoolean(navigation.sticky, defaults.navigation.sticky, 'navigation.sticky'),
    },
    badges: {
      radius: readSize(badges.radius, defaults.badges.radius, 'badges.radius'),
      fontWeight: readNumber(badges.fontWeight, defaults.badges.fontWeight, 'badges.fontWeight'),
      textTransform: readStringEnum(badges.textTransform, ['none', 'uppercase'], defaults.badges.textTransform, 'badges.textTransform'),
    },
  };
}

function parseLayout(
  raw: unknown,
  fallbackLayout: DesignLayout,
  errors: string[]
): DesignLayout {
  const rawLayout = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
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
  return {
    layoutPreset: readEnum(rawLayout.layoutPreset, ['balanced-editorial', 'sharp-editorial', 'soft-atelier', 'modular-grid'], fallbackLayout.layoutPreset, 'layoutPreset'),
    containerWidth: readCssValue(rawLayout.containerWidth, 'containerWidth', fallbackLayout.containerWidth),
    sectionSpacing: readCssValue(rawLayout.sectionSpacing, 'sectionSpacing', fallbackLayout.sectionSpacing),
    contentSpacing: readCssValue(rawLayout.contentSpacing, 'contentSpacing', fallbackLayout.contentSpacing),
    gridColumns: gridColumns !== null && Number.isInteger(gridColumns) && gridColumns >= 1 && gridColumns <= 12 ? gridColumns : fallbackLayout.gridColumns,
    gridGap: readCssValue(rawLayout.gridGap, 'gridGap', fallbackLayout.gridGap),
    cardRadius: readCssValue(rawLayout.cardRadius, 'cardRadius', fallbackLayout.cardRadius),
    buttonRadius: readCssValue(rawLayout.buttonRadius, 'buttonRadius', fallbackLayout.buttonRadius),
    inputRadius: readCssValue(rawLayout.inputRadius, 'inputRadius', fallbackLayout.inputRadius),
    borderWidth: readCssValue(rawLayout.borderWidth, 'borderWidth', fallbackLayout.borderWidth),
    shadowPreset: readEnum(rawLayout.shadowPreset, ['none', 'soft', 'medium', 'strong'], fallbackLayout.shadowPreset, 'shadowPreset'),
    cardStyle: readEnum(rawLayout.cardStyle, ['elevated', 'outlined', 'soft', 'grid', 'flat'], fallbackLayout.cardStyle, 'cardStyle'),
    buttonStyle: readEnum(rawLayout.buttonStyle, ['solid', 'outlined', 'square', 'pill', 'rounded'], fallbackLayout.buttonStyle, 'buttonStyle'),
  };
}

function paletteMetaFromId(id: string): DesignPaletteMeta {
  if (id === 'custom') {
    return {
      id: 'custom',
      name: 'Custom Palette',
      description: 'Custom semantic colors applied across the website',
    };
  }
  const resolved = resolvePalette(isSupportedPaletteId(id) ? id : CURATED_PALETTE_IDS[0], 'light');
  return { id, name: resolved.name, description: resolved.description };
}

export function parseDesignSystemInput(
  raw: unknown,
  options: ParseOptions
): ParseResult {
  const fallback = options.fallback ?? createDefaultDesignSystem(options.projectId);
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!record) return { ok: false, errors: ['Design system must be an object.'] };
  const errors: string[] = [];

  // Legacy theme preset validation remains compatible with v1 projects.
  const rawThemeId = asString(record.themePreset);
  if (rawThemeId !== null && !ALLOWED_THEME_PRESET_IDS.has(rawThemeId)) {
    errors.push('Unknown theme preset.');
  }
  const fallbackStyleId = resolveVisualStyleId(rawThemeId ?? fallback.themePreset) ?? 'architectural-minimal';
  const visualStyleDefaults = visualStyleStateFrom(getVisualStyle(fallbackStyleId));

  const rawVisualStyle = record.visualStyle;
  const hasV2 = Boolean(rawVisualStyle && typeof rawVisualStyle === 'object');
  const visualStyle = parseVisualStyle(
    rawVisualStyle,
    hasV2 ? visualStyleDefaults : visualStyleDefaults,
    errors
  );
  if (!hasV2 && rawVisualStyle !== undefined) {
    errors.push('visualStyle must be an object.');
  }
  const componentDefaults = defaultComponentsForStyle(visualStyle);
  const components = parseComponents(record.components, componentDefaults, errors);
  const layoutFallback = layoutFromVisualStyle(getVisualStyle(visualStyle.id));
  const layout = parseLayout(record.layout, layoutFallback, errors);

  const typography = parseTypography(record.typography, fallback.typography, errors);

  const modeRaw = asString(record.mode);
  let mode: DesignMode = fallback.mode;
  if (modeRaw !== undefined) {
    if (modeRaw === 'light' || modeRaw === 'dark') mode = modeRaw;
    else errors.push('mode must be light or dark.');
  }

  const rawPalette = record.palette && typeof record.palette === 'object'
    ? (record.palette as Record<string, unknown>)
    : null;
  const rawPaletteId = rawPalette ? asString(rawPalette.id) : asString(record.colorPalette);
  const wantsCustom = rawPaletteId === 'custom' || asString(record.colorPalette) === 'custom';

  // Legacy colors are validated even in v2 payloads when provided.
  const rawColors =
    record.colors && typeof record.colors === 'object'
      ? (record.colors as Record<string, unknown>)
      : null;
  const legacyColors = rawColors
    ? parseLegacyColors(rawColors, fallback.colors, errors, false)
    : null;

  let paletteId: string = fallback.palette.id;
  if (rawPaletteId !== null) {
    if (rawPaletteId === 'custom') paletteId = 'custom';
    else if (isSupportedPaletteId(rawPaletteId)) paletteId = rawPaletteId;
    else if (!rawPalette) {
      // v1 unknown palette ids gracefully become custom, like the old client.
      paletteId = 'custom';
    } else {
      errors.push('Unknown palette id.');
      paletteId = fallback.palette.id;
    }
  }

  let customPalette: CustomPaletteTokens | null = null;
  const rawCustom = record.customPalette;
  if (rawCustom && typeof rawCustom === 'object') {
    const custom = rawCustom as Record<string, unknown>;
    const lightParsed = validateTokenStructure(custom.light);
    const darkParsed = validateTokenStructure(custom.dark);
    if (!lightParsed.ok) errors.push(...lightParsed.errors);
    if (!darkParsed.ok) errors.push(...darkParsed.errors);
    if (lightParsed.ok && darkParsed.ok) {
      customPalette = { light: lightParsed.tokens, dark: darkParsed.tokens };
    }
  }

  // Migrate v1 or explicit custom legacy colors into full semantic token sets.
  const shouldMigrateCustomColors =
    customPalette === null &&
    (wantsCustom || (!hasV2 && legacyColors !== null));
  if (shouldMigrateCustomColors) {
    const sourceColors = legacyColors ?? fallback.colors;
    const lightTokens = tokensFromLegacyColors(sourceColors);
    const darkBase = isSupportedPaletteId(paletteId)
      ? resolvePalette(paletteId, 'dark').tokens
      : resolvePalette(CURATED_PALETTE_IDS[0], 'dark').tokens;
    customPalette = { light: lightTokens, dark: darkBase };
    paletteId = 'custom';
  }

  if (paletteId === 'custom' && !customPalette) {
    // Custom palette requires explicit tokens. Fall back to palette tokens if
    // the raw design only had an unsupported palette id.
    errors.push('customPalette tokens are required for a custom palette.');
  }

  if (errors.length > 0) return { ok: false, errors };

  let palette = paletteMetaFromId(paletteId);
  if (rawPalette && paletteId !== 'custom' && isSupportedPaletteId(paletteId)) {
    const resolved = resolvePalette(paletteId, mode);
    palette = {
      id: paletteId,
      name: asString(rawPalette.name) ?? resolved.name,
      description: asString(rawPalette.description) ?? resolved.description,
    };
  } else if (paletteId === 'custom') {
    palette = paletteMetaFromId('custom');
  }

  const resolvedTokens = customPalette
    ? customPalette[mode]
    : resolvePalette(isSupportedPaletteId(paletteId) ? paletteId : CURATED_PALETTE_IDS[0], mode).tokens;

  const themePreset =
    rawThemeId !== null && ALLOWED_THEME_PRESET_IDS.has(rawThemeId)
      ? rawThemeId
      : visualStyle.id;

  const baseValue: ProjectDesignSystem = {
    version: DESIGN_SYSTEM_VERSION,
    projectId: options.projectId,
    mode,
    palette,
    customPalette,
    typography,
    visualStyle,
    components,
    themePreset,
    colorPalette: palette.id,
    colors: legacyColorsFromTokens(resolvedTokens),
    layout,
    updatedAt: new Date().toISOString(),
    revision: options.revision ?? fallback.revision,
  };
  return { ok: true, value: baseValue };
}
