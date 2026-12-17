import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyComponentsPatch,
  applyFontCombinationToDesign,
  applyGeneratedPaletteToDesign,
  applyPalettePresetToDesign,
  applyThemePresetToDesign,
  applyTypographyPairingToDesign,
  applyVisualStylePatch,
  applyVisualStyleToDesign,
  buildDesignSystemCss,
  buildGoogleFontsLinkTag,
  contrastRatio,
  contrastWarnings,
  createDefaultDesignSystem,
  fontStack,
  parseDesignSystemInput,
  resolveDesignTokens,
  setDesignMode,
  withCustomColorToken,
  COLOR_TOKEN_KEYS,
  type ProjectDesignSystem,
} from '../shared/designSystem.ts';
import {
  FONT_CATALOG,
  FONT_CATEGORIES,
  FONT_PAIRINGS,
  INITIAL_PALETTE_IDS,
  PALETTE_COMBINATION_COUNT,
  VISUAL_STYLES,
  createInitialPaletteBatch,
  generatePaletteBatch,
  isSupportedPaletteId,
  resolvePalette,
  validatePaletteContrast,
} from '../shared/designEngine.ts';
import {
  fontViewFromDesign,
  paletteViewFromDesign,
  themeViewFromDesign,
} from '../src/components/workspace/designSystemView.ts';
import { applyDesignSystemToSource } from '../server/designSystem/sourceInjection.ts';
import { injectDesignSystemIntoPreviewHtml } from '../server/designSystem/previewHtml.ts';
import { DesignSystemRepository } from '../server/designSystem/repository.ts';

function normalized(design: ProjectDesignSystem) {
  const parsed = parseDesignSystemInput(design, { projectId: design.projectId });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error('unreachable');
  return parsed.value;
}

test('default design system contains all semantic tokens and typography/layout values', () => {
  const design = createDefaultDesignSystem('proj_123');
  assert.equal(design.projectId, 'proj_123');
  assert.equal(design.themePreset, 'architectural-porcelain');
  assert.equal(design.colorPalette, 'verdant-sage');
  assert.equal(Object.keys(design.colors).length, 17);
  assert.equal(design.typography.headingFontFamily, 'DM Sans');
  assert.equal(design.typography.bodyFontFamily, 'Inter');
  assert.ok(design.layout.containerWidth.endsWith('px'));
  const parsed = normalized(design);
  assert.equal(parsed.projectId, 'proj_123');
});

test('theme presets change real layout and typography tokens', () => {
  const base = createDefaultDesignSystem('proj_theme');
  const sharp = applyThemePresetToDesign(base, 'editorial-sharp');
  const soft = applyThemePresetToDesign(base, 'soft-atelier');
  const grid = applyThemePresetToDesign(base, 'structured-grid');
  assert.notEqual(sharp.layout.cardRadius, base.layout.cardRadius);
  assert.notEqual(soft.layout.cardRadius, base.layout.cardRadius);
  assert.equal(grid.layout.cardStyle, 'grid');
  assert.equal(grid.layout.layoutPreset, 'modular-grid');
  assert.equal(normalized(sharp).themePreset, 'editorial-sharp');
  assert.equal(normalized(soft).themePreset, 'soft-atelier');
  assert.equal(normalized(grid).themePreset, 'structured-grid');
});

test('palette presets change every semantic color token', () => {
  const base = createDefaultDesignSystem('proj_palette');
  for (const paletteId of [
    'verdant-sage',
    'nordic-slate',
    'terracotta-linen',
    'espresso-stone',
    'midnight-indigo',
  ]) {
    const next = applyPalettePresetToDesign(base, paletteId);
    assert.equal(normalized(next).colorPalette, paletteId);
    if (paletteId !== base.colorPalette) {
      assert.notDeepEqual(next.colors, base.colors);
    }
    for (const value of Object.values(next.colors)) {
      assert.match(value, /^#[0-9A-F]{6}$/);
    }
  }
});

test('font combinations update only selected font families', () => {
  const base = createDefaultDesignSystem('proj_font');
  const next = applyFontCombinationToDesign(base, 'Manrope', 'Open Sans');
  assert.equal(next.typography.headingFontFamily, 'Manrope');
  assert.equal(next.typography.bodyFontFamily, 'Open Sans');
  assert.equal(next.layout.cardRadius, base.layout.cardRadius);
  assert.equal(normalized(next).typography.headingFontFamily, 'Manrope');
});

test('invalid HEX, unknown theme and unknown fonts are rejected, not silently replaced', () => {
  const base = createDefaultDesignSystem('proj_invalid');
  const badHex = parseDesignSystemInput(
    { ...base, colors: { ...base.colors, accentPrimary: 'not-a-color' } },
    { projectId: 'proj_invalid' }
  );
  assert.equal(badHex.ok, false);
  if (!badHex.ok) assert.ok(badHex.errors.some((e) => e.includes('accentPrimary')));

  const badFont = parseDesignSystemInput(
    {
      ...base,
      typography: { ...base.typography, headingFontFamily: 'Comic Unknown' },
    },
    { projectId: 'proj_invalid' }
  );
  assert.equal(badFont.ok, false);
  const badTheme = parseDesignSystemInput(
    { ...base, themePreset: 'unknown-theme' },
    { projectId: 'proj_invalid' }
  );
  assert.equal(badTheme.ok, false);
});

test('custom color edits produce contrast warnings without changing the selected colors', () => {
  const base = createDefaultDesignSystem('proj_contrast');
  const custom = {
    ...base,
    colorPalette: 'custom' as const,
    colors: {
      ...base.colors,
      pageBackground: '#FFFFFF',
      textPrimary: '#F2F2F2',
      surfacePrimary: '#FFFFFF',
      headingColor: '#F5F5F5',
    },
  };
  const parsed = normalized(custom);
  assert.equal(parsed.colorPalette, 'custom');
  assert.equal(parsed.colors.textPrimary, '#F2F2F2');
  assert.ok(contrastRatio('#F2F2F2', '#FFFFFF') < 4.5);
  assert.ok(contrastWarnings(parsed.colors).length > 0);
});

test('generated CSS exposes all semantic color, typography and layout variables', () => {
  const design = applyThemePresetToDesign(
    applyPalettePresetToDesign(createDefaultDesignSystem('proj_css'), 'midnight-indigo'),
    'structured-grid'
  );
  const css = buildDesignSystemCss(design);
  assert.match(css, /--mavly-color-page-background:/);
  assert.match(css, /--mavly-color-accent-primary:/);
  assert.match(css, /--mavly-font-heading:/);
  assert.match(css, /--mavly-font-body:/);
  assert.match(css, /--mavly-card-radius:/);
  assert.match(css, /--mavly-container-width:/);
  assert.match(css, /mavly-design-system:/);
});

test('publishing source injection adds design CSS and font links to every HTML and CSS file', () => {
  const design = applyPalettePresetToDesign(
    createDefaultDesignSystem('proj_publish'),
    'midnight-indigo'
  );
  const source = [
    {
      path: 'index.html',
      content: Buffer.from(
        '<!doctype html><html><head><title>Home</title></head><body><main>Home content</main></body></html>'
      ),
    },
    {
      path: 'about.html',
      content: Buffer.from(
        '<!doctype html><html><head><title>About</title></head><body><main>About content</main></body></html>'
      ),
    },
    {
      path: 'assets/site.css',
      content: Buffer.from('body { background: #111; }'),
    },
  ];
  const output = applyDesignSystemToSource(source, design);
  const htmlFiles = output.filter((file) => file.path.endsWith('.html'));
  assert.equal(htmlFiles.length, 2);
  for (const htmlFile of htmlFiles) {
    const html = htmlFile.content.toString('utf8');
    assert.match(html, /id="mavly-design-system"/);
    assert.match(html, /fonts\.googleapis\.com/);
    assert.match(html, /mavly-color-accent-primary/);
    assert.match(html, /Home content|About content/);
  }
  const css = output.find((file) => file.path === 'assets/site.css')!.content.toString('utf8');
  assert.match(css, /body \{ background: #111; \}/);
  assert.match(css, /mavly-design-system:begin/);
  assert.match(css, /--mavly-color-accent-primary:/);
  const publicCss = output.find((file) => file.path === 'public/mavly-design-system.css');
  assert.ok(publicCss);
  assert.match(publicCss!.content.toString('utf8'), /--mavly-card-radius:/);
});

test('preview HTML injection rewrites same-origin links and assets through the signed proxy', () => {
  const design = applyPalettePresetToDesign(
    createDefaultDesignSystem('proj_preview'),
    'terracotta-linen'
  );
  const targetUrl = new URL('https://preview.totalum-project.com/');
  const html = injectDesignSystemIntoPreviewHtml({
    html: '<html><head><link rel="stylesheet" href="/assets/site.css"></head><body><a href="/about">About</a><img src="/img/hero.png"><a href="https://external.example/">External</a><script src="/assets/app.js"></script></body></html>',
    design,
    targetUrl,
    proxyBaseUrl: '/api/totalum/design-preview/proj_preview',
    token: 'signed-token',
    snapshotId: 'snap-1',
  });
  assert.match(html, /id="mavly-design-system"/);
  assert.match(html, /--mavly-color-page-background:/);
  assert.match(
    html,
    /href="\/api\/totalum\/design-preview\/proj_preview\?token=signed-token&snapshot=snap-1&path=%2Fassets%2Fsite\.css"/
  );
  assert.match(html, /href="\/api\/totalum\/design-preview\/proj_preview\?[^\"]*path=%2Fabout"/);
  assert.match(html, /https:\/\/external\.example\//);
  assert.doesNotMatch(html, /href="\/assets\/site\.css"/);
});

interface FakeRow {
  id: string;
  mavly_project_id: string;
  mavly_owner_id: string;
  design_system: ProjectDesignSystem;
  revision: number;
  updated_at: string;
}

type FakeQueryErrorKey = 'select' | 'insert' | 'update';
interface FakeDesignState {
  rows: FakeRow[];
  nextId: number;
  errors?: Partial<Record<FakeQueryErrorKey, Record<string, unknown>>>;
}

class FakeDesignQuery {
  private op: 'select' | 'insert' | 'update' = 'select';
  private payload: Record<string, unknown> | null = null;
  private filters: Array<[string, unknown]> = [];
  constructor(private readonly client: FakeDesignState) {}
  select() {
    return this;
  }
  insert(payload: Record<string, unknown>) {
    this.op = 'insert';
    this.payload = payload;
    return this;
  }
  update(payload: Record<string, unknown>) {
    this.op = 'update';
    this.payload = payload;
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push([column, value]);
    return this;
  }
  private matches(row: FakeRow) {
    return this.filters.every(([column, value]) =>
      String((row as unknown as Record<string, unknown>)[column]) === String(value)
    );
  }
  private run() {
    const injectedError = this.client.errors?.[this.op];
    if (this.op === 'select') {
      if (injectedError) return { data: null, error: injectedError };
      const row = this.client.rows.find((r) => this.matches(r));
      return { data: row ? { ...row } : null, error: null };
    }
    if (this.op === 'insert') {
      if (injectedError) return { data: null, error: injectedError };
      const payload = this.payload as Record<string, unknown>;
      const duplicate = this.client.rows.some(
        (r) => r.mavly_project_id === payload.mavly_project_id
      );
      if (duplicate) {
        return { data: null, error: { code: '23505', message: 'duplicate key' } };
      }
      const row: FakeRow = {
        id: `row-${this.client.nextId++}`,
        mavly_project_id: String(payload.mavly_project_id),
        mavly_owner_id: String(payload.mavly_owner_id),
        design_system: payload.design_system as ProjectDesignSystem,
        revision: Number(payload.revision),
        updated_at: String(payload.updated_at),
      };
      this.client.rows.push(row);
      return { data: { ...row }, error: null };
    }
    if (injectedError) return { data: null, error: injectedError };
    const row = this.client.rows.find((r) => this.matches(r));
    if (!row) return { data: null, error: null };
    const payload = this.payload as Record<string, unknown>;
    row.design_system = payload.design_system as ProjectDesignSystem;
    row.revision = Number(payload.revision);
    row.updated_at = String(payload.updated_at);
    return { data: { ...row }, error: null };
  }
  maybeSingle() {
    return Promise.resolve(this.run());
  }
  single() {
    return Promise.resolve(this.run());
  }
}

function makeFakeDesignClient() {
  const state: FakeDesignState = { rows: [] as FakeRow[], nextId: 1 };
  return {
    state,
    client: {
      from() {
        return new FakeDesignQuery(state);
      },
    },
  };
}

test('design system repository persists per project and enforces optimistic revisions', async () => {
  const fake = makeFakeDesignClient();
  const repo = new DesignSystemRepository(fake.client as never);
  const ownerA = '11111111-1111-4111-8111-111111111111';
  const ownerB = '22222222-2222-4222-8222-222222222222';

  const missing = await repo.load('proj_a', ownerA);
  assert.equal(missing.ok, true);
  if (missing.ok) {
    assert.equal(missing.exists, false);
    assert.equal(missing.migrated, true);
    assert.equal(missing.design.revision, 0);
  }

  const designA = applyPalettePresetToDesign(
    applyThemePresetToDesign(applyFontCombinationToDesign(createDefaultDesignSystem('proj_a'), 'Manrope', 'DM Sans'), 'soft-atelier'),
    'midnight-indigo'
  );
  const savedA = await repo.save({ projectId: 'proj_a', ownerId: ownerA, rawDesign: designA });
  assert.equal(savedA.ok, true);
  if (savedA.ok) {
    assert.equal(savedA.design.revision, 1);
    assert.equal(savedA.design.themePreset, 'soft-atelier');
    assert.equal(savedA.design.colorPalette, 'midnight-indigo');
    assert.equal(savedA.design.typography.headingFontFamily, 'Manrope');
  }

  const designB = applyPalettePresetToDesign(createDefaultDesignSystem('proj_b'), 'terracotta-linen');
  const savedB = await repo.save({ projectId: 'proj_b', ownerId: ownerB, rawDesign: designB });
  assert.equal(savedB.ok, true);
  if (savedB.ok) assert.equal(savedB.design.revision, 1);

  const loadedA = await repo.load('proj_a', ownerA);
  const loadedB = await repo.load('proj_b', ownerB);
  assert.equal(loadedA.ok && loadedA.design.colorPalette, 'midnight-indigo');
  assert.equal(loadedB.ok && loadedB.design.colorPalette, 'terracotta-linen');
  assert.equal(loadedB.ok && loadedB.design.projectId, 'proj_b');

  const secondDesignA: ProjectDesignSystem = {
    ...designA,
    colorPalette: 'custom',
    colors: { ...designA.colors, accentPrimary: '#123456' },
  };
  const secondSave = await repo.save({
    projectId: 'proj_a',
    ownerId: ownerA,
    rawDesign: secondDesignA,
    baseRevision: 1,
  });
  assert.equal(secondSave.ok, true);
  if (secondSave.ok) {
    assert.equal(secondSave.design.revision, 2);
    assert.equal(secondSave.design.colors.accentPrimary, '#123456');
  }

  const stale = await repo.save({
    projectId: 'proj_a',
    ownerId: ownerA,
    rawDesign: designA,
    baseRevision: 1,
  });
  assert.equal(stale.ok, false);
  if (!stale.ok) {
    assert.equal(stale.status, 409);
    assert.equal(stale.code, 'DESIGN_SYSTEM_REVISION_CONFLICT');
    assert.equal(stale.current?.revision, 2);
  }
  assert.equal(fake.state.rows.length, 2);
});

function kebabToken(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

test('palette engine exposes 1000+ validated combinations and five unique palettes per batch', () => {
  assert.ok(PALETTE_COMBINATION_COUNT >= 1000);
  assert.ok(FONT_CATALOG.length >= 50);
  assert.ok(FONT_CATEGORIES.length >= 8);
  assert.ok(FONT_PAIRINGS.length >= 6);
  assert.ok(VISUAL_STYLES.length >= 12);

  for (const id of INITIAL_PALETTE_IDS) {
    assert.equal(validatePaletteContrast(resolvePalette(id, 'light').tokens).length, 0);
    assert.equal(validatePaletteContrast(resolvePalette(id, 'dark').tokens).length, 0);
  }

  const initial = createInitialPaletteBatch('light');
  assert.equal(initial.length, 5);
  assert.deepEqual(
    initial.map((palette) => palette.id),
    [...INITIAL_PALETTE_IDS]
  );

  const seen = new Set(initial.map((palette) => palette.id));
  const seed = 'design-batch-test-seed';
  let cursor = 0;
  let firstBatchIds: string[] = [];

  for (let index = 0; index < 200; index += 1) {
    const mode = index % 2 === 0 ? 'light' : 'dark';
    const batch = generatePaletteBatch({
      seed,
      cursor,
      excludeIds: seen,
      count: 5,
      mode,
    });
    cursor = batch.nextCursor;
    assert.equal(batch.palettes.length, 5);
    if (index === 0) firstBatchIds = batch.palettes.map((palette) => palette.id);
    for (const palette of batch.palettes) {
      assert.equal(seen.has(palette.id), false, `duplicate palette ${palette.id}`);
      seen.add(palette.id);
      assert.equal(isSupportedPaletteId(palette.id), true);
      assert.equal(validatePaletteContrast(palette.tokens).length, 0);
      assert.deepEqual(resolvePalette(palette.id, mode).tokens, palette.tokens);
    }
  }

  assert.ok(
    seen.size >= 1005,
    `expected at least 1000 unique generated palettes, got ${seen.size - 5}`
  );

  const deterministic = generatePaletteBatch({
    seed,
    cursor: 0,
    excludeIds: new Set(INITIAL_PALETTE_IDS),
    count: 5,
    mode: 'light',
  });
  assert.deepEqual(
    deterministic.palettes.map((palette) => palette.id),
    firstBatchIds
  );
});

test('selecting a generated palette updates every semantic token, CSS component rule and preview adapter', () => {
  const base = createDefaultDesignSystem('proj_palette_select');
  const batch = generatePaletteBatch({
    seed: 'palette-select',
    cursor: 0,
    excludeIds: INITIAL_PALETTE_IDS,
    count: 5,
    mode: 'light',
  });
  const chosen = batch.palettes[0]!;
  const selected = applyGeneratedPaletteToDesign(base, chosen.id);

  assert.equal(selected.palette.id, chosen.id);
  assert.notDeepEqual(selected.colors, base.colors);
  const tokens = resolveDesignTokens(selected);
  assert.deepEqual(tokens, chosen.tokens);
  assert.deepEqual(selected.colors, {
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
  });

  const normalizedDesign = normalized(selected);
  assert.equal(normalizedDesign.palette.id, chosen.id);
  assert.deepEqual(resolveDesignTokens(normalizedDesign), tokens);

  const css = buildDesignSystemCss(normalizedDesign);
  for (const key of COLOR_TOKEN_KEYS) {
    assert.ok(
      css.includes(`--mavly-color-${kebabToken(key)}: ${tokens[key]};`),
      `missing CSS token ${key}`
    );
  }
  for (const selector of [
    'header, nav, [role="navigation"]',
    'section[class*="hero"]',
    '[class*="pricing"]',
    'button, [role="button"]',
    'article, [class*="card"]',
    'input, textarea, select',
    'form, [class*="form-"]',
    '[role="menu"], [role="listbox"]',
    'table {',
    '[role="dialog"], dialog',
    '[class*="toast"], [class*="notification"]',
    'footer {',
  ]) {
    assert.ok(css.includes(selector), `missing component selector ${selector}`);
  }

  const paletteView = paletteViewFromDesign(normalizedDesign);
  assert.equal(paletteView.id, chosen.id);
  assert.equal(paletteView.background, tokens.background);
  assert.equal(paletteView.surface, tokens.surface);
  assert.equal(paletteView.accent, tokens.primary);
  assert.equal(paletteView.accentContrast, tokens.primaryForeground);
  assert.equal(paletteView.text, tokens.textPrimary);
  assert.deepEqual(
    paletteView.swatches.map((swatch) => swatch.hex),
    [tokens.background, tokens.surface, tokens.primary, tokens.textPrimary, tokens.accent]
  );
});

test('typography, visual style, and component changes update tokens, font links and generated CSS', () => {
  const base = createDefaultDesignSystem('proj_style');
  let design = applyTypographyPairingToDesign(base, 'editorial');
  assert.notEqual(
    design.typography.headingFontFamily,
    base.typography.headingFontFamily
  );
  const fontTag = buildGoogleFontsLinkTag(design);
  assert.match(fontTag, /fonts\.googleapis\.com/);
  assert.match(fontTag, /data-mavly-fonts="true"/);
  let css = buildDesignSystemCss(design);
  assert.ok(
    css.includes(
      `--mavly-font-heading: ${fontStack(design.typography.headingFontFamily)};`
    )
  );
  assert.ok(
    css.includes(`--mavly-font-body: ${fontStack(design.typography.bodyFontFamily)};`)
  );

  design = applyVisualStyleToDesign(design, 'brutalist');
  assert.equal(design.visualStyle.id, 'brutalist');
  assert.equal(design.components.cards.radius, '0px');
  assert.equal(design.layout.borderWidth, '2px');
  css = buildDesignSystemCss(design);
  assert.ok(css.includes('--mavly-card-radius: 0px;'));
  assert.ok(css.includes('--mavly-border-width: 2px;'));
  assert.ok(css.includes('border-style: solid;'));

  const themeView = themeViewFromDesign(design);
  assert.equal(themeView.id, 'brutalist');
  assert.equal(themeView.cardShadowClass, 'shadow-2xl');

  design = applyVisualStylePatch(design, {
    cardRadius: '18px',
    buttonRadius: '4px',
    borderWidth: '3px',
    focusBehavior: 'underline',
  });
  assert.equal(design.components.cards.radius, '18px');
  assert.equal(design.components.buttons.radius, '4px');
  assert.equal(design.layout.borderWidth, '3px');
  css = buildDesignSystemCss(design);
  assert.ok(css.includes('--mavly-card-radius: 18px;'));
  assert.ok(css.includes('--mavly-button-radius: 4px;'));
  assert.ok(css.includes('text-decoration: underline !important;'));

  design = applyComponentsPatch(design, {
    buttons: { variant: 'outlined', uppercase: true, paddingX: '22px' },
    cards: { variant: 'glass', padding: '30px' },
    inputs: { variant: 'underline', paddingY: '14px' },
  });
  css = buildDesignSystemCss(design);
  assert.ok(css.includes('--mavly-card-padding: 30px;'));
  assert.ok(css.includes('--mavly-input-padding-y: 14px;'));
  assert.ok(css.includes('text-transform: uppercase'));
  assert.ok(css.includes('border-bottom-width: max(1px, var(--mavly-input-border-width)) !important;'));

  const parsed = normalized(design);
  assert.equal(parsed.visualStyle.id, 'brutalist');
  assert.equal(parsed.components.buttons.variant, 'outlined');
  assert.equal(parsed.components.buttons.uppercase, true);
  assert.equal(parsed.components.cards.padding, '30px');

  const fontView = fontViewFromDesign(design);
  assert.equal(fontView.headingFont, design.typography.headingFontFamily);
  assert.equal(fontView.bodyFont, design.typography.bodyFontFamily);
});

test('light and dark mode switch recalculates tokens and preserves custom edits per mode', () => {
  const base = createDefaultDesignSystem('proj_mode');
  const lightTokens = resolveDesignTokens(base, 'light');
  const dark = setDesignMode(base, 'dark');
  const darkTokens = resolveDesignTokens(dark);
  assert.equal(dark.mode, 'dark');
  assert.notDeepEqual(darkTokens, lightTokens);
  assert.equal(validatePaletteContrast(darkTokens).length, 0);
  const darkCss = buildDesignSystemCss(dark);
  assert.ok(darkCss.includes('color-scheme: dark;'));
  assert.ok(darkCss.includes(`--mavly-color-background: ${darkTokens.background};`));
  assert.equal(paletteViewFromDesign(dark).background, darkTokens.background);

  const editedDark = withCustomColorToken(dark, 'primary', '#123456', 'dark');
  assert.equal(editedDark.palette.id, 'custom');
  assert.equal(editedDark.customPalette?.dark.primary, '#123456');
  assert.equal(editedDark.customPalette?.light.primary, lightTokens.primary);

  const switchedLight = setDesignMode(editedDark, 'light');
  assert.equal(resolveDesignTokens(switchedLight).primary, lightTokens.primary);
  const switchedDark = setDesignMode(switchedLight, 'dark');
  assert.equal(resolveDesignTokens(switchedDark).primary, '#123456');

  const parsed = normalized(switchedDark);
  assert.equal(parsed.mode, 'dark');
  assert.equal(parsed.palette.id, 'custom');
  assert.equal(resolveDesignTokens(parsed).primary, '#123456');
});

test('saved design survives refresh/reopen and updated theme propagates to preview and published output', async () => {
  const fake = makeFakeDesignClient();
  const owner = '11111111-1111-4111-8111-111111111111';
  const projectId = 'proj_published';
  const repo = new DesignSystemRepository(fake.client as never);

  let design = createDefaultDesignSystem(projectId);
  design = applyPalettePresetToDesign(design, 'midnight-indigo');
  design = applyTypographyPairingToDesign(design, 'editorial');
  design = applyVisualStyleToDesign(design, 'glassmorphism');
  design = setDesignMode(design, 'dark');
  const firstSave = await repo.save({ projectId, ownerId: owner, rawDesign: design });
  assert.equal(firstSave.ok, true);
  if (!firstSave.ok) return;
  assert.equal(firstSave.design.revision, 1);

  // Refresh / reopen uses a brand new repository instance against Supabase.
  const reopenedRepo = new DesignSystemRepository(fake.client as never);
  const reopened = await reopenedRepo.load(projectId, owner);
  assert.equal(reopened.ok, true);
  if (!reopened.ok) return;
  assert.equal(reopened.exists, true);
  assert.equal(reopened.design.revision, 1);
  assert.equal(reopened.design.mode, 'dark');
  assert.equal(reopened.design.colorPalette, 'midnight-indigo');
  assert.equal(reopened.design.typography.pairing, 'editorial');
  assert.equal(reopened.design.visualStyle.id, 'glassmorphism');
  const firstTokens = resolveDesignTokens(reopened.design);

  const publishedSource = [
    {
      path: 'index.html',
      content: Buffer.from('<!doctype html><html><head><title>Site</title></head><body><main>Body</main></body></html>'),
    },
  ];
  const previewFirst = injectDesignSystemIntoPreviewHtml({
    html: '<html><head></head><body><main>Body</main></body></html>',
    design: reopened.design,
    targetUrl: new URL('https://preview.totalum-project.com/'),
    proxyBaseUrl: '/api/totalum/design-preview/proj_published',
    token: 'token',
  });
  const publishFirst = applyDesignSystemToSource(publishedSource, reopened.design);
  const publishFirstHtml = publishFirst.find((file) => file.path === 'index.html')!.content.toString('utf8');
  const publishFirstCss = publishFirst.find((file) => file.path === 'public/mavly-design-system.css')!.content.toString('utf8');
  for (const output of [previewFirst, publishFirstHtml, publishFirstCss]) {
    assert.ok(output.includes(`--mavly-color-primary: ${firstTokens.primary};`));
    assert.ok(output.includes('mavly-design-system:1:proj_published'));
  }

  // Change and save the theme again, then reload and publish again.
  let updated = reopened.design;
  updated = applyPalettePresetToDesign(updated, 'terracotta-linen');
  updated = applyTypographyPairingToDesign(updated, 'modern');
  updated = applyVisualStyleToDesign(updated, 'editorial-luxury');
  updated = setDesignMode(updated, 'light');
  const secondSave = await reopenedRepo.save({
    projectId,
    ownerId: owner,
    rawDesign: updated,
    baseRevision: reopened.design.revision,
  });
  assert.equal(secondSave.ok, true);
  if (!secondSave.ok) return;
  assert.equal(secondSave.design.revision, 2);

  const reopenedAgain = await new DesignSystemRepository(fake.client as never).load(projectId, owner);
  assert.equal(reopenedAgain.ok, true);
  if (!reopenedAgain.ok) return;
  assert.equal(reopenedAgain.design.revision, 2);
  assert.equal(reopenedAgain.design.colorPalette, 'terracotta-linen');
  assert.equal(reopenedAgain.design.typography.pairing, 'modern');
  assert.equal(reopenedAgain.design.visualStyle.id, 'editorial-luxury');
  assert.equal(reopenedAgain.design.mode, 'light');
  const updatedTokens = resolveDesignTokens(reopenedAgain.design);
  assert.notEqual(updatedTokens.primary, firstTokens.primary);

  const previewUpdated = injectDesignSystemIntoPreviewHtml({
    html: '<html><head></head><body><main>Body</main></body></html>',
    design: reopenedAgain.design,
    targetUrl: new URL('https://preview.totalum-project.com/'),
    proxyBaseUrl: '/api/totalum/design-preview/proj_published',
    token: 'token-2',
  });
  const publishUpdated = applyDesignSystemToSource(publishedSource, reopenedAgain.design);
  const publishUpdatedHtml = publishUpdated.find((file) => file.path === 'index.html')!.content.toString('utf8');
  const publishUpdatedCss = publishUpdated.find((file) => file.path === 'public/mavly-design-system.css')!.content.toString('utf8');
  for (const output of [previewUpdated, publishUpdatedHtml, publishUpdatedCss]) {
    assert.ok(output.includes(`--mavly-color-primary: ${updatedTokens.primary};`));
    assert.ok(output.includes('mavly-design-system:2:proj_published'));
    assert.ok(!output.includes(`--mavly-color-primary: ${firstTokens.primary};`));
  }
  assert.equal(fake.state.rows.length, 1);
});

test('failed saves return actionable errors without corrupting the stored design', async () => {
  const fake = makeFakeDesignClient();
  const owner = '33333333-3333-4333-8333-333333333333';
  const projectId = 'proj_failure';
  const repo = new DesignSystemRepository(fake.client as never);
  const initial = applyPalettePresetToDesign(createDefaultDesignSystem(projectId), 'nordic-slate');
  const saved = await repo.save({ projectId, ownerId: owner, rawDesign: initial });
  assert.equal(saved.ok, true);
  if (!saved.ok) return;

  const invalid = await repo.save({
    projectId,
    ownerId: owner,
    rawDesign: { ...initial, colors: { ...initial.colors, accentPrimary: 'not-hex' } },
    baseRevision: 1,
  });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.equal(invalid.status, 400);
    assert.equal(invalid.code, 'INVALID_DESIGN_SYSTEM');
  }

  const stale = await repo.save({
    projectId,
    ownerId: owner,
    rawDesign: applyPalettePresetToDesign(initial, 'desert-sand'),
    baseRevision: 0,
  });
  assert.equal(stale.ok, false);
  if (!stale.ok) {
    assert.equal(stale.status, 409);
    assert.equal(stale.code, 'DESIGN_SYSTEM_REVISION_CONFLICT');
    assert.equal(stale.current?.revision, 1);
  }

  // Simulate a transient database failure on update.
  fake.state.errors = { update: { message: 'temporary network failure' } };
  const failedUpdate = await repo.save({
    projectId,
    ownerId: owner,
    rawDesign: applyPalettePresetToDesign(initial, 'desert-sand'),
    baseRevision: 1,
  });
  fake.state.errors = undefined;
  assert.equal(failedUpdate.ok, false);
  if (!failedUpdate.ok) {
    assert.equal(failedUpdate.status, 503);
    assert.equal(failedUpdate.code, 'DESIGN_SYSTEM_SAVE_FAILED');
  }
  const afterFailure = await repo.load(projectId, owner);
  assert.equal(afterFailure.ok, true);
  if (afterFailure.ok) {
    assert.equal(afterFailure.design.revision, 1);
    assert.equal(afterFailure.design.colorPalette, 'nordic-slate');
  }

  // Missing table (migration not applied) is surfaced explicitly, not hidden.
  const missingTableError = {
    code: '42P01',
    message: 'relation "mavly_project_design_systems" does not exist',
  };
  const missingFake = makeFakeDesignClient();
  missingFake.state.errors = { select: missingTableError, insert: missingTableError };
  const missingRepo = new DesignSystemRepository(missingFake.client as never);
  const missingSave = await missingRepo.save({
    projectId: 'proj_missing',
    ownerId: owner,
    rawDesign: createDefaultDesignSystem('proj_missing'),
  });
  assert.equal(missingSave.ok, false);
  if (!missingSave.ok) {
    assert.equal(missingSave.status, 503);
    assert.equal(missingSave.code, 'DESIGN_SYSTEM_MIGRATION_REQUIRED');
  }
});

test('rapid consecutive design changes save in order and reject stale revisions', async () => {
  const fake = makeFakeDesignClient();
  const owner = '44444444-4444-4444-8444-444444444444';
  const projectId = 'proj_rapid';
  const repo = new DesignSystemRepository(fake.client as never);
  const paletteIds = [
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
  ];

  let design = createDefaultDesignSystem(projectId);
  let revision = 0;
  for (let index = 0; index < paletteIds.length; index += 1) {
    design = applyPalettePresetToDesign(design, paletteIds[index]!);
    design = applyVisualStylePatch(design, {
      cardRadius: `${4 + index}px`,
      sectionSpacing: `${48 + index * 4}px`,
    });
    design = withCustomColorToken(
      design,
      'primary',
      `#${(0x100000 + index * 0x010101).toString(16).toUpperCase()}`,
      design.mode
    );
    const saved = await repo.save({
      projectId,
      ownerId: owner,
      rawDesign: design,
      baseRevision: revision,
    });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    revision += 1;
    assert.equal(saved.design.revision, revision);
  }

  const loaded = await repo.load(projectId, owner);
  assert.equal(loaded.ok, true);
  if (!loaded.ok) return;
  assert.equal(loaded.design.revision, paletteIds.length);
  assert.equal(resolveDesignTokens(loaded.design).primary, '#1B0B0B');
  assert.equal(loaded.design.visualStyle.cardRadius, '15px');
  assert.equal(loaded.design.visualStyle.sectionSpacing, '92px');

  const stale = await repo.save({
    projectId,
    ownerId: owner,
    rawDesign: applyPalettePresetToDesign(design, 'nordic-slate'),
    baseRevision: 3,
  });
  assert.equal(stale.ok, false);
  if (!stale.ok) {
    assert.equal(stale.code, 'DESIGN_SYSTEM_REVISION_CONFLICT');
    assert.equal(stale.current?.revision, paletteIds.length);
  }
  assert.equal(fake.state.rows.length, 1);
  const finalRow = fake.state.rows[0]!;
  assert.equal(finalRow.design_system.visualStyle.cardRadius, '15px');
});

test('design editing paths have no AI generation call and no credit billing hook', () => {
  const root = process.cwd();
  assert.equal(existsSync(join(root, 'server/designSystem/aiTheme.ts')), false);

  const designServerDir = join(root, 'server/designSystem');
  for (const file of readdirSync(designServerDir)) {
    if (!file.endsWith('.ts')) continue;
    const content = readFileSync(join(designServerDir, file), 'utf8');
    assert.doesNotMatch(content, /@google\/genai|GEMINI_API_KEY|generateAiTheme/);
  }

  const apiSource = readFileSync(
    join(root, 'src/services/totalumWorkspaceApi.ts'),
    'utf8'
  );
  assert.doesNotMatch(apiSource, /generateAiDesignSystem|\/design-system\/generate/);

  const routerSource = readFileSync(
    join(root, 'server/routes/totalumRouter.ts'),
    'utf8'
  );
  assert.doesNotMatch(routerSource, /design-system\/generate|generateAiTheme/);
  const routeStart = routerSource.indexOf("'/projects/:projectId/design-system'");
  const routeEnd = routerSource.indexOf('// Send follow-up prompt', routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart);
  const designRoutes = routerSource.slice(routeStart, routeEnd);
  assert.match(designRoutes, /requireOwnedProject/);
  assert.doesNotMatch(
    designRoutes,
    /beginGenerationBilling|beginFixedAction|reserveCredits|generation_operations|creditEngine|creditEngineV2/i
  );

  const panelSource = readFileSync(
    join(root, 'src/components/workspace/WorkspaceStylePanel.tsx'),
    'utf8'
  );
  assert.doesNotMatch(panelSource, /fetch\(|generateAi|\/design-system\/generate|@google\/genai/);
});
