'use strict';
// Reskinner: show another outfit (or another character's outfit) in place of a character's
// default outfit. The setting is a list of reskins, drawn by reskinner-page.js in the Mods popup:
//   [{ character, outfit, from, to }]
//   character  the default outfit to replace (an appearance id: its prefab name, e.g. pre_1_04_101003)
//   outfit     'v:<appearance id>', the outfit shown instead
//   from, to   their names, for the section's brief
//
// Everything is read from the installed game (game-assets.js, catalog.js, models.js; in worker
// threads, worker.js). prepare() stages the patched unit table (build.js), and edits() hands it to
// the core ('asset-packs'), which writes it like every other mod's edits: kept until switched off,
// and put back by Remove all mods. Edit in Blender opens the outfit in the Blender installed on
// this computer: it makes a custom copy of the outfit ("Custom 1", data\reskinner\customs), and
// saving in Blender saves that copy.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');

const APPEARANCE = /^[A-Za-z0-9_.-]{1,120}$/;
const OUTFIT = /^(?:v:[A-Za-z0-9_.-]{1,120}|e:[A-Za-z0-9_.-]{1,120}#\d{1,4})$/; // e: a custom version, <variant>#<n>
const CATALOG_VERSION = 7; // bump when catalog.js changes what it lists (5: outfits that borrow a unit, 6: the Starborn is wardrobe-dressed, 7: the Starborn's default face for previews)
const MODEL_VERSION = 6; // bump when models.js changes the previews (2: 256 px textures, 3: the game's runtime face maps and colours, 4: hair not cut out, outfit dyes, the Starborn's face, 5: coded eye colours, 6: resting face, eye highlights, evenly lit faces)
const MODELS_CAP = 100 * 1024 * 1024; // preview files kept (least recently shown removed first)
const PREVIEW_IDLE = 60 * 1000; // preview workers close this long after the last request

// ---------------------------------------------------------------- the setting

/** The valid reskins of a settings value, one per character. */
function reskins(settings) {
  const seen = new Set();
  const out = [];
  for (const r of Array.isArray(settings.reskins) ? settings.reskins : []) {
    if (!r || !APPEARANCE.test(r.character) || !OUTFIT.test(r.outfit) || seen.has(r.character)) continue;
    seen.add(r.character);
    out.push({ character: r.character, outfit: r.outfit, from: String(r.from || r.character).slice(0, 80), to: String(r.to || r.outfit).slice(0, 120) });
  }
  return out;
}

const active = ({ settings }) => reskins(settings).length > 0;
const brief = ({ settings }) => {
  const list = reskins(settings);
  return list.length === 1 ? `${list[0].from} → ${list[0].to}` : list.length ? `${list.length} reskins` : '';
};
const badge = ({ settings }) => (reskins(settings).length ? `Reskins: ${reskins(settings).length}` : '');

// ---------------------------------------------------------------- work in worker threads

const where = (dir) => {
  const modDir = path.resolve(dir, '..', '..');
  const folder = require(path.join(modDir, 'core', 'system', 'mod-folder'));
  const gameDir = folder.loadSettings(modDir).gameDir || null;
  return { modDir, gameDir, own: path.join(folder.dataDir(modDir), 'reskinner') };
};

const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');

/** The game build the catalog and previews depend on (names are translated when read: catalog.labels). */
function gameKey(modDir, gameDir) {
  let builds = null;
  try {
    builds = require(path.join(modDir, 'core', 'game-files', 'locate-game-files')).manifestBuilds(gameDir);
  } catch {}
  return JSON.stringify([builds]);
}

const labelled = (dir, catalog) => require('./catalog').labels(catalog.appearances, where(dir).modDir);

let queue = Promise.resolve();
/** One job at a time (they read the same large files); `queued` false runs it at once. */
function work(dir, job, data, log = () => {}, queued = true) {
  const { modDir, gameDir } = where(dir);
  const run = () =>
    new Promise((resolve, reject) => {
      if (!gameDir) throw new Error('The game folder is not known yet. Start the launcher once with the game installed.');
      const { Worker } = require('worker_threads');
      const w = new Worker(path.join(dir, 'worker.js'), { workerData: { job, modDir, gameDir, ...data } });
      let result, error;
      w.on('message', (m) => {
        if (m.log) log(m.log);
        if (m.done !== undefined) result = m.done;
        if (m.error) {
          if (m.stack) log(`Reskinner ${job}: ${m.stack}`);
          error = new Error(m.error);
        }
      });
      w.on('error', (e) => { error = e; });
      // The next job shares this process's address space. Wait for this worker's isolate to exit.
      w.on('exit', (code) => {
        if (error) reject(error);
        else if (code !== 0 || result === undefined) reject(new Error(`The Reskinner stopped unexpectedly (${code}).`));
        else resolve(result);
      });
    });
  if (!queued) return run();
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

/** The catalog, made once per game build and translation (data\reskinner\catalog.json). */
async function catalogOf(dir, log) {
  const { modDir, gameDir, own } = where(dir);
  const file = path.join(own, 'catalog.json');
  const key = JSON.stringify([CATALOG_VERSION, gameKey(modDir, gameDir)]);
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.key === key) return saved.catalog;
  } catch {}
  const catalog = await work(dir, 'catalog', {}, log);
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ key, catalog }));
  return catalog;
}

// ---------------------------------------------------------------- building

// The level of the pajama field fix without a field-clone.json: rebind, the one verified in game
// (visible, no deformation); it also puts the field hair's physics on the pajama hair. jiggle has
// no effect yet, and full deforms the chest (body through the dress) or crashes hero creation;
// they stay available through field-clone.json for testing.
const DEFAULT_FIELD_LEVEL = 'rebind';
// Pajamas (default and special) are hidden for now: their field copies still deform or crash in
// the game. The list leaves them out and a build skips the reskins that chose one.
const HIDDEN = /^dorm/;

function readFieldCloneLevel(own, log) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(own, 'field-clone.json'), 'utf8').replace(/^\uFEFF/, ''));
    if (['copy', 'rebind', 'jiggle', 'full'].includes(config?.level)) return config.level;
  } catch (e) {
    if (e.code === 'ENOENT') return DEFAULT_FIELD_LEVEL;
  }
  log(`Reskinner: invalid field-clone.json. Using level ${DEFAULT_FIELD_LEVEL}.`);
  return DEFAULT_FIELD_LEVEL;
}

/**
 * Before a build: stage the unit table with the reskins (data\reskinner\stage). A launcher or game
 * start with the same reskins and game reuses the staged files.
 */
async function prepare({ settings, dir, log, progress = () => {} }) {
  const chosen = reskins(settings).map(({ character, outfit, from, to }) => ({ character, outfit, from, to }));
  const { modDir, gameDir, own } = where(dir);
  // a Reskinner user (a reskin, or the section opened before): get the lists and index ready in
  // worker threads now, so the first preview is quick; anyone else pays nothing
  if (!priming && (chosen.length || fs.existsSync(path.join(own, USED)))) prime(dir, log);
  if (!chosen.length) return {};
  const catalog = await catalogOf(dir, log);
  const rows = labelled(dir, catalog).appearances;
  const pajamas = chosen.filter(({ outfit }) => !HIDDEN.test(rows.find((row) => row.variant === outfit.slice(2).split('#')[0])?.kind || ''));
  if (pajamas.length < chosen.length) log(`Reskinner: skipped ${chosen.length - pajamas.length} reskin${chosen.length - pajamas.length > 1 ? 's' : ''} to pajamas (hidden for now).`);
  // the Starborn is dressed from the in-game wardrobe (catalog.js): a reskin of them cannot show
  const list = pajamas.filter(({ character }) => !rows.find((row) => row.variant === character)?.wardrobe);
  if (list.length < pajamas.length) log('Reskinner: skipped the reskin of the Starborn (they are dressed from the in-game wardrobe).');
  if (!list.length) return {};
  const customDirs = customExports(dir, list); // the saved custom outfits the reskins show
  const fieldOutfits = new Map();
  const exportsByVariant = new Map(customDirs.map(d => [path.basename(path.dirname(path.dirname(d))), d]));
  for (const { character, outfit } of list) {
    const variant = outfit.slice(2).split('#')[0];
    const target = rows.find(row => row.variant === variant);
    if (variant !== character && /^dorm/.test(target?.kind || '')) fieldOutfits.set(variant, exportsByVariant.get(variant));
  }
  const regular = customDirs.filter(d => !fieldOutfits.has(path.basename(path.dirname(path.dirname(d)))));
  const fieldLevel = fieldOutfits.size ? readFieldCloneLevel(own, log) : null;
  if (fieldLevel) log(`Reskinner: pajama field copies at level ${fieldLevel}`);
  const out = path.join(own, 'stage');
  const fieldStage = path.join(own, 'stage-field');
  const cutinStage = path.join(own, 'stage-cutin'); // other characters' ultimate cut-ins
  const lastFile = path.join(own, 'last-stage.json');
  const game = gameKey(modDir, gameDir);
  const fieldKey = [...fieldOutfits].map(([variant, dir]) => [variant, dir && folderDigest(dir)]);
  const key = JSON.stringify([list.map((r) => [r.character, r.outfit]), game, CATALOG_VERSION, STAGE_VERSION, MODBUILD_VERSION, fieldLevel, fieldKey]);
  const result = (stage, custom) => {
    const dirs = [stage, ...custom].filter(Boolean);
    return dirs.length ? { inputs: { stage, custom }, fingerprint: sha(JSON.stringify(dirs.map(planOf))) } : {};
  };
  // the unit table: reused while the reskins and the game are the same
  let stage = null;
  try {
    const last = JSON.parse(fs.readFileSync(lastFile, 'utf8'));
    if (last.key === key && (!last.plan || planOf(out) === last.plan) &&
        (!fieldOutfits.size || (last.fieldPlan && planOf(fieldStage) === last.fieldPlan && stageComplete(fieldStage))) &&
        (!last.cutinPlan || (planOf(cutinStage) === last.cutinPlan && stageComplete(cutinStage)))) {
      stage = { dir: last.plan ? out : null, field: fieldOutfits.size ? fieldStage : null, cutin: last.cutinPlan ? cutinStage : null };
    }
  } catch {}
  if (!stage) {
    progress('preparing the reskins', 0);
    const started = Date.now();
    const r = await work(dir, 'stage', { reskins: list, rows, out, fieldStage, cutinStage, fieldLevel, fieldOutfits: [...fieldOutfits] }, log);
    stage = { dir: r.stage ? out : null, field: r.fieldStage, cutin: r.cutinStage || null };
    fs.writeFileSync(lastFile, JSON.stringify({ key, plan: stage.dir && planOf(out), fieldPlan: stage.field && planOf(fieldStage), cutinPlan: stage.cutin && planOf(cutinStage) }));
    if (stage.cutin) log(`Reskinner: ultimate cut-ins of the new characters for ${r.cutins.join(', ')}.`);
    if (stage.field) log(`Reskinner: built ${[...fieldOutfits.keys()].join(' + ')} into the game files in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
    log(`Reskinner: ${list.length} reskin${list.length > 1 ? 's' : ''} staged (${r.changed} unit table cells; menus, icons and weapon: ${r.cells || 0} outfit cells, ${r.strings || 0} paths${r.lines ? `; ${r.lines} voice lines` : ''}).`);
    for (const note of r.notes || []) log(`Reskinner: ${note}`);
  }
  // the outfits' names for the progress bar (the custom versions' export folders -> 'to' labels)
  const names = new Map();
  for (const r of list) {
    const c = customOf(dir, r.outfit);
    if (c) names.set(path.join(c.dir, 'mods', String(c.n)), r.to);
  }
  let custom = regular.length ? await customStages(dir, regular, game, log, { progress, names }) : [];
  // The pajama field stage rewrites the pajamas' own packs in place; a custom outfit built into a
  // shared pack would collide with it in the core. Merge those stages (they change different
  // bundles), as customStages does for custom outfits that share packs.
  let field = stage.field;
  if (field && custom.length) {
    const packsOf = (d) => {
      try {
        return new Set(JSON.parse(fs.readFileSync(path.join(d, 'plan.json'), 'utf8')).files.map((f) => f.path).filter((p) => p.endsWith('.r')));
      } catch {
        return new Set();
      }
    };
    const mine = packsOf(field);
    const sharing = custom.filter((d) => [...packsOf(d)].some((p) => mine.has(p)));
    if (sharing.length) {
      const members = [field, ...sharing];
      const out = path.join(own, 'stage-field-merged');
      const done = path.join(out, 'built.json');
      const parts = members.map((d) => [d, planOf(d)]);
      let merged = null;
      try {
        const b = JSON.parse(fs.readFileSync(done, 'utf8'));
        if (JSON.stringify(b.parts) === JSON.stringify(parts) && planOf(b.stage) === b.plan && stageComplete(b.stage)) merged = b.stage;
      } catch {}
      if (!merged) {
        fs.rmSync(out, { recursive: true, force: true });
        const r = await work(dir, 'merge-custom', { stages: members, out: path.join(out, 'stage') }, log);
        if (!r.stage) throw new Error('The pajama field fix and a custom outfit change the same model files; use them one at a time for now.');
        fs.writeFileSync(done, JSON.stringify({ stage: r.stage, plan: planOf(r.stage), parts }));
        log(`Reskinner: put the pajama field fix together with ${sharing.length} custom outfit${sharing.length > 1 ? 's' : ''} (${r.packs} packs).`);
        merged = r.stage;
      }
      field = merged;
      custom = custom.filter((d) => !sharing.includes(d));
    }
  }
  return result(stage.dir, [field, stage.cutin, ...custom].filter(Boolean));
}

const STAGE_VERSION = 22; // 21: outfits without a unit row (the Starborn's wardrobe), 22: their icons
// 20: an alternate outfit keeps its own field animation setup (its hair)
const MODBUILD_VERSION = 4; // bump when modbuild.js changes what it builds

const planOf = (d) => {
  try {
    return sha(fs.readFileSync(path.join(d, 'plan.json')));
  } catch {
    return null;
  }
};

// The core verifies content hashes before Apply. Also rebuild a cache entry whose files
// were removed or truncated, even when its plan is still present.
function stageComplete(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8')).files
      .every(f => fs.statSync(path.join(dir, f.path)).size === f.bytes);
  } catch {
    return false;
  }
}

/**
 * The custom outfits' game files, one build per outfit (data\reskinner\custom-builds\<key>), so
 * changing one outfit rebuilds only that one, and an outfit switched off and on again is reused.
 * Outfits whose builds change the same game files are built together instead (also kept). The
 * builds used now and the two used most recently before are kept. Returns the staged folders.
 */
async function customStages(dir, exportDirs, game, log, { progress = () => {}, names = new Map() } = {}) {
  const { own } = where(dir);
  const root = path.join(own, 'custom-builds');
  fs.rmSync(path.join(own, 'stage-custom'), { recursive: true, force: true }); // the single build of 0.3.0 candidates
  const keyOf = (dirs) => sha(JSON.stringify([dirs.map((d) => [path.basename(path.dirname(path.dirname(d))), folderDigest(d)]), game, MODBUILD_VERSION])).slice(0, 24);
  const packsOf = (d) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(d, 'plan.json'), 'utf8')).files.map((f) => f.path).filter((p) => p.endsWith('.r'));
    } catch {
      return null;
    }
  };
  // a build of `dirs` (made when missing or incomplete): its folder, or null when it changes nothing
  // step: where this build sits in the progress bar ({ at, span, label }); a reused build reports nothing
  const buildOf = async (dirs, step) => {
    const out = path.join(root, keyOf(dirs));
    const done = path.join(out, 'built.json');
    try {
      const b = JSON.parse(fs.readFileSync(done, 'utf8'));
      if (!b.stage || (planOf(b.stage) === b.plan && stageComplete(b.stage))) {
        fs.utimesSync(done, new Date(), new Date()); // used now
        return b.stage;
      }
    } catch {}
    const started = Date.now();
    fs.rmSync(out, { recursive: true, force: true });
    progress(`building ${step.label}`, step.at);
    const ticks = [[/^Animation clips/, 0.6], [/^Rebuilding/, 0.75]];
    const r = await work(dir, 'build-custom', { modDirs: dirs, out: path.join(out, 'stage') }, (m) => {
      const t = ticks.find(([re]) => re.test(m));
      if (t) progress(`building ${step.label}`, step.at + t[1] * step.span);
      log(m);
    });
    const stagedDir = r.stage ? path.join(out, 'stage') : null;
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(done, JSON.stringify({ stage: stagedDir, plan: stagedDir && planOf(stagedDir), outfits: dirs }));
    const names = dirs.map((d) => path.basename(path.dirname(path.dirname(d)))).join(' + ');
    log(`Reskinner: built ${names} into the game files in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
    return stagedDir;
  };
  // each outfit alone; outfits whose builds share a pack are grouped (union of overlaps)
  const singles = [];
  const n = exportDirs.length;
  for (const [i, d] of exportDirs.entries()) singles.push(await buildOf([d], { at: (0.9 * i) / n, span: 0.9 / n, label: `${names.get(d) || path.basename(path.dirname(path.dirname(d)))}${n > 1 ? ` (${i + 1} of ${n})` : ""}` }));
  const group = exportDirs.map((_, i) => i);
  const find = (i) => (group[i] === i ? i : (group[i] = find(group[i])));
  const owner = new Map();
  singles.forEach((s, i) => {
    for (const p of (s && packsOf(s)) || []) {
      if (owner.has(p)) group[find(i)] = find(owner.get(p));
      else owner.set(p, i);
    }
  });
  // outfits whose builds share packs (not bundles): their single builds merged, no building again
  const mergedOf = async (members) => {
    const out = path.join(root, `m-${keyOf(members.map((i) => exportDirs[i]))}`);
    const done = path.join(out, 'built.json');
    const parts = members.map((i) => [singles[i], planOf(singles[i])]);
    try {
      const b = JSON.parse(fs.readFileSync(done, 'utf8'));
      if (JSON.stringify(b.parts) === JSON.stringify(parts) && (!b.stage || (planOf(b.stage) === b.plan && stageComplete(b.stage)))) {
        fs.utimesSync(done, new Date(), new Date());
        return b.stage;
      }
    } catch {}
    const started = Date.now();
    fs.rmSync(out, { recursive: true, force: true });
    progress('putting the custom outfits together', 0.92);
    const r = await work(dir, 'merge-custom', { stages: members.map((i) => singles[i]), out: path.join(out, 'stage') }, log);
    if (!r.stage) {
      log('Reskinner: these custom outfits change the same game files; building them together.');
      return null;
    }
    fs.writeFileSync(done, JSON.stringify({ stage: r.stage, plan: planOf(r.stage), parts }));
    log(`Reskinner: put ${members.length} custom outfits together (${r.packs} packs) in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
    return r.stage;
  };
  const stages = [];
  const groups = new Map();
  exportDirs.forEach((d, i) => {
    const g = find(i);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(i);
  });
  for (const members of groups.values()) {
    const s = members.length === 1 ? singles[members[0]] : (await mergedOf(members)) || (await buildOf(members.map((i) => exportDirs[i]), { at: 0.92, span: 0.08, label: 'the custom outfits together' }));
    if (s) stages.push(s);
  }
  // keep the builds in use and the two most recently used others
  try {
    const used = new Set(stages.map((s) => path.basename(path.dirname(s))));
    exportDirs.forEach((d) => used.add(keyOf([d])));
    const others = fs.readdirSync(root).filter((k) => !used.has(k)).map((k) => {
      let t = 0;
      try {
        t = fs.statSync(path.join(root, k, 'built.json')).mtimeMs;
      } catch {}
      return { k, t };
    }).sort((a, b) => b.t - a.t);
    for (const { k } of others.slice(2)) fs.rmSync(path.join(root, k), { recursive: true, force: true });
  } catch {}
  return stages;
}

/** A folder's identity: every file's path and content (a custom version's saved export). */
function folderDigest(folder) {
  const h = crypto.createHash('sha256');
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else h.update(`${path.relative(folder, f)}\0`).update(fs.readFileSync(f));
    }
  };
  walk(folder);
  return h.digest('hex');
}

/**
 * The export folders (customs\<outfit>\mods\<n>) of the custom versions the reskins show. One
 * custom version per outfit: its edits are built into that outfit's own files.
 */
function customExports(dir, list) {
  const out = [];
  const byVariant = new Map();
  for (const r of list) {
    const custom = customOf(dir, r.outfit);
    if (!custom) continue;
    const exportDir = path.join(custom.dir, 'mods', String(custom.n));
    if (!fs.existsSync(path.join(exportDir, 'mod.json'))) throw new Error(`${r.to || r.outfit}: save it in the editor (Save edit) before showing it in the game.`);
    const other = byVariant.get(custom.variant);
    if (other !== undefined && other !== custom.n) throw new Error(`Two custom versions of the same outfit (${custom.variant}) are chosen; only one can be in the game at a time.`);
    if (other === undefined) out.push(exportDir);
    byVariant.set(custom.variant, custom.n);
  }
  return out;
}

// ---------------------------------------------------------------- previews (data\reskinner)
//
// Nothing runs for a player who never opens the Reskinner section: its first catalog call writes
// data\reskinner\used, and from then on each launcher start (prepare) gets the lists ready. The
// first time per game version the game's files are indexed (the CAB index) by a few worker
// threads at once. Previews are exported when they are asked for, by one or two workers that stay
// open for a minute after the last request; the newest request goes first and requests the page
// no longer waits for are dropped. models\ keeps the latest ~100 MB of previews.

const USED = 'used'; // data\reskinner\used: the player has opened the Reskinner section

let priming = null;
function prime(dir, log) {
  if (priming) return priming;
  priming = (async () => {
    const catalog = await catalogOf(dir, log);
    await ensureIndex(dir, log);
    await calls.icons({ dir, log }, [...new Set(catalog.appearances.map((r) => r.id))]);
  })();
  priming.catch((e) => {
    log(`Reskinner: preparing the lists stopped: ${e.message}`);
    priming = null; // tried again next time
  });
  return priming;
}

const status = { phase: 'idle' }; // what the preview pane shows while it waits ('index': the first time)

/** The CAB index file this game build needs (data\reskinner\cab-index-<build>.bin), or null. */
function indexPath(dir) {
  const { modDir, gameDir, own } = where(dir);
  try {
    const manifest = require(path.join(modDir, 'core', 'formats', 'yooasset-manifest'));
    const files = require(path.join(modDir, 'core', 'game-files', 'locate-game-files'));
    const m = manifest.manifestFile(files.resDir(gameDir), 'default_package');
    return m ? path.join(own, `cab-index-${path.basename(m, '.bytes')}.bin`) : null;
  } catch {
    return null;
  }
}

/** Index the game's files once per game version, in a few worker threads at once. */
let indexing = null;
function ensureIndex(dir, log) {
  const file = indexPath(dir);
  if (file && fs.existsSync(file)) return Promise.resolve();
  if (indexing) return indexing;
  indexing = (async () => {
    status.phase = 'index';
    const started = Date.now();
    const of = Math.max(1, Math.min(3, require('os').cpus().length - 1));
    const parts = await Promise.all(Array.from({ length: of }, (_, part) => work(dir, 'index-part', { part, of }, log, false)));
    const made = parts.filter((p) => p.entries);
    if (made.length === of) {
      require('./game-assets').writeIndexFile(made[0].file, made[0].count, made.map((p) => Buffer.from(p.entries.buffer, p.entries.byteOffset, p.entries.byteLength)));
      log(`Reskinner: indexed the game's files in ${((Date.now() - started) / 1000).toFixed(1)} s (${of} workers).`);
    }
  })();
  indexing
    .catch((e) => log(`Reskinner: indexing the game's files stopped: ${e.message}`))
    .finally(() => {
      indexing = null;
      status.phase = 'idle';
    });
  return indexing;
}

const previews = { workers: [], queue: [], idle: 0 }; // queue: [{ out, parts, waiters: [[resolve, reject]] }]

/** The preview file of `variant`, exported now if it is not there yet. */
async function unpacked(dir, variant, log) {
  const { modDir, gameDir } = where(dir);
  const file = modelPath(dir, modDir, gameDir, variant);
  if (fs.existsSync(file)) return file;
  if (priming) await priming.catch(() => {});
  await ensureIndex(dir, log);
  if (fs.existsSync(file)) return file;
  const row = (await catalogOf(dir, log)).appearances.find((r) => r.variant === variant);
  if (!row) throw new Error('That outfit is no longer in the game.');
  return new Promise((resolve, reject) => {
    const busy = previews.workers.find((w) => w.job && w.job.out === file);
    const queued = previews.queue.find((j) => j.out === file);
    if (busy || queued) {
      (busy ? busy.job : queued).waiters.push([resolve, reject]);
      return;
    }
    // the newest request wins: requests not started yet are dropped (the page moved on)
    for (const j of previews.queue.splice(0)) for (const [, no] of j.waiters) no(new Error('Skipped for a newer preview.'));
    previews.queue.push({ out: file, parts: row.parts.concat(row.faceParts || []), prefab: row.prefab, waiters: [[resolve, reject]] });
    pump(dir, log);
  });
}

function pump(dir, log) {
  clearTimeout(previews.idle);
  const { modDir, gameDir } = where(dir);
  const most = Math.max(1, Math.min(2, require('os').cpus().length - 1));
  // a worker for a waiting request when every open one is busy
  if (previews.queue.length && previews.workers.every((w) => w.job) && previews.workers.length < most) {
    const { Worker } = require('worker_threads');
    const w = { worker: new Worker(path.join(dir, 'worker.js'), { workerData: { job: 'previews', modDir, gameDir } }), ready: false, job: null };
    previews.workers.push(w);
    const settle = (error) => {
      const job = w.job;
      w.job = null;
      if (!job) return;
      for (const [yes, no] of job.waiters) error ? no(error) : yes(job.out);
    };
    w.worker.on('message', (m) => {
      if (m.ready) w.ready = true;
      else if (m.made) {
        settle(null);
        tidyModels(dir, m.made);
      } else if (m.failed) {
        log(`Reskinner: no preview for ${path.basename(m.failed)}: ${m.error}`);
        settle(new Error(m.error));
      }
      pump(dir, log);
    });
    const gone = (e) => {
      previews.workers = previews.workers.filter((x) => x !== w);
      settle(e || new Error('The preview could not be made.'));
      pump(dir, log);
    };
    w.worker.on('error', (e) => {
      log(`Reskinner: a preview worker stopped: ${e.message}`);
      gone(e);
    });
    w.worker.on('exit', () => gone(null));
  }
  for (const w of previews.workers) {
    if (!w.ready || w.job || !previews.queue.length) continue;
    w.job = previews.queue.shift();
    w.worker.postMessage({ parts: w.job.parts, prefab: w.job.prefab, out: w.job.out });
  }
  // close the workers a minute after the last request (each holds the game's file list)
  if (!previews.queue.length && previews.workers.every((w) => !w.job)) {
    previews.idle = setTimeout(() => {
      for (const w of previews.workers) if (!w.job) w.worker.terminate();
    }, PREVIEW_IDLE);
    if (previews.idle.unref) previews.idle.unref();
  }
}

/** After a preview is written: drop other game versions' previews, then the least recently shown above MODELS_CAP. */
function tidyModels(dir, keep) {
  const { modDir, gameDir, own } = where(dir);
  const models = path.join(own, 'models');
  const tag = path.basename(modelPath(dir, modDir, gameDir, 'x')).slice(2); // "-<tag>.glb"
  let list = [];
  try {
    list = fs.readdirSync(models).map((n) => {
      const f = path.join(models, n);
      const st = fs.statSync(f);
      return { f, n, size: st.size, time: st.mtimeMs };
    });
  } catch {
    return;
  }
  for (const x of list) {
    // another worker may be writing a .writing file now: only an old one is left from a crash
    if (x.n.endsWith('.writing') ? Date.now() - x.time > 5 * 60 * 1000 : !x.n.endsWith(tag)) fs.rmSync(x.f, { force: true });
  }
  list = list.filter((x) => x.n.endsWith(tag)).sort((a, b) => a.time - b.time);
  let total = list.reduce((t, x) => t + x.size, 0);
  for (const x of list) {
    if (total <= MODELS_CAP) break;
    if (path.resolve(x.f) === path.resolve(keep)) continue;
    fs.rmSync(x.f, { force: true });
    total -= x.size;
  }
}

/**
 * The staged files (the unit table; the custom outfits' files), written by the core with the other
 * mods' edits, and the texts of the paths the reskinned outfits are shown with (icons, character
 * screen, cosmetics: presentation.js), set in the string pool.
 */
const edits = ({ inputs }) => {
  const dirs = inputs ? [inputs.stage, ...[].concat(inputs.custom || [])].filter(Boolean) : [];
  const out = {};
  if (dirs.length) out['asset-packs'] = (editor) => dirs.forEach((d) => editor.add(d));
  let strings = [];
  try {
    strings = (inputs && inputs.stage && JSON.parse(fs.readFileSync(path.join(inputs.stage, 'plan.json'), 'utf8')).strings) || [];
  } catch {}
  if (strings.length) {
    out['string-pool'] = (editor) => {
      let n = 0;
      for (const s of strings) {
        if (!Number.isInteger(s.id) || s.id <= 0 || s.id >= editor.count || typeof s.text !== 'string') continue;
        editor.set(s.id, s.text);
        n++;
      }
      return { paths: n };
    };
  }
  return out;
};

// ---------------------------------------------------------------- Blender

// Which Blender: blender.js (installed, Steam, Microsoft Store, LUK.GG Studio's, or the one the
// player located), checked with --version before it is used.
const blenders = require('./blender');

// Run by Blender with: -- <custom .glb> <its .blend> <ready file> build|open. Two steps, as
// LUK.GG Studio does it (a windowed Blender has no usable context while its start-up script runs,
// so the glTF importer fails there):
//   build (Blender --background, a new custom version): the rigged .glb (models.js exportRigged)
//     becomes an edit project set up as Studio's open_character.py does (MIT): the armature
//     "Skeleton" drawn as sticks, meshes named after the game's meshes, textured view framed on
//     the character, saved as the .blend beside the .glb (so Ctrl+S needs no file dialog);
//   open (the windowed Blender, started on that .blend): every save of the .blend (not Save As
//     Copy) exports the scene (armature, weights and mesh extras) back into the .glb, which the
//     preview and lists show; a failed export says so in Blender and keeps the last good .glb.
// The ready file says "ok" once the step is done, or "error <why>".
const BLENDER_SCRIPT = String.raw`
import bpy, math, os, sys, traceback
from mathutils import Euler, Vector
args = sys.argv[sys.argv.index("--") + 1:]
glb, blend, ready = args[0], args[1], args[2]
fresh = "build" in args[3:]

def tell(text):
    tmp = ready + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, ready)

def setup():
    for coll in list(bpy.data.collections):
        if coll.name.startswith("glTF_not_exported"):
            for obj in list(coll.objects):
                bpy.data.objects.remove(obj, do_unlink=True)
            bpy.data.collections.remove(coll)
    for arm in [o for o in bpy.data.objects if o.type == "ARMATURE"]:
        arm.name = "Skeleton"
        arm.data.display_type = "STICK"
        arm.show_in_front = True
        for pb in arm.pose.bones:
            pb.custom_shape = None
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    for obj in meshes:
        obj.name = obj.name.split(":")[-1]
    # transparency stays as the glTF importer set it from each material's alphaMode
    if not meshes:
        return
    try:
        corners = [o.matrix_world @ Vector(c) for o in meshes for c in o.bound_box]
        lo = Vector([min(c[i] for c in corners) for i in range(3)])
        hi = Vector([max(c[i] for c in corners) for i in range(3)])
        front = Euler((math.radians(85), 0, 0)).to_quaternion()
        for screen in bpy.data.screens:
            for area in screen.areas:
                if area.type != "VIEW_3D":
                    continue
                for space in area.spaces:
                    if space.type == "VIEW_3D":
                        space.shading.type = "MATERIAL"
                        r3d = space.region_3d
                        if r3d is None:
                            continue
                        r3d.view_location = (lo + hi) / 2
                        r3d.view_rotation = front
                        r3d.view_distance = (hi.z - lo.z) * 1.6
                        r3d.view_perspective = "PERSP"
    except Exception:
        traceback.print_exc()  # only the starting view

def same(a, b):
    return os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))

def notify(title, text):
    print("LUK.GG Reskinner:", title, "-", text)
    try:
        def draw(self, _):
            self.layout.label(text=text)
        bpy.context.window_manager.popup_menu(draw, title=title, icon="ERROR")
    except Exception:
        pass

@bpy.app.handlers.persistent
def lukgg_reskinner_save(*hargs):
    # the file just written (Blender passes it; Save As Copy passes the copy's path)
    dest = hargs[0] if hargs and isinstance(hargs[0], str) and hargs[0] else bpy.data.filepath
    if not dest or not same(dest, blend):
        return
    tmp = "%s.%d.writing.glb" % (glb, os.getpid())
    try:
        try:
            result = bpy.ops.export_scene.gltf(filepath=tmp, export_format="GLB", export_extras=True)
        except TypeError:
            result = bpy.ops.export_scene.gltf(filepath=tmp, export_format="GLB")
        if "FINISHED" not in result:
            raise RuntimeError("the glTF export did not finish")
        os.replace(tmp, glb)
        print("LUK.GG Reskinner: saved the custom outfit", glb)
    except Exception as e:
        notify("Custom outfit not updated", "The .blend is saved, but the outfit could not be exported: %s" % e)
    finally:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except Exception:
            pass

try:
    if fresh:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        if "FINISHED" not in bpy.ops.import_scene.gltf(filepath=glb):
            raise RuntimeError("the outfit could not be imported")
        setup()
        if "FINISHED" not in bpy.ops.wm.save_as_mainfile(filepath=blend):
            raise RuntimeError("the project could not be saved")
    else:
        if not same(bpy.data.filepath or "", blend):
            raise RuntimeError("the custom outfit's project did not open")
        for h in list(bpy.app.handlers.save_post):
            if getattr(h, "__name__", "") == "lukgg_reskinner_save":
                bpy.app.handlers.save_post.remove(h)
        bpy.app.handlers.save_post.append(lukgg_reskinner_save)
    tell("ok")
except Exception as e:
    traceback.print_exc()
    tell("error %s" % e)
`;

// ---------------------------------------------------------------- custom versions (data\reskinner\customs)
//
// customs\<variant>\<n>.glb    the outfit as last saved in Blender (first a copy of its preview)
// customs\<variant>\<n>.blend  the Blender file it is saved from

const customsDir = (dir) => {
  const d = path.join(where(dir).own, 'customs');
  restoreKept(dir, d);
  return d;
};

// Custom outfits that Remove all mods kept (<mod folder>-kept\data\reskinner\customs, see
// core/install/revert-all.js): moved back once, when this mod folder has none of its own.
let keptChecked = false;
function restoreKept(dir, d) {
  if (keptChecked) return;
  keptChecked = true;
  try {
    const kept = path.join(`${where(dir).modDir}-kept`, 'data', 'reskinner', 'customs');
    if (!fs.existsSync(kept) || (fs.existsSync(d) && fs.readdirSync(d).length)) return;
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.rmSync(d, { recursive: true, force: true }); // (empty)
    fs.renameSync(kept, d);
  } catch {}
}

/**
 * A custom outfit value 'e:<variant>#<n>' as { variant, n, dir, glb, blend, meta }, else null.
 * meta (<n>.json): a custom version made for the AP editor window (see "The AP editor" below);
 * one without it was made before the editor and opens as a plain Blender scene.
 */
function customOf(dir, outfit) {
  const m = /^e:([A-Za-z0-9_.-]{1,120})#(\d{1,4})$/.exec(outfit || '');
  if (!m || !APPEARANCE.test(m[1]) || /^\.+$/.test(m[1])) return null;
  const folder = path.join(customsDir(dir), m[1]);
  const base = path.join(folder, String(Number(m[2])));
  return { variant: m[1], n: Number(m[2]), dir: folder, glb: `${base}.glb`, blend: `${base}.blend`, meta: `${base}.json` };
}

/** The number a custom version is shown with: its position among the outfit's custom versions (1, 2, …). */
function shownNumber(custom) {
  let numbers = [];
  try {
    numbers = fs.readdirSync(custom.dir).map((f) => /^(\d{1,4})\.glb$/.exec(f)).filter(Boolean).map((m) => Number(m[1]));
  } catch {}
  return 1 + new Set(numbers.filter((x) => x < custom.n)).size;
}

// Custom versions being opened in Blender for the first time: until Blender has saved their .blend
// they are only listed while their Blender runs (one that fails to start removes its copy).
const opening = new Set(); // .glb paths
const STALE = 10 * 60 * 1000; // a copy without .blend, not opening, this old, is left from a failed start

/** Every custom version: { <variant>: [{ n, stamp }] } (stamp: when it was last saved). */
function customs(dir) {
  const out = {};
  let variants = [];
  try {
    variants = fs.readdirSync(customsDir(dir)).filter((v) => APPEARANCE.test(v));
  } catch {}
  for (const v of variants) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(customsDir(dir), v));
    } catch {}
    const list = [];
    for (const name of names) {
      const m = /^(\d{1,4})\.glb$/.exec(name);
      if (!m) continue;
      const glb = path.join(customsDir(dir), v, name);
      try {
        const st = fs.statSync(glb);
        if (!fs.existsSync(glb.replace(/\.glb$/, '.blend')) && !opening.has(glb)) {
          if (Date.now() - st.mtimeMs > STALE) fs.rmSync(glb, { force: true }); // a failed start
          continue;
        }
        // kept: working copies newer than the saved project (a save that did not finish)
        const blendFile = glb.replace(/\.glb$/, '.blend');
        const kept = fs.existsSync(blendFile) ? keptSince({ dir: path.join(customsDir(dir), v), n: Number(m[1]) }, fs.statSync(blendFile).mtimeMs).length : 0;
        // saved: its edit was saved in the editor, so it can be built into the game (a reskin can show it)
        const saved = fs.existsSync(path.join(customsDir(dir), v, 'mods', m[1], 'mod.json'));
        list.push({ n: Number(m[1]), stamp: String(Math.round(st.mtimeMs)), saved, ...(kept ? { kept } : {}) });
      } catch {}
    }
    if (list.length) out[v] = list.sort((a, b) => a.n - b.n);
  }
  return out;
}

const NO_BLENDER = `Blender was not found. Install Blender ${blenders.MIN.join('.')} or newer (blender.org, Steam or the Microsoft Store), or use Locate Blender… to choose blender.exe.`;

/** Remove a new custom version whose Blender never saved it (failed or closed before importing). */
function dropUnsaved(custom, log) {
  opening.delete(custom.glb);
  try {
    fs.rmSync(`${custom.glb}.writing`, { force: true });
    if (fs.existsSync(custom.blend) || !fs.existsSync(custom.glb)) return;
    fs.rmSync(custom.glb, { force: true });
    try {
      fs.rmdirSync(path.dirname(custom.glb)); // only when it is empty
    } catch {}
    log(`Custom outfit ${custom.variant} #${custom.n} was removed: Blender did not save it.`);
  } catch (e) {
    log(`Custom outfit ${custom.variant} #${custom.n} could not be removed yet: ${e.message}`); // listed as stale later
  }
}

// One Blender per custom version: a second one would save over the first one's edits.
const sessions = new Map(); // custom .glb -> Blender process id
const READY_WAIT = 3 * 60 * 1000; // how long Blender may take to open a project

/**
 * Run one Blender step (arguments passed as a list, never through a shell) and wait for its ready
 * file. `window`: the windowed editor, left running (detached) once it reports "ok"; else a
 * background step that must report "ok" and exit. Resolves { slow } (true: the window is still
 * starting after READY_WAIT); rejects when Blender cannot start, reports an error or ends first.
 * `onExit(code)`: when that Blender process ends.
 */
function blenderStep(blender, args, ready, { window, onExit, onSpawn, env, cwd }) {
  fs.rmSync(ready, { force: true });
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = 0;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      try {
        fs.rmSync(ready, { force: true });
      } catch {}
      error ? reject(error) : resolve(value);
    };
    const report = () => {
      try {
        return fs.readFileSync(ready, 'utf8');
      } catch {
        return null;
      }
    };
    let child;
    try {
      child = childProcess.spawn(blender.file, args, { detached: Boolean(window), stdio: 'ignore', windowsHide: !window, shell: false, ...(env ? { env } : {}), ...(cwd ? { cwd } : {}) });
    } catch (e) {
      finish(e);
      return;
    }
    child.once('error', (e) => finish(new Error(`Blender could not be started (${blender.file}): ${e.message}`)));
    child.once('exit', (code) => {
      const text = report();
      if (text === 'ok' && (window || !code)) finish(null, { slow: false }); // a window may report and close between two looks
      else if (text && text.startsWith('error')) finish(new Error(text.replace(/^error\s*/, '')));
      else finish(new Error(window ? 'Blender closed before the outfit was open.' : `Blender stopped while preparing the outfit (${code}).`));
      if (onExit) onExit(code);
    });
    child.once('spawn', () => {
      if (onSpawn) onSpawn(child);
      if (!window) return; // a background step reports when it exits
      const started = Date.now();
      timer = setInterval(() => {
        const text = report();
        if (text === 'ok') finish(null, { slow: false });
        else if (text && text.startsWith('error')) finish(new Error(text.replace(/^error\s*/, '')));
        else if (Date.now() - started > READY_WAIT) finish(null, { slow: true });
      }, 250);
    });
    if (window) child.unref();
  });
}

/**
 * Open a custom version in Blender. A new one (`fresh`, or one without its .blend yet) is first
 * built into its .blend by a background Blender; then the windowed Blender opens that .blend with
 * the save hook. Resolves { slow }; rejects with what went wrong. A new copy that never got its
 * .blend is removed again.
 */
async function launch(dir, log, blender, custom, fresh) {
  const script = path.join(where(dir).own, 'blender-custom.py');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, BLENDER_SCRIPT);
  const ready = `${custom.glb}.ready`;
  const name = `custom outfit ${custom.variant} #${custom.n}`;
  sessions.set(custom.glb, true);
  if (fresh) opening.add(custom.glb);
  let open = false;
  try {
    if (fresh || !fs.existsSync(custom.blend)) {
      try {
        await blenderStep(blender, ['--background', '--factory-startup', '--disable-autoexec', '--python', script, '--', custom.glb, custom.blend, ready, 'build'], ready, {});
      } catch (e) {
        log(`Blender could not prepare ${name}: ${e.message}`);
        throw new Error(`Blender could not prepare the outfit: ${e.message}`);
      }
      if (!fs.existsSync(custom.blend)) throw new Error('Blender did not save the outfit project.');
    }
    opening.delete(custom.glb); // it has its .blend now: a custom version even if the window fails
    const args = [
      ...(blender.factory ? ['--factory-startup'] : []),
      // OpenGL, as LUK.GG Studio starts its editor: Blender's Vulkan start-up crashes some drivers
      '--gpu-backend', 'opengl',
      '--disable-autoexec',
      custom.blend,
      '--python', script, '--', custom.glb, custom.blend, ready, 'open',
    ];
    let r;
    try {
      r = await blenderStep(blender, args, ready, { window: true, onExit: () => sessions.delete(custom.glb) });
    } catch (e) {
      log(`Blender could not open ${name}: ${e.message}`);
      throw new Error(`Blender could not open the outfit: ${e.message}`);
    }
    open = true;
    log(r.slow ? `Blender is still opening ${name}.` : `Opened ${name} in Blender ${blender.version} (${blender.file}).`);
    return r;
  } finally {
    if (!open) {
      // the window ends the session when it closes (onExit); a failed step ends it here
      sessions.delete(custom.glb);
      if (fresh) dropUnsaved(custom, log);
    }
  }
}

const creating = new Set(); // variants getting a new custom version (one at a time)

// ---------------------------------------------------------------- the AP editor (editor\)
//
// The editor window LUK.GG Studio opens (AP-Modding's ap_editor.py and ap_mod_tools.py, MIT,
// shipped unchanged in editor\ apart from lines marked "LUK.GG Reskinner"): Blender reduced to
// one character view with the body sliders, proportions, clothes, jiggle, test animation, presets
// and Save. A new custom version is prepared as Studio prepares a character:
//   1. the game data (worker job 'editor-data'): the outfit exported as Studio exports it, the
//      original weights the proportion preview restores (data\reskinner\editor\preview-bindings.npz)
//      and the outfit's test animations (customs\<outfit>\motions);
//   2. open_character.py, prepare_character.py and bake_walk.py in a background Blender;
// then the window opens a working copy (customs\<outfit>\.unsaved\<n>.blend) as Studio does, and
// Save publishes it through editor\src\ap_modding\reskinner_edits.py (project, export, preview).
// Outfits whose body type the editor does not shape open in Studio's model preview window.

const EDITABLE_BODIES = new Set(['04', '05', '06', '07']); // Studio's SUPPORTED_BODY_TYPES
const PREFAB_MODEL = /pre_1_(\d{2})_(1\d{5})/;

function editorPaths(dir, custom) {
  const { own } = where(dir);
  const editor = path.join(dir, 'editor');
  return {
    script: (name) => path.join(editor, 'blender', name),
    tools: path.join(editor, 'blender', 'ap_mod_tools.py'),
    mods: path.join(custom.dir, 'mods'),
    motions: path.join(custom.dir, 'motions'),
    presets: path.join(own, 'editor', 'presets'),
    bindingsStore: path.join(own, 'editor', 'bindings'),
    bindingsFile: path.join(own, 'editor', 'preview-bindings.npz'),
    heights: path.join(own, 'editor', 'height-models.json'),
    work: path.join(custom.dir, '.unsaved', `${custom.n}.blend`),
  };
}

const editorEnv = (paths) => ({ ...process.env, LUKGG_RESKINNER_BINDINGS: paths.bindingsFile, LUKGG_RESKINNER_HEIGHTS: paths.heights });

/**
 * One of Studio's background Blender scripts (library._run): exit code 1 on a Python error, and
 * its "AP ..." lines, of which "AP FAILED ..." fails the step. Resolves those lines joined.
 */
function blenderRun(blender, blend, script, args, env) {
  const cmd = ['--background', '--factory-startup', '--python-exit-code', '1', ...(blend ? [blend] : []), '--python', script, '--', ...args.map(String)];
  return new Promise((resolve, reject) => {
    childProcess.execFile(blender.file, cmd, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60 * 1000, env, encoding: 'utf8' }, (error, stdout, stderr) => {
      const out = String(stdout || '');
      const lines = out.split(/\r?\n/).filter((l) => l.startsWith('AP ')).map((l) => l.slice(3));
      if (error || lines.some((l) => l.startsWith('FAILED'))) {
        const tail = [...out.split(/\r?\n/).slice(-15), ...String(stderr || '').split(/\r?\n/).slice(-15)].join('\n');
        reject(new Error(`Blender ${path.basename(script)} failed:\n${tail}`));
      } else resolve(lines.join('; '));
    });
  });
}

const readMeta = (custom) => {
  try {
    return JSON.parse(fs.readFileSync(custom.meta, 'utf8'));
  } catch {
    return null;
  }
};

/** Make a new custom version's editor project (steps 1 and 2 above); returns its meta. */
async function buildEditorProject(dir, log, blender, custom, row, title) {
  const paths = editorPaths(dir, custom);
  const m = PREFAB_MODEL.exec(row.variant) || [];
  const body = m[1] || '';
  const meta = { format: 'ap-editor', version: 1, variant: row.variant, title, heroId: row.id, modelId: m[2] || row.id, body, skin: row.skin, editable: EDITABLE_BODIES.has(body) };
  const started = Date.now();
  const data = await work(dir, 'editor-data', {
    // test animations only for the editor (Studio's model preview has none)
    parts: row.parts, glb: custom.glb, bindingsStore: paths.bindingsStore, bindingsFile: paths.bindingsFile, motionsDir: meta.editable ? paths.motions : null,
    ids: { modelId: meta.modelId, heroId: meta.heroId, body },
    heights: meta.editable ? paths.heights : null,
    heightRow: { modelId: meta.modelId, heroId: meta.heroId, name: row.name, body, skin: row.skin, prefab: String(row.prefab || '').replace('Assets/ResourcesAssets/', '') },
  }, log);
  const env = editorEnv(paths);
  const reports = [];
  reports.push(await blenderRun(blender, null, paths.script('open_character.py'), [custom.glb, custom.blend], env));
  if (meta.editable) {
    reports.push(await blenderRun(blender, custom.blend, paths.script('prepare_character.py'), [paths.tools, custom.n], env));
    if (fs.existsSync(path.join(paths.motions, 'Walk.npz'))) reports.push(await blenderRun(blender, custom.blend, paths.script('bake_walk.py'), [paths.tools], env));
  }
  meta.prepared = reports.filter(Boolean).join('; ');
  fs.writeFileSync(custom.meta, JSON.stringify(meta, null, 1));
  log(`Prepared ${row.variant} #${custom.n} for the editor in ${((Date.now() - started) / 1000).toFixed(1)} s (${data.bindings} preview bindings, motions: ${data.motions}, height: ${data.height}): ${meta.prepared}`);
  return meta;
}

/** Open a custom version's project in the editor window (on a fresh working copy). */
async function openEditor(dir, log, blender, custom, meta, row) {
  const paths = editorPaths(dir, custom);
  const ready = `${custom.glb}.ready`;
  const name = `custom outfit ${custom.variant} #${custom.n}`;
  // the working copy: a fresh copy of the saved project (an earlier unsaved one is kept first)
  fs.mkdirSync(path.dirname(paths.work), { recursive: true });
  if (fs.existsSync(paths.work) && sha(fs.readFileSync(paths.work)) !== sha(fs.readFileSync(custom.blend))) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const kept = path.join(custom.dir, '.unsaved-kept', `${custom.n}-${stamp}.blend`);
    fs.mkdirSync(path.dirname(kept), { recursive: true });
    fs.copyFileSync(paths.work, kept);
    fs.writeFileSync(kept.replace(/\.blend$/, '.txt'), 'Working copy from an earlier session that was not saved.');
    log(`Kept an unsaved working copy of ${name}: ${kept}`);
  }
  fs.copyFileSync(custom.blend, paths.work);
  fs.mkdirSync(paths.presets, { recursive: true });
  const args = [
    // as LUK.GG Studio starts its editor: apart from the user's own Blender settings and add-ons,
    // OpenGL (Blender's Vulkan start-up crashes some drivers), no scripts from the file
    '--factory-startup', '--gpu-backend', 'opengl', '--disable-autoexec',
    paths.work,
    '--python', paths.script(meta.editable ? 'ap_editor.py' : 'ap_model_preview.py'),
    '--python', paths.script('reskinner_ready.py'),
    '--',
    '--name', String(custom.n), '--title', meta.title || custom.variant,
    '--mods', paths.mods, '--presets', paths.presets, '--edits', custom.dir,
    '--character-id', String(meta.modelId), '--skin', String(meta.skin || ''), '--motions', paths.motions,
    '--base-revision', sha(fs.readFileSync(custom.blend)).slice(0, 16), '--store', 'reskinner', '--ready', ready,
  ];
  if (row?.hasClothPhysics === false && !(/^dorm/.test(row.kind) &&
      require('./build').fieldDefault((await catalogOf(dir, log)).appearances, row))) args.push('--no-game-cloth-physics');
  // the window holds the custom version (customs\<outfit>\<n>.lock, its process) until it ends
  sessions.set(custom.glb, 'starting');
  let child = null;
  let exited = false;
  const started = Date.now();
  const release = () => {
    if (child && sessions.get(custom.glb) === child.pid) sessions.delete(custom.glb);
    if (child && lockPid(custom) === child.pid) fs.rmSync(lockFile(custom), { force: true });
  };
  try {
    const r = await blenderStep(blender, args, ready, {
      window: true, env: editorEnv(paths), cwd: path.dirname(paths.work),
      onSpawn: (c) => {
        child = c;
        sessions.set(custom.glb, c.pid);
        fs.writeFileSync(lockFile(custom), JSON.stringify({ pid: c.pid, since: new Date().toISOString() }));
      },
      onExit: () => {
        exited = true;
        release();
        reportKept(custom, started, log);
      },
    });
    log(r.slow ? `Blender is still opening ${name}.` : `Opened ${name} in the editor (Blender ${blender.version}, ${blender.file}).`);
    return r;
  } catch (e) {
    log(`The editor could not open ${name}: ${e.message}`);
    throw new Error(`The editor could not open the outfit: ${e.message}`);
  } finally {
    // a window that failed but is still open keeps its hold until it ends (onExit)
    if (!child) sessions.delete(custom.glb);
    else if (exited) release();
  }
}

// ---- one window per custom version, across launcher restarts: customs\<outfit>\<n>.lock

const lockFile = (custom) => path.join(custom.dir, `${custom.n}.lock`);
const lockPid = (custom) => {
  try {
    const pid = JSON.parse(fs.readFileSync(lockFile(custom), 'utf8')).pid;
    return Number.isInteger(pid) ? pid : null;
  } catch {
    return null;
  }
};

/** Whether `pid` is a running Blender (a lock left by a window that ended, or a reused process id, is not). */
function blenderRunning(pid) {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if (e.code !== 'EPERM') return false;
  }
  try {
    const out = childProcess.execFileSync('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    return /blender/i.test(out);
  } catch {
    return true; // cannot tell: keep the hold
  }
}

/** Whether a custom version is being prepared or is open in a window (this launcher's or an earlier one's). */
function isOpen(custom) {
  if (sessions.has(custom.glb)) return true;
  const pid = lockPid(custom);
  if (pid === null) return false;
  if (blenderRunning(pid)) return true;
  fs.rmSync(lockFile(custom), { force: true }); // its window has ended
  return false;
}

/** After a window ends: working copies the editor kept because a save failed (shown in the lists). */
function reportKept(custom, since, log) {
  const kept = keptSince(custom, since);
  if (kept.length) log(`Custom outfit ${custom.variant} #${custom.n}: a save did not finish; the work is kept in ${path.join(custom.dir, '.unsaved-kept', kept[0])}.`);
}

function keptSince(custom, since = 0) {
  try {
    return fs.readdirSync(path.join(custom.dir, '.unsaved-kept'))
      .filter((f) => f.startsWith(`${custom.n}-`) && f.endsWith('.blend') && fs.statSync(path.join(custom.dir, '.unsaved-kept', f)).mtimeMs >= since)
      .sort();
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- calls from reskinner-page.js

const calls = {
  /** Every complete appearance: [{ variant, id, name, label, kind, targets, ... }]. */
  async catalog({ dir, log }) {
    // the player opened the Reskinner section: from now on the launcher gets it ready at start
    const { own } = where(dir);
    if (!fs.existsSync(path.join(own, USED))) {
      fs.mkdirSync(own, { recursive: true });
      fs.writeFileSync(path.join(own, USED), new Date().toISOString());
    }
    const c = await catalogOf(dir, log);
    prime(dir, log); // when the launcher started without a build
    const { language, appearances } = labelled(dir, c);
    const custom = customs(dir);
    return {
      language, // the game text language of the names
      appearances: appearances.filter(({ kind }) => !HIDDEN.test(kind || '')).map(({ variant, id, name, label, sub, kind, skin, wardrobe, targets }) => ({ variant, id, name, label, sub, kind, skin, wardrobe, targets, customs: custom[variant] || [] })),
    };
  },

  /** Character icons (face close-ups) as PNG bytes, { <character id>: bytes | null }, made once from the game. */
  async icons({ dir, log }, ids) {
    const { own } = where(dir);
    const out = path.join(own, 'faces4'); // 4: the face close-up picked by eye
    const wanted = (Array.isArray(ids) ? ids : []).map(String).filter((id) => /^\d{1,12}$/.test(id));
    const missing = wanted.filter((id) => !fs.existsSync(path.join(out, `${id}.png`)) && !fs.existsSync(path.join(out, `${id}.none`)));
    if (missing.length) {
      for (const old of ['icons', 'faces', 'faces2', 'faces3']) fs.rmSync(path.join(own, old), { recursive: true, force: true }); // earlier icons
      await work(dir, 'icons', { ids: missing, out }, log);
    }
    const result = {};
    for (const id of wanted) {
      try {
        result[id] = fs.readFileSync(path.join(out, `${id}.png`));
      } catch {
        result[id] = null;
      }
    }
    return result;
  },

  /** An outfit as .glb bytes for the preview (unpacked once per game version). */
  async model({ dir, log }, outfit) {
    const file = await modelFile(dir, outfit, log);
    const bytes = fs.readFileSync(file);
    if (!customOf(dir, outfit)) {
      try {
        const now = new Date();
        fs.utimesSync(file, now, now); // recently shown: kept longest under MODELS_CAP
      } catch {}
    }
    return bytes;
  },

  /** What the preview pane says while it waits: { phase: 'idle' | 'index' (the first time), ready }.
   *  ready: the game's files are indexed (Edit in Blender then exports the shown outfit). */
  unpacking({ dir }) {
    const file = indexPath(dir);
    return { ...status, ready: Boolean(file && fs.existsSync(file)) && !indexing };
  },

  /**
   * Edit in Blender. A game outfit ('v:'): a new custom version, exported from the game with its
   * skeleton and skin weights (worker job 'rigged'), opened in Blender as an edit project. A
   * custom version ('e:'): its project opened again. Saving in Blender saves the custom version.
   * Returns { outfit: the custom version, message }.
   */
  async edit({ dir, log }, outfit) {
    if (!OUTFIT.test(outfit || '')) throw new Error('Unknown outfit.');
    const blender = await blenders.find(where(dir).own);
    if (!blender) return { needBlender: true, message: NO_BLENDER };
    const opened = (r, text) => (r.slow ? 'Blender is still opening the outfit; it can take a while for large outfits. Save there (Ctrl+S) to update it.' : text);
    const existing = customOf(dir, outfit);
    if (existing) {
      const meta = readMeta(existing);
      // A saved Blender project can still open if the game's catalog is unavailable.
      const catalog = meta && fs.existsSync(existing.blend) ? await catalogOf(dir, log).catch(() => null) : null;
      if (!fs.existsSync(existing.glb)) throw new Error('This custom outfit was deleted.');
      if (isOpen(existing)) {
        return { outfit, open: true, message: `Custom ${shownNumber(existing)} is already open in Blender. Save there (Ctrl+S); close that Blender before opening it again.` };
      }
      if (meta && fs.existsSync(existing.blend)) {
        const row = catalog?.appearances.find((r) => r.variant === existing.variant);
        const r = await openEditor(dir, log, blender, existing, meta, row);
        return { outfit, blender: blender.version, message: opened(r, `Opened in the editor (Blender ${blender.version}). Save edit (Ctrl+S) updates this custom outfit.`) };
      }
      // a custom version made before the editor: its plain Blender scene
      const r = await launch(dir, log, blender, existing, false);
      return { outfit, blender: blender.version, message: opened(r, `Opened in Blender ${blender.version}. Save in Blender (Ctrl+S) to update this custom outfit.`) };
    }
    const variant = outfit.slice(2);
    const { modDir, gameDir } = where(dir);
    const source = modelPath(dir, modDir, gameDir, variant);
    if (!fs.existsSync(source)) throw new Error('The outfit is still being unpacked. Try again in a moment.');
    if (creating.has(variant)) throw new Error('A custom copy of this outfit is being made. Wait for Blender to open.');
    creating.add(variant);
    try {
      // the next number after every copy on disk (saved or still opening)
      let taken = [];
      try {
        taken = fs.readdirSync(path.join(customsDir(dir), variant)).map((f) => /^(\d{1,4})\.(?:glb|blend)$/.exec(f)).filter(Boolean).map((m) => Number(m[1]));
      } catch {}
      const n = Math.max(0, ...taken) + 1;
      const custom = customOf(dir, `e:${variant}#${n}`);
      const row = labelled(dir, await catalogOf(dir, log)).appearances.find((r) => r.variant === variant);
      if (!row) throw new Error('That outfit is no longer in the game.');
      opening.add(custom.glb);
      sessions.set(custom.glb, true); // nothing else opens or deletes it while it is prepared
      let meta;
      try {
        fs.mkdirSync(custom.dir, { recursive: true });
        meta = await buildEditorProject(dir, log, blender, custom, row, `${row.label} · Custom ${shownNumber(custom)}`);
      } catch (e) {
        sessions.delete(custom.glb);
        for (const f of [custom.meta, custom.blend]) fs.rmSync(f, { force: true });
        dropUnsaved(custom, log);
        log(`Custom outfit ${variant} #${n} could not be prepared: ${e.message}`);
        throw new Error(`The outfit could not be prepared for the editor: ${e.message.split('\n')[0]}`);
      }
      sessions.delete(custom.glb);
      opening.delete(custom.glb); // prepared: a custom version even if the window does not open
      const r = await openEditor(dir, log, blender, custom, meta, row);
      return { outfit: `e:${variant}#${n}`, blender: blender.version, message: opened(r, `Custom ${shownNumber(custom)} made and opened in the editor (Blender ${blender.version}). Save edit (Ctrl+S) updates it.`) };
    } finally {
      creating.delete(variant);
    }
  },

  /** Choose blender.exe (Locate Blender…): a file dialog, then the file is checked and remembered. */
  async locateBlender({ dir, electron }) {
    const { dialog, BrowserWindow } = electron;
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    const r = await dialog.showOpenDialog(win, {
      title: 'Locate blender.exe',
      buttonLabel: 'Use this Blender',
      filters: [{ name: 'Blender', extensions: ['exe'] }],
      properties: ['openFile', 'dontAddToRecent'],
    });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { canceled: true };
    const chosen = await blenders.choose(where(dir).own, r.filePaths[0]);
    return { file: chosen.file, version: chosen.version, message: `Blender ${chosen.version} will be used: ${chosen.file}` };
  },

  /** Delete a custom version (its .glb and .blend). */
  async deleteCustom({ dir, settings, log }, outfit) {
    const custom = customOf(dir, outfit);
    if (!custom) throw new Error('Only custom outfits can be deleted.');
    if (reskins(settings).some((r) => r.outfit === outfit)) throw new Error('A reskin uses this custom outfit. Remove that reskin first.');
    if (isOpen(custom)) throw new Error('This custom outfit is open in Blender. Close that Blender first.');
    opening.delete(custom.glb);
    const paths = editorPaths(dir, custom);
    for (const f of [custom.glb, custom.blend, `${custom.blend}1`, custom.meta, paths.work, `${paths.work}1`, lockFile(custom)]) fs.rmSync(f, { force: true });
    fs.rmSync(path.join(paths.mods, String(custom.n)), { recursive: true, force: true }); // its export for the game builder
    try {
      fs.rmdirSync(path.dirname(custom.glb)); // only when it is empty
    } catch {}
    log(`Deleted custom outfit ${custom.variant} #${custom.n}.`);
    return { deleted: outfit };
  },
};

/** Where an outfit's preview is kept: models\<appearance>-<game version tag>.glb. */
function modelPath(dir, modDir, gameDir, variant) {
  const tag = sha(JSON.stringify([MODEL_VERSION, gameKey(modDir, gameDir)])).slice(0, 12);
  return path.join(where(dir).own, 'models', `${variant}-${tag}.glb`);
}

async function modelFile(dir, outfit, log) {
  if (!OUTFIT.test(outfit || '')) throw new Error('Unknown outfit.');
  const custom = customOf(dir, outfit);
  if (custom) {
    if (!fs.existsSync(custom.glb)) throw new Error('This custom outfit was deleted.');
    return custom.glb;
  }
  return unpacked(dir, outfit.slice(2), log);
}

module.exports = { active, brief, badge, prepare, edits, calls };
