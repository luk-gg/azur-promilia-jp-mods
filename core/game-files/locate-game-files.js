'use strict';
// Finding the game files that hold text, and telling original files from modified ones.
//
// Every downloaded game file is a "pack" listed in its package's YooAsset manifest with its size
// and CRC-32. A file that matches its manifest entry is the game's original; anything else was
// modified (by this mod, recorded in state.json with its SHA-256, or by something else).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mmap = require('../formats/mmap-cipher');
const manifest = require('../formats/yooasset-manifest');
const { crc32 } = require('../formats/crc32');

const STATIC_LABELS_ASSET = 'Assets/ResourcesLang/jp/UI/StaticText/ast_staticTextKeyConfig.asset';
// The camera prefabs the camera mod can edit; a prefab's file name is its mod-facing name.
// Both confirmed in-game: normal gameplay (world) and photo mode (photo).
const CAMERA_ASSETS = [
  'Assets/ResourcesAssets/Program/Camera/pre_worldVirtualCamera.prefab',
  'Assets/ResourcesAssets/Program/Camera/pre_photoCamera.prefab',
];
// The key-hint prefabs the Hide HUD controls mod can edit: the cellKeyIcon cells (the
// translucent circle with the key glyph, hub HUD and guide panels), the two pooled
// short-key widgets — partShortKey (the Lua attach path) and pcShortKey (the C#
// CellShortcutKey views the ShortcutGuidePc panel spawns; its keybg state is the white
// square behind a hold key) — and the ShortcutGuide cells — the world's right-side action
// lines like "Ride Kibo" or "Hold: Manage Mounts" (cellShortcutGuideR; the D variant is the
// same cell placed elsewhere).
const HUD_ASSETS = [
  'Assets/ResourcesAssets/UI/Pages/Main/ShortcutPc/cellKeyIcon.prefab',
  'Assets/ResourcesAssets/UI/Pages/Guide/cellKeyIcon.prefab',
  'Assets/ResourcesAssets/UI/Pages/ShortCut/partShortKey.prefab',
  'Assets/ResourcesAssets/UI/Pages/ShortCut/pcShortKey.prefab',
  'Assets/ResourcesAssets/UI/Pages/Main/ShortcutPc/cellShortcutGuideD.prefab',
  'Assets/ResourcesAssets/UI/Pages/Main/ShortcutPc/cellShortcutGuideR.prefab',
];

const resDir = (gameDir) => path.join(gameDir, 'AzurPromiliaJP_Data', '.res');
const cachePath = (gameDir, pkg, name) => path.join(resDir(gameDir), pkg, 'BundleFiles', name + '.r');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// Both preflight and the atomic copy use the same bounded buffer.
const fileChunk = Buffer.allocUnsafe(256 * 1024);
function sha256File(file, copyTo) {
  const hash = crypto.createHash('sha256');
  const source = fs.openSync(file, 'r');
  let dest;
  try {
    if (copyTo) dest = fs.openSync(copyTo, 'w');
    for (let bytes; (bytes = fs.readSync(source, fileChunk, 0, fileChunk.length, null));) {
      const chunk = fileChunk.subarray(0, bytes);
      hash.update(chunk);
      if (dest !== undefined) fs.writeFileSync(dest, chunk);
    }
  } finally {
    try {
      if (dest !== undefined) fs.closeSync(dest);
    } finally {
      fs.closeSync(source);
    }
  }
  return hash.digest('hex');
}

function readHead(file, len) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(len);
    const got = fs.readSync(fd, buf, 0, len, 0);
    return buf.subarray(0, got);
  } finally {
    fs.closeSync(fd);
  }
}

function existingPacks(gameDir, pkg) {
  const m = manifest.load(resDir(gameDir), pkg);
  const out = [];
  for (const p of manifest.packs(m)) {
    const file = cachePath(gameDir, pkg, p.name);
    if (fs.existsSync(file)) out.push({ ...p, file, pkg });
  }
  return { m, packs: out };
}

/** The string pool: the raw_base_package MMap file whose body starts with the pool's hash header. */
function findPool(gameDir) {
  const { m, packs } = existingPacks(gameDir, 'raw_base_package');
  const hits = [];
  for (const p of packs) {
    const head = readHead(p.file, mmap.BODY_START + 24);
    if (!mmap.isMMap(head) || head.length < mmap.BODY_START + 24) continue;
    const h = mmap.peek(head, mmap.seedOf(head), mmap.BODY_START, 24);
    const start = h.readUInt32LE(4);
    const index = h.readUInt32LE(8);
    const body = h.readUInt32LE(12);
    const buckets = h.readUInt32LE(16);
    if (start === mmap.BODY_START && index === start + 24 && body === index + 4 * buckets) hits.push(p);
  }
  if (hits.length !== 1) {
    throw new Error(hits.length ? 'More than one string pool file was found.' : 'The game\'s string pool file was not found in the download cache. Start the game once so it finishes downloading, then try again.');
  }
  return { ...hits[0], role: 'pool', build: m.build };
}

/** The table file: the raw_streaming_package MMap file whose body starts with a table index. */
function findTables(gameDir) {
  const { m, packs } = existingPacks(gameDir, 'raw_streaming_package');
  const hits = [];
  for (const p of packs) {
    const head = readHead(p.file, mmap.BODY_START + 64);
    if (!mmap.isMMap(head) || head.length < mmap.BODY_START + 64) continue;
    const h = mmap.peek(head, mmap.seedOf(head), mmap.BODY_START, 64);
    const count = h.readUInt32LE(0);
    const nameLen = h.readUInt32LE(4);
    if (count > 0 && count < 100000 && nameLen > 0 && nameLen < 50 && /^[a-z0-9_]+$/i.test(h.toString('latin1', 8, 8 + nameLen))) hits.push(p);
  }
  if (hits.length !== 1) {
    throw new Error(hits.length ? 'More than one table file was found.' : 'The game\'s text table file was not found in the download cache. Start the game once so it finishes downloading, then try again.');
  }
  return { ...hits[0], role: 'tables', build: m.build };
}

/**
 * The interface label bundle: found through the default_package manifest by asset path.
 * `m` is the parsed original manifest (this mod may have changed the file on disk).
 */
function findLabels(gameDir, labelsPathId, m) {
  const b = manifest.bundleOfAsset(m, labelsPathId);
  if (!b) throw new Error('The interface label asset is not in the game manifest.');
  const p = manifest.pack(m, b.pack);
  const file = cachePath(gameDir, 'default_package', p.name);
  if (!fs.existsSync(file)) throw new Error('The interface label file is not in the download cache.');
  return { ...p, file, pkg: 'default_package', role: 'labels', build: m.build, bundleId: b.id, slot: { offset: b.offset, size: b.size, crc: b.crc } };
}

/** `name` is the prefab's file name, used in the error messages. */
function findCamera(gameDir, pathId, m, name) {
  const b = manifest.bundleOfAsset(m, pathId);
  if (!b) throw new Error(`The camera prefab ${name} is not in the game manifest.`);
  const p = manifest.pack(m, b.pack);
  const file = cachePath(gameDir, 'default_package', p.name);
  if (!fs.existsSync(file)) throw new Error(`The camera prefab ${name} is not in the download cache. Start the game once to download it.`);
  return { ...p, file, pkg: 'default_package', role: 'camera', build: m.build, bundleId: b.id, slot: { offset: b.offset, size: b.size, crc: b.crc } };
}

/** Same as findCamera, for the key-hint prefabs the Hide HUD controls mod patches. */
function findHud(gameDir, pathId, m, name) {
  const b = manifest.bundleOfAsset(m, pathId);
  if (!b) throw new Error(`The key-hint prefab ${name} is not in the game manifest.`);
  const p = manifest.pack(m, b.pack);
  const file = cachePath(gameDir, 'default_package', p.name);
  if (!fs.existsSync(file)) throw new Error(`The key-hint prefab ${name} is not in the download cache. Start the game once to download it.`);
  return { ...p, file, pkg: 'default_package', role: 'hud', build: m.build, bundleId: b.id, slot: { offset: b.offset, size: b.size, crc: b.crc } };
}

function isOriginal(buf, target) {
  return buf.length === target.size && crc32(buf) === target.crc;
}

/** Builds of each package's manifest, to notice game updates cheaply. */
function manifestBuilds(gameDir) {
  const out = {};
  for (const pkg of ['raw_base_package', 'raw_streaming_package', 'default_package']) {
    const f = manifest.manifestFile(resDir(gameDir), pkg);
    out[pkg] = f ? path.basename(f) : null;
  }
  return out;
}

function isGameDir(dir) {
  try {
    return fs.existsSync(path.join(dir, 'AzurPromiliaJP.exe')) && fs.existsSync(path.join(dir, 'AzurPromiliaJP_Data'));
  } catch {
    return false;
  }
}

/** Write bytes or a verified copy of { source, sha256 } by renaming a complete temporary file. */
function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    if (typeof data === 'string' || Buffer.isBuffer(data)) {
      fs.writeFileSync(tmp, data);
    } else if (sha256File(data.source, tmp) !== data.sha256) {
      throw new Error(`The source of ${path.basename(file)} is damaged or changed during the build. Apply changes again.`);
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw e;
  }
}

module.exports = {
  STATIC_LABELS_ASSET,
  CAMERA_ASSETS,
  HUD_ASSETS,
  resDir,
  cachePath,
  sha256,
  sha256File,
  findPool,
  findTables,
  findLabels,
  findCamera,
  findHud,
  isOriginal,
  manifestBuilds,
  isGameDir,
  writeAtomic,
};
