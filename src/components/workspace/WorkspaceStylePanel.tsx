import React, { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  Loader2,
  Redo2,
  RotateCcw,
  Search,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import {
  COLOR_PALETTE_PRESETS,
  FONT_PRESETS,
  THEME_PRESETS,
  type ColorPalettePreset,
  type FontPreset,
  type StyleSubScreen,
  type ThemePreset,
} from './workspaceData';
import {
  FONT_BY_FAMILY,
  FONT_CATALOG,
  contrastWarnings,
  fontStack,
  isHexColor,
  type DesignColors,
  type DesignLayout,
  type DesignTypography,
  type ProjectDesignSystem,
} from '../../../shared/designSystem';
import { COLOR_TOKEN_LABELS } from './designSystemView';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

export type DesignSaveState = 'idle' | 'applying' | 'saving' | 'saved' | 'error';

interface ColorTokenEditorProps {
  tokenKey: keyof DesignColors;
  label: string;
  value: string;
  onChange: (key: keyof DesignColors, value: string) => void;
}

const ColorTokenEditor: React.FC<ColorTokenEditorProps> = ({
  tokenKey,
  label,
  value,
  onChange,
}) => {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);
  const valid = isHexColor(draft);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-elevated)] px-2.5 py-2">
      <input
        type="color"
        aria-label={`${label} color picker`}
        value={isHexColor(value) ? value : '#000000'}
        onChange={(event) => onChange(tokenKey, event.target.value.toUpperCase())}
        className="h-7 w-7 shrink-0 cursor-pointer overflow-hidden rounded-md border border-[var(--color-border)] bg-transparent p-0"
      />
      <div className="min-w-0 flex-1">
        <span className="block truncate text-[10.5px] font-medium text-[var(--color-text-secondary)]">
          {label}
        </span>
        <input
          type="text"
          aria-label={`${label} HEX value`}
          aria-invalid={!valid}
          value={draft}
          maxLength={7}
          spellCheck={false}
          onChange={(event) => {
            const next = event.target.value.toUpperCase();
            setDraft(next);
            if (isHexColor(next)) onChange(tokenKey, next);
          }}
          onBlur={() => {
            if (!isHexColor(draft)) setDraft(value);
          }}
          className={`mt-0.5 w-full rounded border bg-transparent px-1 py-0.5 font-mono text-[10.5px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
            valid
              ? 'border-transparent text-[var(--color-text-muted)]'
              : 'border-red-400 text-red-600'
          }`}
        />
      </div>
    </div>
  );
};

interface WorkspaceStylePanelProps {
  subScreen: StyleSubScreen;
  onChangeSubScreen: (next: StyleSubScreen) => void;
  onCloseStylePanel: () => void;
  selectedTheme: ThemePreset;
  onSelectTheme: (theme: ThemePreset) => void;
  selectedPalette: ColorPalettePreset;
  onSelectPalette: (palette: ColorPalettePreset) => void;
  selectedFont: FontPreset;
  onSelectFont: (font: FontPreset) => void;
  designSystem: ProjectDesignSystem;
  designReady: boolean;
  onChangeColor: (key: keyof DesignColors, value: string) => void;
  onChangeHeadingFont: (family: string) => void;
  onChangeBodyFont: (family: string) => void;
  onChangeTypography: (patch: Partial<DesignTypography>) => void;
  onChangeLayout: (patch: Partial<DesignLayout>) => void;
  saveState: DesignSaveState;
  saveError: string | null;
  onRetrySave: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onResetSaved: () => void;
  onResetInitial: () => void;
  onRestorePreviousPalette: () => void;
  canRestorePreviousPalette: boolean;
  isLiveProject: boolean;
  aiThemeState: 'idle' | 'generating';
  aiThemeError: string | null;
  onGenerateAiTheme: (prompt: string) => void;
  onDismissAiError: () => void;
}

export const WorkspaceStylePanel: React.FC<WorkspaceStylePanelProps> = ({
  subScreen,
  onChangeSubScreen,
  onCloseStylePanel,
  selectedTheme,
  onSelectTheme,
  selectedPalette,
  onSelectPalette,
  selectedFont,
  onSelectFont,
  designSystem,
  designReady,
  onChangeColor,
  onChangeHeadingFont,
  onChangeBodyFont,
  onChangeTypography,
  onChangeLayout,
  saveState,
  saveError,
  onRetrySave,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onResetSaved,
  onResetInitial,
  onRestorePreviousPalette,
  canRestorePreviousPalette,
  isLiveProject,
  aiThemeState,
  aiThemeError,
  onGenerateAiTheme,
  onDismissAiError,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const [fontSearch, setFontSearch] = useState('');
  const [aiPrompt, setAiPrompt] = useState('');

  const filteredFonts = FONT_CATALOG.filter((font) =>
    font.family.toLowerCase().includes(fontSearch.trim().toLowerCase())
  );
  const headingFontInfo =
    FONT_BY_FAMILY.get(designSystem.typography.headingFontFamily) ??
    FONT_CATALOG[0]!;
  const bodyFontInfo =
    FONT_BY_FAMILY.get(designSystem.typography.bodyFontFamily) ??
    FONT_CATALOG[1]!;
  const warnings = contrastWarnings(designSystem.colors);
  const saveStatusLabel = !designReady
    ? 'Loading design...'
    : saveState === 'applying'
      ? 'Applying changes...'
      : saveState === 'saving'
        ? 'Saving...'
        : saveState === 'saved'
          ? 'Saved.'
          : saveState === 'error'
            ? 'Save failed'
            : isLiveProject
              ? 'All changes saved'
              : 'Preview only';
  const layout = designSystem.layout;
  const typography = designSystem.typography;

  const parsePx = (value: string, fallback: number): number => {
    const n = Number.parseFloat(value);
    return Number.isFinite(n) ? n : fallback;
  };

  const headerTitle =
    subScreen === 'theme'
      ? 'Theme'
      : subScreen === 'color'
        ? 'Color Theme'
        : subScreen === 'fonts'
          ? 'Site Fonts'
          : 'Style';

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--color-surface)]">
      {/* Style Panel Header */}
      <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--color-divider)] px-4">
        <div className="flex items-center gap-2">
          {subScreen !== 'overview' && (
            <button
              type="button"
              onClick={() => onChangeSubScreen('overview')}
              aria-label="Back to Style overview"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] sm:h-7 sm:w-7"
            >
              <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.85} />
            </button>
          )}
          <h2 className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--color-text-primary)]">
            {headerTitle}
          </h2>
        </div>

        <button
          type="button"
          onClick={onCloseStylePanel}
          aria-label="Close Style panel"
          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] transition-colors duration-150 hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] sm:h-7 sm:w-7"
        >
          <X className="h-4 w-4" strokeWidth={1.85} />
        </button>
      </div>

      {/* Autosave status and project-specific style history */}
      <div className="shrink-0 border-b border-[var(--color-divider)] px-4 py-2">
        <div className="flex items-center justify-between gap-2">
          <span
            role="status"
            aria-live="polite"
            className={`inline-flex min-w-0 items-center gap-1.5 truncate text-[11px] font-medium ${
              saveState === 'error'
                ? 'text-red-600'
                : saveState === 'saved'
                  ? 'text-emerald-700'
                  : 'text-[var(--color-text-muted)]'
            }`}
          >
            {(saveState === 'saving' ||
              saveState === 'applying' ||
              !designReady) && (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin" strokeWidth={2} />
            )}
            {saveState === 'saved' && (
              <Check className="h-3 w-3 shrink-0" strokeWidth={2.4} />
            )}
            <span className="truncate">{saveStatusLabel}</span>
            {saveState === 'error' && (
              <button
                type="button"
                onClick={onRetrySave}
                className="ml-1 shrink-0 cursor-pointer underline decoration-dotted underline-offset-2 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                Retry
              </button>
            )}
          </span>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              aria-label="Undo style change"
              title="Undo"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" strokeWidth={1.85} />
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              aria-label="Redo style change"
              title="Redo"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <Redo2 className="h-3.5 w-3.5" strokeWidth={1.85} />
            </button>
            <button
              type="button"
              onClick={onResetSaved}
              aria-label="Reset to previous saved design"
              title="Reset to saved design"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.85} />
            </button>
          </div>
        </div>
        {saveError && (
          <p
            role="alert"
            className="mt-1.5 rounded-md border border-red-200 bg-red-50 px-2 py-1.5 text-[10.5px] leading-snug text-red-700"
          >
            {saveError}
          </p>
        )}
      </div>

      {/* Scrollable Style Body */}
      <div className="flex-1 overflow-y-auto overscroll-y-contain p-4">
        {subScreen === 'overview' && (
          <motion.div
            key="style-overview"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: easeMinimal }}
            className="space-y-3.5"
          >
            {/* 1. Theme Overview Card */}
            <button
              type="button"
              onClick={() => onChangeSubScreen('theme')}
              className="group w-full cursor-pointer rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4 text-left transition-colors duration-150 hover:border-[var(--color-accent)]/50 hover:bg-[var(--color-surface-elevated)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-accent)]">
                    Theme
                  </span>
                  <p className="mt-0.5 text-[13.5px] font-semibold text-[var(--color-text-primary)]">
                    {selectedTheme.name}
                  </p>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--color-text-muted)] transition-colors group-hover:text-[var(--color-accent)]" />
              </div>

              {/* Theme Visual Preview */}
              <div
                className={`mt-3 ${selectedTheme.radiusClass} ${selectedTheme.borderWidthClass} p-3`}
                style={{
                  backgroundColor: selectedPalette.surface,
                  borderColor: selectedPalette.border,
                }}
              >
                <p
                  className="text-[13px] font-semibold"
                  style={{
                    color: selectedPalette.text,
                    fontFamily: selectedFont.headingFamily,
                    letterSpacing: selectedTheme.headingTracking,
                  }}
                >
                  Architectural Headline
                </p>
                <p
                  className="mt-0.5 text-[11px]"
                  style={{
                    color: selectedPalette.muted,
                    fontFamily: selectedFont.bodyFamily,
                  }}
                >
                  Balanced editorial framing &amp; surfaces
                </p>
                <div className="mt-2.5 flex items-center gap-2">
                  <span
                    className={`px-2.5 py-1 text-[11px] font-medium ${selectedTheme.buttonRadiusClass}`}
                    style={{
                      backgroundColor: selectedPalette.accent,
                      color: selectedPalette.accentContrast,
                    }}
                  >
                    Primary
                  </span>
                  <span
                    className={`border px-2.5 py-1 text-[11px] font-medium ${selectedTheme.buttonRadiusClass}`}
                    style={{
                      backgroundColor: selectedPalette.surface,
                      color: selectedPalette.text,
                      borderColor: selectedPalette.border,
                    }}
                  >
                    Secondary
                  </span>
                </div>
              </div>
            </button>

            {/* 2. Color Theme Overview Card */}
            <button
              type="button"
              onClick={() => onChangeSubScreen('color')}
              className="group w-full cursor-pointer rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4 text-left transition-colors duration-150 hover:border-[var(--color-accent)]/50 hover:bg-[var(--color-surface-elevated)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-accent)]">
                    Color Theme
                  </span>
                  <p className="mt-0.5 text-[13.5px] font-semibold text-[var(--color-text-primary)]">
                    {selectedPalette.name}
                  </p>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--color-text-muted)] transition-colors group-hover:text-[var(--color-accent)]" />
              </div>

              <div className="mt-3 grid grid-cols-5 gap-1.5">
                {selectedPalette.swatches.map((swatch) => (
                  <div key={swatch.label} className="min-w-0">
                    <div
                      className="h-6 w-full rounded-md border border-[var(--color-border-strong)]"
                      style={{ backgroundColor: swatch.hex }}
                    />
                    <span className="mt-1 block truncate font-mono text-[9.5px] text-[var(--color-text-muted)]">
                      {swatch.hex}
                    </span>
                  </div>
                ))}
              </div>
            </button>

            {/* 3. Site Fonts Overview Card */}
            <button
              type="button"
              onClick={() => onChangeSubScreen('fonts')}
              className="group w-full cursor-pointer rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4 text-left transition-colors duration-150 hover:border-[var(--color-accent)]/50 hover:bg-[var(--color-surface-elevated)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-accent)]">
                    Site Fonts
                  </span>
                  <p className="mt-0.5 text-[13.5px] font-semibold text-[var(--color-text-primary)]">
                    {selectedFont.label}
                  </p>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--color-text-muted)] transition-colors group-hover:text-[var(--color-accent)]" />
              </div>

              <div className="mt-3 grid grid-cols-1 min-[360px]:grid-cols-2 gap-2.5 rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-elevated)] p-3">
                <div>
                  <span className="block text-[10px] uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                    Heading
                  </span>
                  <span
                    className="mt-0.5 block text-[13px] font-semibold text-[var(--color-text-primary)]"
                    style={{ fontFamily: selectedFont.headingFamily }}
                  >
                    {selectedFont.headingFont}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                    Body
                  </span>
                  <span
                    className="mt-0.5 block text-[13px] text-[var(--color-text-secondary)]"
                    style={{ fontFamily: selectedFont.bodyFamily }}
                  >
                    {selectedFont.bodyFont}
                  </span>
                </div>
              </div>
            </button>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={onResetSaved}
                className="cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2.5 py-2 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                Reset to saved
              </button>
              <button
                type="button"
                onClick={onResetInitial}
                className="cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2.5 py-2 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                Reset to initial
              </button>
            </div>
          </motion.div>
        )}

        {/* Detailed Theme Screen */}
        {subScreen === 'theme' && (
          <motion.div
            key="style-theme"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: easeMinimal }}
            className="space-y-4"
          >
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Current Theme Preview
              </p>
              <div
                className={`mt-2 ${selectedTheme.radiusClass} ${selectedTheme.borderWidthClass} p-3.5`}
                style={{
                  backgroundColor: selectedPalette.background,
                  borderColor: selectedPalette.border,
                }}
              >
                <div
                  className={`${selectedTheme.radiusClass} ${selectedTheme.borderWidthClass} p-3`}
                  style={{
                    backgroundColor: selectedPalette.surface,
                    borderColor: selectedPalette.border,
                  }}
                >
                  <p
                    className="text-[14px] font-semibold"
                    style={{
                      color: selectedPalette.text,
                      fontFamily: selectedFont.headingFamily,
                      letterSpacing: selectedTheme.headingTracking,
                    }}
                  >
                    {selectedTheme.name}
                  </p>
                  <p
                    className="mt-1 text-[11.5px]"
                    style={{ color: selectedPalette.muted }}
                  >
                    {selectedTheme.subtitle}
                  </p>
                  <div className="mt-3 flex items-center gap-2">
                    <span
                      className={`px-2.5 py-1 text-[11px] font-medium ${selectedTheme.buttonRadiusClass}`}
                      style={{
                        backgroundColor: selectedPalette.accent,
                        color: selectedPalette.accentContrast,
                      }}
                    >
                      Primary action
                    </span>
                    <span
                      className={`border px-2.5 py-1 text-[11px] font-medium ${selectedTheme.buttonRadiusClass}`}
                      style={{
                        backgroundColor: selectedPalette.surface,
                        color: selectedPalette.text,
                        borderColor: selectedPalette.border,
                      }}
                    >
                      Secondary
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Theme Presets
              </p>
              <div className="mt-2 space-y-2.5">
                {THEME_PRESETS.map((preset) => {
                  const active = preset.id === selectedTheme.id;

                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onSelectTheme(preset)}
                      className={`w-full cursor-pointer rounded-xl border p-3.5 text-left transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                        active
                          ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)]'
                          : 'border-[var(--color-border)] bg-[var(--color-surface-elevated)] hover:border-[var(--color-accent)]/45'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13.5px] font-semibold text-[var(--color-text-primary)]">
                          {preset.name}
                        </span>
                        {active && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--color-accent)]">
                            <Check className="h-3.5 w-3.5" strokeWidth={2.2} />
                            <span>Active</span>
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[12px] text-[var(--color-text-muted)]">
                        {preset.subtitle}
                      </p>

                      {/* Mini Theme Demonstration */}
                      <div
                        className={`mt-3 flex flex-wrap items-center justify-between gap-2 ${preset.radiusClass} ${preset.borderWidthClass} px-3 py-2`}
                        style={{
                          backgroundColor: selectedPalette.background,
                          borderColor: selectedPalette.border,
                        }}
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className="h-4 w-4 rounded-sm border border-[rgba(24,28,25,0.12)]"
                            style={{ backgroundColor: selectedPalette.surface }}
                          />
                          <span
                            className="text-[11.5px] font-semibold"
                            style={{
                              color: selectedPalette.text,
                              letterSpacing: preset.headingTracking,
                            }}
                          >
                            Heading
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-2 py-0.5 text-[10px] font-medium ${preset.buttonRadiusClass}`}
                            style={{
                              backgroundColor: selectedPalette.accent,
                              color: selectedPalette.accentContrast,
                            }}
                          >
                            Primary
                          </span>
                          <span
                            className={`border px-2 py-0.5 text-[10px] font-medium ${preset.buttonRadiusClass}`}
                            style={{
                              backgroundColor: selectedPalette.surface,
                              color: selectedPalette.text,
                              borderColor: selectedPalette.border,
                            }}
                          >
                            Secondary
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
              <p className="mt-3 text-[11.5px] text-[var(--color-text-muted)]">
                Theme presets update the website tokens, preview and saved project.
              </p>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Layout &amp; Component Styles
              </p>
              <div className="mt-2 space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5">
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Layout preset
                    <select
                      value={layout.layoutPreset}
                      onChange={(event) =>
                        onChangeLayout({ layoutPreset: event.target.value })
                      }
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      <option value="balanced-editorial">Balanced editorial</option>
                      <option value="sharp-editorial">Sharp editorial</option>
                      <option value="soft-atelier">Soft atelier</option>
                      <option value="modular-grid">Modular grid</option>
                    </select>
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Container width
                    <select
                      value={layout.containerWidth}
                      onChange={(event) =>
                        onChangeLayout({ containerWidth: event.target.value })
                      }
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      {['1040px', '1120px', '1200px', '1280px', '1440px'].map((value) => (
                        <option key={value} value={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Section spacing
                    <select
                      value={layout.sectionSpacing}
                      onChange={(event) =>
                        onChangeLayout({ sectionSpacing: event.target.value })
                      }
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      {['48px', '64px', '80px', '96px', '120px', '144px'].map((value) => (
                        <option key={value} value={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Content spacing
                    <select
                      value={layout.contentSpacing}
                      onChange={(event) =>
                        onChangeLayout({ contentSpacing: event.target.value })
                      }
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      {['16px', '24px', '32px', '40px'].map((value) => (
                        <option key={value} value={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Grid gap
                    <select
                      value={layout.gridGap}
                      onChange={(event) =>
                        onChangeLayout({ gridGap: event.target.value })
                      }
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      {['16px', '20px', '24px', '32px'].map((value) => (
                        <option key={value} value={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Grid columns · {layout.gridColumns}
                    <input
                      type="range"
                      min={1}
                      max={6}
                      step={1}
                      value={layout.gridColumns}
                      onChange={(event) =>
                        onChangeLayout({ gridColumns: Number(event.target.value) })
                      }
                      className="mt-2 w-full accent-[var(--color-accent)]"
                    />
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Shadow preset
                    <select
                      value={layout.shadowPreset}
                      onChange={(event) =>
                        onChangeLayout({ shadowPreset: event.target.value })
                      }
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      <option value="none">None</option>
                      <option value="soft">Soft</option>
                      <option value="medium">Medium</option>
                      <option value="strong">Strong</option>
                    </select>
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Card style
                    <select
                      value={layout.cardStyle}
                      onChange={(event) =>
                        onChangeLayout({ cardStyle: event.target.value })
                      }
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      <option value="elevated">Elevated</option>
                      <option value="outlined">Outlined</option>
                      <option value="soft">Soft</option>
                      <option value="grid">Grid</option>
                      <option value="flat">Flat</option>
                    </select>
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Button style
                    <select
                      value={layout.buttonStyle}
                      onChange={(event) =>
                        onChangeLayout({ buttonStyle: event.target.value })
                      }
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      <option value="solid">Solid</option>
                      <option value="outlined">Outlined</option>
                      <option value="square">Square</option>
                      <option value="pill">Pill</option>
                      <option value="rounded">Rounded</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Card radius · {layout.cardRadius}
                    <input
                      type="range"
                      min={0}
                      max={28}
                      step={2}
                      value={parsePx(layout.cardRadius, 12)}
                      onChange={(event) =>
                        onChangeLayout({ cardRadius: `${event.target.value}px` })
                      }
                      className="mt-2 w-full accent-[var(--color-accent)]"
                    />
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Button radius · {layout.buttonRadius}
                    <input
                      type="range"
                      min={0}
                      max={24}
                      step={2}
                      value={parsePx(layout.buttonRadius, 8)}
                      onChange={(event) =>
                        onChangeLayout({ buttonRadius: `${event.target.value}px` })
                      }
                      className="mt-2 w-full accent-[var(--color-accent)]"
                    />
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Input radius · {layout.inputRadius}
                    <input
                      type="range"
                      min={0}
                      max={16}
                      step={2}
                      value={parsePx(layout.inputRadius, 8)}
                      onChange={(event) =>
                        onChangeLayout({ inputRadius: `${event.target.value}px` })
                      }
                      className="mt-2 w-full accent-[var(--color-accent)]"
                    />
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Border width · {layout.borderWidth}
                    <input
                      type="range"
                      min={0}
                      max={3}
                      step={0.5}
                      value={parsePx(layout.borderWidth, 1)}
                      onChange={(event) =>
                        onChangeLayout({ borderWidth: `${event.target.value}px` })
                      }
                      className="mt-2 w-full accent-[var(--color-accent)]"
                    />
                  </label>
                </div>
              </div>
            </div>

            <div>
              <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                <Sparkles className="h-3.5 w-3.5 text-[var(--color-accent)]" strokeWidth={1.85} />
                AI Custom Theme
              </p>
              <form
                className="mt-2 space-y-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  const prompt = aiPrompt.trim();
                  if (!prompt || aiThemeState === 'generating' || !isLiveProject) return;
                  onGenerateAiTheme(prompt);
                }}
              >
                <textarea
                  value={aiPrompt}
                  onChange={(event) => setAiPrompt(event.target.value)}
                  rows={3}
                  maxLength={2000}
                  placeholder="Describe a custom theme, e.g. warm ivory, charcoal and champagne gold for an architecture studio."
                  aria-label="Describe the custom AI theme"
                  className="w-full resize-none rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-2 text-[12px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                />
                {aiThemeError && (
                  <div
                    role="alert"
                    className="flex items-start justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-2 py-1.5 text-[10.5px] leading-snug text-red-700"
                  >
                    <span>{aiThemeError}</span>
                    <button
                      type="button"
                      onClick={onDismissAiError}
                      className="shrink-0 cursor-pointer underline"
                    >
                      Dismiss
                    </button>
                  </div>
                )}
                <button
                  type="submit"
                  disabled={
                    aiThemeState === 'generating' ||
                    !aiPrompt.trim() ||
                    !isLiveProject
                  }
                  className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[var(--color-accent)] bg-[var(--color-accent)] px-3 py-2 text-[11.5px] font-semibold text-[var(--color-accent-contrast)] transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {aiThemeState === 'generating' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" strokeWidth={1.85} />
                  )}
                  {aiThemeState === 'generating'
                    ? 'Generating theme...'
                    : 'Generate custom theme'}
                </button>
                <p className="text-[10.5px] leading-snug text-[var(--color-text-muted)]">
                  AI generation runs only when you click the button. Presets,
                  palettes and fonts never call AI.
                  {!isLiveProject
                    ? ' Available for live projects.'
                    : ''}
                </p>
              </form>
            </div>
          </motion.div>
        )}

        {/* Detailed Color Theme Screen */}
        {subScreen === 'color' && (
          <motion.div
            key="style-color"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: easeMinimal }}
            className="space-y-5"
          >
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Current Color Palette
              </p>
              <div className="mt-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5">
                <p className="text-[13.5px] font-semibold text-[var(--color-text-primary)]">
                  {selectedPalette.name}
                </p>
                <p className="mt-0.5 text-[12px] text-[var(--color-text-muted)]">
                  {selectedPalette.description}
                </p>

                <div className="mt-3 grid grid-cols-5 gap-1.5">
                  {selectedPalette.swatches.map((swatch) => (
                    <div key={swatch.label} className="min-w-0 text-center">
                      <div
                        className="h-8 w-full rounded-md border border-[var(--color-border-strong)]"
                        style={{ backgroundColor: swatch.hex }}
                      />
                      <span className="mt-1 block truncate text-[10px] font-medium text-[var(--color-text-secondary)]">
                        {swatch.label}
                      </span>
                      <span className="block truncate font-mono text-[9.5px] text-[var(--color-text-muted)]">
                        {swatch.hex}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                  Custom Colors
                </p>
                <button
                  type="button"
                  onClick={onRestorePreviousPalette}
                  disabled={!canRestorePreviousPalette}
                  className="cursor-pointer text-[10.5px] font-medium text-[var(--color-accent)] underline decoration-dotted underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Restore previous palette
                </button>
              </div>
              <p className="mt-1 text-[10.5px] leading-snug text-[var(--color-text-muted)]">
                Pick a swatch or enter a HEX value. Changes apply to the entire
                website and save automatically.
              </p>

              {warnings.length > 0 && (
                <div
                  role="alert"
                  className="mt-2.5 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-[10.5px] leading-snug text-amber-900"
                >
                  <p className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                    Contrast warning
                  </p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="mt-2 grid grid-cols-1 gap-1.5 min-[360px]:grid-cols-2">
                {COLOR_TOKEN_LABELS.map(({ key, label }) => (
                  <ColorTokenEditor
                    key={key}
                    tokenKey={key}
                    label={label}
                    value={designSystem.colors[key]}
                    onChange={onChangeColor}
                  />
                ))}
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Color Palettes
              </p>
              <div className="mt-2 space-y-2.5">
                {COLOR_PALETTE_PRESETS.map((palette) => {
                  const active = palette.id === selectedPalette.id;

                  return (
                    <button
                      key={palette.id}
                      type="button"
                      onClick={() => onSelectPalette(palette)}
                      className={`w-full cursor-pointer rounded-xl border p-3.5 text-left transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                        active
                          ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)]'
                          : 'border-[var(--color-border)] bg-[var(--color-surface-elevated)] hover:border-[var(--color-accent)]/45'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                          {palette.name}
                        </span>
                        {active && (
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--color-accent)] text-[var(--color-accent-contrast)]">
                            <Check className="h-3 w-3" strokeWidth={2.4} />
                          </span>
                        )}
                      </div>

                      <div className="mt-2.5 flex h-6 w-full overflow-hidden rounded-lg border border-[var(--color-border)]">
                        {palette.swatches.map((swatch) => (
                          <div
                            key={`${palette.id}-${swatch.label}`}
                            className="flex-1"
                            style={{ backgroundColor: swatch.hex }}
                            title={`${swatch.label}: ${swatch.hex}`}
                          />
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </motion.div>
        )}

        {/* Detailed Site Fonts Screen */}
        {subScreen === 'fonts' && (
          <motion.div
            key="style-fonts"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: easeMinimal }}
            className="space-y-5"
          >
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Current Font Combination
              </p>
              <div className="mt-2 grid grid-cols-1 min-[360px]:grid-cols-2 gap-2.5 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5">
                <div className="rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-elevated)] p-2.5">
                  <span className="block text-[10.5px] uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                    Heading font
                  </span>
                  <span
                    className="mt-1 block text-[14.5px] font-semibold text-[var(--color-text-primary)]"
                    style={{ fontFamily: selectedFont.headingFamily }}
                  >
                    {selectedFont.headingFont}
                  </span>
                </div>
                <div className="rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-elevated)] p-2.5">
                  <span className="block text-[10.5px] uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                    Body text font
                  </span>
                  <span
                    className="mt-1 block text-[14.5px] text-[var(--color-text-secondary)]"
                    style={{ fontFamily: selectedFont.bodyFamily }}
                  >
                    {selectedFont.bodyFont}
                  </span>
                </div>
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Independent Font Selection
              </p>
              <div className="mt-2 space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5">
                <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2.5">
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Heading font
                    <select
                      value={typography.headingFontFamily}
                      onChange={(event) => onChangeHeadingFont(event.target.value)}
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      {FONT_CATALOG.map((font) => (
                        <option key={font.family} value={font.family}>{font.family}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Body text font
                    <select
                      value={typography.bodyFontFamily}
                      onChange={(event) => onChangeBodyFont(event.target.value)}
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      {FONT_CATALOG.map((font) => (
                        <option key={font.family} value={font.family}>{font.family}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Heading weight
                    <select
                      value={typography.headingFontWeight}
                      onChange={(event) =>
                        onChangeTypography({
                          headingFontWeight: Number(event.target.value),
                        })
                      }
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      {headingFontInfo.weights
                        .filter((weight) => weight >= 400)
                        .map((weight) => (
                          <option key={weight} value={weight}>{weight}</option>
                        ))}
                    </select>
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Body weight
                    <select
                      value={typography.bodyFontWeight}
                      onChange={(event) =>
                        onChangeTypography({
                          bodyFontWeight: Number(event.target.value),
                        })
                      }
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      {bodyFontInfo.weights
                        .filter((weight) => weight >= 300 && weight <= 700)
                        .map((weight) => (
                          <option key={weight} value={weight}>{weight}</option>
                        ))}
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Heading line height · {typography.headingLineHeight.toFixed(2)}
                    <input
                      type="range"
                      min={0.9}
                      max={1.8}
                      step={0.05}
                      value={typography.headingLineHeight}
                      onChange={(event) =>
                        onChangeTypography({ headingLineHeight: Number(event.target.value) })
                      }
                      className="mt-2 w-full accent-[var(--color-accent)]"
                    />
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Body line height · {typography.bodyLineHeight.toFixed(2)}
                    <input
                      type="range"
                      min={1.2}
                      max={2.2}
                      step={0.05}
                      value={typography.bodyLineHeight}
                      onChange={(event) =>
                        onChangeTypography({ bodyLineHeight: Number(event.target.value) })
                      }
                      className="mt-2 w-full accent-[var(--color-accent)]"
                    />
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Heading letter spacing
                    <select
                      value={typography.headingLetterSpacing}
                      onChange={(event) =>
                        onChangeTypography({ headingLetterSpacing: event.target.value })
                      }
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      {['-0.04em', '-0.03em', '-0.02em', '-0.01em', '0em', '0.01em', '0.02em', '0.04em'].map((value) => (
                        <option key={value} value={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10.5px] font-medium text-[var(--color-text-secondary)]">
                    Body letter spacing
                    <select
                      value={typography.bodyLetterSpacing}
                      onChange={(event) =>
                        onChangeTypography({ bodyLetterSpacing: event.target.value })
                      }
                      className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11.5px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      {['-0.01em', '0em', '0.01em', '0.02em', '0.03em'].map((value) => (
                        <option key={value} value={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-elevated)] p-2.5">
                  <p
                    className="text-[15px] font-semibold leading-tight text-[var(--color-text-primary)]"
                    style={{
                      fontFamily: fontStack(typography.headingFontFamily),
                      fontWeight: typography.headingFontWeight,
                      lineHeight: typography.headingLineHeight,
                      letterSpacing: typography.headingLetterSpacing,
                    }}
                  >
                    Heading preview Aa
                  </p>
                  <p
                    className="mt-1 text-[11.5px] text-[var(--color-text-secondary)]"
                    style={{
                      fontFamily: fontStack(typography.bodyFontFamily),
                      fontWeight: typography.bodyFontWeight,
                      lineHeight: typography.bodyLineHeight,
                      letterSpacing: typography.bodyLetterSpacing,
                    }}
                  >
                    Body text preview for paragraphs, buttons, forms and navigation.
                  </p>
                </div>
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Searchable Font Catalogue
              </p>
              <div className="relative mt-2">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--color-text-muted)]" strokeWidth={1.85} />
                <input
                  type="search"
                  value={fontSearch}
                  onChange={(event) => setFontSearch(event.target.value)}
                  placeholder="Search font families..."
                  aria-label="Search fonts"
                  className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] py-2 pl-8 pr-2.5 text-[12px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                />
              </div>
              <div className="mt-2 max-h-[280px] space-y-1.5 overflow-y-auto pr-0.5">
                {filteredFonts.length === 0 ? (
                  <p className="rounded-lg border border-[var(--color-divider)] px-3 py-2 text-[11.5px] text-[var(--color-text-muted)]">
                    No fonts match this search.
                  </p>
                ) : (
                  filteredFonts.map((font) => {
                    const isHeading = typography.headingFontFamily === font.family;
                    const isBody = typography.bodyFontFamily === font.family;
                    return (
                      <div
                        key={font.family}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-elevated)] px-2.5 py-2"
                      >
                        <div className="min-w-0">
                          <p
                            className="truncate text-[13px] font-medium text-[var(--color-text-primary)]"
                            style={{ fontFamily: fontStack(font.family) }}
                          >
                            {font.family}
                          </p>
                          <p className="truncate text-[10px] text-[var(--color-text-muted)]">
                            {font.category} · {font.weights.join(', ')}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            aria-pressed={isHeading}
                            onClick={() => onChangeHeadingFont(font.family)}
                            className={`cursor-pointer rounded-md border px-1.5 py-1 text-[10px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                              isHeading
                                ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)] text-[var(--color-accent)]'
                                : 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)]/45'
                            }`}
                          >
                            Heading
                          </button>
                          <button
                            type="button"
                            aria-pressed={isBody}
                            onClick={() => onChangeBodyFont(font.family)}
                            className={`cursor-pointer rounded-md border px-1.5 py-1 text-[10px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                              isBody
                                ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)] text-[var(--color-accent)]'
                                : 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)]/45'
                            }`}
                          >
                            Body
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Font Combination Presets
              </p>
              <div className="mt-2 space-y-2">
                {FONT_PRESETS.map((preset) => {
                  const active = preset.id === selectedFont.id;

                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onSelectFont(preset)}
                      className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                        active
                          ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)]'
                          : 'border-[var(--color-border)] bg-[var(--color-surface-elevated)] hover:border-[var(--color-accent)]/45'
                      }`}
                    >
                      <div>
                        <p
                          className="text-[14px] font-semibold text-[var(--color-text-primary)]"
                          style={{ fontFamily: preset.headingFamily }}
                        >
                          {preset.headingFont}{' '}
                          <span className="font-normal text-[var(--color-text-muted)]">+</span>{' '}
                          <span
                            className="font-medium text-[var(--color-text-secondary)]"
                            style={{ fontFamily: preset.bodyFamily }}
                          >
                            {preset.bodyFont}
                          </span>
                        </p>
                        <p className="mt-0.5 text-[11.5px] text-[var(--color-text-muted)]">
                          Heading: {preset.headingFont} · Body:{' '}
                          {preset.bodyFont}
                        </p>
                      </div>

                      {active && (
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent)] text-[var(--color-accent-contrast)]">
                          <Check className="h-3 w-3" strokeWidth={2.4} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </motion.div>
        )}
      </div>
    </div>
  );
};
