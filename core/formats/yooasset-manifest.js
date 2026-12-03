'use strict';
// The game's YooAsset manifests (ManifestFiles/0release_<package>_<build>.bytes, format 2.3.1).
//
// Layout from ph1-st/ap-mod-launcher (yoo_manifest.py, MIT licence) and aruraune's notes:
// a header of u16-length strings, then fixed-size tables:
//   assets   24 bytes: u32 bundle id, u32 path (string pool ID), ...
//   u32 dependency ids
//   bundles  56 bytes: u64 size, u32 crc32, ..., u32 pack id @32, u64 offset in pack @36
//   u32 references, 16-byte bundle keys
//   packs    48 bytes: 16-byte name key @16, u64 size @32, u32 crc32 @44
// A pack is one .r file in BundleFiles/; its name is the key in base 38.
const fs = require('fs');
const path = require('path');

const ALPHABET = '\x000123456789abcdefghijklmnopqrstuvwxyz.';

function half(v) {
  let s = '';
  while (v) {
    const r = Number(v % 38n);
    v /= 38n;
    s = (r ? ALPHABET[r] : '?') + s;
  }
  return s;
}

function manifestFile(resDir, pkg) {
  const dir = path.join(resDir, pkg, 'ManifestFiles');
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const found = names
    .map((n) => /^0release_(.+)_(\d+)\.bytes$/.exec(n))
    .filter((m) => m && m[1] === pkg)
    .sort((a, b) => Number(b[2]) - Number(a[2]));
  return found.length ? path.join(dir, found[0][0]) : null;
}

function parse(buf) {
  if (buf.readUInt32LE(0) !== 0x00594f4f) throw new Error('Not a YooAsset manifest.');
  let p = 4;
  const text = () => {
    const n = buf.readUInt16LE(p);
    const v = buf.toString('utf8', p + 2, p + 2 + n);
    p += 2 + n;
    return v;
  };
  const table = (record) => {
    const count = buf.readInt32LE(p);
    if (count < 0 || p + 4 + count * record > buf.length) throw new Error('Unexpected manifest table size.');
    const t = { count, offset: p + 4, record };
    p += 4 + count * record;
    return t;
  };
  const fileVersion = text();
  p += 3 + 8;
  text();
  const packageName = text();
  const build = text();
  text();
  const assets = table(24);
  const dependencies = table(4);
  const bundles = table(56);
  const references = table(4);
  const keys = table(16);
  const packs = table(48);
  if (p !== buf.length) throw new Error('Unexpected manifest layout.');
  return { buf, fileVersion, packageName, build, assets, dependencies, bundles, references, keys, packs };
}

function load(resDir, pkg) {
  const file = manifestFile(resDir, pkg);
  if (!file) throw new Error(`The game has not downloaded its data yet (no ${pkg} manifest). Start the game once and let it finish downloading, then close it and try again.`);
  return { file, ...parse(fs.readFileSync(file)) };
}

function pack(m, i) {
  const r = m.packs.offset + 48 * i;
  return {
    index: i,
    name: half(m.buf.readBigUInt64LE(r + 16)) + half(m.buf.readBigUInt64LE(r + 24)),
    size: Number(m.buf.readBigInt64LE(r + 32)),
    crc: m.buf.readUInt32LE(r + 44),
  };
}

function packs(m) {
  const out = [];
  for (let i = 0; i < m.packs.count; i++) out.push(pack(m, i));
  return out;
}

function bundle(m, id) {
  const r = m.bundles.offset + 56 * id;
  return {
    id,
    size: Number(m.buf.readBigInt64LE(r)),
    crc: m.buf.readUInt32LE(r + 8),
    pack: m.buf.readUInt32LE(r + 32),
    offset: Number(m.buf.readBigInt64LE(r + 36)),
  };
}

/** The bundle holding the asset whose path has string pool ID `pathId`. */
function bundleOfAsset(m, pathId) {
  for (let i = 0; i < m.assets.count; i++) {
    const r = m.assets.offset + 24 * i;
    if (m.buf.readUInt32LE(r + 4) === pathId) return bundle(m, m.buf.readUInt32LE(r));
  }
  return null;
}

/**
 * A copy of the manifest buffer with one bundle moved: its size, CRC and offset, and its pack's
 * size and CRC, set to the given values. Nothing else changes.
 */
function withBundle(m, bundleId, { size, crc, offset }, packSize, packCrc) {
  const out = Buffer.from(m.buf);
  const r = m.bundles.offset + 56 * bundleId;
  const packIndex = out.readUInt32LE(r + 32);
  out.writeBigInt64LE(BigInt(size), r);
  out.writeUInt32LE(crc, r + 8);
  out.writeBigInt64LE(BigInt(offset), r + 36);
  const p = m.packs.offset + 48 * packIndex;
  out.writeBigInt64LE(BigInt(packSize), p + 32);
  out.writeUInt32LE(packCrc, p + 44);
  return out;
}

const TABLES = ['assets', 'dependencies', 'bundles', 'references', 'keys', 'packs'];
const record = (m, name, i) => {
  const { offset, count, record: width } = m[name];
  if (i < 0 || i >= count) throw new Error('Invalid manifest record index.');
  return m.buf.subarray(offset + i * width, offset + (i + 1) * width);
};

/** Write a manifest with the given table suffixes, in on-disk table order. */
function append(m, suffixes) {
  const chunks = [m.buf.subarray(0, m.assets.offset - 4)];
  for (const name of TABLES) {
    const { count, offset, record: width } = m[name];
    const suffix = suffixes[name] || [];
    if (suffix.some((r) => !Buffer.isBuffer(r) || r.length !== width)) throw new Error('Invalid manifest record size.');
    const head = Buffer.alloc(4);
    head.writeInt32LE(count + suffix.length);
    chunks.push(head, m.buf.subarray(offset, offset + count * width));
    for (const row of suffix) chunks.push(row);
  }
  return Buffer.concat(chunks);
}

/**
 * A staged manifest retains the original header and table prefixes, with optional suffixes.
 * The original asset, bundle and pack records can also be edited in place. Each new bundle
 * has a corresponding new key. New references use indices into the staged manifest itself.
 * Apply merges stages in mod order and translates their suffix indices into the merged tables.
 */
function withChangesOf(ours, base, theirs, stringIds = new Map()) {
  const o = parse(ours);
  const b = parse(base);
  const t = parse(theirs);
  const header = (m) => m.buf.subarray(0, m.assets.offset - 4);
  if (!header(o).equals(header(b)) || !header(t).equals(header(b)) ||
      TABLES.some((k) => o[k].count < b[k].count || t[k].count < b[k].count) ||
      t.keys.count - b.keys.count !== t.bundles.count - b.bundles.count) {
    throw new Error('The replacement manifest does not have the layout of the game\'s manifest.');
  }
  const mutable = new Set(['assets', 'bundles', 'packs']);
  let out = o;
  const suffixes = {};
  const grows = TABLES.some((k) => t[k].count > b[k].count);
  const rebase = (k, i) => {
    if (i >= t[k].count) throw new Error('A staged manifest contains an invalid ' + k + ' reference.');
    return i < b[k].count ? i : o[k].count + i - b[k].count;
  };
  const rebaseSpan = (r, k, at, count) => {
    if (!count) return;
    const start = r.readUInt32LE(at);
    const first = rebase(k, start);
    if (rebase(k, start + count - 1) !== first + count - 1) {
      throw new Error('A staged manifest span crosses independently appended ' + k + ' records.');
    }
    r.writeUInt32LE(first, at);
  };
  const assetAddress = (r) => r.readUInt32LE(4);
  // A stage uses indices relative to the original plus its own suffix. The incoming
  // addresses in stringIds are similarly local to that stage. Rebase before merging.
  const translate = (k, src, index, added) => {
    const r = Buffer.from(src);
    if (k === 'assets') {
      r.writeUInt32LE(rebase('bundles', r.readUInt32LE(0)), 0);
      const address = assetAddress(r);
      if (stringIds.has(address)) r.writeUInt32LE(stringIds.get(address), 4);
      rebaseSpan(r, 'dependencies', 8, r.readUInt32LE(12));
      if (added) r.writeUInt32LE(index, 20);
    } else if (k === 'bundles') {
      r.writeUInt32LE(rebase('packs', r.readUInt32LE(32)), 32);
      rebaseSpan(r, 'references', 20, r.readUInt32LE(16));
      if (added) {
        r.writeUInt32LE(index, 12);
        r.writeUInt32LE(index, 48);
      }
    } else if (k === 'dependencies' || k === 'references') {
      r.writeUInt32LE(rebase('bundles', r.readUInt32LE(0)));
    }
    return r;
  };
  let records = 0;
  for (const k of TABLES) {
    const { offset, count, record: width } = b[k];
    const old = base.subarray(offset, offset + count * width);
    const incoming = theirs.subarray(t[k].offset, t[k].offset + count * width);
    if (!mutable.has(k)) {
      if (!old.equals(incoming)) throw new Error('A staged manifest changes original ' + k + ' records.');
    } else if (!old.equals(incoming)) {
      for (let i = 0; i < count; i++) {
        const next = record(t, k, i);
        if (!next.equals(record(b, k, i))) {
          if (out === o) out = parse(Buffer.from(ours));
          if (!grows && !stringIds.size) next.copy(record(out, k, i));
          else translate(k, next, i, false).copy(record(out, k, i));
          records++;
        }
      }
    }
    suffixes[k] = [];
    for (let i = count; i < t[k].count; i++) {
      suffixes[k].push(translate(k, record(t, k, i), o[k].count + i - count, true));
      records++;
    }
  }
  for (const [k, key] of [
    ['assets', (r) => assetAddress(r)],
    ['keys', (r) => r.toString('hex')],
    ['packs', (r) => r.subarray(16, 32).toString('hex')],
  ]) {
    if (!suffixes[k].length) continue;
    const appended = new Set(suffixes[k].map(key));
    if (appended.size !== suffixes[k].length) throw new Error('Duplicate staged ' + k + ' address.');
    for (let i = 0; i < out[k].count; i++) {
      if (appended.has(key(record(out, k, i)))) throw new Error('Conflicting staged ' + k + ' address.');
    }
  }
  return { buf: grows ? append(out, suffixes) : out.buf, records };
}

module.exports = { manifestFile, load, parse, pack, packs, bundle, bundleOfAsset, withBundle, withChangesOf, append, record };
