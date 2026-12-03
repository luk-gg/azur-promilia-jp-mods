'use strict';
// The game's own log (Unity's Player.log in %USERPROFILE%\AppData\LocalLow\YostarJP\AzurPromiliaJP;
// Player-prev.log is the session before), read after a game session to find files the game could
// not load. The launcher reports the ones the mods changed (data\state.json), so a mod build that
// the game cannot read is noticed instead of showing as an endless loading screen.
const fs = require('fs');
const path = require('path');

const LOG_DIR = ['AppData', 'LocalLow', 'YostarJP', 'AzurPromiliaJP'];
const MAX_BYTES = 64 * 1024 * 1024; // only the end of a very long log is read

// Lines that name a pack (.r file) or bundle the game failed to load
const PATTERNS = [
  /Failed to read data for the AssetBundle '([^']+)'/,
  /Unable to read header from archive file: (.+)$/,
  /Failed to load (?:buildin|cache|cached|unpack|web) asset bundle file : (\S+)/i,
  /The AssetBundle '([^']+)' can't be loaded/,
  /CRC Mismatch.*?([a-z0-9]+\.r)\b/i,
];

function logFiles(home) {
  const dir = path.join(home, ...LOG_DIR);
  return ['Player.log', 'Player-prev.log'].map((n) => path.join(dir, n));
}

function readEnd(file) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  try {
    const n = Math.min(size, MAX_BYTES);
    const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, size - n);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** The load failures in a log's text: { names: Map<name, count>, examples: [line] }. */
function scan(text) {
  const names = new Map();
  const examples = [];
  for (const line of text.split(/\r?\n/)) {
    for (const re of PATTERNS) {
      const m = re.exec(line);
      if (!m) continue;
      const name = path.basename(m[1].trim());
      names.set(name, (names.get(name) || 0) + 1);
      if (examples.length < 12 && !examples.includes(line.trim())) examples.push(line.trim());
      break;
    }
  }
  return { names, examples };
}

/**
 * The game sessions since the last build (`since`, ms) whose log names files the game could not
 * load. `state`: data\state.json (the files the mods changed; an added pack's record names the
 * pack it replaces). Returns null, or { file, at, failed: [{ name, count, mods }], examples }.
 */
function check({ home, since, state }) {
  const ours = new Map();
  for (const [file, rec] of Object.entries((state && state.files) || {})) {
    ours.set(path.basename(file), rec.role);
    if (rec.replaces) ours.set(`${rec.replaces}.r`, rec.role); // the original an added pack replaces
  }
  // both eligible sessions (newest first); the newest one with a mod file among its failures wins,
  // else the newest with any failure (an unrelated error must not hide a mod problem)
  const found = [];
  for (const file of logFiles(home)) {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    if (!(st.mtimeMs > (since || 0))) continue; // a session before the last build
    const { names, examples } = scan(readEnd(file));
    if (!names.size) continue;
    const failed = [...names].map(([name, count]) => ({ name, count, mods: ours.has(name) || ours.has(`${name}.r`) }));
    found.push({ file, at: st.mtime.toISOString(), mtimeMs: st.mtimeMs, failed, examples });
  }
  found.sort((x, y) => y.mtimeMs - x.mtimeMs);
  const pick = found.find((r) => r.failed.some((f) => f.mods)) || found[0];
  if (!pick) return null;
  delete pick.mtimeMs;
  return pick;
}

module.exports = { check, scan, logFiles };
