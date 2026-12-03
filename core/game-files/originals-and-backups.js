'use strict';
// Recognising the game's original files, saving and restoring them, and deleting old backups.
//
// Every build starts from the original bytes of each file it changes:
//   - an untouched original (it matches its entry in the game's manifest) is copied to
//     data\backups\<package>\<file> the first time it is seen;
//   - a file a build wrote (recorded in data\state.json with its SHA-256) is replaced by that
//     backup, which is checked against the SHA-256 recorded when it was saved;
//   - anything else was changed by another tool, and the build stops without touching it.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const files = require('./locate-game-files');
const manifest = require('../formats/yooasset-manifest');

const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

class ForeignFileError extends Error {}

const REPAIR_HINT = "use the game's resource check (Settings > Other > Resource Integrity) or the launcher's Full Repair";
const BACKUPS = 'backups';

// ---------------------------------------------------------------- state

/** data\state.json: { files: { <game file>: record }, fingerprint, gameDir, builds, stats, mods } */
function loadState(dataDir) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
    s.files = s.files || {};
    return s;
  } catch {
    return { files: {} };
  }
}

function saveState(dataDir, state) {
  fs.mkdirSync(dataDir, { recursive: true });
  files.writeAtomic(path.join(dataDir, 'state.json'), JSON.stringify(state, null, 1));
}

// ---------------------------------------------------------------- targets

const backupRel = (target) => path.join(BACKUPS, target.pkg, target.backupName);

/** A pack file, checked against its entry in the original manifest (and downloadable from the game's server). */
function packTarget(t) {
  return { ...t, backupName: t.name + '.r', downloadable: true, isOriginal: (buf) => files.isOriginal(buf, t) };
}

/** A package's manifest (default_package unless named); its .hash file holds the MD5 of the manifest. */
function manifestTarget(gameDir, pkg = 'default_package') {
  const file = manifest.manifestFile(files.resDir(gameDir), pkg);
  if (!file) throw new Error(`The game has not downloaded its data yet (no ${pkg} manifest). Start the game once and let it finish downloading, then close it and try again.`);
  const hashFile = file.replace(/\.bytes$/, '.hash');
  return {
    file,
    hashFile,
    pkg,
    role: 'manifest',
    name: path.basename(file),
    backupName: path.basename(file),
    isOriginal: (buf) => {
      try {
        return fs.readFileSync(hashFile, 'utf8').trim() === md5(buf);
      } catch {
        return true;
      }
    },
  };
}

// ---------------------------------------------------------------- originals

/** Keep `buf` as the backup of `target`'s original (written only when it differs). */
function saveBackup(target, dataDir, buf, log) {
  const backup = path.join(dataDir, backupRel(target));
  let saved = null;
  try {
    saved = fs.readFileSync(backup);
  } catch {}
  if (!saved || !saved.equals(buf)) {
    log(`Saving a copy of the original ${path.basename(target.file)} to data\\${backupRel(target)}`);
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    files.writeAtomic(backup, buf);
  }
}

/**
 * The original bytes of a target file (see the top of this file). When neither the file nor a
 * saved backup is the original (an in-game update patched a pack the mods had changed, another
 * tool changed it, a backup went missing), a pack's original is downloaded from the game's server.
 */
async function originalOf(target, dataDir, state, log) {
  const cur = fs.readFileSync(target.file);
  const backup = path.join(dataDir, backupRel(target));
  const rec = state.files[target.file];
  const ours = isOurs(rec, files.sha256(cur));
  // a build that stopped part-way may have put the original back already (its manifest still the built one)
  if (rec && rec.originalSha && files.sha256(cur) === rec.originalSha) return cur;
  if (!ours && target.isOriginal(cur)) {
    saveBackup(target, dataDir, cur, log);
    return cur;
  }
  if (ours) {
    let saved = null;
    try {
      saved = fs.readFileSync(backup);
    } catch {}
    if (saved && files.sha256(saved) === rec.originalSha) return saved;
  }
  if (target.downloadable) {
    const downloaded = await require('./game-server').downloadOriginal(target, log);
    if (downloaded) {
      saveBackup(target, dataDir, downloaded, log);
      return downloaded;
    }
  }
  if (ours) throw new Error(`The saved original of ${path.basename(target.file)} is missing or damaged. To get it back, ${REPAIR_HINT}, then try again.`);
  throw new ForeignFileError(
    `${path.basename(target.file)} (${target.pkg}) has been changed by another tool or is damaged. ` +
      `Remove other translation patches or mods first (or ${REPAIR_HINT}), then try again.`,
  );
}

/**
 * A file the core itself never edits: its bytes when it is the original, its saved backup when a
 * mod's staged files replaced it (the Reskinner's runtime table), else the original downloaded
 * from the game's server (only read here, never written to the game folder).
 */
async function readOnlyOriginal(target, buf, log, { dataDir, state } = {}) {
  // first: a replaced file also matches the manifest the same build rewrote
  const rec = state && state.files[target.file];
  if (isOurs(rec, files.sha256(buf))) {
    try {
      const saved = fs.readFileSync(path.join(dataDir, rec.backup));
      if (files.sha256(saved) === rec.originalSha) return saved;
    } catch {}
  }
  if (rec && rec.originalSha && files.sha256(buf) === rec.originalSha) return buf; // put back by a build that stopped part-way
  if (files.isOriginal(buf, target)) return buf;
  const downloaded = await require('./game-server').downloadOriginal(target, log);
  if (downloaded) return downloaded;
  throw new ForeignFileError(
    `The game's ${path.basename(target.file)} (${target.pkg}) has been changed by another tool. The mods never change it. ` +
      `Remove other translation patches or mods first (or ${REPAIR_HINT}), then try again.`,
  );
}

/**
 * Whether a file's bytes (sha) are a build's: its record's, or, while a build is being written
 * (rec.pendingFrom), the earlier build's bytes it replaces.
 */
const isOurs = (rec, sha) => Boolean(rec) && (rec.builtSha === sha || (rec.pendingFrom != null && rec.pendingFrom === sha));

/**
 * Record a file a build writes, so the next build recognises it and can restore its original.
 * A build first records every file as pending (saved before any game file is written, so a build
 * that stops part-way is still recognised), then again once the file is written.
 */
function recordBuilt(state, target, builtSha, originalSha, { pending = false } = {}) {
  const prev = state.files[target.file];
  let size = null;
  let mtimeMs = null;
  if (!pending) {
    const st = fs.statSync(target.file);
    size = st.size;
    mtimeMs = st.mtimeMs;
  }
  // while pending: the bytes an earlier build left there are still ours
  const pendingFrom = pending && prev && prev.builtSha !== builtSha ? (prev.pendingFrom != null ? prev.pendingFrom : prev.builtSha) : null;
  if (target.added) {
    // a file the game did not have: no original, deleted to restore (removeAdded)
    state.files[target.file] = { role: target.role, added: true, replaces: target.replaces || null, backup: null, builtSha, originalSha: null, size, mtimeMs, ...(pendingFrom ? { pendingFrom } : {}) };
    return;
  }
  state.files[target.file] = {
    role: target.role,
    backup: backupRel(target),
    hashFile: target.hashFile || null,
    builtSha,
    originalSha,
    size,
    mtimeMs,
    ...(pendingFrom ? { pendingFrom } : {}),
  };
}

/** Write a game file (and its .hash file, for a manifest) unless it already has these bytes. */
function writeGameFile(target, data, log, gameDir) {
  let unchanged = false;
  try {
    unchanged = Buffer.isBuffer(data) ? fs.readFileSync(target.file).equals(data) : files.sha256File(target.file) === data.sha256;
  } catch (e) {
    if (!target.added) throw e; // only an added pack may be new
  }
  if (unchanged) return false;
  log(`Writing ${path.relative(gameDir, target.file)}`);
  files.writeAtomic(target.file, data);
  if (target.hashFile) files.writeAtomic(target.hashFile, md5(data));
  return true;
}

// ---------------------------------------------------------------- restore and clean up

/** Delete a pack a build added (its record: rec.added), unless it changed since. Returns true when deleted. */
function removeAdded(file, rec, log = () => {}, gameDir = null) {
  let cur;
  try {
    cur = fs.readFileSync(file);
  } catch {
    return false;
  }
  if (!isOurs(rec, files.sha256(cur))) {
    log(`${path.basename(file)} has changed since it was built; leaving it as it is.`);
    return false;
  }
  log(`Deleting ${gameDir ? path.relative(gameDir, file) : path.basename(file)} (added by an earlier build)`);
  fs.unlinkSync(file);
  return true;
}

/** Put every file a build wrote back to its original (Remove all mods). Returns how many. */
function restoreAll({ dataDir, log = () => {} }) {
  const state = loadState(dataDir);
  let restored = 0;
  // the originals first (the manifests then no longer name the added packs), then the added packs
  const entries = Object.entries(state.files).sort(([, a], [, b]) => Boolean(a.added) - Boolean(b.added));
  let manifestKept = false; // a manifest changed since it was built may still name an added pack
  for (const [file, rec] of entries) {
    if (rec.added) {
      if (manifestKept) {
        log(`Keeping ${path.basename(file)}: a manifest that may name it was changed by something else (repair the game files with the official launcher to clean up).`);
        delete state.files[file];
        continue;
      }
      if (removeAdded(file, rec, log)) restored++;
      delete state.files[file];
      continue;
    }
    let cur;
    try {
      cur = fs.readFileSync(file);
    } catch {
      delete state.files[file];
      continue;
    }
    if (!isOurs(rec, files.sha256(cur))) {
      if (rec.role === 'manifest') manifestKept = true;
      log(`${path.basename(file)} has changed since it was built (probably a game update); leaving it as it is.`);
      delete state.files[file];
      continue;
    }
    const saved = fs.readFileSync(path.join(dataDir, rec.backup));
    if (files.sha256(saved) !== rec.originalSha) throw new Error(`The saved original of ${path.basename(file)} is damaged. To get it back, ${REPAIR_HINT}.`);
    log(`Restoring the original ${path.basename(file)}`);
    files.writeAtomic(file, saved);
    if (rec.hashFile) files.writeAtomic(rec.hashFile, md5(saved));
    delete state.files[file];
    restored++;
  }
  state.fingerprint = null;
  state.mods = {};
  state.stats = null;
  saveState(dataDir, state);
  return restored;
}

/**
 * A file an earlier build wrote that this build no longer changes (a mod's staged files were
 * switched off): [target, original] to write back, or null when it is gone or no longer ours
 * (a game update replaced it; its record is then dropped).
 */
function earlierBuilt(dataDir, file, rec) {
  let curSha;
  try {
    curSha = files.sha256File(file);
  } catch {
    return null;
  }
  if (!isOurs(rec, curSha)) return null;
  const source = path.join(dataDir, rec.backup);
  const saved = rec.hashFile ? fs.readFileSync(source) : { source, sha256: rec.originalSha };
  if ((rec.hashFile ? files.sha256(saved) : files.sha256File(source)) !== rec.originalSha) throw new Error(`The saved original of ${path.basename(file)} is damaged. To get it back, ${REPAIR_HINT}.`);
  const target = { file, hashFile: rec.hashFile || null, role: rec.role, pkg: path.basename(path.dirname(rec.backup)), name: path.basename(file), backupName: path.basename(rec.backup) };
  return [target, saved];
}

function walkFiles(dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p));
    else out.push(p);
  }
  return out;
}

/**
 * After a successful build: delete the backups of files the game no longer uses (a game update
 * replaced them with files of new names). `current` are the targets of that build, which were
 * found through the game's current manifests; their backups, and any a state record still needs,
 * are kept. Returns { deleted, bytes }.
 */
function deleteOldBackups({ dataDir, current, state, log = () => {} }) {
  const root = path.join(dataDir, BACKUPS);
  const keep = new Set(current.filter((t) => !t.added).map((t) => path.resolve(dataDir, backupRel(t)).toLowerCase()));
  for (const rec of Object.values(state.files)) if (rec.backup) keep.add(path.resolve(dataDir, rec.backup).toLowerCase());
  let deleted = 0;
  let bytes = 0;
  for (const file of walkFiles(root)) {
    if (keep.has(path.resolve(file).toLowerCase())) continue;
    // the hotfix package's backups (data\backups\HotfixDlls) are not "old" pack backups: they
    // are put back when the DLL mod is turned off, not when the game stops using a pack
    if (file.toLowerCase().startsWith(path.join(root, 'hotfixdlls') + path.sep)) continue;
    let size = 0;
    try {
      size = fs.statSync(file).size;
      fs.unlinkSync(file);
    } catch (e) {
      log(`Could not delete the old backup ${path.relative(dataDir, file)}: ${e.message}`);
      continue;
    }
    deleted++;
    bytes += size;
    log(`Deleted the old backup data\\${path.relative(dataDir, file)} (the game no longer uses that file).`);
  }
  for (const dir of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    try {
      fs.rmdirSync(path.join(root, dir)); // only succeeds when empty
    } catch {}
  }
  if (deleted) log(`Freed ${bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1e3)} KB`} of old backups.`);
  return { deleted, bytes };
}

module.exports = {
  ForeignFileError,
  REPAIR_HINT,
  md5,
  loadState,
  saveState,
  backupRel,
  packTarget,
  manifestTarget,
  originalOf,
  readOnlyOriginal,
  recordBuilt,
  isOurs,
  writeGameFile,
  restoreAll,
  removeAdded,
  earlierBuilt,
  deleteOldBackups,
};
