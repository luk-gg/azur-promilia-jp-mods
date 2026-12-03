'use strict';
// The mod folder: %LOCALAPPDATA%\luk-mods\azur-promilia-jp (LUKMODS_HOME overrides it).
//
// Installed files keep the same paths as in the repository:
//   core\...                     the shared code (downloaded)
//   mods\<id>\...                each mod (downloaded; translation CSVs only when picked). Any
//                                folder here with a mod.json loads, also one that is not in the
//                                repository (added by hand); updates never touch those.
//   dll\                         the hotfix DLL: source + the prebuilt copy the game loads
//   *.bat, *.sh                  the starter and revert scripts
// Created on this PC, never downloaded:
//   data\settings.json           enabled mods, their settings, the game folder
//   data\state.json              what was built, from which originals
//   data\backups\                original game files
//   log.txt                      every step, in plain words
const path = require('path');
const fs = require('fs');

const GAME_ID = 'azur-promilia-jp';

function defaultModDir() {
  if (process.env.LUKMODS_HOME) return path.resolve(process.env.LUKMODS_HOME);
  const local = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || require('os').homedir(), 'AppData', 'Local');
  return path.join(local, 'luk-mods', GAME_ID);
}

/** Top-level scripts are published next to core\ and mods\. */
const isScript = (rel) => !rel.includes('/') && /\.(bat|sh)$/i.test(rel);

/** A mod's file as { id, sub } (mods/<id>/<sub>), else null. */
function modFileOf(rel) {
  const m = /^mods\/([^/]+)\/(.+)$/.exec(rel);
  return m ? { id: m[1], sub: m[2] } : null;
}

/**
 * The shell every install gets: core, dll (the hotfix DLL and its source), the scripts, and for
 * each mod what its settings need before it is turned on: mod.json, its entry file and the files
 * mod.json lists in "always". The rest of a mod downloads when it is turned on (Apply changes);
 * its CSV files (translations) when they are picked. `metaOf(id)` is the mod's mod.json as
 * downloaded here (null when it is not yet).
 */
function isShellFile(rel, metaOf) {
  if (rel.startsWith('core/') || rel.startsWith('dll/') || isScript(rel)) return true;
  const f = modFileOf(rel);
  if (!f) return false;
  if (f.sub === 'mod.json') return true;
  const meta = metaOf(f.id);
  return !!meta && (f.sub === meta.entry || (meta.always || []).includes(f.sub));
}

/** A mod's files that download when it is turned on: all but its CSV files. */
const isModBody = (rel, id) => rel.startsWith(`mods/${id}/`) && !rel.toLowerCase().endsWith('.csv');

/** Where a published file goes in the mod folder (null: not part of an install). */
function localPath(modDir, rel) {
  if (rel.startsWith('core/') || rel.startsWith('mods/') || rel.startsWith('dll/') || isScript(rel)) return path.join(modDir, ...rel.split('/'));
  return null;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
  fs.renameSync(tmp, file);
}

const dataDir = (modDir) => path.join(modDir, 'data');
const settingsFile = (modDir) => path.join(dataDir(modDir), 'settings.json');

/** { source?, gameDir?, mods: { <id>: { <setting>: value } } } */
function loadSettings(modDir) {
  const s = readJson(settingsFile(modDir), {});
  s.mods = s.mods || {};
  return s;
}
const saveSettings = (modDir, s) => writeJson(settingsFile(modDir), s);

/** Append a line to log.txt (kept under ~1 MB). */
function logLine(modDir, tag, msg) {
  const file = path.join(modDir, 'log.txt');
  try {
    if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, file + '.old');
  } catch {}
  try {
    fs.mkdirSync(modDir, { recursive: true });
    fs.appendFileSync(file, `${new Date().toISOString()} [${tag}] ${msg}\n`);
  } catch {}
}

/** metaOf for isShellFile: the mod.json files downloaded into this mod folder. */
const localMeta = (modDir) => (id) => readJson(path.join(modDir, 'mods', id, 'mod.json'), null);

module.exports = { GAME_ID, defaultModDir, isScript, modFileOf, isShellFile, isModBody, localMeta, localPath, readJson, writeJson, dataDir, loadSettings, saveSettings, logLine };
