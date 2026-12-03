'use strict';
// Several custom outfits' builds (modbuild.js, one outfit each) put into one staged folder without
// building again: a pack only one build changed is taken as it is, and a pack two builds changed
// is laid out again from its original with each build's bundles (already built and compressed).
// Only when no bundle or asset record is changed by two builds; otherwise merge() returns null and
// the outfits are built together.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { crc32 } = require('./models');

const digest = (kind, data) => crypto.createHash(kind).update(data).digest('hex');
const PKG = 'default_package';

function merge(A, stageDirs, outDir) {
  const { manifest } = A;
  const base = A.m; // the original manifest (from the core's saved originals)
  const rel = path.relative(A.gameDir, A.manifestFile).split(path.sep).join('/');
  const read = (dir) => {
    const plan = JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8'));
    const mPath = plan.files.find((f) => f.path === rel);
    if (!mPath) throw new Error(`A custom outfit build has no ${path.basename(rel)}.`);
    // every input as its build wrote it (a damaged cached build is built again instead)
    for (const f of plan.files) {
      if (digest('sha256', fs.readFileSync(path.join(dir, f.path))) !== f.sha256_new) return null;
    }
    if (mPath.sha256_original !== digest('sha256', A.m.buf)) return null; // built from other originals
    return { dir, plan, m: manifest.parse(fs.readFileSync(path.join(dir, rel))) };
  };
  const builds = stageDirs.map(read);
  if (builds.some((b) => !b)) return null;
  const record = (m, table, i) => m.buf.subarray(m[table].offset + i * m[table].record, m[table].offset + (i + 1) * m[table].record);
  const changedIn = (b, table) => {
    const out = [];
    for (let i = 0; i < base[table].count; i++) if (!record(b.m, table, i).equals(record(base, table, i))) out.push(i);
    return out;
  };
  // who changes what: a bundle or asset record two builds change means they must be built together
  const bundleOwner = new Map();
  const packOwners = new Map();
  const updated = Buffer.from(base.buf);
  for (const [k, b] of builds.entries()) {
    for (const i of changedIn(b, 'assets')) {
      const prev = updated.subarray(base.assets.offset + i * base.assets.record, base.assets.offset + (i + 1) * base.assets.record);
      if (!prev.equals(record(base, 'assets', i))) return null;
      record(b.m, 'assets', i).copy(updated, base.assets.offset + i * base.assets.record);
    }
    for (const i of changedIn(b, 'bundles')) {
      if (bundleOwner.has(i)) return null;
      bundleOwner.set(i, k);
      const pack = manifest.bundle(base, i).pack;
      if (!packOwners.has(pack)) packOwners.set(pack, new Set());
      packOwners.get(pack).add(k);
    }
    for (const p of changedIn(b, 'packs')) {
      if (!packOwners.has(p)) packOwners.set(p, new Set());
      packOwners.get(p).add(k);
    }
  }
  if (bundleOwner.size === 0) return null;

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const plan = { files: [] };
  const fileOf = (b, packName) => b.plan.files.find((f) => path.basename(f.path) === `${packName}.r`);
  const put = (relPath, data, entry) => {
    const dest = path.join(outDir, ...relPath.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    plan.files.push({ ...entry, path: relPath, sha256_new: digest('sha256', data), bytes: data.length });
  };
  const copyRecord = (b, table, i) => record(b.m, table, i).copy(updated, base[table].offset + i * base[table].record);

  for (const [pack, owners] of packOwners) {
    const list = [...owners];
    if (list.length === 1) {
      // one build: its pack file and records as they are
      const b = builds[list[0]];
      const name = manifest.pack(b.m, pack).name;
      const f = fileOf(b, name);
      if (!f) throw new Error(`A custom outfit build is missing ${name}.r.`);
      put(f.path, fs.readFileSync(path.join(b.dir, f.path)), { sha256_original: f.sha256_original, ...(f.added ? { added: true, replaces: f.replaces } : {}) });
      copyRecord(b, 'packs', pack);
      for (const [i, k] of bundleOwner) if (k === list[0] && manifest.bundle(base, i).pack === pack) copyRecord(b, 'bundles', i);
      continue;
    }
    // several builds: the original pack with each build's bundles, in place when they fit
    const names = new Set(list.map((k) => manifest.pack(builds[k].m, pack).name));
    if (names.size !== 1) return null; // (the builds name the copy the same way; anything else is unexpected)
    const name = [...names][0];
    const p0 = manifest.pack(base, pack);
    const cache = A.files.cachePath(A.gameDir, PKG, p0.name);
    const originalFile = fs.existsSync(cache) ? cache : path.join(A.gameDir, 'AzurPromiliaJP_Data', 'StreamingAssets', '.res', PKG, `${p0.name}.r`);
    const original = A.original(originalFile);
    const out = Buffer.from(original);
    const tail = [];
    let end = out.length;
    let entry = null;
    for (const [i, k] of bundleOwner) {
      if (manifest.bundle(base, i).pack !== pack) continue;
      const b = builds[k];
      const f = fileOf(b, name);
      if (!f) throw new Error(`A custom outfit build is missing ${name}.r.`);
      entry = entry || { sha256_original: f.sha256_original, ...(f.added ? { added: true, replaces: f.replaces } : {}) };
      const rec = manifest.bundle(b.m, i);
      const blob = Buffer.alloc(rec.size);
      const fd = fs.openSync(path.join(b.dir, f.path), 'r');
      try {
        if (fs.readSync(fd, blob, 0, rec.size, rec.offset) !== rec.size) throw new Error(`A custom outfit build has a short ${name}.r.`);
      } finally {
        fs.closeSync(fd);
      }
      const old = manifest.bundle(base, i);
      let at;
      if (blob.length <= old.size) {
        at = old.offset;
        blob.copy(out, at);
        out.fill(0, at + blob.length, at + old.size);
      } else {
        at = end;
        tail.push(blob);
        end += blob.length;
      }
      copyRecord(b, 'bundles', i);
      updated.writeBigInt64LE(BigInt(at), base.bundles.offset + i * base.bundles.record + 36);
    }
    const data = tail.length ? Buffer.concat([out, ...tail], end) : out;
    const r = base.packs.offset + pack * base.packs.record;
    record(builds[list[0]].m, 'packs', pack).copy(updated, r); // name key (an added copy's name)
    updated.writeBigInt64LE(BigInt(data.length), r + 32);
    updated.writeUInt32LE(crc32(data), r + 44);
    put(`${path.dirname(fileOf(builds[list[0]], name).path)}/${name}.r`, data, entry);
  }
  put(rel, updated, { sha256_original: digest('sha256', base.buf) });
  const hashRel = rel.replace(/\.bytes$/, '.hash');
  put(hashRel, Buffer.from(digest('md5', updated)), { sha256_original: digest('sha256', Buffer.from(digest('md5', base.buf))) });
  fs.writeFileSync(path.join(outDir, 'plan.json'), JSON.stringify(plan, null, 2));
  return { stage: outDir, packs: packOwners.size, bundles: bundleOwner.size };
}

module.exports = { merge };
