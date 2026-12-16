import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  detectImageFormat,
  loadServerAvatarCatalog,
  resolvePresetAvatar,
} from '../server/avatars/catalog.ts';

test('Avatar catalog contains exactly 50 male and 50 female valid SVG avatars (100 total)', () => {
  const catalog = loadServerAvatarCatalog();
  assert.equal(catalog.maleCount, 50);
  assert.equal(catalog.femaleCount, 50);
  assert.equal(catalog.avatars.length, 100);
  assert.equal(catalog.byId.size, 100);

  for (const item of catalog.avatars) {
    assert.ok(item.path.startsWith('/mavly-avatars-100-svg/'));
    const diskPath = path.resolve(process.cwd(), 'public', item.path.replace(/^\/+/, ''));
    assert.equal(fs.existsSync(diskPath), true, `Missing SVG on disk: ${item.path}`);
    const content = fs.readFileSync(diskPath, 'utf8');
    assert.ok(content.includes('<svg') && content.includes('</svg>'), `Invalid SVG: ${item.path}`);
  }
});

test('Preset avatar resolution accepts valid IDs and rejects unknown or traversal IDs', () => {
  const male = resolvePresetAvatar('male-01');
  assert.ok(male);
  assert.equal(male.category, 'male');
  assert.equal(male.path, '/mavly-avatars-100-svg/male/mavly-avatar-male-01.svg');

  const female = resolvePresetAvatar('female-50');
  assert.ok(female);
  assert.equal(female.category, 'female');
  assert.equal(female.path, '/mavly-avatars-100-svg/female/mavly-avatar-female-50.svg');

  assert.equal(resolvePresetAvatar('nonexistent-99'), null);
  assert.equal(resolvePresetAvatar('../../etc/passwd'), null);
  assert.equal(resolvePresetAvatar(''), null);
  assert.equal(resolvePresetAvatar(null), null);
});

test('Image magic-byte validator accepts JPG, PNG, WebP and rejects SVG/executables', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  assert.deepEqual(detectImageFormat(jpeg), { mime: 'image/jpeg', ext: 'jpg' });

  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  assert.deepEqual(detectImageFormat(png), { mime: 'image/png', ext: 'png' });

  const webp = Buffer.concat([
    Buffer.from('RIFF', 'ascii'),
    Buffer.from([0x24, 0x00, 0x00, 0x00]),
    Buffer.from('WEBP', 'ascii'),
  ]);
  assert.deepEqual(detectImageFormat(webp), { mime: 'image/webp', ext: 'webp' });

  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  assert.equal(detectImageFormat(svg), null);

  const exe = Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00');
  assert.equal(detectImageFormat(exe), null);
});
