'use strict';
// Localization mod: turns a language CSV into edits to the string pool and the menu labels.
//
// Translations are matched by their Japanese text, never by string ID, so a game update that
// renames files or renumbers strings changes nothing: every build starts from the game's current
// original text, and a line without a translation stays Japanese.
//
// translations\<code>.csv   jp, translation   every Japanese text, translated wherever it appears
//                                             (game text and menu labels alike)
// Languages are listed in translations\languages.json.
const fs = require('fs');
const path = require('path');
const csv = require('../../core/formats/csv');
const tables = require('../../core/formats/table-data');

const ORIGINAL = 'ja';
const KANA = /[ぁ-ゖァ-ヺ]/;

// ---------------------------------------------------------------- in the launcher

function languages(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'translations', 'languages.json'), 'utf8')).languages || [];
  } catch {
    return [];
  }
}

/** The choices of a setting, for the Mods window. */
function options(key, { dir }) {
  if (key !== 'language') return [];
  return [
    { value: ORIGINAL, label: '日本語 (Original)', downloaded: true },
    ...languages(dir).map((l) => ({ value: l.code, label: l.name, downloaded: fs.existsSync(path.join(dir, 'translations', l.file)) })),
  ];
}

/** Download the chosen language's CSV (if it is missing or changed). */
async function prepare({ settings, dir, fetch }) {
  const code = settings.language || ORIGINAL;
  if (code === ORIGINAL) return { inputs: null, fingerprint: null };
  const lang = languages(dir).find((l) => l.code === code);
  if (!lang) throw new Error(`Unknown language: ${code}`);
  const { file, sha } = await fetch(`translations/${lang.file}`, { label: lang.name });
  return { inputs: { file, code }, fingerprint: sha };
}

const nameOf = (dir, code) => (code === ORIGINAL ? '日本語' : (languages(dir).find((l) => l.code === code) || { name: code }).name);

/** One line above the game version in the launcher. */
function badge({ settings, dir }) {
  return `Text: ${nameOf(dir, settings.language || ORIGINAL)}`;
}

/**
 * First boot: the game text language from the system's preferred languages: Japanese keeps the
 * original text, a language with a translation gets it, anything else English.
 */
function firstDefaults({ locales, dir }) {
  const codes = [ORIGINAL, ...languages(dir).map((l) => l.code)];
  for (const locale of locales || []) {
    const code = String(locale || '').toLowerCase().split(/[-_]/)[0];
    if (codes.includes(code)) return { language: code };
  }
  return { language: 'en' };
}

/** A few words for its collapsed section in the Mods popup. */
/** On while a translation is picked (its files download then). */
const active = ({ settings }) => !!settings.language && settings.language !== ORIGINAL;
const brief = ({ settings, dir }) => nameOf(dir, settings.language || ORIGINAL);

/** What the Mods popup says under the language choice. */
function summary({ settings, dir }) {
  const code = settings.language || ORIGINAL;
  if (code === ORIGINAL) return 'The game shows its original Japanese text.';
  return `The game shows ${nameOf(dir, code)} where a translation exists; the rest stays Japanese.`;
}

// ---------------------------------------------------------------- in the build

/** <code>.csv text (jp, translation) -> Map(jp -> translation). */
function loadTranslation(text) {
  const map = new Map();
  for (const row of csv.parseObjects(text)) if (row.jp && row.translation) map.set(row.jp, row.translation);
  return map;
}

/**
 * The Japanese strings this mod translates: every string a Japanese text table uses, and every
 * other non-ASCII string that contains kana.
 */
function* japaneseStrings(pool, refs) {
  for (let id = 1; id < pool.count; id++) {
    const raw = pool.bytes(id);
    if (!raw || !raw.length) continue;
    const ref = refs.get(id);
    if (!ref) {
      let ascii = true;
      for (let k = 0; k < raw.length; k++) {
        if (raw[k] >= 0x80) {
          ascii = false;
          break;
        }
      }
      if (ascii) continue;
    }
    const text = raw.toString('utf8');
    if (ref || KANA.test(text)) yield { id, text, count: ref ? ref.count : 0, where: ref ? ref.where : [] };
  }
}

const tableRefs = (game) => tables.stringRefs(tables.japaneseTables(game.tables()));

/** The edits for one build. */
function edits({ inputs, game, log }) {
  if (!inputs) return {};
  const tr = loadTranslation(fs.readFileSync(inputs.file, 'utf8'));
  return {
    'string-pool': (pool) => {
      let strings = 0;
      let translated = 0;
      for (const s of japaneseStrings(pool, tableRefs(game))) {
        strings++;
        const t = tr.get(s.text);
        if (t !== undefined && t !== s.text) {
          pool.set(s.id, t);
          translated++;
        }
      }
      log(`Game text: ${translated} of ${strings} strings have a translation.`);
      return { strings, translated };
    },
    'static-text-config': (labels) => {
      let translated = 0;
      for (const { key, value } of labels.entries) {
        const t = tr.get(value);
        if (t !== undefined && t !== value) {
          labels.set(key, t);
          translated++;
        }
      }
      log(`Menu labels: ${translated} of ${labels.entries.length} labels have a translation.`);
      return { labels: labels.entries.length, translated };
    },
  };
}

// ---------------------------------------------------------------- master.csv (maintainer tool)

/** Rows for translations\master.csv: { jp, count, where }, most used first. */
function extractJapaneseText({ game, pool, labels }) {
  const rows = new Map();
  for (const s of japaneseStrings(pool, tableRefs(game))) {
    if (!s.text.trim()) continue; // only spaces: nothing to translate
    const r = rows.get(s.text);
    if (r) {
      r.count += s.count;
      for (const w of s.where) if (r.where.length < 3 && !r.where.includes(w)) r.where.push(w);
    } else {
      rows.set(s.text, { jp: s.text, count: s.count, where: [...s.where] });
    }
  }
  let labelCount = 0;
  for (const { key, value } of labels ? labels.entries : []) {
    if (!value || !value.trim() || !/[^\x00-\x7f]/.test(value)) continue;
    labelCount++;
    const r = rows.get(value);
    if (r) {
      r.count++;
      if (r.where.length < 3) r.where.push('ui:' + key);
    } else {
      rows.set(value, { jp: value, count: 1, where: ['ui:' + key] });
    }
  }
  const out = [...rows.values()]
    .sort((a, b) => b.count - a.count || (a.jp < b.jp ? -1 : 1))
    .map((r) => ({ jp: r.jp, count: r.count, where: r.where.join('; ') }));
  return { rows: out, labelCount };
}

module.exports = { ORIGINAL, active, options, firstDefaults, prepare, badge, brief, summary, edits, loadTranslation, extractJapaneseText };
