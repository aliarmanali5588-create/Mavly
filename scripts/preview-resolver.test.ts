import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPreviewTargetUrl,
  extractTotalumPreviewUrl,
  isAllowedPreviewHost,
  sanitizeApprovedPreviewUrl,
} from '../server/preview/previewResolver.ts';
import { injectDesignSystemIntoPreviewHtml } from '../server/designSystem/previewHtml.ts';
import { createDefaultDesignSystem } from '../shared/designSystem.ts';

const EXISTING_PROJECT_PREVIEW =
  'https://youtube-ka-clone-banao-sqxgp-dev-temporal-link-preview-w2afgo9r.totalum-project.com/';

test('resolver accepts the existing production preview URL', () => {
  const resolved = sanitizeApprovedPreviewUrl(EXISTING_PROJECT_PREVIEW);
  assert.ok(resolved);
  assert.equal(resolved.origin, 'https://youtube-ka-clone-banao-sqxgp-dev-temporal-link-preview-w2afgo9r.totalum-project.com');
  assert.equal(resolved.basePath, '');
  assert.equal(resolved.url, EXISTING_PROJECT_PREVIEW);
});

test('resolver rejects untrusted, non-https and credentialed origins', () => {
  assert.equal(sanitizeApprovedPreviewUrl('https://evil.example.com/'), null);
  assert.equal(sanitizeApprovedPreviewUrl('http://foo.totalum-project.com/'), null);
  assert.equal(sanitizeApprovedPreviewUrl('https://user:pass@foo.totalum-project.com/'), null);
  // Dot segments are normalized by URL parsing; no unresolved ".." survives.
  const normalized = sanitizeApprovedPreviewUrl(
    'https://foo.totalum-project.com/a/../b/'
  );
  assert.ok(normalized);
  assert.equal(normalized.basePath, '/b');
  assert.equal(sanitizeApprovedPreviewUrl('not a url'), null);
  assert.equal(isAllowedPreviewHost('totalum-project.com.evil.com'), false);
  assert.equal(isAllowedPreviewHost('foo.totalum-project.com'), true);
});

test('resolver preserves a preview base path', () => {
  const resolved = sanitizeApprovedPreviewUrl(
    'https://preview.totalum-project.com/demo/site/'
  );
  assert.ok(resolved);
  assert.equal(resolved.basePath, '/demo/site');
  const root = buildPreviewTargetUrl(resolved.origin, resolved.basePath, '/');
  assert.equal(root?.toString(), 'https://preview.totalum-project.com/demo/site/');
  const nested = buildPreviewTargetUrl(resolved.origin, resolved.basePath, '/about');
  assert.equal(nested?.toString(), 'https://preview.totalum-project.com/demo/site/about');
  // Escaping the base path is rejected.
  assert.equal(buildPreviewTargetUrl(resolved.origin, resolved.basePath, '//evil.example.com/x'), null);
  assert.equal(buildPreviewTargetUrl(resolved.origin, resolved.basePath, '/../other'), null);
});

test('rewritten preview links strip the base path before encoding', () => {
  const design = createDefaultDesignSystem('proj_preview');
  const target = new URL('https://preview.totalum-project.com/demo/site/');
  const html = injectDesignSystemIntoPreviewHtml({
    html: '<html><head><link rel="stylesheet" href="/demo/site/assets/site.css"></head><body><a href="/demo/site/about">About</a><a href="/other/page">Outside</a></body></html>',
    design,
    targetUrl: target,
    proxyBaseUrl: '/api/totalum/design-preview/proj_preview',
    token: 'tok',
    snapshotId: null,
    basePath: '/demo/site',
  });
  assert.match(html, /path=%2Fassets%2Fsite\.css/);
  assert.match(html, /path=%2Fabout/);
  // A link outside the preview base path is not proxied.
  assert.match(html, /href="\/other\/page"/);
  assert.doesNotMatch(html, /path=%2Fother%2Fpage/);
});

test('extractTotalumPreviewUrl reads the nested preview object and rejects bad URLs', () => {
  assert.equal(
    extractTotalumPreviewUrl({
      preview: { url: 'https://demo.totalum-project.com/' },
    }),
    'https://demo.totalum-project.com/'
  );
  assert.equal(
    extractTotalumPreviewUrl({
      preview: { url: 'https://evil.example.com/' },
    }),
    null
  );
});
