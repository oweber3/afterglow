'use strict';
// The Settings window's still pictures (view cards, monitor pictures), kept on disk in
// userData/preview-cache/ so the next time Settings opens they show at once. One entry per
// view and picture size: <name>.jpg (or .png for the see-through hero) and <name>.json with
// the key it was made from (the look settings, size, view) and the app version. The page
// shows an entry straight away even when its key is out of date, then asks for a new
// picture only if the key differs. Files are written to a temporary name and renamed, so a
// crash never leaves half a picture; anything unreadable is treated as missing.

const path = require('node:path');

const NAME_RE = /^[a-z0-9_]{1,40}-(?:still|clear)-\d{1,4}x\d{1,4}$/;
const DATA_RE = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/;
const MAX_KEY = 4096;
const EXT = { jpeg: 'jpg', png: 'png' };
const MIME = { jpg: 'jpeg', png: 'png' };

// The entry name for one picture. The page builds the same name (previewCacheName in
// renderer/model.mjs). null for anything that could not be a safe file name.
function slotName(view, { width, height, clear = false } = {}) {
  if (typeof view !== 'string' || !Number.isInteger(width) || !Number.isInteger(height)) return null;
  const name = `${view}-${clear ? 'clear' : 'still'}-${width}x${height}`;
  return NAME_RE.test(name) ? name : null;
}

class PreviewCache {
  // dir: the folder (created when needed). version: the app version; pictures from another
  // version are still shown but always made again. Limits: entries, total bytes, one picture.
  constructor({ dir, version = '', maxEntries = 48, maxBytes = 4 * 1024 * 1024, maxEntryBytes = 1024 * 1024, fs = require('node:fs').promises } = {}) {
    this.dir = dir;
    this.version = String(version);
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.maxEntryBytes = maxEntryBytes;
    this.fs = fs;
    this.index = new Map(); // name -> { file, bytes, time }
    this.queue = Promise.resolve();
    this.seq = 0;
  }

  // Every readable entry: [{ name, key, src }], newest first. key is null when the picture
  // was made by another app version (show it, but make a new one).
  load() {
    return this.serial(async () => {
      let files;
      try {
        files = await this.fs.readdir(this.dir);
      } catch {
        this.index.clear();
        return [];
      }
      const out = [];
      this.index.clear();
      for (const f of files) {
        if (f.endsWith('.tmp')) {
          await this.remove(f); // left over from a crash mid-write
          continue;
        }
        if (!f.endsWith('.json')) continue;
        const name = f.slice(0, -5);
        const entry = NAME_RE.test(name) ? await this.readEntry(name) : null;
        if (!entry) {
          await this.removeEntry(name, files);
          continue;
        }
        this.index.set(name, { file: entry.file, bytes: entry.bytes, time: entry.time });
        out.push({ name, key: entry.version === this.version ? entry.key : null, src: entry.src, time: entry.time });
      }
      // Pictures whose .json is missing: unusable.
      for (const f of files) {
        const m = /^(.+)\.(jpg|png)$/.exec(f);
        if (m && this.index.get(m[1])?.file !== f) await this.remove(f);
      }
      out.sort((a, b) => b.time - a.time);
      await this.trim();
      return out.filter((e) => this.index.has(e.name)).map(({ name, key, src }) => ({ name, key, src }));
    });
  }

  async readEntry(name) {
    try {
      const meta = JSON.parse(await this.fs.readFile(path.join(this.dir, `${name}.json`), 'utf8'));
      if (!meta || meta.v !== 1 || typeof meta.key !== 'string' || typeof meta.file !== 'string'
        || !Number.isInteger(meta.bytes) || meta.bytes <= 0 || meta.bytes > this.maxEntryBytes) return null;
      const ext = path.extname(meta.file).slice(1);
      if (meta.file !== `${name}.${ext}` || !MIME[ext]) return null;
      const buf = await this.fs.readFile(path.join(this.dir, meta.file));
      if (buf.length !== meta.bytes || !looksLike(ext, buf)) return null;
      return {
        key: meta.key, version: String(meta.version ?? ''), file: meta.file, bytes: buf.length,
        time: Number.isFinite(meta.time) ? meta.time : 0,
        src: `data:image/${MIME[ext]};base64,${buf.toString('base64')}`,
      };
    } catch {
      return null;
    }
  }

  // Keep `src` (a jpeg or png data URL) as the picture for `name`, made from `key`.
  // Resolves true when saved.
  put(name, key, src) {
    if (!NAME_RE.test(String(name)) || typeof key !== 'string' || key.length > MAX_KEY || typeof src !== 'string') return Promise.resolve(false);
    const m = DATA_RE.exec(src);
    if (!m) return Promise.resolve(false);
    const buf = Buffer.from(m[2], 'base64');
    const ext = EXT[m[1]];
    if (!buf.length || buf.length > this.maxEntryBytes || !looksLike(ext, buf)) return Promise.resolve(false);
    return this.serial(async () => {
      try {
        await this.fs.mkdir(this.dir, { recursive: true });
        const file = `${name}.${ext}`;
        const time = Math.max(Date.now(), this.lastTime() + 1); // strictly newer than the rest
        await this.atomicWrite(file, buf);
        await this.atomicWrite(`${name}.json`, JSON.stringify({ v: 1, version: this.version, key, file, bytes: buf.length, time }));
        const old = this.index.get(name);
        if (old && old.file !== file) await this.remove(old.file);
        this.index.set(name, { file, bytes: buf.length, time });
        await this.trim();
        return this.index.has(name);
      } catch {
        return false;
      }
    });
  }

  lastTime() {
    let t = 0;
    for (const e of this.index.values()) t = Math.max(t, e.time);
    return t;
  }

  // The oldest entries go once there are too many or they take too much room.
  async trim() {
    const list = [...this.index.entries()].sort((a, b) => b[1].time - a[1].time);
    let total = 0;
    for (let i = 0; i < list.length; i++) {
      const [name, e] = list[i];
      total += e.bytes;
      if (i < this.maxEntries && total <= this.maxBytes) continue;
      this.index.delete(name);
      await this.removeEntry(name, [e.file]);
    }
  }

  async atomicWrite(file, data) {
    const tmp = path.join(this.dir, `${file}.${process.pid}.${++this.seq}.tmp`);
    try {
      await this.fs.writeFile(tmp, data);
      await this.fs.rename(tmp, path.join(this.dir, file));
    } catch (err) {
      await this.remove(path.basename(tmp));
      throw err;
    }
  }

  async removeEntry(name, files = []) {
    await this.remove(`${name}.json`);
    for (const f of files) if (f === `${name}.jpg` || f === `${name}.png`) await this.remove(f);
  }

  async remove(file) {
    try {
      await this.fs.unlink(path.join(this.dir, file));
    } catch {
      // already gone, or in use; the next load tries again
    }
  }

  // One disk job at a time, in order.
  serial(job) {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => {});
    return run;
  }
}

// The first bytes of a real jpeg or png, so a truncated or foreign file is not shown.
function looksLike(ext, buf) {
  if (ext === 'jpg') return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (ext === 'png') return buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a;
  return false;
}

module.exports = { PreviewCache, slotName };
