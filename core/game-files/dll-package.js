'use strict';
// The HybridCLR hotfix package the DLL mod's data hook makes the game load: the prebuilt
// Assembly-CSharp.dll (shipped in dll\) plus a generated hotfix_manifest.xml and
// luk-mods.ini (the DLL's feature flags), all written into the game's LocalLow
// CodeRes\HybridCLR\HotfixDlls folder — the game's local hot-update channel.
//
// The game itself can write a package there (an official hotfix), and so can other tools (e.g.
// the CPDD English patch), and only one package fits the folder: whatever a deploy overwrites
// is kept in data\backups\HotfixDlls and put back when the DLL mod is turned off. Files someone
// else replaced in the meantime are left alone.
const fs = require('fs');
const path = require('path');
const files = require('./locate-game-files');
const loader = require('../formats/dll-loader-config');

/** The shipped hotfix DLL, as installed next to core\ (never compiled on a player's PC). */
const shippedDll = () => path.join(__dirname, '..', '..', 'dll', 'Assembly-CSharp.dll');

/** Where the game loads a local hotfix package from: LocalLow\<company>\<product>, both from the game's own app.info. */
function hotfixDir(gameDir) {
  let company = 'YostarJP';
  let product = 'AzurPromiliaJP';
  try {
    const [c, p] = fs.readFileSync(path.join(gameDir, 'AzurPromiliaJP_Data', 'app.info'), 'utf8').trim().split(/\r?\n/);
    if (c && p) [company, product] = [c, p];
  } catch {} // no app.info: fall back to this game's known names
  const home = process.env.USERPROFILE || require('os').homedir();
  return path.join(home, 'AppData', 'LocalLow', company, product, 'CodeRes', 'HybridCLR', 'HotfixDlls');
}

const backupOf = (dataDir, name) => path.join(dataDir, 'backups', 'HotfixDlls', name);

/**
 * Write the package. `features` ({ <ini line>: boolean }) becomes its luk-mods.ini, the
 * flags the DLL body switches its code on. Returns the state record ({ dir, files:
 * { <name>: { builtSha } } }) that remove() and isCurrent() later match the folder against.
 * Runs before the game files are written: if it fails, the data hook that loads the package
 * is never written either.
 */
function deploy({ gameDir, dataDir, features, log }) {
  const dir = hotfixDir(gameDir);
  let dll;
  try {
    dll = fs.readFileSync(shippedDll());
  } catch {
    throw new Error(`The mods' hotfix DLL is missing (${path.relative(dataDir, shippedDll())}). Run windows-install-azuprojp-mods.bat again to get it.`);
  }
  // luk-mods.ini, plain ini: one "<flag> = true|false" per feature. The DLL body reads the
  // file as text and looks for "\n<flag> = true" — every flag sits on its own line and the
  // comment above makes sure a '\n' always precedes the first one.
  const flags = Object.entries(features || {})
    .map(([name, on]) => `${name} = ${on === true ? 'true' : 'false'}\n`).join('');
  const writes = [
    { name: 'Assembly-CSharp.dll', data: dll },
    { name: 'hotfix_manifest.xml', data: Buffer.from(loader.manifest(), 'utf8') },
    { name: 'luk-mods.ini', data: Buffer.from('# luk-mods: the DLL\'s feature flags, managed by the launcher.\n' + flags, 'utf8') },
  ];
  fs.mkdirSync(dir, { recursive: true });
  const record = { dir, files: {} };
  for (const w of writes) {
    const file = path.join(dir, w.name);
    let existing = null;
    try {
      existing = fs.readFileSync(file);
    } catch {}
    // keep the first copy of whatever we take over: the game's own hotfix, or another tool's
    // package (a later official hotfix while ours is in place is not overwritten here)
    if (existing && !fs.existsSync(backupOf(dataDir, w.name))) {
      log(`Keeping a copy of the existing ${w.name} in data\\backups\\HotfixDlls`);
      fs.mkdirSync(path.dirname(backupOf(dataDir, w.name)), { recursive: true });
      files.writeAtomic(backupOf(dataDir, w.name), existing);
    }
    if (!existing || !existing.equals(w.data)) {
      log(`Writing ${w.name} into ${path.relative(path.dirname(dir), file)}`);
      files.writeAtomic(file, w.data);
    }
    record.files[w.name] = { builtSha: files.sha256(w.data) };
  }
  return record;
}

/**
 * Take the package back out when the DLL mod is off: restore what a deploy overtook (a backup
 * exists), or delete a file only we created. A file someone else replaced in the meantime (an
 * official hotfix) is left alone. Clears state.dllPackage.
 */
function remove({ dataDir, state, log }) {
  const record = state.dllPackage;
  if (!record || !record.dir) {
    state.dllPackage = null;
    return;
  }
  for (const [name, info] of Object.entries(record.files || {})) {
    const file = path.join(record.dir, name);
    let cur = null;
    try {
      cur = fs.readFileSync(file);
    } catch {}
    if (!cur) continue; // already gone
    if (files.sha256(cur) !== info.builtSha) {
      log(`${name} was replaced by something else; leaving it in place.`);
      continue;
    }
    const backup = backupOf(dataDir, name);
    if (fs.existsSync(backup)) {
      log(`Restoring the original ${name}`);
      files.writeAtomic(file, fs.readFileSync(backup)); // the backup is kept: a future deploy may take over again
    } else {
      log(`Removing ${name}`);
      fs.unlinkSync(file);
    }
  }
  try {
    fs.rmdirSync(record.dir); // succeeds only when empty: nothing else lives in the folder
  } catch {}
  state.dllPackage = null;
}

/**
 * True when the package on disk is still the one the last build wrote and the shipped DLL has
 * not changed since (a mod-folder update that ships a new DLL redeploys it with the next build).
 */
function isCurrent({ state }) {
  const record = state.dllPackage;
  if (!record || !record.dir) return false;
  for (const [name, info] of Object.entries(record.files || {})) {
    let cur;
    try {
      cur = fs.readFileSync(path.join(record.dir, name));
    } catch {
      return false;
    }
    if (files.sha256(cur) !== info.builtSha) return false;
  }
  const dll = record.files['Assembly-CSharp.dll'];
  if (!dll) return false;
  try {
    return files.sha256(fs.readFileSync(shippedDll())) === dll.builtSha;
  } catch {
    return false;
  }
}

module.exports = { hotfixDir, deploy, remove, isCurrent };
