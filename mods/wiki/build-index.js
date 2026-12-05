'use strict';
// The wiki's search index, built on the player's computer from the installed game's original
// tables and text (nothing of the game is published with the mods). Text goes through the chosen
// translation (jp -> translation, as the localization mod uses it); untranslated text stays Japanese.
//
// build({ buf, text, translate, td }) -> { entries }
//   buf        the decoded table file (game.tables())
//   text(id)   a string pool string
//   translate  Map of Japanese text -> translation, or null
//   td         core/formats/table-data
// Weapons are not listed: the weapon table's names are placeholders; gear (weapons included) is
// the accessory table ("Equipment").
//
// An entry: { t: type, id, ic: icon, n: name, j: Japanese name, s: subtitle, d: description,
//             f: [[label, value]], x: [section], k: search text }
// A value (field, table cell, column) is a string or a list of parts: a string, or
//   { r: 'Type:id', n, c?, ic? }   a link to another entry (an item: icon, name, ×count)
//   { ic, n? }                     an icon (element, stat, rank letter), with a label
// Every "ic" is a game asset path under Assets/Arts/ until icons.js turns it into a file name.
// A section is { h: heading, hic?: { ic } } plus one of:
//   i: [[title, text, icon?, parts?]]          cards
//   skills: [{ n, ic, color, t, lv: [..], v: [[values] per level], notes: [per level] }]
//   chips: [{ n, r, d, bg: { ic } }]            traits (rarity 1-6)
//   table: { cols: [value], rows: [[value]] }
//   stats: { lv, names, pct, v, note }          a level slider
//   cost:  { lv: [levels], steps: [[[part, count]] per level] }   from/to calculator
//
// Run as a worker thread (see wiki.js) it reads the game itself and writes the index file:
//   workerData { op: 'wiki-index', modDir, gameDir, dataDir, translationFile, out, fingerprint }
const path = require('path');

const PCT = new Set([7, 8, 21, 23, 25, 27, 105, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60]);
const UI = 'UI/Page/';
const STAT_ICON = { 1: 'atk', 3: 'def', 4: 'def', 5: 'hp', 7: 'bjl', 8: 'bjsh', 230: 'brk', 229: 'jstk', 105: 'nlhfzf' };
const ELEMENT_DMG_ICON = { 51: 'wuzf', 52: 'huozf', 53: 'fengzf', 54: 'dizf', 55: 'muzf', 56: 'bingzf', 57: 'shuizf', 58: 'leizf', 59: 'guangzf', 60: 'anzf' };
const LETTERS = ['F', 'E', 'D', 'C', 'B', 'A', 'S', 'SS', 'SSS'];

function build({ buf, text, translate, td }) {
  const index = td.parseIndex(buf)[''];
  const keys = td.texts(buf);
  const cache = {};

  /** A table's rows as objects; strings resolved, text keys turned into their Japanese text. */
  function T(name) {
    if (cache[name]) return cache[name];
    if (index[name] === undefined) return (cache[name] = []);
    const t = td.table(buf, index[name]);
    const k = keys[name];
    return (cache[name] = t.rows.map((r) => {
      const o = {};
      t.names.forEach((n, i) => {
        let v = r[i];
        if (t.types[i] === 'string') {
          v = text(v);
          if (v && k && /^-?\d{3,}$/.test(v) && k.has(v)) v = text(k.get(v));
          // a list of text keys ("key|key|key", e.g. where an item comes from): one text per line
          else if (v && k && v.includes('|') && v.split('|').every((p) => k.has(p))) v = v.split('|').map((p) => text(k.get(p))).join('\n');
          if (v == null) v = '';
        }
        o[n] = v;
      });
      return o;
    }));
  }
  const byId = (name, key = 'id') => {
    const m = new Map();
    for (const r of T(name)) m.set(r[key], r);
    return m;
  };
  const groupBy = (name, key) => {
    const m = new Map();
    for (const r of T(name)) {
      if (!m.has(r[key])) m.set(r[key], []);
      m.get(r[key]).push(r);
    }
    return m;
  };
  // a whole text, else line by line (multi-line texts are translated per line)
  const tr = (s) => {
    if (!s || !translate) return s || '';
    const whole = translate.get(s);
    if (whole) return whole;
    const lines = String(s).split('\n');
    return lines.length > 1 ? lines.map((l) => translate.get(l) || l).join('\n') : s;
  };
  const clean = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/[ \t]+\n/g, '\n').trim();
  const real = (s) => s && s !== '0' && !/^\{\d+\}$/.test(s) && !/^-?\d+$/.test(s);
  const stars = (n) => (n > 0 ? '★'.repeat(Math.min(n, 6)) : '');
  const list = (s) => String(s || '').split('|').filter(Boolean);
  const pairs = (s) => list(s).map((p) => p.split('#'));
  const num = (n) => Number(n).toLocaleString('en-US');
  const firstIcon = (s) => String(s || '').split(/[,|]/)[0].trim();
  /** Where something comes from: one source per line, each translated. */
  const sources = (s) => String(s || '').split('\n').filter(real).map((x) => clean(tr(x))).join('\n');
  const icon = (ic, n) => (ic ? (n ? { ic, n } : { ic }) : n || '');

  // ---------------------------------------------------------- shared lookups
  const elements = byId('element_type');
  const elementName = (id) => {
    const e = elements.get(Number(id));
    if (!e) return '';
    return real(e.abbrName) ? tr(e.abbrName) : real(e.name) ? tr(e.name) : ''; // "Fire" (abbrName 火), not "Fire Attribute"
  };
  const elementIcon = (id) => {
    const e = elements.get(Number(id));
    return e ? firstIcon(e.elementIcon) : '';
  };
  const elementColor = (id) => {
    const e = elements.get(Number(id));
    return e && /^#[0-9a-f]{6}$/i.test(e.elementColor) ? e.elementColor : '';
  };
  /** Element(s) as icon parts: [{ ic, n: 'Fire' }, ' / ', ...] */
  const elementParts = (ids) => {
    const out = [];
    for (const id of ids.map(Number).filter((x) => x && elementName(x))) {
      if (out.length) out.push(' ');
      out.push(icon(elementIcon(id), elementName(id)));
    }
    return out;
  };
  const restraint = (row, kibo) => new Map(pairs(kibo ? row.kiboRestraint : row.restraint).map(([id, v]) => [Number(id), Number(v)]));
  /**
   * Element matchups as fields: what this deals more damage to, and what deals more (Weak to) or
   * less (Resists) damage to it. Multipliers are ±0.25 (±0.33 in Kibo Duels, `duel`); a dual
   * element sums them, as the game's notebook says.
   */
  function matchups(ids, duel, prefix = '') {
    const own = ids.map(Number).filter((id) => id && elements.has(id));
    const strong = new Map();
    const taken = new Map();
    for (const e of own) for (const [d, v] of restraint(elements.get(e), duel)) if (v > 0 && d) strong.set(d, Math.max(strong.get(d) || 0, v));
    for (const [a, row] of elements) {
      if (!a) continue;
      const r = restraint(row, duel);
      const sum = own.reduce((n, e) => n + (r.get(e) || 0), 0);
      if (sum) taken.set(a, sum);
    }
    // as percentages of damage (a dual element's weaknesses and resistances add up); '–' when none
    const parts = (list) => (list.length ? list.flatMap(([id, v], k) => [...(k ? [' '] : []), icon(elementIcon(id), `${elementName(id)} ${v > 0 ? '+' : ''}${+(v / 100).toFixed(1)}%`)]) : '–');
    return [
      [`${prefix}Strong against`, parts([...strong])],
      [`${prefix}Weak to`, parts([...taken].filter(([, v]) => v > 0))],
      [`${prefix}Resists`, parts([...taken].filter(([, v]) => v < 0))],
    ];
  }
  const ELEMENT_NOTE = 'Element damage scales by ±25%; a dual element’s weaknesses and resistances add up.';
  const KIBO_ELEMENT_NOTE = 'Element damage scales by ±25% in combat, changing to ±33% in Kibo duels. A dual element’s weaknesses and resistances add up.';

  const statNames = new Map();
  for (const r of T('accessory_filter')) if (real(r.name)) statNames.set(r.battleinfoID, r.name);
  for (const r of T('pet_attributeinheritance')) if (real(r.name) && !statNames.has(r.attrVal)) statNames.set(r.attrVal, r.name);
  const EXTRA_NAMES = { 105: 'エネルギー回復増幅', 229: 'EX強度', 230: 'ブレイク値' };
  const statName = (id) => {
    id = Number(id);
    const n = statNames.get(id) || statNames.get(2000 + id) || EXTRA_NAMES[id] || EXTRA_NAMES[id - 2000] || '';
    return n ? tr(n) : `Stat ${id}`;
  };
  const statIcon = (id) => {
    id = Number(id);
    const base = id > 2000 ? id - 2000 : id > 1000 ? id - 1000 : id;
    const k = STAT_ICON[base] || ELEMENT_DMG_ICON[base];
    return k ? `${UI}BSCommon/tex_icon_status_${k}.png` : '';
  };
  const isPct = (id) => PCT.has(Number(id)) || (Number(id) > 1000 && Number(id) < 2000);
  const statValue = (id, v) => (isPct(id) ? `${+(Number(v) / 100).toFixed(2)}%` : num(Math.round(Number(v) * 100) / 100));
  /** "1#40|105#400" -> parts: [{ ic, n: 'ATK +40' }, ' ', ...] */
  const stats = (s) => {
    const out = [];
    for (const [id, v] of pairs(s)) {
      if (!id || v === undefined || v === '' || Number(v) === 0) continue;
      if (out.length) out.push(' ');
      out.push(icon(statIcon(id), `${statName(id)} +${statValue(id, v)}`));
    }
    return out;
  };
  const statMap = (s) => new Map(pairs(s).map(([id, v]) => [Number(id), Number(v)]));

  const conditions = byId('common_condition');
  /** "2004|20" -> "Star Sense Lv 20" */
  function condition(s) {
    const [type, n] = String(s || '').split('|');
    if (!type || type === '0') return '';
    if (type === '2004') return `${tr('星識レベル')} ${n}`;
    if (type === '2009') return `World Difficulty ${n}`;
    const c = conditions.get(Number(type));
    return c ? `${c.name} ${n || ''}`.trim() : '';
  }

  // ---------------------------------------------------------- items and links
  const items = byId('common_item');
  const currencies = byId('currency');
  /** A link part to an item or currency: { r, n, c?, ic } */
  const kiboRows = byId('pet');
  const ref = (type, id, count) => {
    id = Number(id);
    if (Number(type) === 30) { // a Kibo
      const p = kiboRows.get(id);
      const part = { r: `Kibo:${id}`, n: p && real(p.name) ? tr(p.name) : `#${id}` };
      if (count !== undefined) part.c = Number(count);
      const ic = p && firstIcon(p.petIcon);
      if (ic) part.ic = ic;
      return part;
    }
    const cur = Number(type) === 10;
    const r = cur ? currencies.get(id) : items.get(id);
    const part = { r: `${cur ? 'Currency' : r && foodIds.has(id) ? 'Food' : 'Item'}:${id}`, n: r && real(r.name) ? tr(r.name) : `#${id}` };
    if (count !== undefined) part.c = Number(count);
    const ic = r && firstIcon(r.icon);
    if (ic) part.ic = ic;
    return part;
  };
  /** "3#1520001#1|10#2#1000" -> [ref, ' ', ref] */
  const refs = (s) => {
    const out = [];
    for (const [type, id, n] of pairs(s)) {
      if (!id || !(Number(n) > 0)) continue;
      if (out.length) out.push(' ');
      out.push(ref(type, id, n));
    }
    return out;
  };
  /** For calculators: [[ref without count, count]] */
  const steps = (s) => pairs(s).filter((p) => p.length >= 3 && Number(p[2]) > 0).map(([type, id, n]) => [ref(type, id), Number(n)]);
  const uni = (n) => (n ? [ref(10, 2, n)] : []);
  const foodIds = new Set(T('food').map((f) => f.id));

  // ---------------------------------------------------------- skills
  const skills = byId('skill');
  const skillLogic = byId('skillsub_logic', 'skillId'); // cooldowns: combat, Kibo duel, mounted
  const powerTypes = byId('pet_skill_type'); // skill power's kind (501 Attack, 502 Support…)
  const levels = new Map();
  for (const l of T('skill_level')) {
    if (!levels.has(l.skillId)) levels.set(l.skillId, []);
    levels.get(l.skillId).push(l);
  }
  for (const l of levels.values()) l.sort((a, b) => a.level - b.level);
  // skill.name is the game's; skill_level.skillName is a developer note (often Chinese), so not used
  const skillName = (id) => {
    const s = skills.get(Number(id));
    return s && real(s.name) ? tr(s.name) : '';
  };
  const values = (l) => String(l.value || '').split('|').map((v) => (v === '%' ? '' : v));
  /** A skill for the window: name, icon, element colour, its text and values for every level. */
  function skillCard(id, mode = 'coolDown') {
    id = Number(id);
    const logic = skillLogic.get(id) || {};
    const s = skills.get(id);
    const lv = levels.get(id) || [];
    const name = skillName(id);
    if (!lv.length && !name) return null;
    const first = lv[0] || {};
    // the detailed text carries the numbers ({0}); the short one does not
    const raw = /\{\d+\}/.test(first.skillDescribeDetail || '') || !first.skillDescribe ? first.skillDescribeDetail || first.skillDescribe : first.skillDescribe;
    const t = clean(tr(raw));
    if (!t && !name) return null;
    return {
      n: name || t.split('\n')[0].slice(0, 60) || `Skill ${id}`,
      ic: s ? firstIcon(s.icon) : '',
      color: s ? elementColor(list(s.skillElement)[0]) : '',
      t,
      lv: lv.map((l) => l.level),
      v: lv.map(values),
      notes: lv.map((l) => (l.spCost ? `${l.spCost} energy` : '')),
      // the game's label (Special Skill, Skill, Co-op Attack, Trait…), power and cooldown per level
      type: real(first.name) ? clean(tr(first.name)).split('\n').map((x) => x.trim().replace(/^Skills$/, 'Skill')).filter(Boolean).join(' / ') : '',
      pw: lv.map((l) => l.skillPower || 0),
      pwi: first.skillPowerName && powerTypes.has(500 + first.skillPowerName) ? { ic: firstIcon(powerTypes.get(500 + first.skillPowerName).icon), n: tr(powerTypes.get(500 + first.skillPowerName).name) } : null,
      cd: lv.map((l) => (l.coolDown || logic[mode] || 0) / 1000),
    };
  }
  const skillCards = (s, mode) => {
    const out = [];
    const seen = new Set();
    for (const p of list(s).map((x) => x.split('#'))) {
      const id = p.length > 1 ? p[1] : p[0];
      if (!id || id === '0' || seen.has(id)) continue;
      seen.add(id);
      const k = skillCard(id, mode);
      if (k && k.t) out.push(k);
    }
    return out;
  };
  /** A skill's text at one level (or its first), values filled: for set bonuses, traits, star skills. */
  function skillText(id, at) {
    const k = skillCard(id);
    if (!k) return '';
    let i = at ? k.lv.indexOf(at) : 0;
    if (i < 0) i = 0;
    return k.t.replace(/\{(\d+)\}/g, (m, n) => (k.v[i] && k.v[i][n] !== undefined && k.v[i][n] !== '' ? k.v[i][n] : m));
  }

  const entries = [];
  const words = (v) => (Array.isArray(v) ? v.map((p) => (typeof p === 'string' ? p : p.n || '')).join(' ') : String(v || ''));
  const add = (e) => {
    e.x = (e.x || []).filter((x) => (x.i && x.i.length) || (x.skills && x.skills.length) || (x.chips && x.chips.length) || (x.table && x.table.rows.length) || (x.stats && x.stats.lv.length) || (x.cost && x.cost.lv.length));
    e.f = (e.f || []).filter((f) => (Array.isArray(f[1]) ? f[1].length : f[1]));
    // e.m: the titles on the page a search can match, [where, title] (the result shows the match)
    const m = [...(e.m || [])];
    if (e.kibo) {
      // a Kibo: its role and element icons; skills of every tab, fight tags, farm jobs, talents,
      // passives, factors and the puzzle skill
      const k = e.kibo;
      const sk = k.skills || {};
      e.tg = (k.tags || []).filter((t) => !/Mount$/.test(t.n));
      for (const t of k.tags || []) m.push(['Tag', t.n]);
      for (const s of sk.combat || []) m.push(['Combat skill', s.n]);
      if (sk.duel) {
        for (const s of sk.duel.skills) m.push(['Duel skill', s.n]);
        for (const t of sk.duel.tags) m.push(['Fight tag', t.n]);
      }
      if (sk.mount) for (const s of sk.mount.skills) m.push(['Mount skill', s.n]);
      if (sk.farm) {
        for (const j of sk.farm.jobs) m.push(['Farm skill', j.n]);
        for (const t of sk.farm.talents) m.push(['Talent', t.n]);
      }
      for (const p of k.passives || []) m.push(['Passive', p.n]);
      for (const f of k.factors || []) m.push(['Factor', f.n]);
      if (k.puzzle) m.push(['Puzzle skill', k.puzzle.n]);
    }
    for (const [l, v] of e.f) m.push([l, words(v)]);
    for (const x of e.x) {
      if (x.i) for (const i of x.i) m.push([x.h, i[0]]);
      if (x.skills) for (const s of x.skills) m.push([x.h, s.n]);
      if (x.chips) for (const c of x.chips) m.push([x.h, c.n]);
    }
    const seen = new Set();
    e.m = m.filter(([l, t]) => t && t !== '–' && !/^★+$/.test(t) && !seen.has(`${l}\u0000${t}`) && seen.add(`${l}\u0000${t}`));
    // a Kibo is also found by its book number (56, 056, no.056)
    const no = e.no ? `no.${String(e.no).padStart(3, '0')} ${String(e.no).padStart(3, '0')}` : '';
    e.k = [e.n, e.j, no, e.s, ...e.m.map((x) => x[1])].filter(Boolean).join(' ').toLowerCase();
    // e.tg: what a search result shows under the name: icons (role, element) or plain words, no stars
    if (!e.tg) e.tg = String(e.s || '').split(' · ').filter((x) => x && !/^★+$/.test(x));
    entries.push(e);
  };
  const tags = byId('battle_tag');
  const tagNames = (s) => list(s).map((id) => tags.get(Number(id))).filter((t) => t && real(t.title)).map((t) => tr(t.title)).join(', ');

  // ---------------------------------------------------------- characters
  const weaponTypes = byId('weapon_type');
  const professions = byId('profession');
  const grades = groupBy('hero_grade', 'heroId');
  const ranks = groupBy('hero_rank', 'heroId');
  const blessings = groupBy('talent_rank', 'heroId');
  const runes = byId('talent_rune');
  const bondInfo = groupBy('hero_favorability_info', 'heroId');
  // the character's Profile Kibo: given at a bond level (unlockCondition 13000#<hero>#<level>)
  const profileKibo = byId('char_kibo');
  const bondKibo = new Map(); // Kibo id → the characters whose bond gives it, for the Kibo's sources
  const bondExp = new Map(T('hero_favorability_exp').map((r) => [r.favorabilityLevel, r.favorabilityExp]));
  const gifts = T('hero_favorability_gift');
  const templateValue = byId('template_value');
  const heroLevels = groupBy('template_hero', 'type');
  const heroExp = T('hero_level').sort((a, b) => a.lv - b.lv);
  const CORE = [1, 3, 4, 5];
  for (const h of T('hero')) {
    if (h.isUsable !== 1 || !real(h.name)) continue;
    const wt = weaponTypes.get(h.weaponType);
    const prof = professions.get(h.position);
    const role = [prof && real(prof.name) ? tr(prof.name) : '', tagNames(h.battleTag)].filter(Boolean).join(' · ');
    const tuningItems = list(h.gradeUpItem);
    const tuning = (grades.get(h.id) || [])
      .filter((g) => g.grade > 0)
      .sort((a, b) => a.grade - b.grade)
      .map((g) => {
        const need = tuningItems[g.grade - 1] && tuningItems[g.grade - 1].split('#');
        return [`${g.grade}. ${tr(g.title)}`, clean(tr(g.text)), '', need ? ['Requires ', ref(3, need[0], need[1] || 1)] : []];
      });
    const asc = (ranks.get(h.id) || []).sort((a, b) => a.rank - b.rank);
    const ascTable = {
      cols: ['Ascension', 'Level cap', 'Bonus', 'Unlocks', 'Cost', 'Requires'],
      rows: asc
        .filter((r) => r.rankBreakthroughCoin)
        .map((r) => [String(r.rank + 1), `${r.rankLevelLimit} → ${(asc.find((x) => x.rank === r.rank + 1) || {}).rankLevelLimit || 'max'}`, stats(r.attribute), r.skill ? skillName(r.skill) : '', uni(r.rankBreakthroughCoin), condition(r.condition)]),
    };

    // stats by level: level curve x the character's multipliers, plus the ascension bonuses below that level
    const coef = statMap((templateValue.get(h.propertyId) || {}).baseAttribute);
    const curve = (heroLevels.get(h.levelUpType) || []).sort((a, b) => a.level - b.level);
    const statLv = [];
    const statV = CORE.map(() => []);
    for (const c of curve) {
      const lvVals = statMap((templateValue.get(c.baseAttribute) || {}).baseAttribute);
      const bonus = new Map();
      for (const r of asc) if (r.rankLevelLimit < c.level) for (const [id, v] of statMap(r.attribute)) bonus.set(id, (bonus.get(id) || 0) + v);
      statLv.push(c.level);
      CORE.forEach((id, k) => statV[k].push(Math.round(((lvVals.get(id) || 0) * (coef.get(id) || 0)) / 10000 + (bonus.get(id) || 0))));
    }

    const bless = (blessings.get(h.id) || []).filter((b) => b.isVisible).sort((a, b) => a.rank - b.rank);
    const blessTable = {
      cols: ['Rank', 'Runes', 'Cost', 'Bonus', 'Requires'],
      rows: bless.map((b) => [
        String(b.rank),
        list(b.rankBreakthroughItem).flatMap((id, k) => {
          const r = runes.get(Number(id));
          return [...(k ? [' '] : []), r ? ref(3, r.runeItem) : `#${id}`];
        }),
        refs(b.rankBreakthroughCoin),
        stats(b.attribute),
        condition(b.condition),
      ]),
    };
    const blessRewards = { cols: [`${tr('星祝')} level`, 'Reward'], rows: T('talent_rank_reward').sort((a, b) => a.level - b.level).map((r) => [String(r.level), refs(r.item)]) };

    const bond = (bondInfo.get(h.id) || []).sort((a, b) => a.favorabilityLevel - b.favorabilityLevel);
    const pk = profileKibo.get(h.id);
    const pkCond = pk ? list(pk.unlockCondition).map((c) => String(c).split('#')).find((c) => c[0] === '13000') : null;
    const pkLevel = pkCond ? Number(pkCond[2]) : 0;
    for (const r of list(pk && pk.unlockReward).map((x) => String(x).split('#')).filter((x) => x[0] === '30')) {
      const id = Number(r[1]);
      if (!bondKibo.has(id)) bondKibo.set(id, []);
      bondKibo.get(id).push({ r: `Character:${h.id}`, ic: `UI/Icon/HeroM/tex_icon_hero_m_${h.id}.png`, n: `${tr(h.name)} bond Lv ${pkLevel}` });
    }
    const bondTable = {
      // hero_favorability_exp: the affinity from each level to the next (bond starts at 0; 0 at the top level)
      cols: ['Level', 'Affinity to next', 'Unlocks', 'Bonus', 'Reward'],
      rows: [...(bondExp.get(0) ? [['0', num(bondExp.get(0)), '', [], []]] : []), ...bond.map((b) => [
        String(b.favorabilityLevel),
        bondExp.get(b.favorabilityLevel) ? num(bondExp.get(b.favorabilityLevel)) : '',
        clean(tr(b.info)).split('\n').map((x) => clean(tr(x))).join('\n'),
        stats(b.levelUpAttribute),
        b.favorabilityLevel === pkLevel && pk.unlockReward
          ? [...refs(b.reward), ...(refs(b.reward).length ? [' '] : []), ...refs(pk.unlockReward), ' (Profile Kibo)']
          : refs(b.reward),
      ])],
    };
    const giftTable = {
      cols: ['Gift', 'Affinity'],
      rows: gifts
        .filter((g) => real(g.name))
        .map((g) => {
          const loved = list(g.favourHero).map(Number).includes(h.id);
          return [[ref(3, g.id)], loved ? `Loved +${g.favourValue}` : `+${g.normalValue}`, loved];
        })
        .sort((a, b) => b[2] - a[2])
        .map(([g, a]) => [g, a]),
    };

    add({
      t: 'Character',
      id: h.id,
      ic: `UI/Icon/HeroM/tex_icon_hero_m_${h.id}.png`,
      n: tr(h.name),
      j: h.name,
      s: [stars(h.rarity), elementName(h.element), wt && tr(wt.typeName)].filter(Boolean).join(' · '),
      tg: [...elementParts([h.element]).filter((x) => typeof x !== 'string'), ...(prof && real(prof.name) ? [icon(firstIcon(prof.icon), tr(prof.name))] : [])],
      d: clean(tr(h.dec)),
      fn: ELEMENT_NOTE,
      f: [['English name', h.englishName], ['Rarity', stars(h.rarity)], ['Element', elementParts([h.element])], ['Weapon', wt ? tr(wt.typeName) : ''], ['Role', role], ...matchups([h.element])],
      x: [
        { h: 'Stats', stats: { lv: statLv, names: CORE.map(statName), icons: CORE.map((id) => ({ ic: statIcon(id) })), pct: CORE.map(() => false), v: statV, note: 'Base stats with ascension bonuses; equipment, Anima, Kibo and tuning not included.' } },
        { h: 'Level up EXP', cost: { lv: heroExp.map((r) => r.lv), steps: heroExp.map((r) => [['EXP', r.exp]]) } },
        { h: 'Skills', skills: skillCards(h.skillList) },
        { h: 'Passives', skills: skillCards(list(h.passiveSkillList).filter((id) => !/^1999/.test(id)).join('|')) },
        { h: tr('調律'), i: tuning },
        { h: 'Ascension', table: ascTable },
        { h: tr('星祝'), table: blessTable },
        { h: `${tr('星祝')} rewards`, table: blessRewards },
        { h: tr('絆'), table: bondTable },
        { h: tr('絆プレゼント'), table: giftTable },
      ],
    });
  }

  // ---------------------------------------------------------- Kibo
  // A Kibo entry has e.kibo for the window's Kibo layout (see wiki.html kiboView):
  //   tags: [parts], pixel, skills: { combat, duel: { tags, skills }, mount, farm }, wellspring,
  //   factors, passives, ratings, appearances, sources
  const races = byId('pet_race', 'ID');
  const dna = byId('pet_dna');
  const evolutions = byId('pet_rank', 'petId');
  const evolvesFrom = new Map(T('pet_rank').filter((r) => r.nextPetId).map((r) => [r.nextPetId, r]));
  const pets = byId('pet');
  const petGrades = T('pet_grade');
  const ratings = T('pet_talent_upgrade');
  const petBond = T('pet_favorability').sort((a, b) => a.level - b.level);
  const wellspring = groupBy('pet_starsoul', 'templateId');
  const homeTalent = byId('pet_home_talent');
  const homeTalents = T('home_talent');
  const jobs = byId('home_labor_type');
  const efficiency = byId('home_labor_efficiency');
  const sizes = byId('pet_home_size', 'sizeType');
  const duelTags = byId('kibo_duel_tag');
  const colors = byId('pet_color', 'starcolorId');
  const unitRows = byId('unit');
  const eggs = T('pet_egg');
  // Kibo id → the eggs that can hatch it: egg_poolitem (one row per egg) names up to four
  // egg_pooltype pools and a guaranteed group, each a list of petId#weight
  const hatchedBy = new Map();
  {
    const pools = byId('egg_pooltype');
    const eggIds = new Set(eggs.map((e) => e.id));
    const pick = (list, egg) => String(list || '').split('|').map((x) => x.split('#').map(Number)).forEach(([id, w]) => {
      if (!id || !w) return;
      if (!hatchedBy.has(id)) hatchedBy.set(id, new Set());
      hatchedBy.get(id).add(egg);
    });
    for (const r of T('egg_poolitem')) {
      if (!eggIds.has(r.id)) continue;
      for (const k of ['kipopool1', 'kipopool2', 'kipopool3', 'kipopool4']) if (r[k] && pools.get(r[k])) pick(pools.get(r[k]).poolTypeProb, r.id);
      pick(r.guaranteegroup4, r.id);
    }
  }
  const mounts = byId('mount');
  const mountSpeeds = T('mount_speed').sort((a, b) => a.id - b.id);
  const speedWeight = mountSpeeds.reduce((n, s) => n + s.weight, 0);
  // A mount's speed is its base speed (per Kibo and way of moving) times the roll it got (mount_speed,
  // x0.92-x1.10; mount.isFixedspeed: always x1.00). The base speeds are not in the game's tables;
  // these are the published ones (Nexon's KR rate notice), matched to the Kibo by dex number.
  //   [run, flight, swim]
  const MOUNT_BASE = {
    // run 800: Luporime, Ur, Corovulpe, Gurumonk, Heavylo
    500022: [800], 500072: [800], 500260: [800], 500131: [800], 500468: [800],
    // run 850: Taurick, Galtigar; 900: Leoburn, Radiva
    500246: [850], 500256: [850], 500216: [900], 500168: [900],
    // run 750: Giganshaula, Striyak, Foundy, King Raga; 700: Breios, Salamand, Harcha, Granzalos, Firock
    500042: [750], 500082: [750], 500209: [750], 500231: [750],
    500039: [700], 500058: [700], 500120: [700], 500053: [700], 500212: [700],
    // run 650: Boaraga, Magmalos; 600: Owlnighter, Clodime, Kaea; 550: Trango, Gayak, Whoappo, Larappo; 500: Camereus
    500025: [650], 500085: [650], 500355: [600], 500399: [600], 500752: [600],
    500206: [550], 500134: [550], 500358: [550], 500820: [550], 500035: [500],
    // run + flight: Azudran, Wingriff, Royle, Drablaze
    500026: [750, 750], 500056: [800, 750], 500309: [850, 699.98], 500766: [850, 807.5],
    // run + swim: Master Beaver, Searock, Frogremi, Maelshark
    500263: [700, 0, 840], 500098: [650, 0, 650], 500370: [600, 0, 780], 500295: [650, 0, 910],
    // flight: Scarleck, Skyhawk, Pamora, Phantomfly, Vespervamp, Kukulk, Cheshabat, Homiro
    500158: [0, 550], 500065: [0, 550], 500296: [0, 550], 500185: [0, 700], 500360: [0, 700],
    500306: [0, 650], 500181: [0, 500], 500606: [0, 450],
    // flight: Birdling 300 (the prologue one 350), Cabbird 350 (the prologue one 400); flight + swim: Staray
    500023: [0, 300], 500297: [0, 350], 500024: [0, 350], 500298: [0, 400], 500068: [0, 550, 799.98],
  };
  const MOVES = ['Run', 'Flight', 'Swim'];
  const mountSpeed = (mount) => {
    const base = (MOUNT_BASE[mount.id] || []).map((v, i) => [MOVES[i], v]).filter(([, v]) => v);
    const at = (roll) => base.length ? Math.floor((base[0][1] * roll) / 10000) : roll / 10000;
    return {
      base: base.map(([m, v]) => [m, String(v)]),
      fixed: mount.isFixedspeed === 1,
      // [range (base speed x roll when known, else the multiplier), multiplier, probability]
      speeds: mount.isFixedspeed === 1 ? [] : mountSpeeds.map((s) => [
        base.length ? `${at(s.min)}~${at(s.max)}` : `${at(s.min).toFixed(3)}~${at(s.max).toFixed(3)}`,
        `×${(s.min / 10000).toFixed(3)}~${(s.max / 10000).toFixed(3)}`,
        `${((s.weight / speedWeight) * 100).toFixed(2)}%`]),
    };
  };
  const letterIcon = (l) => ({ ic: `UI/Icon/PetScore/tex_icon_attr_petscore_${l.toLowerCase()}.png`, n: l });
  const gradeIcon = (l) => ({ ic: `UI/Icon/PetScore/tex_icon_petscore_${l.toUpperCase()}.png`, n: l });
  const FORM = { variant: `${UI}PetBox/Radar/tex_pet_icon_yise.png`, starlight: `${UI}PetBox/Radar/tex_pet_icon_xuancai.png`, shiny: `${UI}PetBox/Radar/tex_pet_icon_shanguang.png` };
  const ROLE_ICON = (id) => (id >= 2001 && id <= 2004 ? `${UI}BattleTag/tex_battle_tag_kibo_${id - 2000}.png` : '');
  const MOUNT_ICON = `${UI}PetBox/icon/tex_mount_icon_1.png`;
  // the header's passive-line pills, and the Innate tag over innate factors
  const PILL = { purple: `${UI}PetBox/common/tex_pet_bg_talentbg_1.png`, gold: `${UI}PetBox/common/tex_pet_bg_talentbg_2.png` };
  const INNATE = { ic: `${UI}PetBox/common/tex_pet_bg_talentbg_3.png`, n: 'Innate' };
  const kiboElementIcon = (id) => {
    const e = elements.get(Number(id));
    return e ? list(String(e.elementIcon).split(',').join('|'))[2] || firstIcon(e.elementIcon) : '';
  };
  const petRef = (id) => {
    const p = pets.get(Number(id));
    return p ? { r: `Kibo:${p.id}`, n: tr(p.name), ic: firstIcon(p.petIcon) } : `#${id}`;
  };
  const factor = (id, src) => {
    const d = dna.get(Number(id));
    const desc = skillText(id);
    if (!desc && !d) return null;
    const rarity = (d && d.rarity) || 1;
    // as the game's factor bars: the bar by rarity (grey, blue, purple, gold, iridescent), sparkles
    // for the tier (I–III), and the icon of the factor's type
    const bar = { 1: 'yinzi1', 2: 'yinzi1', 3: 'yinzi2', 4: 'yinzi3', 5: 'yinzi4', 6: 'yinzibg10' }[rarity] || 'yinzi1';
    const type = d && d.type >= 1 && d.type <= 5 ? d.type : 0;
    return {
      n: (d && real(d.name) ? tr(d.name) : skillName(id)) || `#${id}`,
      r: rarity,
      d: desc,
      src,
      tier: { 4: 2, 5: 3, 6: 3 }[rarity] || 1,
      bg: { ic: `UI/Icon/PetBoxNew/tex_pet_bg_${bar}.png` },
      ...(type ? { ic: `UI/Icon/PetDna/tex_icon_petdna_type_0${type}.png` } : {}),
      ...(src === 'Innate' ? { tag: INNATE } : {}),
    };
  };
  // the six rated stats (F..SSS): a multiplier, or a flat bonus for CRIT Rate
  const RATED = [5, 1, 3, 230, 229, 7];
  const ratingInfo = {
    letters: LETTERS.map((l) => letterIcon(l)),
    stats: RATED.map((id) => ({ ic: statIcon(id), n: statName(id), v: LETTERS.map((l, k) => {
      const r = ratings.find((x) => x.attrId === id && x.level === k + 1);
      return r ? (id === 7 ? `+${r.InterA / 100}%` : `×${r.InterA / 100}`) : '';
    }) })),
  };
  const ratingTable = { cols: [tr('天性'), ...RATED.map((id) => [icon(statIcon(id), statName(id))])], rows: LETTERS.map((l, k) => [[letterIcon(l)], ...ratingInfo.stats.map((s) => s.v[k])]) };

  for (const p of T('pet')) {
    if (!p.isRelease || !real(p.name)) continue;
    const elIds = list(p.element);
    const race = list(p.race).map((id) => races.get(Number(id))).filter((r) => r && real(r.raceType)).map((r) => tr(r.raceType)).join(' / ');
    // the whole evolution line, this Kibo marked
    let first = p.id;
    for (let guard = 0; evolvesFrom.has(first) && guard < 5; guard++) first = evolvesFrom.get(first).petId;
    const chain = [];
    for (let id = first; id && chain.length < 6 && !chain.includes(id); id = (evolutions.get(id) || {}).nextPetId) chain.push(id);
    // as cards; a stage becomes available at the level its predecessor evolves
    const evolution = chain.length > 1
      ? chain.map((id, k) => {
          const q = pets.get(id) || {};
          const need = k ? (evolutions.get(chain[k - 1]) || {}).levelNeed : 0;
          return { r: id === p.id ? '' : `Kibo:${id}`, n: tr(q.name || ''), ic: firstIcon(q.petIcon), note: k ? `Available at Lv ${need || '?'}` : 'Base form', cur: id === p.id };
        })
      : [];
    const grade = petGrades.filter((g) => g.petRare === p.petrare && g.petRank === (p.petStage || 1) && real(g.name));
    const home = homeTalent.get(p.id);
    const ws = (wellspring.get(p.starsoulId) || []).sort((a, b) => a.group - b.group || a.node - b.node);
    const mount = mounts.get(p.id);
    const roles = list(p.battleTag).map(Number).filter((id) => tags.get(id) && real(tags.get(id).title));

    // skills, by the game's tabs
    const combat = skillCards([p.signatureSkillList, p.skillList, p.breakSkillList].filter(Boolean).join('|'));
    const duelSkills = skillCards([p.kiboSkillList, p.kiboBPropertyskillList].filter(Boolean).join('|'), 'kiBoVersusCoolDown');
    const duelTagList = list(p.kiboDuelTag).map((id) => duelTags.get(Number(id))).filter((t) => t && real(t.tagName)).map((t) => ({ ic: firstIcon(t.tagIcon), n: tr(t.tagName), d: clean(tr(t.tagDesc)) }));
    const mountSkill = mount && list(p.mountSkill).length ? skillCards(p.mountSkill, 'mountCoolDown') : [];
    // Wellspring: combat skill levels gained by each Wellspring stage
    const groups = [...new Set(ws.map((n) => n.group))];
    const wsLevels = [0, ...groups.map((g) => ws.filter((n) => n.group <= g).reduce((s, n) => s + (Number(n.skillParam) || 0), 0))];

    // farm work: jobs with their rating range, buildings for this size, talents
    // pet_home_talent.laborScoreLimit is the range at world level 1; a Kibo obtained at a higher
    // world level rolls in a raised range (Nexon's KR rate notice: the same offsets for every Kibo)
    const WORLD_TIERS = [['1', 0, 0], ['2', 2, 3], ['3', 9, 11], ['4–7', 15, 18]];
    let farm = null;
    if (home) {
      const size = home.sizeType;
      const ranges = list(home.laborScoreLimit).map((r) => r.split('#').map(Number));
      farm = {
        size: sizes.has(size) ? tr(sizes.get(size).sizeName) : '',
        jobs: list(home.laborType)
          .map(Number)
          .map((jid, k) => {
            const j = jobs.get(jid);
            if (!j || !real(j.name)) return null;
            const [lo, hi] = ranges[k] || [];
            const params = list(j.laborParameter);
            // {n} in the text is parameter n at the Kibo's job rating
            const eff = (rating, n) => {
              const e = efficiency.get(rating);
              const v = e && e[params[n]];
              return v ? `+${+(v / 100).toFixed(1)}%` : '';
            };
            const top = hi && hi !== lo ? hi + WORLD_TIERS[WORLD_TIERS.length - 1][2] : 0;
            const range = (n) => (lo ? eff(lo, n) + (top ? ` → ${eff(Math.min(top, efficiency.size), n)}` : '') : '');
            const names = String(j[`buildingNamePetSize${size}`] || '').split(/\n|\|/).filter(real).map((x) => clean(tr(x)));
            const iconsOf = list(String(j[`buildingIconPetSize${size}`] || '').split(',').join('|'));
            return {
              n: tr(j.name),
              ic: firstIcon(j.icon),
              rating: lo ? (hi && hi !== lo ? `${lo}–${hi}` : String(lo)) : '',
              // [world level, rating range] when the rating is rolled
              tiers: lo && hi && hi !== lo ? WORLD_TIERS.map(([w, a, b]) => [w, `${lo + a}–${hi + b}`]) : [],
              // a text of several lines has one line per parameter, each with its own {0}
              effect: clean(tr(j.desc))
                .split('\n')
                .map((line, k, all) => line.replace(/[+＋]?\{(\d)\}/g, (m, n) => range(all.length > 1 && params.length === all.length ? k : Number(n)) || m))
                .join('\n'),
              buildings: names.map((n, i) => ({ n, ic: iconsOf[i] || '' })),
            };
          })
          .filter(Boolean),
        talents: list(home.talentGroupId)
          .map((t) => t.split('#').map(Number))
          .map(([group, lo, hi]) => {
            const levels = homeTalents.filter((x) => x.talentGroupId === group && x.talentLevel >= (lo || 1) && x.talentLevel <= (hi || lo || 1)).sort((a, b) => a.talentLevel - b.talentLevel);
            if (!levels.length || !real(levels[0].talentName)) return null;
            const roman = ['', 'I', 'II', 'III', 'IV', 'V'];
            return {
              n: `${tr(levels[0].talentName)} ${roman[levels[0].talentLevel]}${levels.length > 1 ? `–${roman[levels[levels.length - 1].talentLevel]}` : ''}`,
              ic: firstIcon(levels[0].icon || levels[0].tagIcon),
              d: levels.map((l) => `${roman[l.talentLevel]}: ${clean(tr(l.talentDescription))}`).join('\n'),
            };
          })
          .filter(Boolean),
        skills: skillCards(home.homeSkillList || ''),
      };
    }

    // appearances: Variant art, Starlight colours, Shiny
    const starPresets = list(p.petColorParam).map((x) => colors.get(Number(x.split('#')[0]))).filter(Boolean);
    const starColors = starPresets.map((c) => {
      const rgb = (s) => {
        const [r, g, b] = String(s || '').split('|').map(Number);
        return Number.isFinite(r) ? `rgb(${r},${g},${b})` : '';
      };
      // its two colours, and the picture the game's Starlit picker shows for it
      return { c1: rgb(c.colorRgb1), c2: rgb(c.colorRgb2), ic: `UI/Icon/PetStarColor/tex_petillustrative_btn_starlight_${c.starcolorId}.png` };
    });
    // the 3D viewer: the prefab (and its variants' prefabs), and each Starlit colour as numbers
    // (r|g|b|a|intensity: 0-255 and an HDR exponent, colour x 2^intensity)
    const hdr = (s) => {
      const [r, g, b, , i] = String(s || '').split('|').map(Number);
      // as the shader gets it: the game turns these into linear colours, then applies the intensity
      const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return Number.isFinite(r) ? [r, g, b].map((v) => +(lin(v / 255) * 2 ** (i || 0)).toFixed(4)) : [1, 1, 1];
    };
    const prefab = (() => {
      const rel = String((unitRows.get(p.unitId) || {}).model || '').split(',').find((x) => x && !x.endsWith('_instance.prefab'));
      return rel ? `Assets/ResourcesAssets/${rel}` : '';
    })();
    // its variants: petSpecial numbers them (n: the pre_..._s<n> prefab, its icons' _s<n>); the *Sp
    // fields list one per variant ("|"), petSpecialWeight their odds among themselves (n#weight)
    const art = (s) => list(String(s || '').split(',').join('|')).find((x) => /_card_kibo_/.test(x)) || '';
    const numbered = list(p.petSpecial).map(Number).filter((n) => n > 0);
    const spNums = real(p.nameSp) || firstIcon(p.petIconSp) ? (numbered.length ? numbered : [1]) : [];
    const spWeight = new Map(pairs(p.petSpecialWeight).map(([n, w]) => [Number(n), Number(w) || 0]));
    const spTotal = spNums.reduce((t, n) => t + (spWeight.get(n) || 0), 0);
    const spNames = String(p.nameSp || '').split('\n');
    const variants = spNums.map((n, i) => ({
      n: real(spNames[i] || spNames[0]) ? tr(spNames[i] || spNames[0]) : tr(p.name),
      ic: firstIcon(list(p.petIconSp)[i]),
      px: { ic: firstIcon(list(p.petPixelIconSp)[i]) },
      art: { ic: art(list(p.kiboBoxCardIconSp)[i]) },
      chance: spNums.length > 1 && spTotal ? `${+((100 * (spWeight.get(n) || 0)) / spTotal).toFixed(1)}%` : '',
      prefab: prefab ? prefab.replace(/\.prefab$/, `_s${n}.prefab`) : null,
    }));
    const model = prefab ? {
      prefab,
      variants: variants.map((v) => v.prefab),
      starlit: starPresets.map((c) => ({ tex: String(c.configId || ''), c1: hdr(c.colorRgb1), c2: hdr(c.colorRgb2), flow: hdr(c.FlowHsv), tint: hdr(c.tintColor), range: +Number(c.tintRange || 0).toFixed(3), hsv: String(c.colorHsv || '0|1|1').split('|').map(Number).slice(0, 3) })),
    } : null;
    const appearances = {
      art: { ic: art(p.kiboBoxCardIcon) },
      variants: variants.map(({ prefab: _, ...v }) => v),
      starlight: starColors.length ? { n: real(p.petColorName) ? tr(p.petColorName) : '', colors: starColors } : null,
      shiny: list(p.specialDna).length ? true : null,
      model,
      icons: { variant: { ic: FORM.variant }, starlight: { ic: FORM.starlight }, shiny: { ic: FORM.shiny } },
    };

    // where it comes from: caught, the eggs that can hatch it, evolved, a character's bond
    const sources = [];
    if (p.IsCatch) sources.push('Catching');
    const from = hatchedBy.get(p.id) || new Set();
    const eggNames = new Set(); // some eggs share a name (and look)
    for (const e of eggs.filter((x) => from.has(x.id) || x.name === `${p.name}のタマゴ`)) {
      if (eggNames.has(tr(e.name))) continue;
      eggNames.add(tr(e.name));
      sources.push({ ic: firstIcon(e.eggImg), n: tr(e.name) });
    }
    if (evolvesFrom.has(p.id)) sources.push('Evolution');
    for (const c of bondKibo.get(p.id) || []) sources.push(c);

    add({
      t: 'Kibo',
      id: p.id,
      // its number in the Kibo book
      no: p.iconographyshow && p.iconographyNum > 0 ? p.iconographyNum : undefined,
      ic: firstIcon(p.petIcon),
      n: tr(p.name),
      j: p.name,
      s: [stars(p.petrare), elIds.map(elementName).filter(Boolean).join(' / '), tagNames(p.battleTag)].filter(Boolean).join(' · '),
      d: clean(tr(p.desc)),
      kibo: {
        pixel: { ic: firstIcon(p.petPixelIcon) },
        // its field-puzzle element: only Kibo with a puzzle icon have one, and the icon names the
        // element (puzzleType is not an element id; most Kibo keep the default)
        puzzle: (() => {
          const key = (String(p.petPuzzleIcon || '').match(/tex_battle_icon_([a-z]+)\.png/) || [])[1];
          const id = { huo: 1, feng: 2, di: 3, mu: 4, bing: 5, shui: 6, lei: 7, guang: 8, an: 9 }[key];
          return id && elementName(id) ? { ic: firstIcon(p.petPuzzleIcon), n: `${elementName(id)} Puzzle Skill` } : null;
        })(),
        sources: sources.flatMap((s, k) => [...(k ? [', '] : []), s]),
        evolution,
        tags: [
          ...roles.map((id) => icon(ROLE_ICON(id), tr(tags.get(id).title))),
          ...elIds.filter((id) => elementName(id)).map((id) => icon(kiboElementIcon(id), elementName(id))),
          ...(mount ? list(mount.moveDesc.split('/').join('|')).map((m) => icon(MOUNT_ICON, `${tr(m)} Mount`)) : []),
        ],
        // passive lines. No table gives their colour; in the game a single line is purple, and
        // with two, slot 101 is gold and 102 purple (Jadeion, Amalteia). Purple is shown first.
        passives: (() => {
          const lines = [...list(p.fPropertyskillList), ...list(p.rPropertyskillList)];
          return lines
            .map((x) => {
              const [slot, id] = x.split('#');
              const k = skillCard(id || slot);
              const gold = lines.length > 1 && slot === '101';
              return k && { n: k.n, d: skillText(Number(id || slot)), gold, pill: { ic: gold ? PILL.gold : PILL.purple } };
            })
            .filter(Boolean)
            .sort((a, b) => a.gold - b.gold);
        })(),
        skills: {
          combat,
          duel: { tags: duelTagList, skills: duelSkills },
          mount: mountSkill.length || mount ? { skills: mountSkill, type: mount ? tr(mount.moveDesc) : '', ...(mount ? mountSpeed(mount) : { base: [], fixed: false, speeds: [] }) } : null,
          farm,
        },
        wellspring: groups.length ? { lv: [0, ...groups], skill: wsLevels } : null,
        factors: [
          ...list(p.dna).map((d) => factor(d.split('#')[0], 'Base')),
          ...list(p.petTalentDna).map((id) => factor(id, 'Innate')),
          ...list(p.specialDna).map((id) => factor(id, 'Shiny only')),
        ].filter(Boolean),
        ratings: ratingInfo,
        appearances,
      },
      fn: KIBO_ELEMENT_NOTE,
      f: [
        ['Rarity', stars(p.petrare) || '–'],
        ['Race', race || '–'],
        ...matchups(elIds, false),
      ],
      x: [
        { h: 'Rank (score)', table: { cols: ['Rank', 'Score'], rows: grade.map((g) => [[gradeIcon(g.name)], list(g.grade).join(' – ')]) } },
        {
          h: tr('絆'),
          table: { cols: ['Level', 'EXP to next', 'Inherits', 'Bonus to its carrier'], rows: petBond.map((b) => [String(b.level), num(b.exp), `${b.levelEffect / 100}%`, stats(b.levelEffectHero)]) },
        },
        {
          h: tr('源脈'),
          table: {
            cols: ['Node', 'Unlock Lv', 'Cost', 'Bonus'],
            rows: ws.map((n) => [`${n.group}-${n.node}`, n.unlocklevel ? String(n.unlocklevel) : '', [...refs(n.item), ...(n.kiboItemNum ? [' ', ref(3, p.starsoulItem, n.kiboItemNum)] : [])], [...stats(n.attrParam), ...(n.skillParam ? [{ n: `Combat Skill levels +${n.skillParam}`, hl: true }] : [])]]),
          },
        },
      ],
    });
  }

  // ---------------------------------------------------------- currencies, items and food
  for (const c of T('currency')) {
    if (!real(c.name)) continue;
    add({ t: 'Currency', id: c.id, ic: firstIcon(c.icon), n: tr(c.name), j: c.name, s: stars(c.quality), d: clean(tr(c.desc)), f: [['Sources', sources(c.wayDesc)]] });
  }
  const itemTypes = byId('common_item_type');
  const foods = byId('food');
  for (const it of T('common_item')) {
    if (!real(it.name)) continue;
    const type = itemTypes.get(it.type);
    const food = foods.get(it.id);
    add({
      t: food ? 'Food' : 'Item',
      id: it.id,
      ic: firstIcon(it.icon),
      n: tr(it.name),
      j: it.name,
      s: [stars(it.rarity), type && real(type.typeName) ? tr(type.typeName) : '', real(it.tag) ? tr(it.tag) : ''].filter(Boolean).join(' · '),
      d: clean(tr(it.desc)),
      f: [
        ['Effect', food ? clean(tr(food.desc)) : ''],
        ['Contents', refs(it.giftBagReward)],
        ['Sources', sources(it.wayDesc)],
      ],
    });
  }

  // ---------------------------------------------------------- equipment (accessories)
  const sets = byId('accessory_set');
  const mains = groupBy('accessory_main', 'groupId');
  const accLevels = groupBy('accessory_level', 'accessoryId');
  const upgrades = T('accessory_upgrade');
  for (const a of T('accessory')) {
    if (!real(a.name)) continue;
    const set = sets.get(a.setId);
    const main = (mains.get(a.mainAttr) || []).sort((x, y) => x.level - y.level);
    const setBonus = set ? pairs(set.skill).map(([n, id]) => [`${n}-piece`, skillText(id)]).filter((x) => x[1]) : [];
    const lvRows = (accLevels.get(a.id) || []).sort((x, y) => x.level - y.level);
    const starUp = upgrades.filter((u) => u.rarity === a.rarity).sort((x, y) => x.grade - y.grade);
    add({
      t: 'Equipment',
      id: a.id,
      ic: firstIcon(a.texture),
      n: tr(a.name),
      j: a.name,
      s: [stars(a.rarity), set && real(set.name) ? tr(set.name) : ''].filter(Boolean).join(' · '),
      d: clean(tr(a.desc)),
      f: [['Main stat', main.length ? [icon(statIcon(main[0].battleInfo), tr(main[0].battleInfoName))] : ''], ['Set', set && real(set.name) ? tr(set.name) : ''], ['Sources', sources(a.wayDesc)]],
      x: [
        main.length ? { h: 'Main stat by level', stats: { lv: main.map((m) => m.level), names: [tr(main[0].battleInfoName)], icons: [{ ic: statIcon(main[0].battleInfo) }], pct: [isPct(main[0].battleInfo)], v: [main.map((m) => m.value)] } } : {},
        { h: 'Enhancement materials', cost: { lv: lvRows.map((r) => r.level), steps: lvRows.map((r) => steps(r.item)) } },
        { h: 'Set bonus', i: setBonus },
        { h: 'Star-up', table: { cols: ['Star', 'Copies', 'Cost'], rows: starUp.map((u) => [String(u.grade), String(u.count), refs(u.cost)]) } },
      ],
    });
  }

  // ---------------------------------------------------------- Anima
  const animaValues = byId('soulessence_value');
  const animaRanks = groupBy('soulessence_rank', 'relatedId');
  const animaExp = groupBy('soulessence_level', 'rarity');
  const animaStars = groupBy('soulessence_grade', 'soulessenceId');
  for (const a of T('soulessence')) {
    if (!real(a.name) || /\{\d+\}/.test(a.name)) continue;
    const vals = [];
    for (let lv = 1; animaValues.has(a.attribute * 1000 + lv); lv++) vals.push(statMap(animaValues.get(a.attribute * 1000 + lv).baseAttribute));
    const ids = vals.length ? [...vals[0].keys()] : [];
    const rk = (animaRanks.get(a.id) || []).sort((x, y) => x.rank - y.rank);
    const exp = (animaExp.get(a.rarity) || []).sort((x, y) => x.lv - y.lv);
    const starSkills = (animaStars.get(a.id) || []).sort((x, y) => x.grade - y.grade || x.subSkillId - y.subSkillId);
    add({
      t: 'Anima',
      id: a.id,
      ic: firstIcon(a.icon),
      n: tr(a.name),
      j: a.name,
      s: stars(a.rarity),
      d: clean(tr(a.desc)),
      f: [['Rarity', stars(a.rarity)], ['Sources', sources(a.wayDesc)], ['Dismantles into', refs(a.decomposed)]],
      x: [
        { h: 'Stats', stats: { lv: vals.map((_, i) => i + 1), names: ids.map(statName), icons: ids.map((id) => ({ ic: statIcon(id) })), pct: ids.map(isPct), v: ids.map((id) => vals.map((m) => m.get(id) || 0)) } },
        { h: 'Level up EXP', cost: { lv: exp.map((r) => r.lv), steps: exp.map((r) => [['EXP', r.exp]]) } },
        {
          h: 'Ascension',
          table: { cols: ['Rank', 'Level cap', 'Cost', 'Requires', 'Bonus'], rows: rk.map((r) => [String(r.rank), String(r.rankLevelLimit), [...refs(r.rankUpItem), ...(r.rankUpCoin ? [' ', ref(10, 2, r.rankUpCoin)] : [])], condition(r.condition), stats(r.rankUpAttribute)]) },
        },
        { h: 'Skill by star', i: starSkills.map((g) => [`★${g.grade}`, skillText(g.skillId, g.skillLv)]).filter((x) => x[1]) },
      ],
    });
  }

  // ---------------------------------------------------------- enemies
  const seenEnemy = new Set();
  for (const e of T('enemy')) {
    if (e.isUsable !== 1 || !real(e.name) || seenEnemy.has(e.name)) continue;
    seenEnemy.add(e.name);
    const elIds = list(e.element);
    const pet = e.petId ? pets.get(e.petId) : null;
    const names = [...new Set(list(e.skillList).map((p) => skillName(p.split('#')[1] || p)).filter(Boolean))];
    add({
      t: 'Enemy',
      id: e.id,
      ic: firstIcon(e.avatarTexture),
      n: tr(e.name),
      j: e.name,
      s: [elIds.map(elementName).filter(Boolean).join(' / '), pet ? 'Kibo' : ''].filter(Boolean).join(' · '),
      tg: [...elementParts(elIds).filter((x) => typeof x !== 'string'), ...(pet ? ['Kibo'] : [])],
      d: clean(tr(e.desc)),
      fn: elIds.length ? ELEMENT_NOTE : '',
      f: [['Element', elementParts(elIds)], ...matchups(elIds, false), ['Catch as Kibo', pet && real(pet.name) ? [petRef(pet.id)] : ''], ['Skills', names.join(', ')]],
    });
  }

  return { entries };
}

module.exports = { build };

// ------------------------------------------------------------ as a worker thread
const { isMainThread, workerData, parentPort } = require('worker_threads');
if (!isMainThread && workerData && workerData.op === 'wiki-index') {
  (async () => {
    const fs = require('fs');
    const { modDir, gameDir, dataDir, translationFile, out, fingerprint } = workerData;
    const core = (rel) => require(path.join(modDir, 'core', ...rel.split('/')));
    const td = core('formats/table-data');
    const builder = core('game-files/build-game-files');
    const t0 = Date.now();
    const { game, pool } = await builder.readOriginalText({ gameDir, dataDir, log: (m) => parentPort.postMessage({ log: m }) });
    let translate = null;
    if (translationFile && fs.existsSync(translationFile)) {
      translate = require(path.join(modDir, 'mods', 'localization', 'translate-game-text.js')).loadTranslation(fs.readFileSync(translationFile, 'utf8'));
    }
    const index = build({ buf: game.tables(), text: (id) => pool.text(id), translate, td });
    // icons from the game's own bundles, kept in data\wiki-icons between builds
    require('./icons').extract({ index, gameDir, outDir: path.join(dataDir, 'wiki-icons'), text: (id) => pool.text(id), count: pool.count, core, log: (m) => parentPort.postMessage({ log: m }) });
    const body = JSON.stringify({ format: 3, fingerprint, built: new Date().toISOString(), entries: index.entries });
    const tmp = `${out}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, out);
    parentPort.postMessage({ done: { entries: index.entries.length, ms: Date.now() - t0 } });
  })().catch((e) => parentPort.postMessage({ error: e.stack || e.message }));
}
