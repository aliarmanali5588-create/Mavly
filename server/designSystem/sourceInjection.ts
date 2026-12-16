import {
  buildDesignSystemCss,
  buildGoogleFontsLinkTag,
  type ProjectDesignSystem,
} from '../../shared/designSystem.ts';
import type { SourceFile } from '../vercel/vercelFileManifest.ts';

const CSS_MARKER = 'mavly-design-system';

function stripCssImport(css: string): string {
  return css.replace(/^@import[^\n]*\n/, '');
}

function injectIntoHead(html: string, tags: string): string {
  if (/<\/head\s*>/i.test(html)) {
    return html.replace(/<\/head\s*>/i, `${tags}</head>`);
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(/<html[^>]*>/i, (match) => `${match}<head>${tags}</head>`);
  }
  return `${tags}${html}`;
}

/**
 * Injects persistent design tokens into the generated website source before
 * Vercel builds it. The same tokens are used by the workspace preview, so a
 * publish uses the latest saved design instead of only the preview state.
 */
export function applyDesignSystemToSource(
  files: SourceFile[],
  design: ProjectDesignSystem | null
): SourceFile[] {
  if (!design) return files;

  const css = buildDesignSystemCss(design);
  const cssWithoutImport = stripCssImport(css);
  const fontTag = buildGoogleFontsLinkTag(design);
  const styleTag = `<style id="${CSS_MARKER}">${cssWithoutImport.replace(/<\/style/gi, '<\\/style')}</style>`;
  const linkTag = `<link rel="stylesheet" href="/mavly-design-system.css" data-mavly-design-system="true">`;
  const headTags = `${fontTag}${linkTag}${styleTag}`;

  const hasHtml = files.some((file) => /\.html?$/i.test(file.path));
  const hasCss = files.some((file) => /\.css$/i.test(file.path));
  const out: SourceFile[] = [];
  let addedStylesheet = false;

  for (const file of files) {
    const lower = file.path.toLowerCase();
    if (lower === 'public/mavly-design-system.css') {
      out.push({
        path: file.path,
        content: Buffer.from(css, 'utf8'),
      });
      addedStylesheet = true;
      continue;
    }
    if (/\.html?$/i.test(lower)) {
      const html = file.content.toString('utf8');
      out.push({
        path: file.path,
        content: Buffer.from(injectIntoHead(html, headTags), 'utf8'),
      });
      continue;
    }
    if (/\.css$/i.test(lower)) {
      const original = file.content.toString('utf8');
      const fontImport = (() => {
        const match = css.match(/^@import[^\n]*\n/);
        return match ? match[0] : '';
      })();
      const next = `${fontImport}${original}\n/* ${CSS_MARKER}:begin */\n${cssWithoutImport}\n/* ${CSS_MARKER}:end */\n`;
      out.push({ path: file.path, content: Buffer.from(next, 'utf8') });
      continue;
    }
    out.push(file);
  }

  if (!addedStylesheet) {
    out.push({
      path: 'public/mavly-design-system.css',
      content: Buffer.from(css, 'utf8'),
    });
  }
  if (!hasHtml && !hasCss) {
    out.push({
      path: 'mavly-design-system.html',
      content: Buffer.from(
        `<!doctype html><html><head><meta charset="utf-8">${headTags}</head><body></body></html>`,
        'utf8'
      ),
    });
  }
  return out;
}

/** Source hash helper for tests and diagnostics. */
export function designSystemSourceMarker(design: ProjectDesignSystem): string {
  return `${CSS_MARKER}:${design.revision}:${design.projectId}`;
}
