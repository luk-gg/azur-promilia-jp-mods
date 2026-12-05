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
//   - the weapon changes between outfits of the same character; another character's outfit
//     keeps the replaced character's weapon entries (its skills need them) but takes that
//     character's voice and the look of its weapon (model and hold positions), also when that
//     character is not playable (its voice set and weapon are found by its id).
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
 * catches two reskins that set one cell differently; newString(text) gives the id of a string
 * added to the pool. Returns { strings: Map<id, text>, cells, notes, voices }.
 */
function apply(A, T, pairs, data, original, touched, { newString = null } = {}) {
  const notes = [];
  const strings = new Map();
  const voices = []; // [{ from, to }]: voice ids whose lines become another character's (voices.js)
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
  const position = layout('weapon_position');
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
    if (!/^dorm/.test(target.kind)) return null;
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

  // a string id whose text is `text` (another cell can point at it; the pool is not changed)
  let stringIds = null;
  const stringId = (text) => {
    if (!stringIds) {
      stringIds = new Map();
      const td = A.core('formats/table-data');
      for (const name of Object.keys(td.parseIndex(T.data)[''])) {
        let t;
        try {
          t = T.layout(name);
        } catch {
          continue;
        }
        t.types.forEach((ty, c) => {
          if (ty !== 'string') return;
          for (const r of t.rows) if (r[c] && !stringIds.has(String(A.text(r[c])))) stringIds.set(String(A.text(r[c])), r[c]);
        });
      }
    }
    return stringIds.get(text);
  };
  const idCell = (L, name, id) => {
    const b = Buffer.alloc(width(L, name));
    if (b.length === 8) b.writeBigInt64LE(BigInt(id));
    else b.writeInt32LE(id);
    return b;
  };

  // the weapon whose model is the outfit's (pre_weapon_battle_<id>NN<suffix>, one of the '|' list)
  const weaponOf = (to) => {
    if (!weapon || !weapon.col.has('avatar')) return null;
    for (const suffix of to.suffix ? [to.suffix, ''] : ['']) {
      const re = new RegExp(`(^|/)pre_weapon_battle_${to.id}\\d{2}${suffix}\\.prefab$`);
      const rows = weapon.t.rows.map((r, i) => i).filter((i) => String(A.text(cell(weapon, i, 'avatar')) || '').split('|').some((x) => re.test(x)));
      if (!rows.length) continue;
      rows.sort((a, b) => (Number(cell(weapon, b, 'weaponDefault')) || 0) - (Number(cell(weapon, a, 'weaponDefault')) || 0) || cell(weapon, a, 'id') - cell(weapon, b, 'id'));
      return cell(weapon, rows[0], 'id');
    }
    return null;
  };

  const has = (L, name) => L && L.col.has(name);
  // A donor's path list as the replaced row's cell. A path the game does not have (the Starborn's
  // icons are per look: tex_icon_hero_s_199001_1..6, not tex_icon_hero_s_199001) becomes the
  // donor's first look, else the replaced row's own path at that place.
  const pathsCell = (L, row, donor, name) => {
    const value = raw(L, donor, name);
    if (L.t.types[L.col.get(name)] !== 'string') return value;
    const text = String(A.text(cell(L, donor, name)) || '');
    const own = String(A.text(cell(L, row, name)) || '').split(',');
    const merged = text.split(',').map((p, i) => {
      if (!p || exists(p)) return p;
      const first = p.replace(/(\.\w+)$/, '_1$1');
      if (exists(first)) return first;
      return own[i] && exists(own[i]) ? own[i] : p;
    }).join(',');
    if (merged === text) return value;
    const id = stringId(merged) ?? (newString ? newString(merged) : undefined);
    return id === undefined ? value : idCell(L, name, id);
  };
  // The weapon goes with the character's skills, which stay the character's own: another
  // character's weapon (e.g. Shalle's polearm for Tushan) leaves those skills playing animations
  // for a weapon that is not there, and the character can no longer move.
  const WEAPON = new Set(['weaponDefault', 'weaponSlots']);
  for (const p of pairs) {
    const from = idOf(p.source.variant);
    const to = idOf(p.target.variant);
    if (!from || !to) continue;
    const who = p.source.label || p.source.variant;
    const sameCharacter = String(p.source.id) === String(p.target.id);
    // A unit can be shared by placeholder characters with empty rows (the female Starborn's unit
    // by heroes 16001-19001 and 199999): the rows of the outfit's own character come first, and
    // only those change when the character has any.
    const own = (L, key, id) => (list) => {
      const mine = list.filter((i) => String(cell(L, i, key)) === String(id));
      return mine.length ? mine : list;
    };
    const rowsOf = (units, id) => own(clothing, 'hero', id)(clothing.t.rows.map((r, i) => i).filter((i) => units.has(cell(clothing, i, 'unitId'))));
    const targets = rowsOf(p.sourceUnits, p.source.id);
    const donorRows = rowsOf(p.donorUnits, p.target.id);
    const donorRow = donorRows.length ? donorRows[0] : null;
    const heroesOf = (units, id) => (hero && has(hero, 'unitId') ? own(hero, 'id', id)(hero.t.rows.map((r, i) => i).filter((i) => units.has(cell(hero, i, 'unitId')))) : []);
    if (!targets.length) {
      notes.push(`${who}: the game has no outfit entry for it; only the model is replaced.`);
      continue;
    }
    for (const row of targets) {
      if (donorRow !== null) {
        for (const name of [...CLOTHING_PATHS, ...CLOTHING_OTHER]) {
          if (!has(clothing, name) || (WEAPON.has(name) && !sameCharacter)) continue;
          set(clothing, row, name, CLOTHING_PATHS.includes(name) ? pathsCell(clothing, row, donorRow, name) : raw(clothing, donorRow, name), who);
        }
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
      const w = sameCharacter ? weaponOf(to) : null;
      if (w !== null && has(clothing, 'weaponDefault')) {
        const b = Buffer.alloc(width(clothing, 'weaponDefault'));
        if (b.length === 8) b.writeBigInt64LE(BigInt(w));
        else b.writeInt32LE(w);
        set(clothing, row, 'weaponDefault', b, who);
      }
    }
    // the character's own images, when the replaced outfit is its default one
    if (hero && has(hero, 'unitId')) {
      const heroRows = heroesOf(p.sourceUnits, p.source.id);
      const donorHero = heroesOf(p.donorUnits, p.target.id)[0];
      for (const row of heroRows) {
        for (const name of HERO_PATHS) {
          if (!has(hero, name)) continue;
          if (donorHero !== undefined) set(hero, row, name, pathsCell(hero, row, donorHero, name), who);
          else {
            const text = String(A.text(cell(hero, row, name)) || '');
            if (text) setText(hero, row, name, mapText(text, from, to), who);
          }
        }
      }
    }
    // Another character: its voice, and its weapon's look (the model and where it is held) on
    // the replaced character's weapons. The weapon entries themselves (type, skill, stats) stay
    // the replaced character's, which its skills need.
    // A donor that is not a playable character (Chiyo) has no hero row: its voice set is its id
    // (Play_VO_..._<id>_...) and its weapon the one with its model.
    if (!sameCharacter && has(hero, 'unitId')) {
      const mine = heroesOf(p.sourceUnits, p.source.id)[0];
      const theirs = heroesOf(p.donorUnits, p.target.id)[0];
      if (mine === undefined) {
        notes.push(`${who}: not a playable character; its voice and weapon stay.`);
        continue;
      }
      // the voice: the donor outfit's own, else its character's, else its id when the game has it
      const textOf = (L, row, name) => (row !== undefined && row !== null && has(L, name) ? String(A.text(cell(L, row, name)) || '') : '');
      const voice = textOf(clothing, donorRow, 'voice') || textOf(hero, theirs, 'voice') || to.id;
      const voiceId = stringId(voice);
      if (voiceId === undefined) notes.push(`${who}: the game has no voice set ${voice}; the voice stays.`);
      else {
        const b = idCell(hero, 'voice', voiceId);
        const was = new Set([textOf(hero, mine, 'voice'), ...targets.map((row) => textOf(clothing, row, 'voice'))].filter(Boolean));
        for (const from of was) if (from !== voice) voices.push({ from, to: voice });
        if (has(hero, 'voice')) set(hero, mine, 'voice', b, who);
        if (has(clothing, 'voice')) for (const row of targets) if (textOf(clothing, row, 'voice')) set(clothing, row, 'voice', idCell(clothing, 'voice', voiceId), who);
      }
      if (!has(weapon, 'avatar') || !has(hero, 'weaponDefault')) continue;
      const weaponRow = (id) => (id === null || id === undefined ? -1 : weapon.t.rows.findIndex((r) => r[weapon.col.get('id')] === id));
      const own = weaponRow(cell(hero, mine, 'weaponDefault'));
      const donorWeaponId = [donorRow !== null && has(clothing, 'weaponDefault') ? cell(clothing, donorRow, 'weaponDefault') : 0,
        theirs !== undefined ? cell(hero, theirs, 'weaponDefault') : 0, weaponOf(to)].find((id) => id && weaponRow(id) >= 0);
      const donorWeapon = weaponRow(donorWeaponId);
      if (own < 0 || donorWeapon < 0) {
        notes.push(`${who}: ${own < 0 ? 'has no weapon' : `the game has no weapon for ${p.target.label || p.target.variant}`}; the weapon stays.`);
        continue;
      }
      // the character's weapons are the rows with its weapon model family (pre_weapon_battle_<id>NN)
      const family = (row) => (/pre_weapon_battle_(\d{6})\d{2}/.exec(String(A.text(cell(weapon, row, 'avatar')) || '')) || [])[1];
      const mineFamily = family(own);
      const weapons = weapon.t.rows.map((r, i) => i).filter((i) => (mineFamily ? family(i) === mineFamily : i === own));
      const positionRow = (id) => (has(position, 'id') ? position.t.rows.findIndex((r) => r[position.col.get('id')] === id) : -1);
      const donorPosition = [positionRow(cell(weapon, donorWeapon, 'id')), positionRow(0)].find((i) => i >= 0);
      // The donor's cells; its trailing pieces that stay on the hips in every state (Chiyo's two
      // extra katanas) are left out: only the donor's own skills move them, and they stick out.
      const weaponCells = new Map(['avatar', 'avatarCount', 'avatarMark'].filter((n) => has(weapon, n)).map((n) => [n, raw(weapon, donorWeapon, n)]));
      const positionCells = new Map(donorPosition === undefined ? [] : position.t.names.filter((n) => n !== 'id').map((n) => [n, raw(position, donorPosition, n)]));
      const pieces = String(A.text(cell(weapon, donorWeapon, 'avatar')) || '').split('|');
      const slots = donorPosition !== undefined && has(position, 'slot') ? String(A.text(cell(position, donorPosition, 'slot')) || '').split('|') : [];
      let keep = pieces.length;
      while (keep > 1 && slots.length === 2 * pieces.length && slots[2 * keep - 2] === 'HipsWeapon' && slots[2 * keep - 1] === 'HipsWeapon') keep--;
      if (keep < pieces.length && newString && has(weapon, 'avatarCount') && cell(weapon, donorWeapon, 'avatarCount') === pieces.length) {
        const textCell = (L, name, text) => idCell(L, name, stringId(text) ?? newString(text));
        weaponCells.set('avatar', textCell(weapon, 'avatar', pieces.slice(0, keep).join('|')));
        weaponCells.set('avatarCount', idCell(weapon, 'avatarCount', keep));
        for (const name of ['slot', 'slot_pos', 'slot_rotate', 'slot_follow']) {
          if (!has(position, name) || position.t.types[position.col.get(name)] !== 'string') continue;
          const list = String(A.text(cell(position, donorPosition, name)) || '').split('|');
          if (list.length > 2 * keep) positionCells.set(name, textCell(position, name, list.slice(0, 2 * keep).join('|')));
        }
      }
      for (const row of weapons) {
        for (const [name, value] of weaponCells) set(weapon, row, name, value, who);
        const at = positionRow(cell(weapon, row, 'id'));
        if (at < 0) continue;
        for (const [name, value] of positionCells) set(position, at, name, value, who);
      }
    }
  }
  return { strings, cells, notes, voices };
}

module.exports = { apply, idOf, CLOTHING_PATHS, CLOTHING_OTHER, HERO_PATHS };
