import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  Loader2,
  Moon,
  Palette,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Sun,
  Type,
  Undo2,
  X,
  Boxes,
  LayoutTemplate,
} from 'lucide-react';
import {
  COLOR_TOKEN_GROUPS,
  COLOR_TOKEN_LABELS,
  FONT_BY_FAMILY,
  FONT_CATALOG,
  FONT_CATEGORIES,
  FONT_PAIRINGS,
  INITIAL_PALETTE_IDS,
  VISUAL_STYLES,
  applyComponentsPatch,
  applyFontCombinationToDesign,
  applyGeneratedPaletteToDesign,
  applyTypographyPairingToDesign,
  applyVisualStylePatch,
  applyVisualStyleToDesign,
  collectDesignFonts,
  fontStack,
  generatePaletteBatch,
  loadGoogleFontsStylesheet,
  radiusClassFor,
  resolveDesignPalette,
  resolveDesignTokens,
  resolvePalette,
  setDesignMode,
  tokenContrastWarnings,
  withCustomColorToken,
  type ColorTokenKey,
  type DesignMode,
  type DesignTypography,
  type FontCategory,
  type ProjectDesignSystem,
  type TypographyRoleConfig,
  type VisualStyleState,
} from '../../../shared/designSystem';
import type { StyleSubScreen } from './workspaceData';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

export type DesignSaveState = 'idle' | 'applying' | 'saving' | 'saved' | 'error';

export interface WorkspaceStylePanelProps {
  subScreen: StyleSubScreen;
  onChangeSubScreen: (next: StyleSubScreen) => void;
  onCloseStylePanel: () => void;
  designSystem: ProjectDesignSystem;
  designReady: boolean;
  onChangeDesign: (
    updater: (current: ProjectDesignSystem) => ProjectDesignSystem,
    options?: { historyGroup?: string; recordHistory?: boolean }
  ) => void;
  saveState: DesignSaveState;
  saveError: string | null;
  onRetrySave: () => void;
  onSaveNow: () => void;
  hasUnsavedChanges: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onResetSaved: () => void;
  onResetInitial: () => void;
  isLiveProject: boolean;
}

/* -------------------------------------------------------------------------- */
/* Small preview/edit primitives                                              */
/* -------------------------------------------------------------------------- */

const TokenColorField: React.FC<{
  tokenKey: ColorTokenKey;
  value: string;
  onChange: (key: ColorTokenKey, value: string) => void;
}> = ({ tokenKey, value, onChange }) => {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const valid = /^#[0-9a-fA-F]{6}$/.test(draft);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-elevated)] px-2 py-1.5">
      <input
        type="color"
        aria-label={`${COLOR_TOKEN_LABELS[tokenKey]} color picker`}
        value={valid ? draft : value}
        onChange={(event) => onChange(tokenKey, event.target.value.toUpperCase())}
        className="h-6 w-6 shrink-0 cursor-pointer overflow-hidden rounded border border-[var(--color-border)] bg-transparent p-0"
      />
      <div className="min-w-0 flex-1">
        <span className="block truncate text-[10px] font-medium text-[var(--color-text-secondary)]">
          {COLOR_TOKEN_LABELS[tokenKey]}
        </span>
        <input
          type="text"
          aria-label={`${COLOR_TOKEN_LABELS[tokenKey]} HEX value`}
          aria-invalid={!valid}
          value={draft}
          maxLength={7}
          spellCheck={false}
          onChange={(event) => {
            const next = event.target.value.toUpperCase();
            setDraft(next);
            if (/^#[0-9a-fA-F]{6}$/.test(next)) onChange(tokenKey, next);
          }}
          onBlur={() => {
            if (!valid) setDraft(value);
          }}
          className={`w-full rounded border bg-transparent px-1 py-0.5 font-mono text-[10px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
            valid ? 'border-transparent text-[var(--color-text-muted)]' : 'border-red-400 text-red-600'
          }`}
        />
      </div>
    </div>
  );
};

const DesignPreview: React.FC<{ design: ProjectDesignSystem }> = ({ design }) => {
  const palette = resolveDesignPalette(design);
  const t = palette.tokens;
  const vs = design.visualStyle;
  const comp = design.components;
  const typo = design.typography;
  const headingFont = fontStack(typo.headingFontFamily);
  const bodyFont = fontStack(typo.bodyFontFamily);
  const roleFont = (role: TypographyRoleConfig) =>
    role.fontFamily === 'inherit' ? bodyFont : fontStack(role.fontFamily);
  const cardRadius = comp.cards.radius || vs.cardRadius;
  const buttonRadius = comp.buttons.radius || vs.buttonRadius;
  const cardShadow =
    vs.cardAppearance === 'brutal'
      ? `4px 4px 0 ${t.borderStrong}`
      : comp.cards.shadow
        ? '0 10px 28px rgba(0,0,0,0.10)'
        : 'none';
  return (
    <div
      className="overflow-hidden rounded-xl border"
      style={{ borderColor: t.border, background: t.background }}
    >
      <div
        className="flex items-center justify-between px-3 py-2"
        style={{ background: t.surface, borderBottom: `1px solid ${t.border}` }}
      >
        <span
          className="text-[12px] font-semibold"
          style={{ color: t.textPrimary, fontFamily: headingFont, fontWeight: typo.headingFontWeight }}
        >
          {palette.name}
        </span>
        <div
          className="flex items-center gap-2 text-[10px]"
          style={{ fontFamily: roleFont(typo.nav), fontWeight: typo.nav.fontWeight, color: t.textSecondary }}
        >
          <span style={{ color: t.primary }}>Home</span>
          <span>Work</span>
          <span>Contact</span>
        </div>
      </div>
      <div className="px-3 py-3">
        <p
          className="text-[19px] leading-tight"
          style={{
            color: t.textPrimary,
            fontFamily: headingFont,
            fontWeight: typo.headingFontWeight,
            lineHeight: typo.headingLineHeight,
            letterSpacing: typo.headingLetterSpacing,
          }}
        >
          Design that feels intentional.
        </p>
        <p
          className="mt-1 text-[11px]"
          style={{ color: t.textSecondary, fontFamily: bodyFont, lineHeight: typo.bodyLineHeight }}
        >
          A representative page preview with real theme tokens, component mapping and hierarchy.
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <span
            className="px-3 py-1.5 text-[10.5px]"
            style={{
              background: t.primary,
              color: t.primaryForeground,
              borderRadius: buttonRadius,
              fontFamily: roleFont(typo.button),
              fontWeight: typo.button.fontWeight,
            }}
          >
            Primary action
          </span>
          <span
            className="px-3 py-1.5 text-[10.5px]"
            style={{
              background: t.surface,
              color: t.textPrimary,
              border: `${comp.buttons.borderWidth} solid ${t.border}`,
              borderRadius: buttonRadius,
              fontFamily: roleFont(typo.button),
              fontWeight: typo.button.fontWeight,
            }}
          >
            Secondary
          </span>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div
            className="p-2.5"
            style={{
              background: t.surface,
              border: `${comp.cards.borderWidth} solid ${t.border}`,
              borderRadius: cardRadius,
              boxShadow: cardShadow,
            }}
          >
            <span
              className="block text-[10px]"
              style={{
                color: t.textMuted,
                fontFamily: roleFont(typo.label),
                fontWeight: typo.label.fontWeight,
                letterSpacing: typo.label.letterSpacing,
                textTransform: typo.label.textTransform,
              }}
            >
              Label
            </span>
            <p
              className="mt-0.5 text-[12px] font-semibold"
              style={{ color: t.textPrimary, fontFamily: headingFont }}
            >
              Feature card
            </p>
            <p className="mt-0.5 text-[10px]" style={{ color: t.textSecondary, fontFamily: bodyFont }}>
              Cards follow the component contract.
            </p>
          </div>
          <div
            className="p-2.5"
            style={{
              background: t.surface,
              border: `${comp.cards.borderWidth} solid ${t.border}`,
              borderRadius: cardRadius,
              boxShadow: cardShadow,
            }}
          >
            <span className="block text-[10px]" style={{ color: t.textMuted, fontFamily: bodyFont }}>
              Work email
            </span>
            <div
              className="mt-1 px-2 py-1 text-[10px]"
              style={{
                background: t.surfaceElevated,
                color: t.textMuted,
                border: `${comp.inputs.borderWidth} solid ${t.inputBorder}`,
                borderRadius: comp.inputs.radius || vs.inputRadius,
                fontFamily: bodyFont,
              }}
            >
              you@studio.co
            </div>
            <span
              className="mt-1.5 inline-block px-2 py-0.5 text-[9px]"
              style={{
                background: t.successBackground,
                color: t.success,
                borderRadius: comp.badges.radius,
                fontFamily: bodyFont,
              }}
            >
              Available
            </span>
          </div>
        </div>
      </div>
      <div
        className="flex items-center justify-between px-3 py-2 text-[10px]"
        style={{
          background: t.backgroundSecondary,
          borderTop: `1px solid ${t.border}`,
          color: t.textMuted,
          fontFamily: bodyFont,
        }}
      >
        <span>Footer navigation</span>
        <span>© Studio</span>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Main Style Panel                                                           */
/* -------------------------------------------------------------------------- */

export const WorkspaceStylePanel: React.FC<WorkspaceStylePanelProps> = ({
  subScreen,
  onChangeSubScreen,
  onCloseStylePanel,
  designSystem,
  designReady,
  onChangeDesign,
  saveState,
  saveError,
  onRetrySave,
  onSaveNow,
  hasUnsavedChanges,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onResetSaved,
  onResetInitial,
  isLiveProject,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const [fontSearch, setFontSearch] = useState('');
  const [fontCategory, setFontCategory] = useState<FontCategory | 'All'>('All');
  const [paletteBatchIds, setPaletteBatchIds] = useState<string[]>([...INITIAL_PALETTE_IDS]);
  const sessionSeedRef = useRef<number | null>(null);
  const paletteCursorRef = useRef(0);
  const seenPalettesRef = useRef<Set<string>>(new Set(INITIAL_PALETTE_IDS));

  // A palette restored from Supabase or selected elsewhere in the workspace is
  // part of the active exploration history and must never be offered again.
  useEffect(() => {
    if (designSystem.palette.id && designSystem.palette.id !== 'custom') {
      seenPalettesRef.current.add(designSystem.palette.id);
    }
  }, [designSystem.palette.id]);

  const mode = designSystem.mode;
  const paletteDef = resolveDesignPalette(designSystem);
  const tokens = paletteDef.tokens;
  const typography = designSystem.typography;
  const visualStyle = designSystem.visualStyle;
  const components = designSystem.components;
  const warnings = useMemo(() => tokenContrastWarnings(tokens), [tokens]);

  const paletteBatch = useMemo(
    () => paletteBatchIds.map((id) => resolvePalette(id, mode)),
    [paletteBatchIds, mode]
  );

  const headingFontInfo =
    FONT_BY_FAMILY.get(typography.headingFontFamily) ?? FONT_CATALOG[0]!;
  const bodyFontInfo =
    FONT_BY_FAMILY.get(typography.bodyFontFamily) ?? FONT_CATALOG[0]!;

  // Lazy-load only the selected font families and weights for panel previews.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const url = loadGoogleFontsStylesheet(collectDesignFonts(designSystem));
    const id = 'mavly-workspace-design-fonts';
    let link = document.getElementById(id) as HTMLLinkElement | null;
    if (!url) {
      link?.remove();
      return;
    }
    if (!link) {
      link = document.createElement('link');
      link.id = id;
      link.rel = 'stylesheet';
      link.setAttribute('data-mavly-fonts', 'workspace');
      document.head.appendChild(link);
    }
    if (link.href !== url) link.href = url;
  }, [
    typography.headingFontFamily,
    typography.bodyFontFamily,
    typography.headingFontWeight,
    typography.bodyFontWeight,
    typography.button.fontFamily,
    typography.nav.fontFamily,
    typography.caption.fontFamily,
    typography.label.fontFamily,
  ]);

  const filteredFonts = FONT_CATALOG.filter((font) => {
    if (fontCategory !== 'All' && font.category !== fontCategory) return false;
    return font.family.toLowerCase().includes(fontSearch.trim().toLowerCase());
  });

  const saveStatusLabel = !designReady
    ? 'Loading design...'
    : saveState === 'error'
      ? 'Save failed'
      : saveState === 'saving' || saveState === 'applying'
        ? 'Saving...'
        : hasUnsavedChanges
          ? 'Unsaved changes'
          : saveState === 'saved'
            ? 'Saved successfully'
            : isLiveProject
              ? 'All changes saved'
              : 'Preview only';

  const canSave = isLiveProject && designReady && hasUnsavedChanges && saveState !== 'saving';

  const headerTitle =
    subScreen === 'colors'
      ? 'Theme & Color Palette'
      : subScreen === 'typography'
        ? 'Typography'
        : subScreen === 'visual'
          ? 'Website Visual Style'
          : subScreen === 'components'
            ? 'Component Styling'
            : subScreen === 'advanced'
              ? 'Advanced Design Controls'
              : 'Design';

  const handleChangePaletteBatch = () => {
    if (sessionSeedRef.current === null) {
      sessionSeedRef.current = (Date.now() ^ Math.floor(Math.random() * 1_000_000_000)) >>> 0;
    }
    const result = generatePaletteBatch({
      seed: sessionSeedRef.current,
      cursor: paletteCursorRef.current,
      excludeIds: seenPalettesRef.current,
      count: 5,
      mode,
    });
    paletteCursorRef.current = result.nextCursor;
    for (const item of result.palettes) seenPalettesRef.current.add(item.id);
    // Guarantee five options; if constraints reduced the batch, fill
    // deterministically while never repeating an explored palette.
    const ids = result.palettes.map((item) => item.id);
    let guard = 0;
    while (ids.length < 5 && guard < 50) {
      guard += 1;
      const extra = generatePaletteBatch({
        seed: sessionSeedRef.current + guard * 7919,
        cursor: paletteCursorRef.current,
        excludeIds: seenPalettesRef.current,
        count: 5 - ids.length,
        mode,
      });
      paletteCursorRef.current = extra.nextCursor;
      for (const item of extra.palettes) {
        if (!seenPalettesRef.current.has(item.id)) {
          seenPalettesRef.current.add(item.id);
          ids.push(item.id);
        }
      }
    }
    setPaletteBatchIds(ids);
  };

  const updateTypography = (
    patch: Partial<DesignTypography>,
    group: string
  ) => {
    onChangeDesign(
      (current) => ({
        ...current,
        typography: { ...current.typography, ...patch },
      }),
      { historyGroup: `typography:${group}` }
    );
  };

  const updateRole = (
    role: 'button' | 'nav' | 'caption' | 'label',
    patch: Partial<TypographyRoleConfig>
  ) => {
    onChangeDesign(
      (current) => ({
        ...current,
        typography: {
          ...current.typography,
          [role]: { ...current.typography[role], ...patch },
        },
      }),
      { historyGroup: `typography:${role}:${Object.keys(patch).join(',')}` }
    );
  };

  const renderTypographyRole = (
    roleKey: 'button' | 'nav' | 'caption' | 'label',
    label: string
  ) => {
    const role = typography[roleKey];
    return (
      <div
        key={roleKey}
        className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3"
      >
        <p className="text-[11px] font-semibold text-[var(--color-text-primary)]">{label}</p>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <label className="block text-[10px] text-[var(--color-text-secondary)]">
            Font
            <select
              value={role.fontFamily}
              onChange={(event) => updateRole(roleKey, { fontFamily: event.target.value })}
              className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <option value="inherit">Inherit body font</option>
              {FONT_CATALOG.map((font) => (
                <option key={font.family} value={font.family}>
                  {font.family}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-[10px] text-[var(--color-text-secondary)]">
            Weight
            <select
              value={role.fontWeight}
              onChange={(event) => updateRole(roleKey, { fontWeight: Number(event.target.value) })}
              className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              {[300, 400, 500, 600, 700, 800].map((weight) => (
                <option key={weight} value={weight}>
                  {weight}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-[10px] text-[var(--color-text-secondary)]">
            Size
            <select
              value={role.fontSize}
              onChange={(event) => updateRole(roleKey, { fontSize: event.target.value })}
              className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              {['10px', '11px', '12px', '13px', '14px', '16px', '18px'].map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-[10px] text-[var(--color-text-secondary)]">
            Transform
            <select
              value={role.textTransform}
              onChange={(event) =>
                updateRole(roleKey, {
                  textTransform: event.target.value as TypographyRoleConfig['textTransform'],
                })
              }
              className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <option value="none">None</option>
              <option value="uppercase">Uppercase</option>
              <option value="lowercase">Lowercase</option>
              <option value="capitalize">Capitalize</option>
            </select>
          </label>
        </div>
      </div>
    );
  };

  const selectClass =
    'mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5 text-[11px] text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]';

  const parsePx = (value: string, fallback: number): number => {
    const n = Number.parseFloat(value);
    return Number.isFinite(n) ? n : fallback;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--color-surface)]">
      {/* Panel header */}
      <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--color-divider)] px-4">
        <div className="flex items-center gap-2">
          {subScreen !== 'overview' && (
            <button
              type="button"
              onClick={() => onChangeSubScreen('overview')}
              aria-label="Back to Design overview"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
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
          aria-label="Close Design panel"
          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
        >
          <X className="h-4 w-4" strokeWidth={1.85} />
        </button>
      </div>

      {/* Status, mode toggle, save, history */}
      <div className="shrink-0 border-b border-[var(--color-divider)] px-4 py-2">
        <div className="flex items-center justify-between gap-2">
          <span
            role="status"
            aria-live="polite"
            className={`inline-flex min-w-0 items-center gap-1.5 truncate text-[11px] font-medium ${
              saveState === 'error'
                ? 'text-red-600'
                : !hasUnsavedChanges && (saveState === 'saved' || isLiveProject)
                  ? 'text-emerald-700'
                  : 'text-[var(--color-text-muted)]'
            }`}
          >
            {(saveState === 'saving' || saveState === 'applying' || !designReady) && (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin" strokeWidth={2} />
            )}
            {!hasUnsavedChanges && saveState === 'saved' && (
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
            <div className="mr-1 inline-flex overflow-hidden rounded-md border border-[var(--color-border)]">
              {(['light', 'dark'] as DesignMode[]).map((m) => {
                const active = mode === m;
                return (
                  <button
                    key={m}
                    type="button"
                    aria-label={`Use ${m} mode`}
                    aria-pressed={active}
                    onClick={() =>
                      onChangeDesign((current) => setDesignMode(current, m))
                    }
                    className={`flex h-7 w-7 cursor-pointer items-center justify-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                      active
                        ? 'bg-[var(--color-accent-tint-soft)] text-[var(--color-accent)]'
                        : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                    }`}
                  >
                    {m === 'light' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              aria-label="Undo design change"
              title="Undo"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" strokeWidth={1.85} />
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              aria-label="Redo design change"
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
            <button
              type="button"
              onClick={onSaveNow}
              disabled={!canSave}
              aria-label="Save design changes"
              title={canSave ? 'Save changes' : 'No pending changes'}
              className="ml-1 inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[var(--color-accent)] bg-[var(--color-accent)] px-2 text-[10.5px] font-semibold text-[var(--color-accent-contrast)] transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:cursor-not-allowed disabled:border-[var(--color-border)] disabled:bg-[var(--color-surface-subtle)] disabled:text-[var(--color-text-muted)] disabled:opacity-60"
            >
              <Save className="h-3 w-3" strokeWidth={2} />
              Save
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

      {/* Scrollable body */}
      <div className="flex-1 overflow-y-auto overscroll-y-contain p-4">
        {subScreen === 'overview' && (
          <motion.div
            key="design-overview"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: easeMinimal }}
            className="space-y-3.5"
          >
            <button
              type="button"
              onClick={() => onChangeSubScreen('colors')}
              className="group w-full cursor-pointer rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4 text-left transition-colors hover:border-[var(--color-accent)]/50 hover:bg-[var(--color-surface-elevated)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Palette className="h-4 w-4 text-[var(--color-accent)]" strokeWidth={1.85} />
                  <div>
                    <span className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-accent)]">
                      Theme &amp; Color Palette
                    </span>
                    <p className="mt-0.5 text-[13.5px] font-semibold text-[var(--color-text-primary)]">
                      {paletteDef.name}
                    </p>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--color-text-muted)] transition-colors group-hover:text-[var(--color-accent)]" />
              </div>
              <div className="mt-3 grid grid-cols-5 gap-1.5">
                {paletteDef.swatches.map((swatch) => (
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
              <p className="mt-2 text-[11px] text-[var(--color-text-muted)]">
                {paletteDef.description}
              </p>
            </button>

            <button
              type="button"
              onClick={() => onChangeSubScreen('typography')}
              className="group w-full cursor-pointer rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4 text-left transition-colors hover:border-[var(--color-accent)]/50 hover:bg-[var(--color-surface-elevated)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Type className="h-4 w-4 text-[var(--color-accent)]" strokeWidth={1.85} />
                  <div>
                    <span className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-accent)]">
                      Typography
                    </span>
                    <p className="mt-0.5 text-[13.5px] font-semibold text-[var(--color-text-primary)]">
                      {typography.headingFontFamily} + {typography.bodyFontFamily}
                    </p>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--color-text-muted)] transition-colors group-hover:text-[var(--color-accent)]" />
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-elevated)] p-3">
                <div>
                  <span className="block text-[9.5px] uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                    Heading
                  </span>
                  <span
                    className="mt-0.5 block text-[13px] font-semibold text-[var(--color-text-primary)]"
                    style={{ fontFamily: fontStack(typography.headingFontFamily) }}
                  >
                    {typography.headingFontFamily}
                  </span>
                </div>
                <div>
                  <span className="block text-[9.5px] uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                    Body
                  </span>
                  <span
                    className="mt-0.5 block text-[13px] text-[var(--color-text-secondary)]"
                    style={{ fontFamily: fontStack(typography.bodyFontFamily) }}
                  >
                    {typography.bodyFontFamily}
                  </span>
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onChangeSubScreen('visual')}
              className="group w-full cursor-pointer rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4 text-left transition-colors hover:border-[var(--color-accent)]/50 hover:bg-[var(--color-surface-elevated)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <LayoutTemplate className="h-4 w-4 text-[var(--color-accent)]" strokeWidth={1.85} />
                  <div>
                    <span className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-accent)]">
                      Website Visual Style
                    </span>
                    <p className="mt-0.5 text-[13.5px] font-semibold text-[var(--color-text-primary)]">
                      {visualStyle.name}
                    </p>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--color-text-muted)] transition-colors group-hover:text-[var(--color-accent)]" />
              </div>
              <p className="mt-2 text-[11px] text-[var(--color-text-muted)]">
                Radius {visualStyle.cardRadius} · Border {visualStyle.borderWidth} · Shadow {visualStyle.shadowIntensity}
              </p>
            </button>

            <button
              type="button"
              onClick={() => onChangeSubScreen('components')}
              className="group w-full cursor-pointer rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4 text-left transition-colors hover:border-[var(--color-accent)]/50 hover:bg-[var(--color-surface-elevated)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Boxes className="h-4 w-4 text-[var(--color-accent)]" strokeWidth={1.85} />
                  <div>
                    <span className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-accent)]">
                      Component Styling
                    </span>
                    <p className="mt-0.5 text-[13.5px] font-semibold text-[var(--color-text-primary)]">
                      Buttons, cards, inputs &amp; badges
                    </p>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--color-text-muted)] transition-colors group-hover:text-[var(--color-accent)]" />
              </div>
            </button>

            <button
              type="button"
              onClick={() => onChangeSubScreen('advanced')}
              className="group flex w-full cursor-pointer items-center justify-between rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-4 py-3 text-left transition-colors hover:border-[var(--color-accent)]/50 hover:bg-[var(--color-surface-elevated)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <span className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--color-text-primary)]">
                <SlidersHorizontal className="h-4 w-4 text-[var(--color-accent)]" strokeWidth={1.85} />
                Advanced Design Controls
              </span>
              <ChevronRight className="h-4 w-4 text-[var(--color-text-muted)] group-hover:text-[var(--color-accent)]" />
            </button>

            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3">
              <p className="mb-2 text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Representative website preview
              </p>
              <DesignPreview design={designSystem} />
            </div>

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

        {subScreen === 'colors' && (
          <motion.div
            key="design-colors"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: easeMinimal }}
            className="space-y-5"
          >
            <div className="rounded-xl border border-[var(--color-accent)]/60 bg-[var(--color-accent-tint-soft)] p-3.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-[10px] font-medium uppercase tracking-[0.06em] text-[var(--color-accent)]">
                    Selected palette
                  </span>
                  <p className="mt-0.5 text-[13.5px] font-semibold text-[var(--color-text-primary)]">
                    {paletteDef.name}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[var(--color-text-muted)]">
                    {paletteDef.description}
                  </p>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--color-accent)] px-2 py-0.5 text-[9.5px] font-semibold text-[var(--color-accent-contrast)]">
                  <Check className="h-3 w-3" strokeWidth={2.4} />
                  {hasUnsavedChanges ? 'Selected · unsaved' : 'Selected · saved'}
                </span>
              </div>
              <div className="mt-3 grid grid-cols-5 gap-1.5">
                {paletteDef.swatches.map((swatch) => (
                  <div key={swatch.label} className="min-w-0 text-center">
                    <div
                      className="h-8 w-full rounded-md border border-[var(--color-border-strong)]"
                      style={{ backgroundColor: swatch.hex }}
                    />
                    <span className="mt-1 block truncate text-[9.5px] font-medium text-[var(--color-text-secondary)]">
                      {swatch.label}
                    </span>
                    <span className="block truncate font-mono text-[8.5px] text-[var(--color-text-muted)]">
                      {swatch.hex}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                    Palette discovery
                  </p>
                  <p className="mt-0.5 text-[10.5px] text-[var(--color-text-muted)]">
                    Explore five new combinations at a time. Your selected palette stays unchanged until you pick another.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleChangePaletteBatch}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-accent)] bg-[var(--color-accent)] px-3 py-2 text-[11px] font-semibold text-[var(--color-accent-contrast)] transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} />
                  Change Colors
                </button>
              </div>

              <div className="mt-3 space-y-2.5">
                {paletteBatch.map((palette) => {
                  const active = palette.id === paletteDef.id;
                  const swatches = [
                    { label: 'BG', hex: palette.tokens.background, token: 'background' },
                    { label: 'Surface', hex: palette.tokens.surface, token: 'surface' },
                    { label: 'Primary', hex: palette.tokens.primary, token: 'primary' },
                    { label: 'Dark', hex: palette.tokens.textPrimary, token: 'textPrimary' },
                    { label: 'Accent', hex: palette.tokens.accent, token: 'accent' },
                  ];
                  return (
                    <button
                      key={palette.id}
                      type="button"
                      onClick={() =>
                        onChangeDesign((current) =>
                          applyGeneratedPaletteToDesign(current, palette.id)
                        )
                      }
                      aria-pressed={active}
                      className={`w-full cursor-pointer rounded-xl border p-3.5 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                        active
                          ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)]'
                          : 'border-[var(--color-border)] bg-[var(--color-surface-elevated)] hover:border-[var(--color-accent)]/45'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <span className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                            {palette.name}
                          </span>
                          <p className="mt-0.5 text-[10.5px] leading-snug text-[var(--color-text-muted)]">
                            {palette.description}
                          </p>
                        </div>
                        {active && (
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent)] text-[var(--color-accent-contrast)]">
                            <Check className="h-3 w-3" strokeWidth={2.4} />
                          </span>
                        )}
                      </div>
                      <div className="mt-2.5 flex h-7 w-full overflow-hidden rounded-lg border border-[var(--color-border)]">
                        {swatches.map((swatch) => (
                          <div
                            key={`${palette.id}-${swatch.token}`}
                            className="flex-1"
                            style={{ backgroundColor: swatch.hex }}
                            title={`${swatch.label}: ${swatch.hex}`}
                          />
                        ))}
                      </div>
                      <div className="mt-1.5 grid grid-cols-5 gap-1">
                        {swatches.map((swatch) => (
                          <span
                            key={`${palette.id}-label-${swatch.token}`}
                            className="truncate text-center font-mono text-[8.5px] text-[var(--color-text-muted)]"
                            title={`${swatch.label}: ${swatch.hex}`}
                          >
                            {swatch.hex}
                          </span>
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </motion.div>
        )}

        {subScreen === 'typography' && (
          <motion.div
            key="design-typography"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: easeMinimal }}
            className="space-y-5"
          >
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Curated font pairings
              </p>
              <div className="mt-2 grid grid-cols-1 gap-2">
                {FONT_PAIRINGS.map((pairing) => {
                  const active = typography.pairing === pairing.id;
                  return (
                    <button
                      key={pairing.id}
                      type="button"
                      onClick={() =>
                        onChangeDesign((current) =>
                          applyTypographyPairingToDesign(current, pairing.id)
                        )
                      }
                      aria-pressed={active}
                      className={`w-full cursor-pointer rounded-xl border px-3.5 py-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                        active
                          ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)]'
                          : 'border-[var(--color-border)] bg-[var(--color-surface-elevated)] hover:border-[var(--color-accent)]/45'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">
                          {pairing.name}
                        </span>
                        {active && (
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent)] text-[var(--color-accent-contrast)]">
                            <Check className="h-3 w-3" strokeWidth={2.4} />
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[11.5px] text-[var(--color-text-primary)]">
                        <span style={{ fontFamily: fontStack(pairing.headingFont), fontWeight: pairing.headingWeight }}>
                          {pairing.headingFont}
                        </span>{' '}
                        <span className="text-[var(--color-text-muted)]">+</span>{' '}
                        <span style={{ fontFamily: fontStack(pairing.bodyFont) }}>{pairing.bodyFont}</span>
                      </p>
                      <p className="mt-0.5 text-[10.5px] text-[var(--color-text-muted)]">
                        {pairing.description}
                      </p>
                    </button>
                  );
                })}
                {typography.pairing === 'custom' && (
                  <p className="rounded-lg border border-[var(--color-divider)] px-3 py-2 text-[11px] font-medium text-[var(--color-text-secondary)]">
                    Custom pairing active
                  </p>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5">
              <p className="text-[11px] font-semibold text-[var(--color-text-primary)]">
                Typography preview
              </p>
              <div className="mt-2 rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-elevated)] p-3">
                <p
                  className="text-[22px] leading-tight text-[var(--color-text-primary)]"
                  style={{
                    fontFamily: fontStack(typography.headingFontFamily),
                    fontWeight: typography.headingFontWeight,
                    lineHeight: typography.headingLineHeight,
                    letterSpacing: typography.headingLetterSpacing,
                  }}
                >
                  Large heading Aa
                </p>
                <p
                  className="mt-2 text-[14px] font-semibold text-[var(--color-text-primary)]"
                  style={{
                    fontFamily: fontStack(typography.headingFontFamily),
                    fontWeight: typography.headingFontWeight,
                    letterSpacing: typography.headingLetterSpacing,
                  }}
                >
                  Section heading
                </p>
                <p
                  className="mt-1.5 text-[12px] text-[var(--color-text-secondary)]"
                  style={{
                    fontFamily: fontStack(typography.bodyFontFamily),
                    fontWeight: typography.bodyFontWeight,
                    lineHeight: typography.bodyLineHeight,
                    letterSpacing: typography.bodyLetterSpacing,
                  }}
                >
                  Paragraph text shows the body typography with readable line height and spacing.
                </p>
                <p
                  className="mt-1.5 text-[11px] text-[var(--color-text-muted)]"
                  style={{
                    fontFamily:
                      typography.nav.fontFamily === 'inherit'
                        ? fontStack(typography.bodyFontFamily)
                        : fontStack(typography.nav.fontFamily),
                    fontWeight: typography.nav.fontWeight,
                    fontSize: typography.nav.fontSize,
                    letterSpacing: typography.nav.letterSpacing,
                    textTransform: typography.nav.textTransform,
                  }}
                >
                  Home · About · Services
                </p>
                <div className="mt-2.5 flex items-center gap-2">
                  <span
                    className="px-3 py-1.5 text-[11px]"
                    style={{
                      background: tokens.primary,
                      color: tokens.primaryForeground,
                      borderRadius: components.buttons.radius,
                      fontFamily:
                        typography.button.fontFamily === 'inherit'
                          ? fontStack(typography.bodyFontFamily)
                          : fontStack(typography.button.fontFamily),
                      fontWeight: typography.button.fontWeight,
                      fontSize: typography.button.fontSize,
                      letterSpacing: typography.button.letterSpacing,
                      textTransform: typography.button.textTransform,
                    }}
                  >
                    Button label
                  </span>
                  <span
                    className="text-[10px] text-[var(--color-text-muted)]"
                    style={{
                      fontFamily:
                        typography.caption.fontFamily === 'inherit'
                          ? fontStack(typography.bodyFontFamily)
                          : fontStack(typography.caption.fontFamily),
                      fontWeight: typography.caption.fontWeight,
                      fontSize: typography.caption.fontSize,
                    }}
                  >
                    Small caption text
                  </span>
                </div>
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Headings
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3">
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Font family
                  <select
                    value={typography.headingFontFamily}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyFontCombinationToDesign(
                          current,
                          event.target.value,
                          current.typography.bodyFontFamily
                        )
                      )
                    }
                    className={selectClass}
                  >
                    {FONT_CATALOG.map((font) => (
                      <option key={font.family} value={font.family}>
                        {font.family}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Font weight
                  <select
                    value={typography.headingFontWeight}
                    onChange={(event) =>
                      updateTypography({ headingFontWeight: Number(event.target.value) }, 'headingWeight')
                    }
                    className={selectClass}
                  >
                    {headingFontInfo.weights.map((weight) => (
                      <option key={weight} value={weight}>
                        {weight}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Size scale · {typography.headingSizeScale.toFixed(2)}
                  <input
                    type="range"
                    min={0.8}
                    max={1.4}
                    step={0.02}
                    value={typography.headingSizeScale}
                    onChange={(event) =>
                      updateTypography({ headingSizeScale: Number(event.target.value) }, 'headingSizeScale')
                    }
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Line height · {typography.headingLineHeight.toFixed(2)}
                  <input
                    type="range"
                    min={0.9}
                    max={1.8}
                    step={0.02}
                    value={typography.headingLineHeight}
                    onChange={(event) =>
                      updateTypography({ headingLineHeight: Number(event.target.value) }, 'headingLineHeight')
                    }
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
                <label className="col-span-2 block text-[10px] text-[var(--color-text-secondary)]">
                  Letter spacing
                  <select
                    value={typography.headingLetterSpacing}
                    onChange={(event) =>
                      updateTypography({ headingLetterSpacing: event.target.value }, 'headingLetterSpacing')
                    }
                    className={selectClass}
                  >
                    {['-0.04em', '-0.03em', '-0.02em', '-0.01em', '0em', '0.01em', '0.02em', '0.04em'].map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Body
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3">
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Font family
                  <select
                    value={typography.bodyFontFamily}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyFontCombinationToDesign(
                          current,
                          current.typography.headingFontFamily,
                          event.target.value
                        )
                      )
                    }
                    className={selectClass}
                  >
                    {FONT_CATALOG.map((font) => (
                      <option key={font.family} value={font.family}>
                        {font.family}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Font weight
                  <select
                    value={typography.bodyFontWeight}
                    onChange={(event) =>
                      updateTypography({ bodyFontWeight: Number(event.target.value) }, 'bodyWeight')
                    }
                    className={selectClass}
                  >
                    {bodyFontInfo.weights.map((weight) => (
                      <option key={weight} value={weight}>
                        {weight}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Font size · {typography.bodySize}px
                  <input
                    type="range"
                    min={12}
                    max={24}
                    step={1}
                    value={typography.bodySize}
                    onChange={(event) =>
                      updateTypography({ bodySize: Number(event.target.value) }, 'bodySize')
                    }
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Line height · {typography.bodyLineHeight.toFixed(2)}
                  <input
                    type="range"
                    min={1.2}
                    max={2.2}
                    step={0.02}
                    value={typography.bodyLineHeight}
                    onChange={(event) =>
                      updateTypography({ bodyLineHeight: Number(event.target.value) }, 'bodyLineHeight')
                    }
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
                <label className="col-span-2 block text-[10px] text-[var(--color-text-secondary)]">
                  Letter spacing
                  <select
                    value={typography.bodyLetterSpacing}
                    onChange={(event) =>
                      updateTypography({ bodyLetterSpacing: event.target.value }, 'bodyLetterSpacing')
                    }
                    className={selectClass}
                  >
                    {['-0.01em', '0em', '0.01em', '0.02em', '0.03em'].map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Additional typography
              </p>
              <div className="mt-2 space-y-2">
                {renderTypographyRole('button', 'Buttons')}
                {renderTypographyRole('nav', 'Navigation')}
                {renderTypographyRole('caption', 'Captions')}
                {renderTypographyRole('label', 'Labels')}
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Font library · {FONT_CATALOG.length} families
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
              <div className="mt-2 flex flex-wrap gap-1.5">
                {(['All', ...FONT_CATEGORIES] as Array<FontCategory | 'All'>).map((category) => (
                  <button
                    key={category}
                    type="button"
                    onClick={() => setFontCategory(category)}
                    className={`cursor-pointer rounded-full border px-2 py-0.5 text-[9.5px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                      fontCategory === category
                        ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)] text-[var(--color-accent)]'
                        : 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)]/45'
                    }`}
                  >
                    {category}
                  </button>
                ))}
              </div>
              <div className="mt-2 max-h-[260px] space-y-1.5 overflow-y-auto pr-0.5">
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
                            onClick={() =>
                              onChangeDesign((current) =>
                                applyFontCombinationToDesign(
                                  current,
                                  font.family,
                                  current.typography.bodyFontFamily
                                )
                              )
                            }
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
                            onClick={() =>
                              onChangeDesign((current) =>
                                applyFontCombinationToDesign(
                                  current,
                                  current.typography.headingFontFamily,
                                  font.family
                                )
                              )
                            }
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
          </motion.div>
        )}

        {subScreen === 'visual' && (
          <motion.div
            key="design-visual"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: easeMinimal }}
            className="space-y-5"
          >
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Visual style families · {VISUAL_STYLES.length}
              </p>
              <p className="mt-0.5 text-[10.5px] text-[var(--color-text-muted)]">
                Switching a style updates radius, borders, shadows, spacing and component defaults instantly.
              </p>
              <div className="mt-2 grid grid-cols-1 gap-2">
                {VISUAL_STYLES.map((style) => {
                  const active = visualStyle.id === style.id;
                  return (
                    <button
                      key={style.id}
                      type="button"
                      onClick={() =>
                        onChangeDesign((current) =>
                          applyVisualStyleToDesign(current, style.id)
                        )
                      }
                      aria-pressed={active}
                      className={`w-full cursor-pointer rounded-xl border p-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                        active
                          ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)]'
                          : 'border-[var(--color-border)] bg-[var(--color-surface-elevated)] hover:border-[var(--color-accent)]/45'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">
                          {style.name}
                        </span>
                        {active && (
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent)] text-[var(--color-accent-contrast)]">
                            <Check className="h-3 w-3" strokeWidth={2.4} />
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[10.5px] leading-snug text-[var(--color-text-muted)]">
                        {style.description}
                      </p>
                      <div className="mt-2 flex items-center gap-1.5">
                        <span
                          className="h-7 w-16 border"
                          style={{
                            borderRadius: style.cardRadius,
                            borderColor: tokens.border,
                            background: tokens.surface,
                            borderWidth: style.borderWidth,
                            boxShadow:
                              style.shadowIntensity === 'none'
                                ? 'none'
                                : '0 3px 8px rgba(0,0,0,0.10)',
                          }}
                        />
                        <span
                          className="px-2 py-1 text-[9px]"
                          style={{
                            borderRadius: style.buttonRadius,
                            background: tokens.primary,
                            color: tokens.primaryForeground,
                          }}
                        >
                          Action
                        </span>
                        <span
                          className="border px-2 py-1 text-[9px]"
                          style={{
                            borderRadius: style.inputRadius,
                            borderColor: tokens.inputBorder,
                            color: tokens.textSecondary,
                          }}
                        >
                          Input
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Customize {visualStyle.name}
              </p>
              <div className="mt-2 space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5">
                <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Card radius · {visualStyle.cardRadius}
                    <input
                      type="range"
                      min={0}
                      max={32}
                      step={1}
                      value={parsePx(visualStyle.cardRadius, 12)}
                      onChange={(event) =>
                        onChangeDesign(
                          (current) =>
                            applyVisualStylePatch(current, { cardRadius: `${event.target.value}px` }),
                          { historyGroup: 'visual:cardRadius' }
                        )
                      }
                      className="mt-2 w-full accent-[var(--color-accent)]"
                    />
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Button radius · {visualStyle.buttonRadius}
                    <input
                      type="range"
                      min={0}
                      max={24}
                      step={1}
                      value={parsePx(visualStyle.buttonRadius, 8)}
                      onChange={(event) =>
                        onChangeDesign(
                          (current) =>
                            applyVisualStylePatch(current, { buttonRadius: `${event.target.value}px` }),
                          { historyGroup: 'visual:buttonRadius' }
                        )
                      }
                      className="mt-2 w-full accent-[var(--color-accent)]"
                    />
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Input radius · {visualStyle.inputRadius}
                    <input
                      type="range"
                      min={0}
                      max={20}
                      step={1}
                      value={parsePx(visualStyle.inputRadius, 8)}
                      onChange={(event) =>
                        onChangeDesign(
                          (current) =>
                            applyVisualStylePatch(current, { inputRadius: `${event.target.value}px` }),
                          { historyGroup: 'visual:inputRadius' }
                        )
                      }
                      className="mt-2 w-full accent-[var(--color-accent)]"
                    />
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Image radius · {visualStyle.imageRadius}
                    <input
                      type="range"
                      min={0}
                      max={32}
                      step={1}
                      value={parsePx(visualStyle.imageRadius, 8)}
                      onChange={(event) =>
                        onChangeDesign(
                          (current) =>
                            applyVisualStylePatch(current, { imageRadius: `${event.target.value}px` }),
                          { historyGroup: 'visual:imageRadius' }
                        )
                      }
                      className="mt-2 w-full accent-[var(--color-accent)]"
                    />
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Border width · {visualStyle.borderWidth}
                    <input
                      type="range"
                      min={0}
                      max={4}
                      step={0.5}
                      value={parsePx(visualStyle.borderWidth, 1)}
                      onChange={(event) =>
                        onChangeDesign(
                          (current) =>
                            applyVisualStylePatch(current, { borderWidth: `${event.target.value}px` }),
                          { historyGroup: 'visual:borderWidth' }
                        )
                      }
                      className="mt-2 w-full accent-[var(--color-accent)]"
                    />
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Shadow intensity
                    <select
                      value={visualStyle.shadowIntensity}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, {
                            shadowIntensity: event.target.value as VisualStyleState['shadowIntensity'],
                          })
                        )
                      }
                      className={selectClass}
                    >
                      {['none', 'subtle', 'soft', 'medium', 'strong'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Surface treatment
                    <select
                      value={visualStyle.surfaceTreatment}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, {
                            surfaceTreatment: event.target.value as VisualStyleState['surfaceTreatment'],
                          })
                        )
                      }
                      className={selectClass}
                    >
                      {['flat', 'outlined', 'elevated', 'soft', 'grid', 'glass', 'neumorphic', 'clay', 'brutal'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Card appearance
                    <select
                      value={visualStyle.cardAppearance}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, {
                            cardAppearance: event.target.value as VisualStyleState['cardAppearance'],
                          })
                        )
                      }
                      className={selectClass}
                    >
                      {['elevated', 'outlined', 'soft', 'grid', 'flat', 'glass', 'clay', 'brutal'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Button appearance
                    <select
                      value={visualStyle.buttonAppearance}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, {
                            buttonAppearance: event.target.value as VisualStyleState['buttonAppearance'],
                          })
                        )
                      }
                      className={selectClass}
                    >
                      {['solid', 'outlined', 'square', 'pill', 'rounded', 'soft'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Input appearance
                    <select
                      value={visualStyle.inputAppearance}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, {
                            inputAppearance: event.target.value as VisualStyleState['inputAppearance'],
                          })
                        )
                      }
                      className={selectClass}
                    >
                      {['outlined', 'filled', 'soft', 'underline', 'brutal'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Modal appearance
                    <select
                      value={visualStyle.modalAppearance}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, {
                            modalAppearance: event.target.value as VisualStyleState['modalAppearance'],
                          })
                        )
                      }
                      className={selectClass}
                    >
                      {['elevated', 'flat', 'glass', 'brutal', 'outlined'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Dropdown appearance
                    <select
                      value={visualStyle.dropdownAppearance}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, {
                            dropdownAppearance: event.target.value as VisualStyleState['dropdownAppearance'],
                          })
                        )
                      }
                      className={selectClass}
                    >
                      {['elevated', 'flat', 'glass', 'brutal', 'outlined'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Navigation appearance
                    <select
                      value={visualStyle.navAppearance}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, {
                            navAppearance: event.target.value as VisualStyleState['navAppearance'],
                          })
                        )
                      }
                      className={selectClass}
                    >
                      {['minimal', 'solid', 'floating', 'glass', 'bordered'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Hover behavior
                    <select
                      value={visualStyle.hoverBehavior}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, {
                            hoverBehavior: event.target.value as VisualStyleState['hoverBehavior'],
                          })
                        )
                      }
                      className={selectClass}
                    >
                      {['subtle', 'lift', 'scale', 'underline', 'none', 'glow'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Focus behavior
                    <select
                      value={visualStyle.focusBehavior}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, {
                            focusBehavior: event.target.value as VisualStyleState['focusBehavior'],
                          })
                        )
                      }
                      className={selectClass}
                    >
                      {['ring', 'outline', 'underline', 'offset-ring'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Transition behavior
                    <select
                      value={visualStyle.transitionBehavior}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, {
                            transitionBehavior: event.target.value as VisualStyleState['transitionBehavior'],
                          })
                        )
                      }
                      className={selectClass}
                    >
                      {['none', 'fast', 'balanced', 'smooth'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Section spacing
                    <select
                      value={visualStyle.sectionSpacing}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, { sectionSpacing: event.target.value })
                        )
                      }
                      className={selectClass}
                    >
                      {['48px', '64px', '80px', '88px', '96px', '104px', '120px', '144px'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Container width
                    <select
                      value={visualStyle.containerWidth}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, { containerWidth: event.target.value })
                        )
                      }
                      className={selectClass}
                    >
                      {['1040px', '1080px', '1120px', '1200px', '1240px', '1280px', '1440px'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[10px] text-[var(--color-text-secondary)]">
                    Grid spacing
                    <select
                      value={visualStyle.gridGap}
                      onChange={(event) =>
                        onChangeDesign((current) =>
                          applyVisualStylePatch(current, { gridGap: event.target.value })
                        )
                      }
                      className={selectClass}
                    >
                      {['16px', '20px', '24px', '28px', '32px'].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
            </div>
          </motion.div>
        )}

        {subScreen === 'components' && (
          <motion.div
            key="design-components"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: easeMinimal }}
            className="space-y-4"
          >
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5">
              <p className="text-[11px] font-semibold text-[var(--color-text-primary)]">Buttons</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Variant
                  <select
                    value={components.buttons.variant}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyComponentsPatch(current, {
                          buttons: { variant: event.target.value as typeof components.buttons.variant },
                        })
                      )
                    }
                    className={selectClass}
                  >
                    {['solid', 'outlined', 'soft', 'ghost'].map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Weight
                  <select
                    value={components.buttons.fontWeight}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyComponentsPatch(current, {
                          buttons: { fontWeight: Number(event.target.value) },
                        })
                      )
                    }
                    className={selectClass}
                  >
                    {[400, 500, 600, 700, 800].map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Radius · {components.buttons.radius}
                  <input
                    type="range"
                    min={0}
                    max={32}
                    step={1}
                    value={parsePx(components.buttons.radius, 8)}
                    onChange={(event) =>
                      onChangeDesign(
                        (current) =>
                          applyComponentsPatch(current, {
                            buttons: { radius: `${event.target.value}px` },
                          }),
                        { historyGroup: 'components:buttonRadius' }
                      )
                    }
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Border width · {components.buttons.borderWidth}
                  <input
                    type="range"
                    min={0}
                    max={4}
                    step={0.5}
                    value={parsePx(components.buttons.borderWidth, 1)}
                    onChange={(event) =>
                      onChangeDesign(
                        (current) =>
                          applyComponentsPatch(current, {
                            buttons: { borderWidth: `${event.target.value}px` },
                          }),
                        { historyGroup: 'components:buttonBorder' }
                      )
                    }
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
                <label className="flex items-center gap-2 text-[10px] text-[var(--color-text-secondary)]">
                  <input
                    type="checkbox"
                    checked={components.buttons.shadow}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyComponentsPatch(current, {
                          buttons: { shadow: event.target.checked },
                        })
                      )
                    }
                    className="accent-[var(--color-accent)]"
                  />
                  Button shadow
                </label>
                <label className="flex items-center gap-2 text-[10px] text-[var(--color-text-secondary)]">
                  <input
                    type="checkbox"
                    checked={components.buttons.uppercase}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyComponentsPatch(current, {
                          buttons: { uppercase: event.target.checked },
                        })
                      )
                    }
                    className="accent-[var(--color-accent)]"
                  />
                  Uppercase labels
                </label>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5">
              <p className="text-[11px] font-semibold text-[var(--color-text-primary)]">Cards</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Variant
                  <select
                    value={components.cards.variant}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyComponentsPatch(current, {
                          cards: { variant: event.target.value as typeof components.cards.variant },
                        })
                      )
                    }
                    className={selectClass}
                  >
                    {['elevated', 'outlined', 'soft', 'flat', 'glass'].map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Padding
                  <select
                    value={components.cards.padding}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyComponentsPatch(current, { cards: { padding: event.target.value } })
                      )
                    }
                    className={selectClass}
                  >
                    {['16px', '20px', '24px', '28px', '32px'].map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Radius · {components.cards.radius}
                  <input
                    type="range"
                    min={0}
                    max={32}
                    step={1}
                    value={parsePx(components.cards.radius, 12)}
                    onChange={(event) =>
                      onChangeDesign(
                        (current) =>
                          applyComponentsPatch(current, {
                            cards: { radius: `${event.target.value}px` },
                          }),
                        { historyGroup: 'components:cardRadius' }
                      )
                    }
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Border width · {components.cards.borderWidth}
                  <input
                    type="range"
                    min={0}
                    max={4}
                    step={0.5}
                    value={parsePx(components.cards.borderWidth, 1)}
                    onChange={(event) =>
                      onChangeDesign(
                        (current) =>
                          applyComponentsPatch(current, {
                            cards: { borderWidth: `${event.target.value}px` },
                          }),
                        { historyGroup: 'components:cardBorder' }
                      )
                    }
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
                <label className="flex items-center gap-2 text-[10px] text-[var(--color-text-secondary)]">
                  <input
                    type="checkbox"
                    checked={components.cards.shadow}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyComponentsPatch(current, {
                          cards: { shadow: event.target.checked },
                        })
                      )
                    }
                    className="accent-[var(--color-accent)]"
                  />
                  Card shadow
                </label>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5">
              <p className="text-[11px] font-semibold text-[var(--color-text-primary)]">Inputs &amp; forms</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Variant
                  <select
                    value={components.inputs.variant}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyComponentsPatch(current, {
                          inputs: { variant: event.target.value as typeof components.inputs.variant },
                        })
                      )
                    }
                    className={selectClass}
                  >
                    {['outlined', 'filled', 'soft', 'underline'].map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Radius · {components.inputs.radius}
                  <input
                    type="range"
                    min={0}
                    max={24}
                    step={1}
                    value={parsePx(components.inputs.radius, 8)}
                    onChange={(event) =>
                      onChangeDesign(
                        (current) =>
                          applyComponentsPatch(current, {
                            inputs: { radius: `${event.target.value}px` },
                          }),
                        { historyGroup: 'components:inputRadius' }
                      )
                    }
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Border width · {components.inputs.borderWidth}
                  <input
                    type="range"
                    min={0}
                    max={4}
                    step={0.5}
                    value={parsePx(components.inputs.borderWidth, 1)}
                    onChange={(event) =>
                      onChangeDesign(
                        (current) =>
                          applyComponentsPatch(current, {
                            inputs: { borderWidth: `${event.target.value}px` },
                          }),
                        { historyGroup: 'components:inputBorder' }
                      )
                    }
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Horizontal padding
                  <select
                    value={components.inputs.paddingX}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyComponentsPatch(current, {
                          inputs: { paddingX: event.target.value },
                        })
                      )
                    }
                    className={selectClass}
                  >
                    {['8px', '10px', '12px', '14px', '16px'].map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5">
              <p className="text-[11px] font-semibold text-[var(--color-text-primary)]">Navigation &amp; badges</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Navigation style
                  <select
                    value={components.navigation.variant}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyComponentsPatch(current, {
                          navigation: {
                            variant: event.target.value as typeof components.navigation.variant,
                          },
                        })
                      )
                    }
                    className={selectClass}
                  >
                    {['minimal', 'solid', 'floating', 'glass', 'bordered'].map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-2 pt-4 text-[10px] text-[var(--color-text-secondary)]">
                  <input
                    type="checkbox"
                    checked={components.navigation.sticky}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyComponentsPatch(current, {
                          navigation: { sticky: event.target.checked },
                        })
                      )
                    }
                    className="accent-[var(--color-accent)]"
                  />
                  Sticky navigation
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Badge radius · {components.badges.radius}
                  <input
                    type="range"
                    min={0}
                    max={24}
                    step={1}
                    value={parsePx(components.badges.radius, 8)}
                    onChange={(event) =>
                      onChangeDesign(
                        (current) =>
                          applyComponentsPatch(current, {
                            badges: { radius: `${event.target.value}px` },
                          }),
                        { historyGroup: 'components:badgeRadius' }
                      )
                    }
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Badge transform
                  <select
                    value={components.badges.textTransform}
                    onChange={(event) =>
                      onChangeDesign((current) =>
                        applyComponentsPatch(current, {
                          badges: {
                            textTransform: event.target.value as typeof components.badges.textTransform,
                          },
                        })
                      )
                    }
                    className={selectClass}
                  >
                    <option value="none">None</option>
                    <option value="uppercase">Uppercase</option>
                  </select>
                </label>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3">
              <p className="mb-2 text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Component preview
              </p>
              <DesignPreview design={designSystem} />
            </div>
          </motion.div>
        )}

        {subScreen === 'advanced' && (
          <motion.div
            key="design-advanced"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: easeMinimal }}
            className="space-y-5"
          >
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Appearance mode
              </p>
              <div className="mt-2 flex gap-2">
                {(['light', 'dark'] as DesignMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => onChangeDesign((current) => setDesignMode(current, m))}
                    aria-pressed={mode === m}
                    className={`flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-[11px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                      mode === m
                        ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)] text-[var(--color-accent)]'
                        : 'border-[var(--color-border)] bg-[var(--color-surface-elevated)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)]/45'
                    }`}
                  >
                    {m === 'light' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                    {m === 'light' ? 'Light mode' : 'Dark mode'}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-[10.5px] text-[var(--color-text-muted)]">
                Every palette includes separately balanced light and dark token sets. Switching mode keeps the selected palette.
              </p>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Layout precision
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3">
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Grid columns · {designSystem.layout.gridColumns}
                  <input
                    type="range"
                    min={1}
                    max={12}
                    step={1}
                    value={designSystem.layout.gridColumns}
                    onChange={(event) =>
                      onChangeDesign(
                        (current) => ({
                          ...current,
                          layout: { ...current.layout, gridColumns: Number(event.target.value) },
                        }),
                        { historyGroup: 'layout:gridColumns' }
                      )
                    }
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
                <label className="block text-[10px] text-[var(--color-text-secondary)]">
                  Content spacing
                  <select
                    value={designSystem.layout.contentSpacing}
                    onChange={(event) =>
                      onChangeDesign((current) => ({
                        ...current,
                        layout: { ...current.layout, contentSpacing: event.target.value },
                      }))
                    }
                    className={selectClass}
                  >
                    {['16px', '20px', '24px', '28px', '32px', '40px'].map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                  Semantic color tokens
                </p>
                {designSystem.palette.id !== 'custom' && (
                  <span className="text-[10px] text-[var(--color-text-muted)]">
                    Editing creates a custom palette
                  </span>
                )}
              </div>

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
                    {warnings.slice(0, 6).map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="mt-2 space-y-3">
                {COLOR_TOKEN_GROUPS.map((group) => (
                  <div key={group.id}>
                    <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                      {group.label}
                    </p>
                    <div className="grid grid-cols-1 gap-1.5 min-[360px]:grid-cols-2">
                      {group.keys.map((key) => (
                        <TokenColorField
                          key={key}
                          tokenKey={key}
                          value={tokens[key]}
                          onChange={(tokenKey, value) =>
                            onChangeDesign(
                              (current) =>
                                withCustomColorToken(current, tokenKey, value, current.mode),
                              { historyGroup: `token:${tokenKey}` }
                            )
                          }
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3">
              <p className="mb-2 text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Live design preview
              </p>
              <DesignPreview design={designSystem} />
            </div>

            <p className="text-[10.5px] leading-snug text-[var(--color-text-muted)]">
              Design changes are deterministic and local. They do not call an AI model, regenerate the website, or consume generation credits.
            </p>
          </motion.div>
        )}
      </div>
    </div>
  );
};
