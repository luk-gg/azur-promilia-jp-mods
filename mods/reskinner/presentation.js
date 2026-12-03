'use strict';
// How a reskinned outfit is presented outside the world (build.js runs this after the unit table):
// icons and portraits, the character screen (its timeline, background and model placement), the
// cosmetics page (preview and illustration) and the weapon. They come from the outfit's row in
// hero_clothing (and, for a character's default outfit, a few hero fields), so the replaced
// outfit's row takes the donor outfit's values:
//   - when the donor outfit has a row of its own, its cells are copied;
//   - otherwise (an outfit the game has no row for, e.g. a character that is not playable) each
//     path is the replaced one with the donor's id, kept only when the game has that asset, and
//     the weapon is the one whose model is the donor's.
// Gameplay columns (battle info, rank, unlock, stats) are never touched.
// Paths are text in the game's string pool; a cell's text is changed only when no other cell in
// any table uses that string (else the cell keeps its text).
const path = require('path');

const SIZE = { int: 4, float: 4, bool: 4, string: 4, long: 8 };
// hero_clothing: the presentation columns (paths first, then placement and the weapon)
const CLOTHING_PATHS = ['avatarTexture', 'icon', 'preview', 'illustration', 'illustrationSpine', 'uiperform'];
const CLOTHING_OTHER = ['uibackground', 'uibackgroundColor', 'uibackgroundGift', 'unitPositionGet', 'unitRotationGet', 'unitScale', 'camPre',
  'levelUpParam', 'StarlinkParam', 'blend_weight', 'local_inertia', 'weaponDefault', 'weaponSlots'];
// hero: images of the character itself, changed when its default outfit is replaced
const HERO_PATHS = ['heroPixelIdle', 'heroPixelWalk', 'kiboDuelAvatar'];

/** '107003' and '_p1' from 'pre_1_02_107003_p1'. */
function idOf(variant) {
  const m = /^pre_\d+_\d+_(\d+)(_p\d+)?$/.exec(variant);
  return m ? { id: m[1], suffix: m[2] || '' } : null;
}

/**
 * pairs: [{ source, target (catalog appearances), animatorConfig, sourceUnits, donorUnits }].
 * Writes cells into `data` (the table data, a copy of `original`); `touched` (offset -> bytes)
 * catches two reskins that set one cell differently. Returns { strings: Map<id, text>, cells, notes }.
 */
function apply(A, T, pairs, data, original, touched) {
  const notes = [];
  const strings = new Map();
  let cells = 0;
  const layout = (name) => {
    try {
      const t = T.layout(name);
      return { t, col: new Map(t.names.map((n, i) => [n, i])) };
    } catch {
      return null;
    }
  };
  const clothing = layout('hero_clothing');
  const hero = layout('hero');
  const weapon = layout('weapon');
  if (!clothing) return { strings, cells, notes: ['The game has no hero_clothing table; only the model is replaced.'] };

  // where a cell is, and its raw bytes
  const at = (L, row, name) => L.t.base + L.t.width * row + L.t.offsets[L.col.get(name)];
  const width = (L, name) => SIZE[L.t.types[L.col.get(name)]];
  const raw = (L, row, name) => original.subarray(at(L, row, name), at(L, row, name) + width(L, name));
  const set = (L, row, name, value, who) => {
    const p = at(L, row, name);
    if (touched.has(p) && !touched.get(p).equals(value)) throw new Error(`Two reskins change how ${who} is shown.`);
    touched.set(p, Buffer.from(value));
    if (!original.subarray(p, p + value.length).equals(value)) cells++;
    value.copy(data, p);
  };
  const cell = (L, row, name) => L.t.rows[row][L.col.get(name)];

  // the game's asset paths: files, and folders (a timeline folder is named by its path)
  const ROOTS = ['Assets/ResourcesAssets/', 'Assets/Arts/'];
  let folders = null;
  let filesIn = null;
  const index = () => {
    if (folders) return;
    folders = new Set();
    filesIn = new Map();
    for (const p of A.paths.keys()) {
      const root = ROOTS.find((r) => p.startsWith(r));
      if (!root) continue;
      const rel = p.slice(root.length);
      const dir = path.posix.dirname(rel);
      if (!filesIn.has(dir)) filesIn.set(dir, []);
      filesIn.get(dir).push(path.posix.basename(rel));
      for (let d = dir; d && d !== '.' && !folders.has(d); d = path.posix.dirname(d)) folders.add(d);
    }
  };
  const exists = (rel) => {
    if (ROOTS.some((r) => A.paths.has(r + rel))) return true;
    index();
    return folders.has(rel);
  };
  // one path with the donor's id: exact names first, then a file of the same kind in the same
  // folder whose name differs only after the id (e.g. a different build tag like '__z81')
  const mapPath = (p, from, to) => {
    if (!p.includes(from.id + from.suffix)) return p;
    const options = [to.id + to.suffix, ...(to.suffix ? [to.id] : [])];
    for (const id of options) {
      const c = p.split(from.id + from.suffix).join(id);
      if (exists(c)) return c;
    }
    index();
    const dir = path.posix.dirname(p);
    const base = path.posix.basename(p);
    const head = base.slice(0, base.indexOf(from.id + from.suffix));
    const ext = path.posix.extname(base);
    for (const id of options) {
      const found = (filesIn.get(dir) || []).filter((n) => n.startsWith(head + id) && n.endsWith(ext) && (id !== to.id || !/^_p\d/.test(n.slice((head + id).length))));
      if (found.length === 1) return `${dir}/${found[0]}`;
    }
    return p;
  };
  const mapText = (text, from, to) => String(text || '').split(',').map((p) => mapPath(p, from, to)).join(',');

  // A dorm outfit can share the field outfit's preview config and have no timeline of its own.
  const sharedPreview = ({ target, animatorConfig }) => {
    if (target.kind !== 'dorm-special') return null;
    const config = String(animatorConfig || '').split(',').find((p) => p.startsWith('Config/PlayableConfig/UIPreview/'));
    const variant = config && /^Config\/PlayableConfig\/UIPreview\/ast_(\d+_\d+)_(\d+)(_p\d+)?\.asset$/.exec(config);
    if (!variant || variant[2] !== String(target.id) || !target.variant.startsWith(`pre_${variant[1]}_`) || !exists(config)) return null;
    const folder = `Timeline/UI/Hero/${variant[2]}${variant[3] || ''}`;
    return exists(`${folder}/pre_ui_timelineAsset_Base.prefab`) && exists(`${folder}/timeline_UIDetail.playable`) ? folder : null;
  };

  // how many cells use each string (a string used elsewhere too keeps its text)
  let uses = null;
  const sharedString = (id) => {
    if (!uses) {
      uses = new Map();
      const td = A.core('formats/table-data');
      const idx = td.parseIndex(T.data)[''];
      for (const name of Object.keys(idx)) {
        let t;
        try {
          t = T.layout(name);
        } catch {
          continue;
        }
        t.types.forEach((ty, c) => {
          if (ty !== 'string') return;
          for (const r of t.rows) if (r[c]) uses.set(r[c], (uses.get(r[c]) || 0) + 1);
        });
      }
    }
    return (uses.get(id) || 0) !== 1;
  };
  const setText = (L, row, name, text, who) => {
    const id = cell(L, row, name);
    if (!id || String(A.text(id) || '') === text) return;
    if (sharedString(id)) {
      notes.push(`${who}: ${name} is shared with other game data; it keeps its value.`);
      return;
    }
    if (strings.has(id) && strings.get(id) !== text) throw new Error(`Two reskins change how ${who} is shown.`);
    strings.set(id, text);
  };

  const weaponOf = (to) => {
    if (!weapon || !weapon.col.has('avatar')) return null;
    for (const suffix of to.suffix ? [to.suffix, ''] : ['']) {
      const re = new RegExp(`/pre_weapon_battle_${to.id}\\d{2}${suffix}\\.prefab$`);
      const rows = weapon.t.rows.map((r, i) => i).filter((i) => re.test(String(A.text(cell(weapon, i, 'avatar')) || '')));
      if (!rows.length) continue;
      rows.sort((a, b) => (Number(cell(weapon, b, 'weaponDefault')) || 0) - (Number(cell(weapon, a, 'weaponDefault')) || 0) || cell(weapon, a, 'id') - cell(weapon, b, 'id'));
      return cell(weapon, rows[0], 'id');
    }
    return null;
  };

  const has = (L, name) => L && L.col.has(name);
  for (const p of pairs) {
    const from = idOf(p.source.variant);
    const to = idOf(p.target.variant);
    if (!from || !to) continue;
    const who = p.source.label || p.source.variant;
    const rowsOf = (units) => clothing.t.rows.map((r, i) => i).filter((i) => units.has(cell(clothing, i, 'unitId')));
    const targets = rowsOf(p.sourceUnits);
    const donorRows = rowsOf(p.donorUnits);
    const donorRow = donorRows.length ? donorRows[0] : null;
    if (!targets.length) {
      notes.push(`${who}: the game has no outfit entry for it; only the model is replaced.`);
      continue;
    }
    for (const row of targets) {
      if (donorRow !== null) {
        for (const name of [...CLOTHING_PATHS, ...CLOTHING_OTHER]) if (has(clothing, name)) set(clothing, row, name, raw(clothing, donorRow, name), who);
        continue;
      }
      // no row of the donor's own: its assets by name, and its weapon by model
      for (const name of CLOTHING_PATHS) {
        if (!has(clothing, name) || clothing.t.types[clothing.col.get(name)] !== 'string') continue;
        const text = String(A.text(cell(clothing, row, name)) || '');
        if (!text) continue;
        let mapped = mapText(text, from, to);
        if (name === 'uiperform' && mapped === text && /^Timeline\/UI\/Hero\/[^/]+$/.test(text)) {
          mapped = sharedPreview(p) || text;
        }
        setText(clothing, row, name, mapped, who);
      }
      const w = weaponOf(to);
      if (w !== null && has(clothing, 'weaponDefault')) {
        const b = Buffer.alloc(width(clothing, 'weaponDefault'));
        if (b.length === 8) b.writeBigInt64LE(BigInt(w));
        else b.writeInt32LE(w);
        set(clothing, row, 'weaponDefault', b, who);
      }
    }
    // the character's own images, when the replaced outfit is its default one
    if (hero && has(hero, 'unitId')) {
      const heroRows = hero.t.rows.map((r, i) => i).filter((i) => p.sourceUnits.has(cell(hero, i, 'unitId')));
      const donorHero = hero.t.rows.map((r, i) => i).find((i) => p.donorUnits.has(cell(hero, i, 'unitId')));
      for (const row of heroRows) {
        for (const name of HERO_PATHS) {
          if (!has(hero, name)) continue;
          if (donorHero !== undefined) set(hero, row, name, raw(hero, donorHero, name), who);
          else {
            const text = String(A.text(cell(hero, row, name)) || '');
            if (text) setText(hero, row, name, mapText(text, from, to), who);
          }
        }
      }
    }
  }
  return { strings, cells, notes };
}

module.exports = { apply, idOf, CLOTHING_PATHS, CLOTHING_OTHER, HERO_PATHS };
