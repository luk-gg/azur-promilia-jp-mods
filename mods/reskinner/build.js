'use strict';
// The reskins as game files (a port of LUK.GG Studio's studio_appearance_runtime.py, MIT): the
// game picks a character's model through its rows in the unit table, so every unit row that uses
// the replaced prefab gets the donor's model, animation, bake, scale, photo pose and view/collision
// cells. Unit IDs, skills, stats, movement, weapons and behaviour stay the character's own.
// The patched table file and its package manifest are staged (plan.json + files, paths relative to
// the game folder) for the core's 'asset-packs' editor.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { relative } = require('./catalog');

// Model, pose and view fields only (as Studio's UNIT_FIELDS).
const UNIT_FIELDS = ['model', 'animatorConfig', 'animatorTimelinePreload', 'animBakeConfig', 'modelScale', 'photoPose', 'photoExpr',
  'colliderId', 'colliderParm', 'bloodBarNode', 'bloodBarPos', 'fallowCamShift', 'swimmingFollowCamShift', 'focusCamShift',
  'focusMountCamShift', 'CatchfollowCamShift'];
const ANIMATION_FIELDS = ['animatorConfig', 'animatorTimelinePreload', 'animBakeConfig'];
const SIZE = { int: 4, float: 4, bool: 4, string: 4, long: 8 };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/**
 * Stage the reskins into `outDir`. reskins: [{ character, outfit }] (appearance ids, outfit 'v:<id>');
 * rows: the catalog's appearances. Returns { stage, changed } (stage null when nothing changes).
 */
const fieldDefault = (rows, target) => rows.find(row =>
  row.kind === 'default' && row.id === target.id && row.targets.includes(target.variant));

function stage(A, { reskins, rows, outDir, clonePaths = new Map() }) {
  const byVariant = new Map(rows.map((r) => [r.variant, r]));
  const T = A.tables();
  const t = T.layout('unit');
  const col = new Map(t.names.map((n, i) => [n, i]));
  const fields = UNIT_FIELDS.filter((f) => col.has(f));
  const animationFields = ANIMATION_FIELDS.filter((f) => col.has(f));
  if (!col.has('id') || !col.has('model')) throw new Error('The game\'s unit table has an unexpected layout.');
  const models = t.rows.map((r) => String(A.text(r[col.get('model')]) || '').split(','));
  const unitsUsing = (prefab) => {
    const rel = relative(prefab);
    return models.map((m, i) => (m.includes(rel) ? i : -1)).filter((i) => i >= 0);
  };
  const original = T.data;
  const data = Buffer.from(original);
  const touched = new Map();
  let changed = 0;
  const modelStrings = new Map();
  const pairs = []; // for presentation.js: icons, character screen, cosmetics, weapon
  const unitId = (i) => t.rows[i][col.get('id')];
  const firstUnit = (indices) => indices.reduce((a, b) => (unitId(b) < unitId(a) ? b : a));
  const cell = (i, f) => t.base + t.width * i + t.offsets[col.get(f)];
  const snapshot = (i, names) => names.map((f) => original.subarray(cell(i, f),
    cell(i, f) + SIZE[t.types[col.get(f)]]).toString('hex')).join();
  const configOf = (i) => col.has('animatorConfig') ? A.text(t.rows[i][col.get('animatorConfig')]) : '';
  const worldOf = (i) => String(configOf(i) || '').split(',').find((p) => p.startsWith('Config/PlayableConfig/World/'));
  // whether a unit's field state list has the held block (Skill_Block_01); some alternate outfits
  // (Chiyo's _p1) only have its start, loop and end, so their block ends at once
  const holdsBlock = (i) => {
    const world = worldOf(i);
    if (!world || !A.paths.has('Assets/ResourcesAssets/' + world)) return true;
    try { return /Skill_Block_01(?![A-Za-z0-9_])/.test(Buffer.from(A.at('Assets/ResourcesAssets/' + world).main).toString('latin1')); } catch (e) { return true; }
  };
  const fieldAnimation = (target, donor) => {
    if (!/^dorm/.test(target.kind)) {
      if (holdsBlock(donor)) return donor;
      // the character's default outfit (same rig) for the animation setup
      const base = rows.find((row) => row.kind === 'default' && row.id === target.id && row.variant !== target.variant);
      const candidates = base ? unitsUsing(base.prefab) : [];
      const reference = candidates.length ? firstUnit(candidates) : -1;
      return reference >= 0 && holdsBlock(reference) ? reference : donor;
    }
    const field = fieldDefault(rows, target);
    const candidates = field ? unitsUsing(field.prefab) : [];
    if (!candidates.length || new Set(candidates.map((i) => snapshot(i, animationFields))).size !== 1) return donor;
    const reference = firstUnit(candidates);
    const world = worldOf(reference);
    return world && A.paths.has('Assets/ResourcesAssets/' + world) ? reference : donor;
  };
  for (const r of reskins) {
    const source = byVariant.get(r.character);
    // 'v:<outfit>' or a custom version 'e:<outfit>#<n>': the unit rows take <outfit>'s model; a
    // custom version's edits are built into that outfit's own files (modbuild.js, reskinner.js)
    const [kind, rest] = String(r.outfit).split(':');
    const variant = kind === 'e' ? String(rest).split('#')[0] : rest;
    const target = byVariant.get(variant);
    if (!source || !target || (kind !== 'v' && kind !== 'e')) throw new Error(`${r.from || r.character} → ${r.to || r.outfit}: that outfit is no longer in the game. Choose it again.`);
    if (target.variant === source.variant) continue;
    if (!source.targets.includes(target.variant)) throw new Error(`${target.label} cannot replace ${source.label}: their rigs or animations do not match.`);
    if (byVariant.get(target.variant) && reskins.some((x) => x.character === target.variant && x.outfit !== `v:${target.variant}`)) {
      throw new Error(`${target.label} is reskinned itself, so it cannot also be shown in place of ${source.label}.`);
    }
    const sources = unitsUsing(source.prefab);
    const donors = unitsUsing(target.prefab);
    if (!sources.length || !donors.length) throw new Error(`${target.label} cannot replace ${source.label}: one of them has no unit row in the game.`);
    if (new Set(donors.map((i) => snapshot(i, fields))).size !== 1) throw new Error(`${target.label} has several different setups in the unit table; it cannot be used yet.`);
    const donor = firstUnit(donors);
    // Dorm-only state lists can omit locomotion, combat and the character-screen setup.
    const animation = fieldAnimation(target, donor);
    const clonePath = clonePaths.get(target.variant);
    if (clonePath && animation === donor) throw new Error('No field animation setup for ' + target.variant);
    let modelCell;
    if (clonePath) {
      const paths = models[donor].map(model => model === relative(target.prefab) ? relative(clonePath) : model).join(',');
      if (!modelStrings.has(paths)) modelStrings.set(paths, A.stringCount + modelStrings.size);
      modelCell = Buffer.alloc(4);
      modelCell.writeUInt32LE(modelStrings.get(paths));
    }
    const animatorConfig = configOf(animation);
    pairs.push({ source, target, animatorConfig, sourceUnits: new Set(sources.map(unitId)), donorUnits: new Set(donors.map(unitId)) });
    for (const s of sources) {
      for (const f of fields) {
        const c = col.get(f);
        const n = SIZE[t.types[c]];
        const at = cell(s, f);
        const from = cell(animationFields.includes(f) ? animation : donor, f);
        const value = f === 'model' && modelCell ? modelCell : original.subarray(from, from + n);
        if (touched.has(at) && !touched.get(at).equals(value)) throw new Error(`Two reskins change the same unit row (${source.label}).`);
        touched.set(at, Buffer.from(value));
        value.copy(data, at);
        changed++;
      }
    }
  }
  // how the outfits are shown in menus: their hero_clothing (and hero) rows take the donor's
  const newString = (text) => {
    if (!modelStrings.has(text)) modelStrings.set(text, A.stringCount + modelStrings.size);
    return modelStrings.get(text);
  };
  const shown = require('./presentation').apply(A, T, pairs, data, original, touched, { newString });
  if ((!changed || data.equals(original)) && !shown.strings.size) return { stage: null, changed: 0, notes: shown.notes };

  fs.rmSync(outDir, { recursive: true, force: true });
  // the texts of changed paths: given to the core's string-pool editor (reskinner.js edits())
  const strings = [...shown.strings].map(([id, text]) => ({ id, text }));
  if (data.equals(original)) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'plan.json'), JSON.stringify({ files: [], strings }, null, 1));
    return { stage: outDir, changed: 0, cells: shown.cells, strings: strings.length, notes: shown.notes };
  }

  // the encrypted table file (same seed, so same size) and its manifest entry
  const mmap = A.core('formats/mmap-cipher');
  const manifest = A.core('formats/yooasset-manifest');
  const { crc32 } = A.core('formats/crc32');
  const packed = mmap.encode(data, T.seed);
  const tableOriginal = T.raw;
  const manifestFile = manifest.manifestFile(A.files.resDir(A.gameDir), 'raw_streaming_package');
  const manifestOriginal = A.original(manifestFile);
  const m = manifest.parse(manifestOriginal);
  const pack = manifest.packs(m).find((p) => `${p.name}.r` === path.basename(T.file));
  if (!pack) throw new Error('The table file is not in its manifest.');
  const bundles = [];
  for (let i = 0; i < m.bundles.count; i++) if (manifest.bundle(m, i).pack === pack.index) bundles.push(manifest.bundle(m, i));
  if (bundles.length !== 1 || bundles[0].offset !== 0 || bundles[0].size !== tableOriginal.length) throw new Error('The table file has an unexpected manifest entry.');
  const crc = crc32(packed);
  const manifestNew = manifest.withBundle(m, bundles[0].id, { size: packed.length, crc, offset: 0 }, packed.length, crc);

  const plan = { files: [], strings };
  // The mmap table embeds these IDs and hashes its model strings with their original casing.
  if (modelStrings.size) {
    const { nativeHash } = A.core('formats/string-pool');
    plan.stringAppends = [...modelStrings].map(([text, id]) => ({ id, text, hash: String(nativeHash(text)), fixed: true }));
  }
  const put = (file, before, after) => {
    const rel = path.relative(A.gameDir, file).split(path.sep).join('/');
    const to = path.join(outDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, after);
    plan.files.push({ path: rel, sha256_original: sha(before), sha256_new: sha(after), bytes: after.length });
  };
  put(T.file, tableOriginal, packed);
  put(manifestFile, manifestOriginal, manifestNew);
  // the skill and battle lines of a character that took another character's voice (voices.js)
  const notes = [...shown.notes];
  let lines = 0;
  try {
    const v = require('./voices').patch(A, shown.voices || []);
    if (v) {
      const baseFile = manifest.manifestFile(A.files.resDir(A.gameDir), 'raw_base_package');
      const baseOriginal = A.original(baseFile);
      const vcrc = crc32(v.data);
      put(v.file, v.original, v.data);
      put(baseFile, baseOriginal, manifest.withBundle(manifest.parse(baseOriginal), v.bundle.id, { size: v.data.length, crc: vcrc, offset: 0 }, v.data.length, vcrc));
      lines = v.lines;
      if (v.missing.length) notes.push(`${v.missing.length} voice lines have no counterpart and stay: ${v.missing.map((n) => n.replace(/^(Play|Stop)_VO_/, '')).join(', ')}.`);
    }
  } catch (e) {
    notes.push(`Skill voices stay the character's own (${e.message})`);
  }
  fs.writeFileSync(path.join(outDir, 'plan.json'), JSON.stringify(plan, null, 1));
  return { stage: outDir, changed, cells: shown.cells, strings: strings.length, lines, notes };
}

// A character's ultimate cut-in: Effect/Battle/Skill/Characters/<id><suffix>/pre_<id><suffix>_skill1_cutin
const CUTIN = (id) => `Assets/ResourcesAssets/Effect/Battle/Skill/Characters/${id}/pre_${id}_skill1_cutin.prefab`;

/**
 * The cut-ins another character's outfit brings: [{ path (the replaced character's cut-in),
 * from (the donor's), who }]. An outfit without a cut-in of its own uses its character's.
 */
function cutins(A, { reskins, rows }) {
  const byVariant = new Map(rows.map((r) => [r.variant, r]));
  const { idOf } = require('./presentation');
  const cutinOf = (variant) => {
    const v = idOf(variant);
    if (!v) return null;
    return [v.id + v.suffix, v.id].map(CUTIN).find((p) => A.paths.has(p)) || null;
  };
  const out = new Map();
  for (const r of reskins) {
    const [kind, rest] = String(r.outfit).split(':');
    const source = byVariant.get(r.character);
    const target = byVariant.get(kind === 'e' ? String(rest).split('#')[0] : rest);
    if (!source || !target || String(source.id) === String(target.id)) continue;
    const at = cutinOf(source.variant);
    const from = cutinOf(target.variant);
    if (!at || !from) continue;
    if (out.has(at) && out.get(at).from !== from) throw new Error(`Two reskins replace the ultimate of ${source.label}.`);
    out.set(at, { path: at, from, who: source.label || source.variant });
  }
  return [...out.values()];
}

module.exports = { stage, cutins, UNIT_FIELDS, fieldDefault };
