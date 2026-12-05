'use strict';
// The characters and their complete appearances, from the game's tables and prefabs (a port of
// LUK.GG Studio's studio_roster.py and studio_outfits.py, MIT):
//   - characters: usable hero rows (and dorm-only characters named by hero_interim);
//   - appearances: each character's default outfit (its hero unit's model prefab), wardrobe
//     outfits (hero_clothing, the player's clothing_item), pajamas (home_dorm_scene) and further
//     model variants of the same model ID; a model variant with battle data and no wardrobe row
//     counts as an alternate outfit;
//   - a prefab is a complete appearance when its avatar part map names exactly one outfit part
//     and every part has a mesh;
//   - an appearance can replace another of the same character with the same body type, or of
//     another character when both are animated the same way, have the same entity settings and
//     the same bone paths for the rig anchors (hips, neck, arms, hands, legs).
// The Reskinner swaps models through the unit table, so only appearances with a unit row of
// their own can be chosen (see build.js).
const fs = require('fs');
const path = require('path');
const { partAsset, clothPhysicsAsset } = require('./game-assets');

const SCHEMA = 1;
const PREFAB = /pre_1_(\d{2})_(1\d{5})(?:_[a-zA-Z0-9]+)*\.prefab$/;
const PREFABS = 'Assets/ResourcesAssets/Character/Prefab/';
const RIG_ANCHORS = ['Hips', 'Neck', 'LeftArm', 'RightArm', 'LeftHand', 'RightHand', 'LeftUpLeg', 'RightUpLeg'];
const FALLBACK = { default: '', dorm: 'pajamas', 'dorm-special': 'special pajamas', alternate: 'alternate outfit', special: 'model variant' };

const relative = (prefab) => prefab.slice('Assets/ResourcesAssets/'.length);
const stem = (p) => path.basename(p).replace(/\.[^.]+$/, '');

/**
 * The game text language the player picked (the localization mod's setting, "Game text
 * language"): { code, map: Map(jp -> translation) }, kept while its CSV is unchanged. The catalog
 * keeps the game's own (Japanese) names; labels() translates them each time the lists are read,
 * so the lists follow the language without being made again.
 */
let translationCache = null;
function translation(modDir) {
  const none = { code: 'ja', map: new Map() };
  let code = 'ja';
  try {
    const folder = require(path.join(modDir, 'core', 'system', 'mod-folder'));
    code = String((folder.loadSettings(modDir).mods.localization || {}).language || 'ja');
  } catch {}
  if (code === 'ja') return none;
  const dir = path.join(modDir, 'mods', 'localization', 'translations');
  try {
    const lang = (JSON.parse(fs.readFileSync(path.join(dir, 'languages.json'), 'utf8')).languages || []).find((l) => l.code === code);
    if (!lang || !/^[\w.-]+\.csv$/.test(lang.file || '')) return none;
    const file = path.join(dir, lang.file);
    const st = fs.statSync(file);
    const key = JSON.stringify([code, file, st.size, st.mtimeMs]);
    if (!translationCache || translationCache.key !== key) {
      const csv = require(path.join(modDir, 'core', 'formats', 'csv'));
      const rows = csv.parseObjects(fs.readFileSync(file, 'utf8'));
      translationCache = { key, code, map: new Map(rows.filter((r) => r.jp && r.translation).map((r) => [r.jp, r.translation])) };
    }
    return translationCache;
  } catch {
    return none; // not downloaded yet: the game's own names
  }
}

/** One prefab's avatar: parts, outfit part, animation and rig, or throws why it is incomplete. */
function appearance(A, prefab) {
  const b = A.at(prefab);
  const root = stem(prefab);
  for (const o of b.objects) {
    if (o.cls !== 114) continue;
    const v = A.read(b, o);
    const data = v.data || {};
    const entries = (((data.part || {}).avatarPartMap || {}).m_entries) || [];
    if (!entries.length) continue;
    const go = A.resolve(b, v.m_GameObject);
    if (!go || A.read(go.b, go.obj).m_Name !== root) continue;
    const parts = [...new Set(entries.map((e) => String(e.partName || '')).filter((n) => /^1_\d{2}_[a-z]+_\d{3}$/.test(n) && !n.includes('_shadowproxy_')).map((n) => n.slice(2)))].sort();
    const cloth = parts.filter((p) => p.includes('_cloth_'));
    if (cloth.length !== 1) throw new Error('Prefab has no unique outfit part');
    // the default face of a player-made character (the Starborn: "1_06_000_eyelash_003", its
    // mouth): shown in previews only, never part of an outfit build
    const faceParts = [...new Set(entries.map((e) => String(e.partName || '')).filter((n) => /^1_\d{2}_\d{3}_[a-z]+_\d{3}$/.test(n)))].sort().map((n) => partAsset(A, n.slice(2))).filter(Boolean);
    const assets = {};
    const missing = [];
    let rig = {};
    let clothMeshes = 0;
    for (const part of parts) {
      const asset = partAsset(A, part);
      let count = 0;
      if (asset) {
        assets[part] = asset;
        const pb = A.at(asset);
        for (const po of pb.objects) {
          if (po.cls !== 114) continue;
          for (const md of A.read(pb, po).meshDatas || []) {
            if (String(md.mesh.m_PathID) !== '0') count++;
            if (part === cloth[0]) {
              const by = new Map((md.bones || []).map((x) => [x.boneHash, x]));
              const pathOf = (h) => {
                const names = [];
                for (let k = h; by.has(k) && names.length < 256; k = by.get(k).parentHash) names.push(by.get(k).boneName);
                return names.reverse().join('/');
              };
              const found = {};
              for (const x of md.bones || []) if (RIG_ANCHORS.includes(x.boneName)) found[x.boneName] = pathOf(x.boneHash);
              if (Object.keys(found).length > Object.keys(rig).length) rig = found;
            }
          }
        }
      }
      if (part === cloth[0]) clothMeshes = count;
      if (!count && !part.endsWith('_000')) missing.push(part);
    }
    if (!clothMeshes) throw new Error('The game has no outfit mesh for this prefab');
    if (missing.length) throw new Error(`Incomplete avatar parts: ${missing.join(', ')}`);
    const match = PREFAB.exec(path.basename(prefab));
    if (!match) throw new Error('Unsupported character prefab name');
    let animation = '';
    const animator = A.resolve(b, data.animator);
    if (animator) {
      const av = A.read(animator.b, animator.obj);
      if (animator.obj.cls === 95) animation = 'Unity Animator';
      else if (animator.obj.cls === 114 && 'm_RootMotionController' in av && 'm_DefaultAnimatorController' in av && 'm_Speed' in av) animation = `Client Animator ${av.m_Script.m_PathID}`;
    }
    return {
      prefab,
      skin: cloth[0],
      parts,
      partAssets: Object.values(assets),
      faceParts,
      hasClothPhysics: A.paths.has(clothPhysicsAsset(assets[cloth[0]])),
      model: match[2],
      body: match[1],
      animation,
      entity: JSON.stringify([data.entityType, data.raceType, data.layerIndex, data.isSync]),
      rig,
    };
  }
  throw new Error('Prefab has no matching avatar root');
}

/** Whether `target` can be shown in `source`'s place. */
function compatible(source, target) {
  if (source.prefab === target.prefab) return false;
  if (source.id === target.id) return source.body === target.body;
  return Boolean(source.animation && source.animation === target.animation && source.entity === target.entity &&
    RIG_ANCHORS.every((n) => source.rig[n] && source.rig[n] === target.rig[n]));
}

function build(A, { log = () => {} }) {
  const T = A.tables();
  const text = (table, key) => T.text(table, key).trim();
  const units = new Map(T.rows('unit').map((u) => [u.id, u]));
  const modelPath = (unit) => {
    for (const rel of String((unit || {}).model || '').split(',')) {
      if (!rel || rel.endsWith('_instance.prefab')) continue;
      const p = `Assets/ResourcesAssets/${rel}`;
      if (PREFAB.test(path.basename(p)) && A.paths.has(p)) return p;
    }
    return null;
  };
  const names = new Map();
  const base = new Map();
  for (const h of T.rows('hero')) {
    if (!h.isUsable || h.id < 100000 || h.id >= 199999) continue;
    const cid = String(h.id);
    let label = text('hero', h.name);
    if (!label || /^\d+$/.test(label)) label = String(h.englishName || '').replace(/\n/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    if (cid === '199001' || cid === '199002') label = `Starborn (${cid === '199001' ? 'Female' : 'Male'})`;
    names.set(cid, label || cid);
    base.set(cid, modelPath(units.get(h.unitId)));
  }
  const dorm = T.rows('home_dorm_scene');
  const trial = new Map();
  for (const r of T.rows('hero_interim')) {
    const label = text('hero_interim', r.name);
    if (label && !/^\d+$/.test(label)) {
      const counts = trial.get(String(r.heroId)) || new Map();
      counts.set(label, (counts.get(label) || 0) + 1);
      trial.set(String(r.heroId), counts);
    }
  }
  for (const r of dorm) {
    const cid = String(r.heroId);
    if (!names.has(cid) && trial.has(cid)) names.set(cid, [...trial.get(cid)].sort((a, b) => b[1] - a[1])[0][0]);
    if (names.has(cid) && !base.get(cid)) base.set(cid, modelPath(units.get(r.heroSpawnerId)));
  }

  const proposals = [];
  const offer = (cid, prefab, kind, outfit = '') => {
    if (names.has(cid) && prefab) proposals.push({ id: cid, name: names.get(cid), prefab, kind, outfit });
  };
  for (const [cid, p] of base) offer(cid, p, 'default');
  const clothes = T.rows('hero_clothing');
  for (const r of clothes) {
    const cid = String(r.hero);
    const p = modelPath(units.get(r.unitId));
    offer(cid, p, p === base.get(cid) ? 'default' : 'alternate', text('hero_clothing', r.name));
  }
  const pajamaNames = new Map();
  for (const r of T.rows('common_item')) {
    const m = /^UI\/Icon\/Item\/tex_icon_item_pajamas_(\d{6})\.png$/.exec(r.icon || '');
    const title = m && text('common_item', r.name);
    if (title && !/^\d+$/.test(title)) pajamaNames.set(m[1], title);
  }
  for (const r of dorm) {
    const cid = String(r.heroId);
    offer(cid, modelPath(units.get(r.heroDefaultPajamaSpawnerId)), 'dorm');
    for (const t of String(r.heroPajamaSpawnerId || '').split('|')) {
      if (/^\d+$/.test(t) && Number(t) !== r.heroSpawnerId) offer(cid, modelPath(units.get(Number(t))), 'dorm-special', pajamaNames.get(cid) || '');
    }
  }
  for (const r of T.rows('clothing_item')) {
    for (const [suffix, cid] of [['F', '199001'], ['M', '199002']]) {
      const avatar = r[`clothingAvatar${suffix}`];
      if (!avatar) continue;
      const p = `${PREFABS}${avatar}.prefab`;
      if (A.paths.has(p)) offer(cid, p, p === base.get(cid) ? 'default' : 'alternate', text('clothing_item', r[`name${suffix}`]));
    }
  }
  // further variants of a model ID its character owns
  const owners = new Map();
  for (const p of proposals) {
    const m = PREFAB.exec(path.basename(p.prefab));
    if (m) owners.set(m[2], p.id);
  }
  const prefabs = [...A.paths.keys()].filter((p) => p.startsWith(PREFABS) && PREFAB.test(path.basename(p)));
  for (const [model, cid] of owners) for (const p of prefabs) if (PREFAB.exec(path.basename(p))[2] === model) offer(cid, p, 'special');
  // a variant with an unused battle row and only world units is a gameplay outfit
  const formation = new Set(T.rows('formation').map((r) => r.unitID));
  const spawned = new Set(T.rows('world_spawner').map((r) => r.resourceId));
  const usedBattle = new Set(clothes.map((r) => r.battleInfo));
  const spareBattle = new Set(T.rows('hero_battle_info').filter((r) => !usedBattle.has(r.id) && String(r.id).length === 8 && String(r.id).endsWith('01')).map((r) => String(r.id).slice(0, 6)));
  const unitsOf = new Map();
  for (const [uid, u] of units) {
    for (const rel of String(u.model || '').split(',')) {
      if (!rel || rel.endsWith('_instance.prefab')) continue;
      const p = `Assets/ResourcesAssets/${rel}`;
      if (!unitsOf.has(p)) unitsOf.set(p, []);
      unitsOf.get(p).push(uid);
    }
  }
  for (const p of proposals) {
    if (p.kind !== 'special' || !spareBattle.has(p.id)) continue;
    const hits = unitsOf.get(p.prefab) || [];
    if (hits.length && hits.every((uid) => formation.has(uid) && !spawned.has(uid) && String(units.get(uid).animatorConfig || '').includes('PlayableConfig/World'))) p.kind = 'alternate';
  }
  const merged = new Map();
  for (const p of proposals) {
    const key = `${p.id}|${p.prefab}`;
    if (!merged.has(key)) merged.set(key, p);
    else if (p.outfit) Object.assign(merged.get(key), Object.fromEntries(Object.entries(p).filter(([, v]) => v !== '' && v != null)));
  }

  const rows = [];
  const seen = new Set();
  const unavailable = []; // outfits the game lists but that cannot be used, and why
  for (const p of merged.values()) {
    try {
      if (p.kind === 'special' && p.prefab === base.get(p.id)) continue;
      const a = appearance(A, p.prefab);
      const identity = `${p.id}|${a.parts.join(',')}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      rows.push({ ...p, ...a, variant: stem(p.prefab), units: unitsOf.get(p.prefab) || [] });
    } catch (e) {
      unavailable.push({ variant: stem(p.prefab), id: p.id, name: p.name, outfit: p.outfit, kind: p.kind, reason: e.message });
    }
  }
  const skipped = unavailable.length;
  // a character without a default row: its root prefab (pre_1_xx_<id>)
  for (const cid of names.keys()) {
    if (rows.some((r) => r.id === cid && r.kind === 'default')) continue;
    const r = rows.find((x) => x.id === cid && new RegExp(`^pre_1_\\d{2}_${cid}$`).test(x.variant));
    if (r) r.kind = 'default';
  }
  // An outfit with no unit row of its own (the Starborn's wardrobe outfits: the player changes
  // clothes on the same unit) borrows its character's default unit, with only the model changed.
  for (const r of rows) {
    if (r.units.length || r.kind !== 'alternate') continue;
    const d = rows.find((x) => x.id === r.id && x.kind === 'default' && x.units.length && x.body === r.body && x.animation === r.animation);
    if (d) r.borrows = d.variant;
  }
  // The Starborn (the characters clothing_item dresses) is put together from the player's wardrobe
  // item and looks, not from the unit table: a model swapped there does not show on them, and their
  // character screen no longer finds its setup. Their outfits can still be worn by others.
  const wardrobe = new Set(['199001', '199002']);
  for (const r of rows) if (wardrobe.has(r.id)) r.wardrobe = true;
  // what can replace what (both need a unit row: the swap is made in the unit table)
  for (const s of rows) s.targets = s.units.length && !s.wardrobe ? rows.filter((t) => (t.units.length || t.borrows) && compatible(s, t)).map((t) => t.variant) : [];
  log(`Reskinner catalog: ${names.size} characters, ${rows.length} complete appearances (${skipped} incomplete prefabs left out).`);
  for (const u of unavailable) log(`  left out: ${u.name} ${u.outfit || u.kind} (${u.variant}): ${u.reason}`);
  return {
    schema: SCHEMA,
    unavailable,
    appearances: rows.map((r) => ({ variant: r.variant, id: r.id, name: r.name, outfit: r.outfit, kind: r.kind, skin: r.skin, prefab: r.prefab, parts: r.partAssets, hasClothPhysics: r.hasClothPhysics, units: r.units, ...(r.borrows ? { borrows: r.borrows } : {}), ...(r.wardrobe ? { wardrobe: true } : {}), ...(r.faceParts && r.faceParts.length ? { faceParts: r.faceParts } : {}), targets: r.targets })),
  };
}

/**
 * The catalog's appearances with names in the game text language, a label ("Tushan" for the
 * default outfit, else "Tushan (pajamas)") and a second line for the lists (Default outfit,
 * Pajamas, or the outfit's own name); repeated labels get the outfit number.
 */
function labels(appearances, modDir) {
  const { code, map } = translation(modDir);
  const tr = (s) => (s && map.get(s)) || s;
  const rows = appearances.map((a) => {
    const name = tr(a.name);
    const outfit = tr(a.outfit || '');
    const sub = a.kind === 'default' ? 'Default outfit' : outfit || FALLBACK[a.kind] || '';
    return { ...a, name, label: a.kind === 'default' ? name : `${name} (${outfit || FALLBACK[a.kind]})`, sub: sub.charAt(0).toUpperCase() + sub.slice(1) };
  });
  const count = new Map();
  for (const r of rows) count.set(r.label, (count.get(r.label) || 0) + 1);
  for (const r of rows) {
    if (count.get(r.label) < 2) continue;
    r.label = `${r.label} · ${r.skin.slice(-3)}`;
    r.sub = `${r.sub} · ${r.skin.slice(-3)}`;
  }
  return { language: code, appearances: rows };
}

module.exports = { build, labels, appearance, compatible, relative, SCHEMA };
