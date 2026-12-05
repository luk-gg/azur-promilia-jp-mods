'use strict';
// The mods inside the official launcher (Electron main process).
//
// Loaded by resources\app\main.js (entry-point.js) before the launcher's own code. It:
//   - adds the Mods button and popup to the launcher window (mods-window.js, via page-bridge.js),
//   - checks for mod updates on start and every hour, and downloads them when the user clicks
//     Update (each file checked against the repository's file list),
//   - builds the game files for the enabled mods in a worker thread,
//   - makes sure those files are current right before the launcher starts the game.
// Nothing here touches login, accounts or the launcher's own network traffic.
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { Worker } = require('worker_threads');
const electron = require('electron');

const CORE = path.join(__dirname, '..');
const folder = require(path.join(CORE, 'system', 'mod-folder'));
const updates = require(path.join(CORE, 'system', 'updates'));
const discover = require(path.join(CORE, 'system', 'find-launcher-and-game'));
const builder = require(path.join(CORE, 'game-files', 'build-game-files'));
const { isGameDir } = require(path.join(CORE, 'game-files', 'locate-game-files'));
const { AsyncLocalStorage } = require('async_hooks');

const GAME_EXE = 'AzurPromiliaJP.exe';
const STARTER = 'windows-install-azuprojp-mods.bat';
const REVERT = 'windows-remove-azuprojp-mods.bat';
const CHECK_EVERY_MS = 60 * 60 * 1000;

let modDir;
let dataDir;
let config;
let mods = [];
// activity / activityMod: what started the current (or last) work; see applyAll()
let status = { busy: false, phase: 'idle', text: '', frac: 0, error: null, warnings: [], activity: null, activityMod: null, gameLog: null };
// files of the newest release that differ from this install
let available = { files: [], checked: null, error: null, version: null, held: null };
let needsRestart = false;
let lastManifest = null;
let gameLaunch;

const log = (msg) => folder.logLine(modDir, 'launcher', msg);
const settings = () => folder.loadSettings(modDir);
const saveSettings = (patch) => folder.saveSettings(modDir, { ...settings(), ...patch });

// ---------------------------------------------------------------- mods

/** Every mods\<id>\mod.json with its code. A mod that fails to load is left out (and logged). */
function loadMods() {
  const root = path.join(modDir, 'mods');
  const out = [];
  for (const id of fs.existsSync(root) ? fs.readdirSync(root).sort() : []) {
    // Installed updates can leave the retired camera-fade mod on disk.
    if (id === 'camera-fade' && out.some((mod) => mod.id === 'camera')) continue;
    const dir = path.join(root, id);
    const meta = folder.readJson(path.join(dir, 'mod.json'), null);
    if (!meta) continue;
    try {
      const entry = path.join(dir, meta.entry);
      out.push({ id: meta.id || id, meta, dir, entry, module: require(entry) });
    } catch (e) {
      log(`The mod ${id} could not be loaded: ${e.stack || e.message}`);
    }
  }
  return out;
}

/**
 * Load the mods again after their files were updated: their code (and anything it loaded from
 * mods\) is dropped from the require cache first. Core modules stay loaded; mod updates are only
 * applied this way when the update has no core changes (see applyUpdates()).
 */
function reloadMods() {
  const root = path.join(modDir, 'mods') + path.sep;
  for (const key of Object.keys(require.cache)) if (key.startsWith(root)) delete require.cache[key];
  mods = loadMods();
  syncModWindows();
  log(`Reloaded the mods: ${mods.map((m) => `${m.id} ${m.meta.version || ''}`.trim()).join(', ') || 'none'}.`);
}

// Mods with "window": true in mod.json run their own window process (core\launcher\mod-window.js)
// while they are on (isOn()). It is started from this launcher program and outlives the launcher
// while the game runs.
const windowsOn = new Map(); // mod id -> true while this launcher started it

// While a mod window may run, tell it the launcher is alive (corelaunchermod-window.js).
let heartbeat = null;
function beat() {
  try {
    fs.writeFileSync(path.join(dataDir, 'launcher-heartbeat'), String(Date.now()));
  } catch {}
}

function syncModWindows(changed = []) {
  if (!heartbeat && mods.some((m) => m.meta.window)) {
    beat();
    heartbeat = setInterval(beat, 5000);
    heartbeat.unref();
    // on the way out, take the heartbeat away so a mod window need not wait for it to go stale
    process.on('exit', () => {
      try {
        fs.unlinkSync(path.join(dataDir, 'launcher-heartbeat'));
      } catch {}
    });
  }
  for (const mod of mods) {
    if (!mod.meta.window) continue;
    const on = isOn(mod);
    // off: stop it when this launcher started it or its settings just changed (it may have been
    // started by an earlier launcher)
    if (!on && !windowsOn.get(mod.id) && !changed.includes(mod.id)) continue;
    windowsOn.set(mod.id, on);
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const args = ['--luk-mod-window', mod.id, on ? '--reload' : '--quit', '--luk-launcher-pid', String(process.pid)];
      childProcess.spawn(process.execPath, args, { detached: true, stdio: 'ignore', env, windowsHide: false }).unref();
      log(`${on ? 'Started' : 'Stopped'} the ${mod.id} window.`);
    } catch (e) {
      log(`The ${mod.id} window could not be started: ${e.message}`);
    }
  }
}

/** A mod is on while its "enabled" setting is, or as its active({ settings }) says. */
function isOn(mod, s = settings()) {
  const values = settingsOf(mod, s);
  return typeof mod.module.active === 'function' ? call(mod, 'active', { settings: values, dir: mod.dir }) === true : values.enabled === true;
}

function settingsOf(mod, s = settings()) {
  const values = {};
  for (const def of mod.meta.settings || []) values[def.key] = def.default;
  return { ...values, ...(s.mods[mod.id] || {}) };
}

function call(mod, fn, ...args) {
  try {
    return typeof mod.module[fn] === 'function' ? mod.module[fn](...args) : null;
  } catch (e) {
    log(`${mod.id}.${fn} failed: ${e.message}`);
    return null;
  }
}

// ---------------------------------------------------------------- status

function broadcast() {
  for (const w of electron.BrowserWindow.getAllWindows()) {
    try {
      w.webContents.send('lukmods:status', publicStatus());
    } catch {}
  }
}

function setStatus(patch) {
  status = { ...status, ...patch };
  broadcast();
}

function publicStatus() {
  const s = settings();
  const state = builder.loadState(dataDir);
  const list = mods.map((mod) => {
    const values = settingsOf(mod, s);
    const built = state.mods && state.mods[mod.id];
    const stats = built && JSON.stringify(built.settings) === JSON.stringify(values) ? built.stats : null;
    const ctx = { settings: values, stats, dir: mod.dir };
    return {
      id: mod.id,
      name: mod.meta.name || mod.id,
      description: mod.meta.description || '',
      version: mod.meta.version || null,
      settings: (mod.meta.settings || []).map((def) => ({ ...def, value: values[def.key], options: call(mod, 'options', def.key, ctx) || [] })),
      summary: call(mod, 'summary', ctx) || '',
      badge: call(mod, 'badge', ctx) || '',
      brief: call(mod, 'brief', ctx) || '', // a few words for its collapsed section ("No fade")
      section: mod.meta.section || mod.meta.name || mod.id,
      order: Number.isFinite(mod.meta.order) ? mod.meta.order : 100,
    };
  });
  return {
    ...status,
    warnings: status.warnings.length ? status.warnings : (state.stats && state.stats.warnings) || [],
    mods: list,
    updates: { count: available.files.length, checked: available.checked, error: available.error, held: available.held, checking },
    autoUpdate: s.autoUpdate !== false, // on unless the user turned it off
    closeLauncherAfterStart: s.closeLauncherAfterStart === true, // opt-in; no game rebuild
    needsRestart,
    gameDir: s.gameDir || null,
    modDir,
    starter: path.join(modDir, STARTER),
    version: config.version || null,
    links: safeLinks(),
  };
}

/** The website / Discord / GitHub addresses from core\config.json (only http(s) addresses). */
function safeLinks() {
  const out = {};
  for (const [name, url] of Object.entries(config.links || {})) if (/^https?:\/\/\S+$/i.test(url || '')) out[name] = url;
  return out;
}

// ---------------------------------------------------------------- game

function gameRunning() {
  if (process.env.LUKMODS_DEV_SKIP_PROCESS_CHECK) return false; // development only
  try {
    const out = childProcess.execFileSync('tasklist', ['/FI', `IMAGENAME eq ${GAME_EXE}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    return out.toLowerCase().includes(GAME_EXE.toLowerCase());
  } catch {
    return false;
  }
}

function gameDir() {
  const s = settings();
  const dir = discover.findGameDir({ hint: s.gameDir, launcherDir: path.dirname(process.execPath) });
  if (dir && dir !== s.gameDir) saveSettings({ gameDir: dir });
  return dir;
}

// ---------------------------------------------------------------- updates

const source = () => updates.sourceOf(config, settings());

async function manifest() {
  lastManifest = await updates.fetchManifest(source(), config);
  return lastManifest;
}

/**
 * Core code only takes effect after a launcher restart. Mod files apply right away: the mods are
 * reloaded, and builds run in a fresh worker that loads the files from disk.
 */
const needsRestartFor = (rel) => rel.startsWith('core/');

/**
 * Compare this install with the newest release (nothing is downloaded): the shell every
 * install has, plus the files downloaded here (mods that were turned on, picked translations).
 * Mods never turned on are not tracked; they download when they are.
 */
let checking = false; // an update check is running (the popup's header shows "Checking…")

async function checkForUpdates() {
  checking = true;
  broadcast();
  try {
    const m = await manifest();
    const held = updates.olderReleaseMessage(config.version, m.version);
    const files = [];
    for (const rel of held ? [] : Object.keys(m.files)) {
      const dest = folder.localPath(modDir, rel);
      if (!dest) continue;
      if (!folder.isShellFile(rel, folder.localMeta(modDir)) && !fs.existsSync(dest)) continue;
      if (!updates.fileMatches(dest, m.files[rel])) files.push(rel);
    }
    available = { files, checked: new Date().toISOString(), error: null, version: m.version, held };
    if (held) log(held);
    if (files.length) log(`Updates available (release ${m.version}): ${files.join(', ')}`);
  } catch (e) {
    available = { files: [], checked: new Date().toISOString(), error: e.message, version: null, held: null };
    log(`Update check failed: ${e.message}`);
  }
  checking = false;
  broadcast();
  return available;
}

/** Download the available updates, then rebuild the game files with them. */
/**
 * With Auto-update on, updates found after launcher start are installed right away when they only
 * touch mods (no restart needed) and the game is closed. Core updates wait for the button (they
 * need a restart) or for the next launcher start.
 */
async function autoApplyModUpdates() {
  if (settings().autoUpdate === false || status.busy || needsRestart || available.held) return;
  if (!available.files.length || available.files.some(needsRestartFor) || gameRunning()) return;
  log(`Auto-update: installing mod updates (${available.files.join(', ')}).`);
  try {
    await applyUpdates({ activity: 'background' });
  } catch {}
}

function applyUpdates({ activity = 'update' } = {}) {
  return exclusive(async () => {
    setStatus({ busy: true, error: null, warnings: [], phase: 'download', text: 'Downloading updates', frac: 0, activity, activityMod: null });
    try {
      const m = lastManifest || (await manifest());
      // Recheck here too: a manual IPC call or a stale update list must not downgrade code.
      const held = updates.olderReleaseMessage(config.version, m.version);
      if (held) throw new Error(held);
      const list = available.files.filter((rel) => m.files[rel]);
      let n = 0;
      for (const rel of list) {
        setStatus({ text: `Downloading updates (${n + 1}/${list.length})`, frac: n / list.length });
        if (await updates.sync(source(), m, rel, folder.localPath(modDir, rel))) log(`Updated ${rel}`);
        if (needsRestartFor(rel)) needsRestart = true;
        n++;
      }
      // a new mod's entry and "always" files are known once its mod.json is here
      const meta = folder.localMeta(modDir);
      for (const rel of Object.keys(m.files)) {
        const dest = folder.localPath(modDir, rel);
        if (!dest || fs.existsSync(dest) || !folder.isShellFile(rel, meta)) continue;
        if (await updates.sync(source(), m, rel, dest)) log(`Downloaded ${rel}`);
      }
      // Without core changes the updated mods take effect now; a mod update that comes with core
      // changes may rely on them, so it waits for the restart with them.
      if (!needsRestart && list.some((rel) => rel.startsWith('mods/'))) reloadMods();
      refreshEntryPoint();
      await buildNow({ online: false, reason: 'updates installed' });
      available = { ...available, files: [] };
      setStatus({ busy: false, phase: 'idle', text: '', frac: 1 });
    } catch (e) {
      log(`Updating failed: ${e.stack || e.message}`);
      setStatus({ busy: false, phase: 'error', error: e.message, text: '' });
      throw e;
    } finally {
      checkForUpdates().catch(() => {});
    }
  });
}

/** The launcher entry point is a copy of core\launcher\entry-point.js; keep it current. */
function refreshEntryPoint() {
  try {
    const from = path.join(CORE, 'launcher', 'entry-point.js');
    const to = path.join(process.resourcesPath, 'app', 'main.js');
    if (fs.readFileSync(from, 'utf8') !== fs.readFileSync(to, 'utf8')) {
      fs.copyFileSync(from, to);
      log('Updated the launcher entry point.');
    }
  } catch (e) {
    log(`Could not update the launcher entry point: ${e.message}`);
  }
}

/**
 * A file a mod asks for (mods\<id>\<rel>). A missing file is always downloaded; with `online`,
 * an existing one is also brought up to date. Returns { file, sha }.
 */
async function fetchModFile(mod, rel, { online, label }) {
  const repoRel = `mods/${mod.id}/${rel}`;
  const file = folder.localPath(modDir, repoRel);
  const name = label || rel;
  const missing = !fs.existsSync(file);
  if (missing || online) {
    try {
      const m = lastManifest || (await manifest());
      if (!m.files[repoRel]) {
        // a local file (a mod or translation added on this PC): nothing to download or update
        if (missing) throw new Error(`${repoRel} is missing, and it is not in the repository either.`);
      } else {
        setStatus({ phase: 'download', text: `Checking ${name}`, frac: 0 });
        const changed = await updates.sync(source(), m, repoRel, file, (got, total) =>
          setStatus({ phase: 'download', text: `Downloading ${name}`, frac: total ? got / total : 0 }),
        );
        if (changed) log(`Downloaded ${repoRel}`);
      }
    } catch (e) {
      if (missing) throw e;
      log(`Could not check for a newer ${repoRel} (${e.message}); using the copy already downloaded.`);
    }
  }
  return { file, sha: updates.sha256(fs.readFileSync(file)) };
}

/**
 * Download a mod that is on: the files of it not here yet (its CSV files are fetched when picked).
 * Mods start as a shell (mod.json, entry, "always" files) and download when turned on. With
 * `required` (it was just turned on) a failed download is an error; otherwise the mod goes on with
 * the files it has (offline at launcher start).
 */
const downloaded = new Set(); // mods checked against the release since this launcher started
async function downloadMod(mod, { required }) {
  if (downloaded.has(mod.id) && !required) return;
  try {
    // just turned on: the current release, so its files match what is published now
    const m = (!required && lastManifest) || (await manifest());
    const want = Object.keys(m.files).filter((rel) => folder.isModBody(rel, mod.id) && !fs.existsSync(folder.localPath(modDir, rel)));
    let n = 0;
    for (const rel of want) {
      setStatus({ phase: 'download', text: `Downloading ${mod.meta.name || mod.id} (${n + 1}/${want.length})`, frac: n / want.length });
      await updates.sync(source(), m, rel, folder.localPath(modDir, rel));
      n++;
    }
    if (want.length) log(`Downloaded ${mod.id}: ${want.join(', ')}`);
    downloaded.add(mod.id);
  } catch (e) {
    // A mod that is only on this PC (dropped into mods\ by hand) has nothing to download: it runs
    // with the files it has even when the repository cannot be reached.
    if (required && !fs.existsSync(mod.entry)) throw new Error(`${mod.meta.name || mod.id} could not be downloaded: ${e.message}`);
    log(`Could not check ${mod.id} against the repository (${e.message}); using the files it has.`);
  }
}

// ---------------------------------------------------------------- building

// the share of the progress bar the build worker fills (the rest went to the mods' preparation)
let buildRange = [0, 1];
function runWorker(data) {
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(CORE, 'game-files', 'build-worker.js'), { workerData: data });
    w.on('message', (m) => {
      if (m.log) log(m.log);
      if (m.progress) setStatus({ phase: 'build', text: m.progress.text, frac: buildRange[0] + (buildRange[1] - buildRange[0]) * m.progress.frac });
      if (m.done) resolve(m.done);
      if (m.error) reject(Object.assign(new Error(m.error), { foreign: m.foreign }));
    });
    w.on('error', reject);
    w.on('exit', (code) => code && reject(new Error(`The build stopped unexpectedly (${code}).`)));
  });
}

let queue = Promise.resolve();
function exclusive(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

/**
 * Make the game files match the enabled mods (call inside exclusive()). `changes`
 * ([{ modId, key, value }]) are settings the user just applied; they are saved once the build
 * succeeded, so a failed build leaves the previous settings in place.
 */
async function buildNow({ online = false, reason = '', changes = [] } = {}) {
  const s = settings();
  for (const c of changes) s.mods[c.modId] = { ...(s.mods[c.modId] || {}), [c.key]: c.value };
  for (const mod of mods) if (isOn(mod, s)) await downloadMod(mod, { required: changes.some((c) => c.modId === mod.id) });
  const list = [];
  let prepared = false; // a mod reported progress: its preparation fills the first 80% of the bar
  for (const mod of mods) {
    if (!(mod.meta.edits || []).length) continue; // edits no game files (e.g. a mod with only a window)
    const values = settingsOf(mod, s);
    // a mod's long preparation (the Reskinner building custom outfits) shows in the progress bar
    const progress = (text, frac) => {
      prepared = true;
      setStatus({ phase: 'prepare', text: `${mod.meta.name || mod.id}: ${text}`, frac: 0.8 * Math.max(0, Math.min(1, Number(frac) || 0)) });
    };
    const prep =(await mod.module.prepare({ settings: values, dir: mod.dir, fetch: (rel, o = {}) => fetchModFile(mod, rel, { online, ...o }), log, progress })) || {};
    list.push({ id: mod.id, version: mod.meta.version || null, settings: values, inputs: prep.inputs || null, fingerprint: prep.fingerprint || null, entry: mod.entry });
  }
  const nothingToDo = list.every((m) => !m.fingerprint) && !Object.keys(builder.loadState(dataDir).files).length;
  if (!nothingToDo) {
    const dir = gameDir();
    if (!dir) throw new Error('The game folder was not found. Install the game with this launcher first.');
    const fingerprint = builder.fingerprintOf(config.version || null, list);
    if (builder.isCurrent({ gameDir: dir, dataDir, fingerprint })) {
      log(`The game files are already up to date${reason ? ` (${reason})` : ''}.`);
    } else {
      if (gameRunning()) throw new Error('Close the game first. Its files cannot be changed while it is running.');
      log(`Building the game files${reason ? ` (${reason})` : ''}: ${list.map((m) => `${m.id} ${JSON.stringify(m.settings)}`).join(', ')}`);
      buildRange = prepared ? [0.8, 1] : [0, 1];
      const result = await runWorker({ op: 'build', gameDir: dir, dataDir, fingerprint, mods: list });
      setStatus({ warnings: result.warnings || [] });
    }
  }
  if (changes.length) folder.saveSettings(modDir, { ...settings(), mods: s.mods });
}

/**
 * `activity` tells the page what started the work, so it can show progress there:
 * 'apply' (the popup's Apply changes), 'update' (installing updates) or 'background' (launcher
 * start or game start: on the line above the game version).
 */
/**
 * The game's own log since the last build: files the game could not load. Checked at launcher start
 * (also when the launcher closed itself after starting the game). Files the mods changed among
 * them are shown in the popup and above the game version until the next applied change; every
 * failure is written to log.txt.
 */
function checkGameLog() {
  try {
    const state = builder.loadState(dataDir);
    const r = require('../game-files/game-log').check({ home: electron.app.getPath('home'), since: Date.parse(state.updated) || 0, state });
    if (!r) return;
    const ours = r.failed.filter((f) => f.mods);
    log(`Game log (${r.file}, ${r.at}): the game could not load ${r.failed.length} file(s); ${ours.length} of them changed by the mods: ${r.failed.slice(0, 40).map((f) => `${f.name}${f.mods ? ' (mods)' : ''} x${f.count}`).join(', ')}`);
    for (const line of r.examples) log(`  game: ${line}`);
    if (ours.length) {
      setStatus({ gameLog: { at: r.at, count: ours.length, text: `In its last session (${new Date(r.at).toLocaleString()}) the game could not load ${ours.length} file${ours.length > 1 ? 's' : ''} the mods changed, so it may have stopped on a loading screen. Switch off your latest change (for example a custom outfit) and apply. Details are in log.txt.` } });
    }
  } catch (e) {
    log(`The game log could not be checked: ${e.message}`);
  }
}

function applyAll(opts = {}) {
  const activity = opts.changes && opts.changes.length ? 'apply' : 'background';
  if (activity === 'apply') setStatus({ gameLog: null }); // a new change: the old session's problem may be gone
  const activityMod = null;
  return exclusive(async () => {
    setStatus({ busy: true, error: null, warnings: [], phase: 'start', text: 'Starting', frac: 0, activity, activityMod });
    try {
      await buildNow(opts);
      setStatus({ busy: false, phase: 'idle', text: '', frac: 1 });
      return publicStatus();
    } catch (e) {
      log(`Failed: ${e.stack || e.message}`);
      setStatus({ busy: false, phase: 'error', error: e.message, text: '' });
      throw e;
    }
  });
}

/** Before the launcher starts the game: rebuild if a game update replaced the files. */
async function beforeGameStart(dataPath) {
  // The launcher passes the game folder it is about to start; that is the most reliable source.
  if (dataPath && dataPath !== settings().gameDir && isGameDir(dataPath)) saveSettings({ gameDir: dataPath });
  try {
    await applyAll({ reason: 'game start' });
    return true;
  } catch (e) {
    log(`Starting the game without rebuilding: ${e.message}`);
    return false;
  }
}

// ---------------------------------------------------------------- revert all, restart

function revertAll() {
  const bat = path.join(modDir, REVERT);
  if (!fs.existsSync(bat)) throw new Error(`${REVERT} is missing from ${modDir}.`);
  log('Remove all mods requested from the launcher.');
  // A new console window, so the script can show what it does after the launcher closes.
  const child = childProcess.spawn('cmd.exe', ['/d', '/s', '/c', `start "LUK.GG mods" "${bat}" /fromlauncher ${process.pid}`], {
    detached: true,
    stdio: 'ignore',
    windowsVerbatimArguments: true,
    cwd: modDir,
  });
  child.unref();
  setTimeout(() => electron.app.quit(), 500);
}

function restartLauncher() {
  log('Restarting the launcher to load the updated mods.');
  electron.app.relaunch();
  electron.app.exit(0);
}

// ---------------------------------------------------------------- independent game start
//
// "Close launcher after starting the game": the official game-start handler (its file checks and
// arguments) runs unchanged; only the game process it starts is started detached, with no output
// pipes to the launcher, so the launcher can close while the game keeps running. Only the JP game
// executable inside that handler is affected (AsyncLocalStorage scope); no shell command is built.

const START_ARG = '-start=azurpromilia_launcher'; // what the game's own game-launcher-config.json passes

function startArgs(args) {
  const out = [...(args || [])];
  if (!out.some((v) => typeof v === 'string' && /^-start=/i.test(v))) out.push(START_ARG);
  return out;
}

function installGameLaunch() {
  const scope = new AsyncLocalStorage();
  const originalSpawn = childProcess.spawn;
  const originalExecFile = childProcess.execFile;
  const originalOpenPath = electron.shell.openPath;
  const normalized = (file) => (typeof file === 'string' ? path.resolve(file).toLowerCase() : '');
  const context = (file) => {
    const ctx = scope.getStore();
    return ctx && normalized(file) === normalized(ctx.exe) ? ctx : null;
  };
  const detached = (file, args, options, ctx) => {
    const child = originalSpawn.call(childProcess, file, startArgs(args), {
      ...options,
      cwd: options.cwd || path.dirname(ctx.exe),
      shell: false,
      detached: true,
      stdio: 'ignore',
      windowsHide: options.windowsHide === true,
    });
    child.once('spawn', () => {
      ctx.started = true;
      child.unref();
      log(`Started the game independently of the launcher (pid ${child.pid}).`);
    });
    child.on('error', (e) => log(`The game could not start: ${e.message}`));
    return child;
  };

  childProcess.spawn = function (file, args, options) {
    const ctx = context(file);
    if (!ctx) return originalSpawn.apply(this, arguments);
    if (!Array.isArray(args)) [options, args] = [args || {}, []];
    return detached(file, args, options || {}, ctx);
  };
  childProcess.execFile = function (file, args, options, callback) {
    const ctx = context(file);
    if (!ctx) return originalExecFile.apply(this, arguments);
    if (!Array.isArray(args)) [callback, options, args] = [options, args, []];
    if (typeof options === 'function') [callback, options] = [options, {}];
    const child = detached(file, args, options || {}, ctx);
    if (typeof callback === 'function') {
      // no output pipes, so the output is empty
      let done = false;
      const finish = (error) => {
        if (done) return;
        done = true;
        const empty = options && options.encoding === 'buffer' ? Buffer.alloc(0) : '';
        callback(error, empty, empty);
      };
      child.once('error', finish);
      child.once('close', (code, signal) => finish(code || signal ? Object.assign(new Error(`Game exited (${code === null ? signal : code}).`), { code, signal }) : null));
    }
    return child;
  };
  electron.shell.openPath = function (file) {
    const ctx = context(file);
    if (!ctx) return originalOpenPath.apply(this, arguments);
    return new Promise((resolve) => {
      let child;
      try {
        child = detached(file, [], {}, ctx);
      } catch (e) {
        resolve(e.message);
        return;
      }
      child.once('spawn', () => resolve(''));
      child.once('error', (e) => resolve(e.message));
    });
  };

  return {
    /** Run the official handler; returns { result, started }. */
    async run(data, listener) {
      const name = data && typeof data.name === 'string' ? data.name.replace(/\.exe$/i, '') + '.exe' : '';
      if (name.toLowerCase() !== GAME_EXE.toLowerCase() || !data || typeof data.path !== 'string' || !path.isAbsolute(data.path)) {
        return { result: await listener(), started: false };
      }
      const ctx = { exe: path.join(data.path, GAME_EXE), started: false };
      const result = await scope.run(ctx, listener);
      return { result, started: ctx.started };
    },
  };
}

/** Close the launcher 2 s after a successful start, if the option is still on and the game still runs. */
function closeAfterStart({ result, started }) {
  if (result !== true || !started || settings().closeLauncherAfterStart !== true) return;
  setTimeout(() => {
    if (settings().closeLauncherAfterStart !== true || !gameRunning()) return;
    log('Closing the launcher after a successful game start.');
    electron.app.quit();
  }, 2000).unref();
}

// ---------------------------------------------------------------- wiring

function hookGameStart() {
  const original = electron.ipcMain.handle.bind(electron.ipcMain);
  electron.ipcMain.handle = (channel, listener) => {
    if (channel !== 'handle-game-start') return original(channel, listener);
    return original(channel, async (event, data, ...rest) => {
      const modsReady = await beforeGameStart(data && data.path);
      const launch = await gameLaunch.run(data, () => listener(event, data, ...rest));
      if (modsReady) closeAfterStart(launch);
      return launch.result;
    });
  };
}

function registerIpc() {
  const handle = (ch, fn) => electron.ipcMain.handle(ch, async (_e, ...args) => fn(...args));
  handle('lukmods:get-status', () => publicStatus());
  handle('lukmods:apply-settings', (changes) => {
    const list = (Array.isArray(changes) ? changes : []).filter((c) => c && mods.some((m) => m.id === c.modId) && typeof c.key === 'string');
    return applyAll({ changes: list, reason: `settings changed: ${list.map((c) => `${c.modId}.${c.key}=${JSON.stringify(c.value)}`).join(', ')}` }).then((s) => {
      syncModWindows(list.map((c) => c.modId));
      return s;
    });
  });
  handle('lukmods:check-updates', async () => {
    await checkForUpdates();
    autoApplyModUpdates(); // runs on after this returns; its progress shows above the game version
    return publicStatus();
  });
  handle('lukmods:apply-updates', async () => {
    await applyUpdates();
    return publicStatus();
  });
  handle('lukmods:set-auto-update', (on) => {
    saveSettings({ autoUpdate: Boolean(on) });
    log(`Auto-update ${on ? 'on' : 'off'}.`);
    broadcast();
    return publicStatus();
  });
  handle('lukmods:set-close-launcher-after-start', (on) => {
    if (typeof on !== 'boolean') throw new Error('The close-launcher preference must be a boolean.');
    saveSettings({ closeLauncherAfterStart: on });
    log(`Close launcher after game start ${on ? 'on' : 'off'}.`);
    broadcast();
    return publicStatus();
  });
  handle('lukmods:restart', () => restartLauncher());
  handle('lukmods:open-folder', () => electron.shell.openPath(modDir));
  handle('lukmods:open-link', (name) => {
    const url = safeLinks()[name];
    if (url) electron.shell.openExternal(url);
  });
  handle('lukmods:revert-all', () => revertAll());
  // A mod's own setting UI (mod.json "page") asks its mod for data: calls.<name>(ctx, ...args).
  handle('lukmods:mod-call', async (modId, name, ...args) => {
    const mod = mods.find((m) => m.id === modId);
    const calls = mod && mod.module.calls;
    if (!calls || typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(calls, name) || typeof calls[name] !== 'function') {
      throw new Error(`The mod ${modId} has no call ${name}.`);
    }
    const ctx = { settings: settingsOf(mod), dir: mod.dir, modDir, dataDir, gameDir: gameDir(), electron, log: (m) => folder.logLine(modDir, mod.id, m) };
    try {
      return await calls[name](ctx, ...args);
    } catch (e) {
      ctx.log(`${name} failed: ${e.stack || e.message}`);
      throw e;
    }
  });
}

/** Mods' page scripts (mod.json "page"): they register setting types the popup then draws. */
function pageScripts() {
  const out = [];
  for (const mod of mods) {
    const name = mod.meta.page;
    if (typeof name !== 'string' || !/^[\w.-]+\.js$/.test(name)) continue;
    try {
      out.push({ id: mod.id, code: fs.readFileSync(path.join(mod.dir, name), 'utf8') });
    } catch (e) {
      log(`The page script of ${mod.id} could not be read: ${e.message}`);
    }
  }
  return out;
}

function injectWindow(win) {
  const code = fs.readFileSync(path.join(__dirname, 'mods-window.js'), 'utf8');
  win.webContents.on('dom-ready', () => {
    if (!/renderer[\\/]main[\\/]index\.html/.test(win.webContents.getURL())) return;
    for (const page of pageScripts()) {
      win.webContents.executeJavaScript(page.code).catch((e) => log(`The page script of ${page.id} failed: ${e.message}`));
    }
    win.webContents.executeJavaScript(code).catch((e) => log(`The Mods button could not be added: ${e.message}`));
  });
}

/**
 * On launcher start: make the game files current, then check for updates. With Auto-update on (the default),
 * found updates are installed right away (core updates then ask for a launcher restart);
 * otherwise the Mods button says "Updates available". Later checks (hourly, and when the popup
 * opens) install mod-only updates with Auto-update on, and only notify about core updates.
 */
/**
 * First boot: a mod's firstDefaults({ locales, dir }) may pick settings from the system (the
 * Localization mod picks the game text language from the system language). They are saved for the
 * settings the user has not set, before the first build applies them. Only on a first install (no
 * build has run yet), so an existing install keeps what it has been using.
 */
function firstBootDefaults() {
  if (fs.existsSync(path.join(dataDir, 'state.json'))) return;
  const s = settings();
  let locales = [];
  try {
    locales = electron.app.getPreferredSystemLanguages ? electron.app.getPreferredSystemLanguages() : [];
  } catch {}
  if (!locales.length) locales = [electron.app.getLocale()];
  let changed = false;
  for (const mod of mods) {
    if (typeof mod.module.firstDefaults !== 'function') continue;
    const saved = s.mods[mod.id] || {};
    const picked = call(mod, 'firstDefaults', { locales, dir: mod.dir }) || {};
    for (const [key, value] of Object.entries(picked)) {
      if (key in saved || value === undefined) continue;
      s.mods[mod.id] = { ...(s.mods[mod.id] || {}), [key]: value };
      changed = true;
      log(`First start: ${mod.id} ${key} = ${value} (system languages: ${locales.join(', ')}).`);
    }
  }
  if (changed) folder.saveSettings(modDir, s);
}

async function startupCheck() {
  try {
    firstBootDefaults();
  } catch (e) {
    log(`First-start defaults failed: ${e.message}`);
  }
  checkGameLog(); // before a build moves state.updated past the session it ran with
  try {
    await applyAll({ reason: 'launcher start' });
  } catch {}
  syncModWindows();
  await checkForUpdates();
  if (settings().autoUpdate !== false && available.files.length) {
    log('Auto-update: installing the available updates.');
    try {
      await applyUpdates();
    } catch {}
  }
  setInterval(() => checkForUpdates().then(autoApplyModUpdates), CHECK_EVERY_MS).unref();
}

function init(opts) {
  modDir = opts.modDir;
  dataDir = folder.dataDir(modDir);
  config = folder.readJson(path.join(CORE, 'config.json'), {});
  mods = loadMods();
  gameLaunch = installGameLaunch();
  log(`Loaded core ${config.version || '?'} with ${mods.map((m) => `${m.id} ${m.meta.version || ''}`.trim()).join(', ') || 'no mods'} (Electron ${process.versions.electron}, launcher ${electron.app.getVersion()}).`);
  hookGameStart();
  electron.app.on('ready', () => {
    try {
      const s = electron.session.defaultSession;
      s.setPreloads([...s.getPreloads(), path.join(__dirname, 'page-bridge.js')]);
    } catch (e) {
      log(`The page bridge could not be added: ${e.message}`);
    }
    registerIpc();
    setTimeout(startupCheck, 4000);
  });
  electron.app.on('browser-window-created', (_e, win) => injectWindow(win));
}

module.exports = { init };
