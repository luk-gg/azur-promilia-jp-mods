'use strict';
// Remove all mods, started by windows-remove-azuprojp-mods.bat (directly, or by the launcher's "Remove all mods"
// button). Runs inside the launcher's executable in Node.js mode.
//
// Steps:
//   1. wait until the launcher and the game are closed
//   2. put the original game files back (from data\backups)
//   3. remove the Mods button: delete resources\app\ and rename resources\launcher.asar back
//      to resources\app.asar
//   4. delete the mod folder (the downloaded mods, settings, log and backups); work the player
//      made with a mod (the Reskinner's custom outfits) is moved next to it first and kept
const fs = require('fs');
const path = require('path');
const { processes, waitClosed, doneAsking, say, sleep, MARKER } = require('./initialize');

const LAUNCHER_EXE = 'AZUPRO_JP_Gamelauncher.exe';
const ofs = process.versions.electron ? require('original-fs') : fs;
const step = (n, msg) => console.log(`\n  [${n}/4] ${msg}`);

/**
 * The mod folder this install really uses: the one the launcher's entry point names, else the
 * default one. The script may be run from elsewhere (a downloaded copy, a project checkout); the
 * saved original game files are only in the installed folder.
 */
// Folders in the mod folder that hold the player's own work, kept by Remove all mods: moved to
// <mod folder>-kept\<same path> next to it. A reinstalled mod takes them back (reskinner.js).
const PLAYER_WORK = [['data', 'reskinner', 'customs']];
function keepPlayerWork(modDir) {
  const kept = `${modDir}-kept`;
  for (const rel of PLAYER_WORK) {
    const from = path.join(modDir, ...rel);
    let names = [];
    try {
      names = fs.readdirSync(from);
    } catch {}
    if (!names.length) continue;
    let to = path.join(kept, ...rel);
    // never over earlier kept work
    if (fs.existsSync(to)) to = path.join(kept, `${rel.join('-')}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    say(`Kept your custom outfits: ${to}`);
  }
}

function installedModDir(launcherDir, folder, given) {
  const isInstall = (dir) => dir && fs.existsSync(path.join(dir, 'data')) && !isCheckout(dir);
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(launcherDir, 'resources', 'app', MARKER), 'utf8'));
    if (isInstall(marker.modDir)) return path.resolve(marker.modDir);
  } catch {}
  for (const dir of [folder.defaultModDir(), given]) if (isInstall(dir)) return path.resolve(dir);
  return null; // nothing installed: no game files to restore, nothing to clean up
}

/** A copy of the repository (never cleaned up or written to by this script). */
const isCheckout = (dir) => fs.existsSync(path.join(dir, 'maintainer-tools'));

async function run({ modDir, fromLauncherPid }) {
  const codeDir = path.resolve(modDir); // where this script's code is
  const launcherExe = process.env.LUKMODS_LAUNCHER || process.execPath;
  const launcherDir = path.dirname(launcherExe);
  const folder = require(path.join(codeDir, 'core', 'system', 'mod-folder.js'));
  const originals = require(path.join(codeDir, 'core', 'game-files', 'originals-and-backups.js'));
  modDir = installedModDir(launcherDir, folder, codeDir);
  if (!modDir) say('No installed mods folder was found; only the launcher is checked.');
  else if (modDir.toLowerCase() !== codeDir.toLowerCase()) say(`The installed mods are in ${modDir}`);
  if (modDir) folder.logLine(modDir, 'revert', `Reverting all mods${fromLauncherPid ? ' (from the launcher)' : ''}.`);

  step(1, 'Checking that the launcher and the game are closed');
  if (fromLauncherPid) {
    for (let i = 0; i < 40 && processes(LAUNCHER_EXE).includes(Number(fromLauncherPid)); i++) await sleep(500);
  }
  await waitClosed(LAUNCHER_EXE, 'The launcher');
  await waitClosed('AzurPromiliaJP.exe', 'The game');
  say('OK');

  step(2, 'Putting the original game files back');
  const restored = modDir ? originals.restoreAll({ dataDir: folder.dataDir(modDir), log: say }) : 0;
  say(restored ? `Restored ${restored} file(s).` : 'Nothing to restore from the saved originals.');
  // Then every game file the mods work on, as the game uses it now: after an in-game update a
  // pack the mods had changed can come back patched under a new name, which no saved original
  // covers; its original is downloaded from the game's server.
  const gameDir = modDir && folder.loadSettings(modDir).gameDir;
  if (gameDir && fs.existsSync(gameDir)) {
    try {
      const builder = require(path.join(codeDir, 'core', 'game-files', 'build-game-files.js'));
      const changed = [];
      await builder.build({ gameDir, dataDir: folder.dataDir(modDir), mods: [], log: (m) => (/^(Writing|Downloading)/.test(m) ? changed.push(m) : null) });
      for (const m of changed) say(m);
      say(changed.length ? 'The game files are the originals again.' : 'The game files are the originals.');
    } catch (e) {
      say(`Some game files could not be checked: ${e.message}`);
    }
  }

  step(3, `Removing the Mods button from the launcher (${launcherDir})`);
  const res = path.join(launcherDir, 'resources');
  const app = path.join(res, 'app');
  const asar = path.join(res, 'app.asar');
  const moved = path.join(res, 'launcher.asar');
  if (ofs.existsSync(path.join(app, MARKER))) {
    say('Deleting resources\\app');
    fs.rmSync(app, { recursive: true, force: true });
  } else if (ofs.existsSync(app)) {
    say('resources\\app belongs to another mod; leaving it alone.');
  }
  if (ofs.existsSync(moved) && !ofs.existsSync(app)) {
    if (ofs.existsSync(asar)) {
      say('The launcher was updated in the meantime; deleting the old resources\\launcher.asar');
      ofs.unlinkSync(moved);
    } else {
      say('Renaming resources\\launcher.asar back to resources\\app.asar');
      ofs.renameSync(moved, asar);
    }
  }
  say('The launcher is back to normal.');

  // Every original is back (step 2 stops with an error otherwise), so nothing in the mod folder
  // is needed any more: the downloaded mods, the settings, the log and the backups all go.
  step(4, 'Deleting the mod folder');
  if (!modDir) {
    say('No mod folder to delete.');
  } else {
    // Only this game's folder: luk-mods\ itself stays, for other games' mods.
    // The player's own work is kept (moved out of the folder first): the Reskinner's custom outfits.
    keepPlayerWork(modDir);
    say(`Deleting ${modDir}`);
    fs.rmSync(modDir, { recursive: true, force: true });
  }

  doneAsking();
  console.log('\n  Done! All mods are removed. You can close this window and start the launcher as usual.');
  console.log('  To use the mods again, download and run windows-install-azuprojp-mods.bat.');
}

// The console reader is always closed, so the process can end even after an error.
async function main(opts) {
  try {
    return await run(opts);
  } finally {
    doneAsking();
  }
}

module.exports = { main };
