import {
  buildDesignSystemCss,
  buildGoogleFontsLinkTag,
  type ProjectDesignSystem,
} from '../../shared/designSystem.ts';

const ASSET_EXTENSIONS =
  /\.(?:m?js|css|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|eot|json|map|mp4|webm|mp3|wav|pdf|xml|txt)(?:$|[?#])/i;

export function buildPreviewPageUrl(options: {
  projectId: string;
  token: string;
  proxyPath: string;
  path: string;
  snapshotId?: string | null;
}): string {
  const normalizedPath = options.path || '/';
  const params = new URLSearchParams();
  params.set('token', options.token);
  params.set('path', normalizedPath);
  params.set('previewPath', normalizedPath);
  if (options.snapshotId) params.set('snapshot', options.snapshotId);
  return `${options.proxyPath}/${encodeURIComponent(options.projectId)}?${params.toString()}`;
}

function rewriteUrl(
  value: string,
  targetUrl: URL,
  options: {
    proxyBaseUrl: string;
    token: string;
    snapshotId?: string | null;
    isAsset: boolean;
    basePath?: string;
  }
): string {
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('javascript:')
  ) {
    return value;
  }
  let resolved: URL;
  try {
    resolved = new URL(trimmed, targetUrl);
  } catch {
    return value;
  }
  if (resolved.origin !== targetUrl.origin) return value;
  // Always emit an origin-relative pathname. Express parses req.query with
  // qs, which decodes "+" as a space: if this ever emitted an absolute URL
  // (or a path containing a literal "+"), the proxy's rawPath validation
  // would reject the request with "Invalid preview path." Keep the emitted
  // path strictly root-relative so validation and encoding can never diverge.
  let relativePathname = resolved.pathname;
  const basePath = options.basePath ?? '';
  if (basePath) {
    if (relativePathname === basePath) {
      relativePathname = '/';
    } else if (relativePathname.startsWith(`${basePath}/`)) {
      relativePathname = relativePathname.slice(basePath.length) || '/';
    } else {
      // A URL outside the preview base path is not proxied.
      return value;
    }
  }
  const rootRelative = `${relativePathname}${resolved.search}`;
  if (!rootRelative.startsWith('/') || rootRelative.startsWith('//')) {
    return value;
  }
  const base = options.proxyBaseUrl.startsWith('/')
    ? options.proxyBaseUrl
    : new URL(options.proxyBaseUrl).pathname;
  const params = new URLSearchParams();
  params.set('token', options.token);
  if (options.snapshotId) params.set('snapshot', options.snapshotId);
  params.set('path', rootRelative);
  return `${base}?${params.toString()}`;
}

/** Rewrites generated page links and assets through the signed preview proxy. */
function rewriteHtmlUrls(
  html: string,
  targetUrl: URL,
  options: {
    proxyBaseUrl: string;
    token: string;
    snapshotId?: string | null;
    basePath?: string;
  }
): string {
  return html.replace(
    /(\s(?:src|href|poster|action)=)(["'])([^"']+)(\2)/gi,
    (match, attr: string, quote: string, rawUrl: string, endQuote: string) => {
      const trimmed = rawUrl.trim();
      if (/^(?:#|data:|blob:|mailto:|tel:|javascript:)/i.test(trimmed)) return match;
      let resolved: URL;
      try {
        resolved = new URL(trimmed, targetUrl);
      } catch {
        return match;
      }
      if (resolved.origin !== targetUrl.origin) return match;
      const isAssetAttribute = /src|poster|action/i.test(attr);
      const isAsset = isAssetAttribute || ASSET_EXTENSIONS.test(resolved.pathname);
      const rewritten = rewriteUrl(rawUrl, targetUrl, {
        ...options,
        isAsset,
      });
      return `${attr}${quote}${rewritten}${endQuote}`;
    }
  );
}

function rewriteCssUrls(
  css: string,
  targetUrl: URL,
  options: {
    proxyBaseUrl: string;
    token: string;
    snapshotId?: string | null;
    basePath?: string;
  }
): string {
  return css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (match, quote: string, rawUrl: string) => {
    const rewritten = rewriteUrl(rawUrl, targetUrl, { ...options, isAsset: true });
    if (rewritten === rawUrl) return match;
    return `url(${quote}${rewritten}${quote})`;
  });
}

function rewriteJsAssetPaths(
  js: string,
  targetUrl: URL,
  options: {
    proxyBaseUrl: string;
    token: string;
    snapshotId?: string | null;
    basePath?: string;
  }
): string {
  // Built bundles often contain root-relative asset paths such as
  // "/assets/image.png". Route those through the same signed proxy.
  return js.replace(
    /(["'])(\/(?:assets|src|images|img|fonts|static|media)\/[^"'\s\\]+)\1/g,
    (_match, quote: string, rawPath: string) => {
      const rewritten = rewriteUrl(rawPath, targetUrl, { ...options, isAsset: true });
      return `${quote}${rewritten}${quote}`;
    }
  );
}

export function injectDesignSystemIntoPreviewHtml(input: {
  html: string;
  design: ProjectDesignSystem | null;
  targetUrl: URL;
  proxyBaseUrl: string;
  token: string;
  snapshotId?: string | null;
  basePath?: string;
  cspNonce?: string | null;
}): string {
  let html = input.html;
  const options = {
    proxyBaseUrl: input.proxyBaseUrl,
    token: input.token,
    snapshotId: input.snapshotId,
    basePath: input.basePath ?? '',
  };
  html = rewriteHtmlUrls(html, input.targetUrl, options);

  if (input.design) {
    const css = buildDesignSystemCss(input.design).replace(/^@import[^\n]*\n/, '');
    const fontTag = buildGoogleFontsLinkTag(input.design);
    const tags = `${fontTag}<style id="mavly-design-system">${css.replace(/<\/style/gi, '<\\/style')}</style>`;
    if (/<\/head\s*>/i.test(html)) {
      html = html.replace(/<\/head\s*>/i, `${tags}</head>`);
    } else if (/<html[^>]*>/i.test(html)) {
      html = html.replace(/<html[^>]*>/i, (match) => `${match}<head>${tags}</head>`);
    } else {
      html = `${tags}${html}`;
    }
  }
  return html;
}

export function rewritePreviewAssetResponse(input: {
  body: string;
  contentType: string;
  targetUrl: URL;
  proxyBaseUrl: string;
  token: string;
  snapshotId?: string | null;
  basePath?: string;
}): string {
  const options = {
    proxyBaseUrl: input.proxyBaseUrl,
    token: input.token,
    snapshotId: input.snapshotId,
    basePath: input.basePath ?? '',
  };
  if (input.contentType.includes('text/css')) {
    return rewriteCssUrls(input.body, input.targetUrl, options);
  }
  if (input.contentType.includes('javascript') || input.contentType.includes('ecmascript')) {
    return rewriteJsAssetPaths(input.body, input.targetUrl, options);
  }
  return input.body;
}

export function isAssetRequest(pathname: string): boolean {
  return ASSET_EXTENSIONS.test(pathname);
}
