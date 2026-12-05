'use strict';
// A mod's own window (e.g. the wiki), in its own launcher process. launcher-hooks.js starts it as
//   <launcher exe> --luk-mod-window <mod id> [--reload | --quit] --luk-launcher-pid <pid>
// and entry-point.js hands it here instead of starting the launcher. Nothing touches the game
// process: it is an ordinary window the mod shows over the game.
//   - one per mod: a second start passes its arguments to the running one (--reload: settings
//     changed; --quit: the mod was turned off) and exits;
//   - it keeps running when the launcher closes while the game runs, and quits once neither runs
//     (the launcher touches data/launcher-heartbeat every few seconds and removes it when it exits;
//     an elevated launcher's process cannot always be checked by its id, and a closed launcher's
//     id may be reused, so the id only counts while it is still the launcher program).
// The mod's entry exports window(ctx) and returns { reload() }.
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const folder = require('../system/mod-folder');

const GAME_EXE = 'AzurPromiliaJP.exe';
const WATCH_MS = 5000;
const HEARTBEAT_MS = 20000; // the launcher beats every 5 s

/** Whether tasklist lists a process of this image (and id, if given). */
function running(image, pid) {
  const filter = pid ? ['/FI', `PID eq ${pid}`] : [];
  return new Promise((resolve) => {
    childProcess.execFile('tasklist', [...filter, '/FI', `IMAGENAME eq ${image}`, '/NH', '/FO', 'CSV'], { windowsHide: true, timeout: 10000 }, (err, out) => {
      resolve(!err && String(out).toLowerCase().includes(`"${image.toLowerCase()}"`));
    });
  });
}

const gameRunning = () => running(GAME_EXE);
// this window runs the launcher's own program, so the launcher's process has the same image
const launcherRunning = (pid) => !!pid && running(path.basename(process.execPath), pid);

function start({ modDir, modId }) {
  const electron = require('electron');
  const { app } = electron;
  if (!/^[a-z0-9-]+$/.test(modId || '')) throw new Error(`Invalid mod id ${modId}.`);
  const dataDir = folder.dataDir(modDir);
  const log = (msg) => folder.logLine(modDir, `window:${modId}`, msg);
  const argOf = (argv, name) => {
    const i = argv.indexOf(name);
    return i > 0 ? argv[i + 1] : null;
  };

  // its own profile, so it neither shares nor blocks the launcher's single-instance lock
  app.setPath('userData', path.join(dataDir, 'windows', modId));
  if (!app.requestSingleInstanceLock() || process.argv.includes('--quit')) {
    app.quit();
    return;
  }
  let launcherPid = Number(argOf(process.argv, '--luk-launcher-pid')) || 0;
  let handlers = {};

  // The code this process runs: the mod's own files and this file. When an update changed them,
  // the next --reload restarts the window so it runs the new code.
  const dir = path.join(modDir, 'mods', modId);
  const codeStamp = () => {
    const files = [__filename];
    try {
      for (const n of fs.readdirSync(dir)) if (/\.(js|json|html|css)$/i.test(n)) files.push(path.join(dir, n));
    } catch {}
    return files
      .sort()
      .map((f) => {
        try {
          const st = fs.statSync(f);
          return `${f}:${st.size}:${st.mtimeMs}`;
        } catch {
          return `${f}:-`;
        }
      })
      .join('|');
  };
  const startedWith = codeStamp();

  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--quit')) {
      log('Closing (turned off).');
      app.quit();
      return;
    }
    if (codeStamp() !== startedWith) {
      log('Restarting to load the updated code.');
      const pid = Number(argOf(argv, '--luk-launcher-pid')) || launcherPid;
      app.relaunch({ args: ['--luk-mod-window', modId, '--luk-launcher-pid', String(pid)] });
      app.exit(0);
      return;
    }
    launcherPid = Number(argOf(argv, '--luk-launcher-pid')) || launcherPid;
    try {
      if (handlers.reload) handlers.reload();
    } catch (e) {
      log(`Reload failed: ${e.stack || e.message}`);
    }
  });
  app.on('window-all-closed', () => {}); // stays running with its window hidden

  const meta =folder.readJson(path.join(dir, 'mod.json'), {});
  const settings = () => {
    const all = folder.loadSettings(modDir);
    const values = {};
    for (const def of meta.settings || []) values[def.key] = def.default;
    return { mod: { ...values, ...((all.mods || {})[modId] || {}) }, all };
  };

  app.whenReady().then(() => {
    log(`Started (Electron ${process.versions.electron}).`);
    const mod = require(path.join(dir, meta.entry));
    if (typeof mod.window !== 'function') throw new Error(`The mod ${modId} has no window().`);
    handlers = mod.window({ electron, modDir, dataDir, dir, settings, log }) || {};
    let checking = false;
    setInterval(async () => {
      if (checking) return;
      try {
        if (Date.now() - fs.statSync(path.join(dataDir, 'launcher-heartbeat')).mtimeMs < HEARTBEAT_MS) return;
      } catch {}
      checking = true;
      try {
        if ((await launcherRunning(launcherPid)) || (await gameRunning())) return;
        log('Closing (the launcher and the game are closed).');
        app.quit();
      } finally {
        checking = false;
      }
    }, WATCH_MS);
  }).catch((e) => {
    log(`Failed: ${e.stack || e.message}`);
    app.quit();
  });
}

module.exports = { start };
