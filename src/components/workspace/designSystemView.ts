import {
  buildDesignSystemCss,
  fontStack,
  getPalettePreset,
  getThemePresetConfig,
  type DesignColors,
  type ProjectDesignSystem,
} from '../../../shared/designSystem';
import {
  COLOR_PALETTE_PRESETS,
  FONT_PRESETS,
  type ColorPalettePreset,
  type FontPreset,
  type ThemePreset,
} from './workspaceData';

export const COLOR_TOKEN_LABELS: Array<{ key: keyof DesignColors; label: string }> = [
  { key: 'pageBackground', label: 'Page background' },
  { key: 'surfacePrimary', label: 'Primary surface' },
  { key: 'surfaceSecondary', label: 'Secondary surface' },
  { key: 'sectionBackground', label: 'Section background' },
  { key: 'textPrimary', label: 'Primary text' },
  { key: 'textSecondary', label: 'Secondary text' },
  { key: 'textMuted', label: 'Muted text' },
  { key: 'accentPrimary', label: 'Accent primary' },
  { key: 'accentSecondary', label: 'Accent secondary' },
  { key: 'accentHover', label: 'Accent hover' },
  { key: 'accentTint', label: 'Accent tint' },
  { key: 'borderPrimary', label: 'Border primary' },
  { key: 'borderSecondary', label: 'Border secondary' },
  { key: 'inputBackground', label: 'Input background' },
  { key: 'focusRing', label: 'Focus ring' },
  { key: 'headingColor', label: 'Heading color' },
  { key: 'linkColor', label: 'Link color' },
];

export function themeViewFromDesign(design: ProjectDesignSystem): ThemePreset {
  const config = getThemePresetConfig(design.themePreset);
  return {
    id: config.id === 'structured-grid' ? 'structured-mono' : config.id,
    name: config.name,
    subtitle: config.subtitle,
    radiusClass: config.radiusClass,
    buttonRadiusClass: config.buttonRadiusClass,
    headingTracking: design.typography.headingLetterSpacing || config.headingTracking,
    borderWidthClass: config.borderWidthClass,
    surfaceTint: config.surfaceTint,
  };
}

export function paletteViewFromDesign(design: ProjectDesignSystem): ColorPalettePreset {
  const preset = getPalettePreset(design.colorPalette);
  const colors = design.colors;
  const swatches = [
    { label: 'Canvas', hex: colors.pageBackground },
    { label: 'Surface', hex: colors.surfacePrimary },
    { label: 'Accent', hex: colors.accentPrimary },
    { label: 'Ink', hex: colors.textPrimary },
    { label: 'Tint', hex: colors.accentTint },
  ];
  if (preset) {
    return {
      id: preset.id,
      name: preset.name,
      description: preset.description,
      background: colors.pageBackground,
      surface: colors.surfacePrimary,
      accent: colors.accentPrimary,
      accentContrast: preset.accentContrast,
      text: colors.textPrimary,
      muted: colors.textMuted,
      softSurface: colors.surfaceSecondary,
      border: colors.borderPrimary,
      swatches,
    };
  }
  return {
    id: 'custom',
    name: 'Custom Palette',
    description: 'Custom semantic colors applied across the website',
    background: colors.pageBackground,
    surface: colors.surfacePrimary,
    accent: colors.accentPrimary,
    accentContrast: '#FFFFFF',
    text: colors.textPrimary,
    muted: colors.textMuted,
    softSurface: colors.surfaceSecondary,
    border: colors.borderPrimary,
    swatches,
  };
}

export function fontViewFromDesign(design: ProjectDesignSystem): FontPreset {
  const headingFont = design.typography.headingFontFamily;
  const bodyFont = design.typography.bodyFontFamily;
  const match = FONT_PRESETS.find(
    (p) => p.headingFont === headingFont && p.bodyFont === bodyFont
  );
  return {
    id: match?.id ?? `custom-${headingFont}-${bodyFont}`,
    label: `${headingFont} + ${bodyFont}`,
    headingFont,
    bodyFont,
    headingFamily: fontStack(headingFont),
    bodyFamily: fontStack(bodyFont),
  };
}

export function paletteSwatchesFromPreset(preset: ColorPalettePreset) {
  return preset.swatches;
}

export { COLOR_PALETTE_PRESETS, buildDesignSystemCss };
