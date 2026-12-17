import {
  buildDesignSystemCss,
  fontStack,
  getThemePresetConfig,
  getVisualStyle,
  radiusClassFor,
  resolveDesignPalette,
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

export const COLOR_TOKEN_LABELS: Array<{ key: keyof DesignColors; label: string }> =
  (Object.entries({
    pageBackground: 'Page background',
    surfacePrimary: 'Primary surface',
    surfaceSecondary: 'Secondary surface',
    sectionBackground: 'Section background',
    textPrimary: 'Primary text',
    textSecondary: 'Secondary text',
    textMuted: 'Muted text',
    accentPrimary: 'Accent primary',
    accentSecondary: 'Accent secondary',
    accentHover: 'Accent hover',
    accentTint: 'Accent tint',
    borderPrimary: 'Border primary',
    borderSecondary: 'Border secondary',
    inputBackground: 'Input background',
    focusRing: 'Focus ring',
    headingColor: 'Heading color',
    linkColor: 'Link color',
  }) as Array<[keyof DesignColors, string]>).map(([key, label]) => ({ key, label }));

export function themeViewFromDesign(design: ProjectDesignSystem): ThemePreset {
  const style = design.visualStyle;
  const definition = getVisualStyle(style.id);
  const legacyConfig = getThemePresetConfig(design.themePreset);
  const cardRadius = design.components?.cards?.radius || style.cardRadius;
  const buttonRadius = design.components?.buttons?.radius || style.buttonRadius;
  const isLegacyPreset = design.themePreset !== style.id && legacyConfig.id === design.themePreset;
  const surfaceTint =
    style.surfaceTreatment === 'soft' ||
    style.surfaceTreatment === 'clay' ||
    style.cardAppearance === 'soft' ||
    style.cardAppearance === 'clay'
      ? 'tinted'
      : style.surfaceTreatment === 'grid' || style.cardAppearance === 'grid'
        ? 'grid'
        : 'default';
  return {
    id: design.themePreset,
    name: isLegacyPreset ? legacyConfig.name : definition.name,
    subtitle: isLegacyPreset ? legacyConfig.subtitle : definition.description,
    radiusClass: radiusClassFor(cardRadius),
    buttonRadiusClass: radiusClassFor(buttonRadius),
    headingTracking: design.typography.headingLetterSpacing,
    borderWidthClass:
      style.borderWidth === '0px'
        ? 'border-0'
        : style.borderWidth === '2px'
          ? 'border-2'
          : style.borderWidth === '1.5px'
            ? 'border-[1.5px]'
            : 'border',
    surfaceTint,
    cardShadowClass:
      style.shadowIntensity === 'none'
        ? 'shadow-none'
        : style.shadowIntensity === 'strong'
          ? 'shadow-2xl'
          : style.shadowIntensity === 'medium'
            ? 'shadow-lg'
            : 'shadow-sm',
  };
}

export function paletteViewFromDesign(design: ProjectDesignSystem): ColorPalettePreset {
  const definition = resolveDesignPalette(design);
  const tokens = definition.tokens;
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    background: tokens.background,
    surface: tokens.surface,
    accent: tokens.primary,
    accentContrast: tokens.primaryForeground,
    text: tokens.textPrimary,
    muted: tokens.textSecondary,
    softSurface: tokens.surfaceMuted,
    border: tokens.border,
    swatches: [
      { label: 'Canvas', hex: tokens.background },
      { label: 'Surface', hex: tokens.surface },
      { label: 'Accent', hex: tokens.primary },
      { label: 'Ink', hex: tokens.textPrimary },
      { label: 'Tint', hex: tokens.accent },
    ],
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
