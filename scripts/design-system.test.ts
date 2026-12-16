import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFontCombinationToDesign,
  applyPalettePresetToDesign,
  applyThemePresetToDesign,
  buildDesignSystemCss,
  contrastRatio,
  contrastWarnings,
  createDefaultDesignSystem,
  parseDesignSystemInput,
  type ProjectDesignSystem,
} from '../shared/designSystem.ts';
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

class FakeDesignQuery {
  private op: 'select' | 'insert' | 'update' = 'select';
  private payload: Record<string, unknown> | null = null;
  private filters: Array<[string, unknown]> = [];
  constructor(private readonly client: { rows: FakeRow[]; nextId: number }) {}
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
    if (this.op === 'select') {
      const row = this.client.rows.find((r) => this.matches(r));
      return { data: row ? { ...row } : null, error: null };
    }
    if (this.op === 'insert') {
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
  const state = { rows: [] as FakeRow[], nextId: 1 };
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
