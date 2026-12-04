'use strict';
// The Settings window's still pictures kept on disk (settings/previewcache.js) and how the
// page picks one to show at once (renderer/model.mjs).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PreviewCache, slotName } = require('../settings/previewcache');

const ROOT = path.join(__dirname, '..');
const jpeg = (n = 64, fill = 1) => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, fill)]).toString('base64')}`;
const png = (n = 64) => `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n, 2)]).toString('base64')}`;

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-preview-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'preview-cache');
}
const model = () => import('../settings/renderer/model.mjs');

test('preview cache: a kept picture comes back with its key; another app version marks it out of date', async (t) => {
  const dir = tempDir(t);
  const cache = new PreviewCache({ dir, version: '1.2.0' });
  assert.deepEqual(await cache.load(), [], 'no folder yet: nothing kept');
  const src = jpeg();
  assert.equal(await cache.put('kinetic-still-196x110', 'k1', src), true);
  assert.equal(await cache.put('lens-clear-900x500', 'k2', png()), true);

  const again = await new PreviewCache({ dir, version: '1.2.0' }).load();
  assert.deepEqual(again.map((e) => [e.name, e.key]), [['lens-clear-900x500', 'k2'], ['kinetic-still-196x110', 'k1']], 'newest first');
  assert.equal(again[1].src, src);
  assert.match(again[0].src, /^data:image\/png;base64,/);

  const updated = await new PreviewCache({ dir, version: '1.3.0' }).load();
  assert.deepEqual(updated.map((e) => e.key), [null, null], 'still shown, but made again');
  assert.equal(updated[1].src, src);

  // Written whole: no temporary files left behind.
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
});

test('preview cache: key match shows the kept picture without a new one; a mismatch shows it, then the new one replaces it', async (t) => {
  const { previewCacheName, previewCacheKey, pickCachedPreview } = await model();
  const dir = tempDir(t);
  const name = previewCacheName('neon', 196, 110, false);
  const oldKey = previewCacheKey('neon', 196, 110, false, '{"lyrics_font":"a"}');
  const newKey = previewCacheKey('neon', 196, 110, false, '{"lyrics_font":"b"}');
  assert.notEqual(oldKey, newKey);
  assert.equal(previewCacheKey('neon', 196, 110, false, '{"lyrics_font":"a"}'), oldKey, 'the same look gives the same key');

  const first = new PreviewCache({ dir, version: '1' });
  await first.put(name, oldKey, jpeg(32, 1));

  // The next visit: the page gets the kept pictures with the snapshot message.
  const page = new Map((await new PreviewCache({ dir, version: '1' }).load()).map((e) => [e.name, e]));
  const shown = pickCachedPreview(page, 'neon', false, { width: 196, height: 110 });
  assert.equal(shown.src, jpeg(32, 1), 'shown at once');
  assert.equal(shown.key === oldKey, true, 'same look: up to date, nothing to capture');
  assert.equal(shown.key === newKey, false, 'look changed: still shown, and captured again');

  // The new picture is saved and replaces the old one, on disk too.
  const second = new PreviewCache({ dir, version: '1' });
  await second.load();
  await second.put(name, newKey, jpeg(32, 9));
  const later = await new PreviewCache({ dir, version: '1' }).load();
  assert.equal(later.length, 1);
  assert.equal(later[0].key, newKey);
  assert.equal(later[0].src, jpeg(32, 9));

  // A png replacing a jpeg of the same name leaves no stray file.
  await second.put(name, newKey, png());
  assert.deepEqual(fs.readdirSync(dir).sort(), [`${name}.json`, `${name}.png`]);
});

test('preview cache: limited in count and size, the oldest go first; an oversized picture is refused', async (t) => {
  const dir = tempDir(t);
  const cache = new PreviewCache({ dir, version: '1', maxEntries: 3, maxBytes: 10_000, maxEntryBytes: 4000 });
  for (const v of ['kinetic', 'lens', 'cascade', 'neon']) assert.equal(await cache.put(`${v}-still-196x110`, v, jpeg(100)), true);
  let kept = await new PreviewCache({ dir, version: '1', maxEntries: 3 }).load();
  assert.deepEqual(kept.map((e) => e.name), ['neon-still-196x110', 'cascade-still-196x110', 'lens-still-196x110']);
  assert.equal(fs.readdirSync(dir).length, 6, 'the oldest picture and its key file are gone');

  assert.equal(await cache.put('aura-still-196x110', 'big', jpeg(5000)), false, 'one picture over the limit');
  // By total size: three of 3000 bytes fit in 10 000, a fourth pushes the oldest out.
  const bySize = new PreviewCache({ dir: `${dir}-2`, version: '1', maxEntries: 50, maxBytes: 10_000, maxEntryBytes: 4000 });
  t.after(() => fs.rmSync(`${dir}-2`, { recursive: true, force: true }));
  for (const v of ['a', 'b', 'c', 'd']) await bySize.put(`${v}-still-10x10`, v, jpeg(3000));
  kept = await new PreviewCache({ dir: `${dir}-2`, version: '1', maxBytes: 10_000 }).load();
  assert.deepEqual(kept.map((e) => e.key), ['d', 'c', 'b']);
});

test('preview cache: a corrupt, cut-short or missing file counts as no picture (the page shows the drawing)', async (t) => {
  const { pickCachedPreview } = await model();
  const dir = tempDir(t);
  const cache = new PreviewCache({ dir, version: '1' });
  for (const v of ['kinetic', 'lens', 'cascade', 'neon', 'ribbon', 'aura']) await cache.put(`${v}-still-196x110`, v, jpeg(200));
  fs.writeFileSync(path.join(dir, 'kinetic-still-196x110.json'), '{ not json');
  fs.writeFileSync(path.join(dir, 'lens-still-196x110.jpg'), fs.readFileSync(path.join(dir, 'lens-still-196x110.jpg')).subarray(0, 50)); // cut short
  fs.unlinkSync(path.join(dir, 'cascade-still-196x110.jpg'));
  fs.writeFileSync(path.join(dir, 'neon-still-196x110.jpg'), Buffer.alloc(204, 7)); // right size, not a jpeg
  fs.unlinkSync(path.join(dir, 'ribbon-still-196x110.json')); // a picture without its key
  fs.writeFileSync(path.join(dir, 'aura-still-196x110.jpg.123.4.tmp'), 'half a write');
  fs.writeFileSync(path.join(dir, '..%2Fevil.json'), JSON.stringify({ v: 1, key: 'x', file: '../evil.jpg', bytes: 4 }));

  const kept = await new PreviewCache({ dir, version: '1' }).load();
  assert.deepEqual(kept.map((e) => e.name), ['aura-still-196x110']);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['aura-still-196x110.jpg', 'aura-still-196x110.json'], 'the broken files are cleared away');

  const page = new Map(kept.map((e) => [e.name, e]));
  assert.equal(pickCachedPreview(page, 'kinetic', false, { width: 196, height: 110 }), null, 'no picture: the drawing stays');
  assert.equal(pickCachedPreview(page, 'aura', false, { width: 196, height: 110 }).key, 'aura');
  assert.equal(pickCachedPreview(page, 'aura', true, { width: 196, height: 110 }), null, 'a see-through hero picture is kept apart');
  assert.equal(pickCachedPreview(new Map(), 'aura', false, null), null);

  // An unreadable folder: nothing kept, no error.
  const broken = new PreviewCache({ dir: path.join(dir, 'aura-still-196x110.jpg', 'x'), version: '1' });
  assert.deepEqual(await broken.load(), []);
  assert.equal(await broken.put('aura-still-1x1', 'k', jpeg()), false);
});

test('preview cache: only safe names and real jpeg/png pictures are written', async (t) => {
  const dir = tempDir(t);
  const cache = new PreviewCache({ dir, version: '1' });
  for (const name of ['../x-still-1x1', 'x-still-1x1/..', 'Kinetic-still-1x1', 'x-other-1x1', 'x-still-1x1.json', '']) {
    assert.equal(await cache.put(name, 'k', jpeg()), false, name);
  }
  assert.equal(await cache.put('x-still-1x1', 'k', 'data:image/gif;base64,R0lGOD'), false);
  assert.equal(await cache.put('x-still-1x1', 'k', `data:image/jpeg;base64,${Buffer.from('not a jpeg').toString('base64')}`), false);
  assert.equal(await cache.put('x-still-1x1', 'x'.repeat(5000), jpeg()), false, 'key too long');
  assert.equal(fs.existsSync(dir), false, 'nothing written');

  assert.equal(slotName('kinetic', { width: 196, height: 110 }), 'kinetic-still-196x110');
  assert.equal(slotName('album_art', { width: 900, height: 500, clear: true }), 'album_art-clear-900x500');
  assert.equal(slotName('../evil', { width: 1, height: 1 }), null);
  assert.equal(slotName('kinetic', { width: 1.5, height: 1 }), null);
});

test('the page names kept pictures the way the main process saves them', async () => {
  const { previewCacheName, pickCachedPreview, VIEW_INFO } = await model();
  for (const { value } of VIEW_INFO) {
    for (const clear of [false, true]) {
      assert.equal(previewCacheName(value, 196, 110, clear), slotName(value, { width: 196, height: 110, clear }), value);
    }
  }
  // No exact size (a resized window): the closest in shape of the same view.
  const cache = new Map([
    ['neon-still-196x110', { src: 'card' }],
    ['neon-still-150x150', { src: 'square' }],
    ['neon-still-240x135', { src: 'monitor' }],
    ['lens-still-200x112', { src: 'other view' }],
  ]);
  assert.equal(pickCachedPreview(cache, 'neon', false, { width: 200, height: 112 }).src, 'card');
  assert.equal(pickCachedPreview(cache, 'neon', false, { width: 140, height: 140 }).src, 'square');
  assert.equal(pickCachedPreview(cache, 'neon', false, { width: 240, height: 135 }).src, 'monitor', 'exact size first');
  assert.ok(['card', 'monitor'].includes(pickCachedPreview(cache, 'neon', false, null).src), 'before layout: a 16:9 one');
});

test('settings page: every view has a drawing for its card until its picture exists', async () => {
  const { VIEW_INFO } = await model();
  const { PREVIEW_VIEWS } = await import('../home/renderer/previews.mjs');
  for (const { value } of VIEW_INFO) assert.ok(PREVIEW_VIEWS.includes(value), value);
  const js = fs.readFileSync(path.join(ROOT, 'settings', 'renderer', 'settings.mjs'), 'utf8');
  assert.match(js, /import \{ previewEl, PREVIEW_VIEWS \} from "\.\.\/\.\.\/home\/renderer\/previews\.mjs"/);
  assert.match(js, /attachShadow/, 'look.css styles the drawing only, not the settings page');
  // An up-to-date kept picture is used instead of capturing a new one.
  const loop = js.slice(js.indexOf('async function captureNextSnapshot'));
  assert.ok(loop.indexOf('kept.key === next.cacheKey') > 0);
  assert.ok(loop.indexOf('kept.key === next.cacheKey') < loop.indexOf('bridge.previewSnapshot'));
  const main = fs.readFileSync(path.join(ROOT, 'settings', 'index.js'), 'utf8');
  assert.match(main, /getPath\('userData'\), 'preview-cache'/, 'kept in the app data folder, never next to the app or its config');
});
