'use strict';
// In-game wiki mod: a search window over the game (characters, Kibo, items, food, equipment,
// Anima, enemies). It edits no game files. With the mod on, the launcher starts its window in a
// process of its own (core\launcher\mod-window.js), which runs window() below:
//   - the search index is built from the installed game (build-index.js, in a worker thread) and
//     kept in data\wiki-index.json; it is rebuilt when the game or the chosen translation changes;
//   - the hotkey shows or hides the window on top of the game (borderless or windowed mode; an
//     exclusive-fullscreen game draws over every other window).
const fs = require('fs');
const path = require('path');

// the shortcut that shows the window; None turns the wiki off
const NONE = { value: 'none', label: 'None' };
const HOTKEYS = [
  { value: 'Alt+W', label: 'Alt+W' },
  { value: 'CommandOrControl+Shift+F', label: 'Ctrl+Shift+F' },
  { value: 'F10', label: 'F10' },
];
const INDEX_VERSION = 17; // bump when build-index.js changes what it writes (17: Kibo 3D models, Starlit textures)

// ---------------------------------------------------------------- in the launcher

const options = (key) => (key === 'hotkey' ? [NONE, ...HOTKEYS] : []);
const hotkeyOf = (settings) => (HOTKEYS.find((h) => h.value === settings.hotkey) || null);
const hotkeyLabel = (v) => (HOTKEYS.find((h) => h.value === v) || NONE).label;
/** On while a shortcut is picked: the launcher then downloads the mod and runs its window. */
const active = ({ settings }) => !!hotkeyOf(settings);
const brief = ({ settings }) => (hotkeyOf(settings) ? `Wiki (${hotkeyOf(settings).label})` : '');
const summary = ({ settings }) => (hotkeyOf(settings) ? `Press ${hotkeyOf(settings).label} to search.` : 'Off.');
const edits = () => ({});

// ---------------------------------------------------------------- the window (its own process)

function window({ electron, modDir, dataDir, dir, settings, log }) {
  const { app, BrowserWindow, globalShortcut, ipcMain, screen } = electron;
  let quitting = false; // closing the window hides it, except when the app quits
  app.on('before-quit', () => (quitting = true));
  const { Worker } = require('worker_threads');
  const indexFile = path.join(dataDir, 'wiki-index.json');
  let index = null;
  let byRef = new Map(); // 'Type:id' -> entry position
  let state = { phase: 'loading', message: 'Loading…' };
  let worker = null;
  let win = null;

  const send = (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a);
  const setState = (s) => {
    state = s;
    send('wiki:state', { ...state, iconBase: `${require('url').pathToFileURL(path.join(dataDir, 'wiki-icons')).href}/` });
  };

  /** The chosen translation's CSV (null for Japanese). */
  function translationFile(all) {
    const code = ((all.mods || {}).localization || {}).language || 'ja';
    if (code === 'ja') return null;
    const locDir = path.join(modDir, 'mods', 'localization');
    try {
      const lang = (JSON.parse(fs.readFileSync(path.join(locDir, 'translations', 'languages.json'), 'utf8')).languages || []).find((l) => l.code === code);
      const file = lang && path.join(locDir, 'translations', lang.file);
      return file && fs.existsSync(file) ? file : null;
    } catch {
      return null;
    }
  }

  function fingerprint(all, tf) {
    const files = require(path.join(modDir, 'core', 'game-files', 'locate-game-files'));
    let tStat = null;
    try {
      const st = fs.statSync(tf);
      tStat = [st.size, st.mtimeMs];
    } catch {}
    return JSON.stringify([INDEX_VERSION, all.gameDir ? files.manifestBuilds(all.gameDir) : null, tf && path.basename(tf), tStat]);
  }

  /** Use the saved index when it is current, else build it. */
  function load() {
    const { all } = settings();
    if (!all.gameDir) return setState({ phase: 'error', message: 'The game folder is not known yet. Start the launcher once with the game installed.' });
    const tf = translationFile(all);
    const fp = fingerprint(all, tf);
    try {
      const saved = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      if (saved.fingerprint === fp && Array.isArray(saved.entries)) {
        index = saved;
        byRef = new Map(saved.entries.map((e, i) => [`${e.t}:${e.id}`, i]));
        return setState({ phase: 'ready', message: `${saved.entries.length.toLocaleString('en-US')} entries` });
      }
    } catch {}
    if (worker) return;
    setState({ phase: 'building', message: 'Reading the game data…' });
    log('Building the index.');
    worker = new Worker(path.join(dir, 'build-index.js'), {
      workerData: { op: 'wiki-index', modDir, gameDir: all.gameDir, dataDir, translationFile: tf, out: indexFile, fingerprint: fp },
    });
    worker.on('message', (m) => {
      if (m.log) log(m.log);
      if (m.done) {
        log(`Index built: ${m.done.entries} entries in ${m.done.ms} ms.`);
        worker = null;
        load();
      }
      if (m.error) {
        log(`Index failed: ${m.error}`);
        worker = null;
        setState({ phase: 'error', message: `Could not read the game data: ${m.error.split('\n')[0]}` });
      }
    });
    worker.on('error', (e) => {
      worker = null;
      setState({ phase: 'error', message: e.message });
    });
  }

  /** The title on the page that matches the most search words, as [where, text] (long text cut around the match). */
  function hit(e, words) {
    let best = null;
    let most = 0;
    for (const [where, text] of e.m || []) {
      const low = text.toLowerCase();
      const n = words.filter((w) => low.includes(w)).length;
      if (n > most) {
        best = [where, text];
        most = n;
        if (n === words.length) break;
      }
    }
    if (!best || best[1].length <= 60) return best;
    const at = Math.max(0, best[1].toLowerCase().indexOf(words.find((w) => best[1].toLowerCase().includes(w))) - 20);
    return [best[0], `${at ? '…' : ''}${best[1].slice(at, at + 60).trim()}${at + 60 < best[1].length ? '…' : ''}`];
  }

  function search(q, type) {
    if (!index) return [];
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const out = [];
    index.entries.forEach((e, i) => {
      if (type && e.t !== type) return;
      if (!words.every((w) => e.k.includes(w))) return;
      const name = `${e.n} ${e.j}`.toLowerCase();
      const first = words[0] || '';
      // a Kibo's book number typed alone finds it first
      const byNo = e.no && words.length === 1 && first.replace(/^(no\.?|#)/, '').replace(/^0+/, '') === String(e.no);
      const score = !first ? 3 : byNo || name.startsWith(first) ? 0 : name.includes(first) ? 1 : words.every((w) => name.includes(w)) ? 1 : 2;
      out.push({ i, t: e.t, ic: e.ic, n: e.n, no: e.no, tg: e.tg || [], hit: words.every((w) => name.includes(w)) ? null : hit(e, words), score });
    });
    // Kibo in book order (equally good matches), the ones without a number after
    const no = (r) => (r.t === 'Kibo' ? r.no || 1e9 : 0);
    out.sort((a, b) => a.score - b.score || no(a) - no(b) || a.n.length - b.n.length || a.n.localeCompare(b.n));
    // the Kibo tab lists the whole book
    return type === 'Kibo' ? out : out.slice(0, 80);
  }

  // where the window was left (wiki-window.json), kept between runs; a place no longer on any
  // screen is dropped, and the first opening is centred at a size that fits the screen
  const boundsFile = path.join(dataDir, 'wiki-window.json');
  let placed = false; // whether the window has a place of its own (saved, or moved there since)
  function savedBounds() {
    try {
      const b = JSON.parse(fs.readFileSync(boundsFile, 'utf8'));
      if (![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null;
      const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
        b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 10 && b.y < a.y + a.height - 40);
      return onScreen ? b : null;
    } catch {
      return null;
    }
  }
  let saveTimer = null;
  function saveBounds() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!win || win.isDestroyed() || win.isMinimized()) return;
      placed = true;
      try {
        fs.writeFileSync(boundsFile, JSON.stringify(win.getBounds()));
      } catch (e) {
        log(`Could not save the wiki window's place: ${e.message}`);
      }
    }, 400);
  }

  function create() {
    const saved = savedBounds();
    const area = screen.getPrimaryDisplay().workArea;
    placed = !!saved;
    win = new BrowserWindow({
      ...(saved || { width: Math.min(1200, Math.round(area.width * 0.8)), height: Math.min(860, Math.round(area.height * 0.85)) }),
      minWidth: 520,
      minHeight: 360,
      show: false,
      frame: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      fullscreenable: false,
      backgroundColor: '#1c1d22',
      title: 'LUK.GG Wiki',
      webPreferences: { preload: path.join(dir, 'wiki-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.setAlwaysOnTop(true, 'screen-saver'); // above a borderless full-screen game
    win.loadFile(path.join(dir, 'wiki.html'));
    win.on('moved', saveBounds);
    win.on('resized', saveBounds);
    win.on('close', (e) => {
      if (quitting) return;
      e.preventDefault();
      win.hide();
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
  }

  function toggle() {
    if (!win || win.isDestroyed()) create();
    if (win.isVisible() && win.isFocused()) return win.hide();
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const [w, h] = win.getSize();
    if (!win.isVisible() && !placed) win.setPosition(Math.round(area.x + (area.width - w) / 2), Math.round(area.y + (area.height - h) / 2));
    win.show();
    win.focus();
    send('wiki:focus');
  }

  let hotkey = null;
  function registerHotkey() {
    const chosen = hotkeyOf(settings().mod);
    const want = chosen ? chosen.value : null; // None: the launcher closes the window
    if (want === hotkey) return;
    globalShortcut.unregisterAll();
    hotkey = want;
    if (!hotkey) return;
    if (globalShortcut.register(hotkey, toggle)) log(`Hotkey ${hotkey}.`);
    else log(`The hotkey ${hotkey} is taken by another program; pick another one in the Mods window.`);
  }

  ipcMain.handle('wiki:search', (_e, q, type) => search(q, type));
  ipcMain.handle('wiki:entry', (_e, i) => (index && index.entries[i]) || null);
  ipcMain.handle('wiki:ref', (_e, key) => (byRef.has(key) ? byRef.get(key) : -1));
  const iconBase = `${require('url').pathToFileURL(path.join(dataDir, 'wiki-icons')).href}/`;
  ipcMain.handle('wiki:state', () => ({ ...state, hotkey: hotkeyLabel(hotkey), iconBase }));

  // A Kibo's 3D look (kibo-model.js), made in a worker that keeps the game files open; the last
  // few are kept. Only prefabs and Starlit textures the index names are asked for.
  let modelWorker = null;
  const modelWaits = new Map();
  const modelCache = new Map();
  let modelSeq = 0;
  const models = () => (index ? index.entries : []).map((e) => e.kibo && e.kibo.appearances && e.kibo.appearances.model).filter(Boolean);
  function kiboModel(prefab, variants) {
    const key = JSON.stringify([prefab, variants]);
    if (modelCache.has(key)) return modelCache.get(key);
    if (!models().some((m) => JSON.stringify([m.prefab, m.variants || []]) === key)) return Promise.reject(new Error('Unknown Kibo model.'));
    const p = modelWork({ prefab, variants });
    modelCache.set(key, p);
    p.catch(() => modelCache.delete(key));
    while (modelCache.size > 6) modelCache.delete(modelCache.keys().next().value);
    return p;
  }
  // a Starlit colour's texture (a few, shared by every Kibo)
  const starlitCache = new Map();
  function starlitTexture(texture) {
    if (starlitCache.has(texture)) return starlitCache.get(texture);
    if (!models().some((m) => (m.starlit || []).some((s) => s.tex === texture))) return Promise.reject(new Error('Unknown Starlit texture.'));
    const p = modelWork({ texture });
    starlitCache.set(texture, p);
    p.catch(() => starlitCache.delete(texture));
    return p;
  }
  function modelWork(msg) {
    if (!modelWorker) {
      const gameDir = settings().all.gameDir;
      modelWorker = new Worker(path.join(dir, 'kibo-model.js'), { workerData: { op: 'kibo-model', modDir, gameDir } });
      modelWorker.on('message', ({ id, result, error }) => {
        const w = modelWaits.get(id);
        if (!w) return;
        modelWaits.delete(id);
        if (error) w.reject(new Error(error));
        else w.resolve(result);
      });
      const fail = (e) => {
        for (const w of modelWaits.values()) w.reject(e instanceof Error ? e : new Error(`The model reader stopped (${e}).`));
        modelWaits.clear();
        modelWorker = null;
      };
      modelWorker.on('error', fail);
      modelWorker.on('exit', fail);
    }
    const id = ++modelSeq;
    return new Promise((resolve, reject) => {
      modelWaits.set(id, { resolve, reject });
      modelWorker.postMessage({ id, ...msg });
    });
  }
  ipcMain.handle('wiki:kibo-model', (_e, prefab, variants) => kiboModel(String(prefab || ''), Array.isArray(variants) ? variants.map(String) : []));
  ipcMain.handle('wiki:starlit-texture', (_e, texture) => starlitTexture(String(texture || '')));
  ipcMain.on('wiki:hide', () => win && win.hide());

  create();
  registerHotkey();
  load();
  return {
    reload() {
      registerHotkey();
      load();
    },
  };
}

module.exports = { options, brief, summary, edits, active, window };
