#!/usr/bin/env node
'use strict';
// Everything translators and maintainers need, in one run:
//   node maintainer-tools/update-translations.js [code]     (every language, or just one)
//
//   1. merge     finished lines in translations/todo/<code>.csv move into translations/<code>.csv
//                (new Japanese is added, existing Japanese gets the new translation)
//   2. game text the installed game's original text is read and translations/master.csv rewritten
//   3. todo      translations/todo/<code>.csv is rewritten for every language with the lines that
//                are still untranslated (the unfinished ones from step 1, plus new game text), and
//                the progress of each language is shown
//
// To publish, commit translations/<code>.csv and open a pull request; changes that only touch
// translation CSV files need no review (see .github/CODEOWNERS).
//
// Run it again after translating: step 1 picks up your work before step 3 makes the new todo files,
// so nothing you typed is lost. The todo folder is never committed or published.
//
// Options:
//   --game <folder>   the game folder (default: the one the official launcher recorded)
//   --data <folder>   where saved original game files are, if the mods changed the game
//                     (default: %LOCALAPPDATA%\luk-mods\azur-promilia-jp\data)
//   --no-game         skip step 2 and keep the current master.csv
const fs = require('fs');
const path = require('path');
const csv = require('../core/formats/csv');
const folder = require('../core/system/mod-folder');

const T = path.join(__dirname, '..', 'mods', 'localization', 'translations');
const TODO = path.join(T, 'todo');
const MASTER = path.join(T, 'master.csv');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};

const read = (file) => (fs.existsSync(file) ? csv.parseObjects(fs.readFileSync(file, 'utf8')) : []);
const write = (file, header, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, csv.stringify(header, rows));
};
const n = (x) => x.toLocaleString('en-US');
// {0}, {playerName}, <color=#...>, </color> ... must survive translation
const markers = (s) => (s.match(/\{[^}]*\}|<[^>]+>/g) || []).sort().join(' ');
const step = (k, title) => console.log(`\n[${k}/3] ${title}`);

const { languages } = JSON.parse(fs.readFileSync(path.join(T, 'languages.json'), 'utf8'));

// ---------------------------------------------------------------- 1. merge

/**
 * Merge the todo file into <code>.csv, and write <code>.csv back in its clean form (one row per
 * Japanese text, "\n" line breaks inside texts) so an editor's changes to line endings or a
 * duplicated row are undone. Returns null when there is no todo file and nothing to clean.
 */
function merge(lang) {
  const todoFile = path.join(TODO, lang.file);
  const todo = read(todoFile);
  const mainFile = path.join(T, lang.file);
  const before = fs.existsSync(mainFile) ? fs.readFileSync(mainFile, 'utf8') : '';
  const main = [];
  const index = new Map();
  let duplicates = 0;
  for (const r of read(mainFile)) {
    if (!r.jp) continue;
    if (index.has(r.jp)) {
      main[index.get(r.jp)].translation = r.translation; // a later row wins, as in the launcher
      duplicates++;
    } else {
      index.set(r.jp, main.length);
      main.push({ jp: r.jp, translation: r.translation });
    }
  }
  let added = 0;
  let updated = 0;
  const check = [];
  for (const r of todo) {
    if (!r.jp || !(r.translation || '').trim()) continue;
    if (markers(r.jp) !== markers(r.translation)) check.push(r.jp);
    if (index.has(r.jp)) {
      if (main[index.get(r.jp)].translation !== r.translation) updated++;
      main[index.get(r.jp)].translation = r.translation;
    } else {
      index.set(r.jp, main.length);
      main.push({ jp: r.jp, translation: r.translation });
      added++;
    }
  }
  const after = csv.stringify(['jp', 'translation'], main);
  const cleaned = after !== before && !added && !updated;
  if (after !== before) fs.writeFileSync(mainFile, after);
  if (!todo.length && !cleaned) return null;
  return { added, updated, check, cleaned, duplicates, hadTodo: todo.length > 0 };
}

// ---------------------------------------------------------------- 2. game text

async function refreshMaster() {
  const builder = require('../core/game-files/build-game-files');
  const discover = require('../core/system/find-launcher-and-game');
  const localization = require('../mods/localization/translate-game-text');
  const gameDir = option('--game') || discover.findGameDir({});
  if (!gameDir) throw new Error('The game folder was not found; pass it with --game <folder>.');
  const dataDir = option('--data') || folder.dataDir(folder.defaultModDir());
  console.log(`  Reading ${gameDir}`);
  const { rows, labelCount } = localization.extractJapaneseText(await builder.readOriginalText({ gameDir, dataDir, log: (m) => console.log(`  ${m}`) }));
  const before = new Set(read(MASTER).map((r) => r.jp));
  write(MASTER, ['jp', 'count', 'where'], rows);
  const added = rows.filter((r) => !before.has(r.jp)).length;
  const now = new Set(rows.map((r) => r.jp));
  const removed = [...before].filter((jp) => !now.has(jp)).length;
  console.log(`  master.csv: ${n(rows.length)} lines (${n(labelCount)} menu labels); ${n(added)} new, ${n(removed)} gone since the last run.`);
}

// ---------------------------------------------------------------- 3. todo files and progress

function todoAndReport(lang, master) {
  const have = new Map(read(path.join(T, lang.file)).filter((r) => r.translation).map((r) => [r.jp, r.translation]));
  const missing = master.filter((r) => !have.has(r.jp));
  const todoFile = path.join(TODO, lang.file);
  if (missing.length) write(todoFile, ['jp', 'translation'], missing.map((r) => ({ jp: r.jp, translation: '' })));
  else if (fs.existsSync(todoFile)) fs.unlinkSync(todoFile);
  const done = master.length - missing.length;
  const uses = master.reduce((s, r) => s + Number(r.count || 0), 0);
  const doneUses = master.reduce((s, r) => s + (have.has(r.jp) ? Number(r.count || 0) : 0), 0);
  const masterSet = new Set(master.map((r) => r.jp));
  const unused = [...have.keys()].filter((jp) => !masterSet.has(jp)).length;
  const pct = (a, b) => `${((100 * a) / (b || 1)).toFixed(1)}%`;
  console.log(
    `  ${lang.code.padEnd(5)} ${lang.name.padEnd(12)} ${n(done)} / ${n(master.length)} lines (${pct(done, master.length)}, ${pct(doneUses, uses)} of what players see)` +
      (missing.length ? ` - ${n(missing.length)} to translate in translations/todo/${lang.file}` : ' - complete') +
      (unused ? `; ${n(unused)} lines no longer used by the game` : ''),
  );
  return missing.length;
}

async function main() {
  const only = args.filter((a, i) => !a.startsWith('--') && !['--game', '--data'].includes(args[i - 1]))[0];
  const langs = languages.filter((l) => !only || l.code === only);
  if (only && !langs.length) throw new Error(`Unknown language: ${only}`);

  step(1, 'Merging finished translations from the todo files');
  let merged = 0;
  for (const lang of langs) {
    const r = merge(lang);
    if (!r) {
      console.log(`  ${lang.code}: no todo file yet`);
      continue;
    }
    merged += r.added + r.updated;
    if (r.hadTodo) console.log(`  ${lang.code}: ${n(r.added)} added, ${n(r.updated)} updated in ${lang.file}`);
    if (r.cleaned) console.log(`  ${lang.code}: ${lang.file} tidied (line breaks inside texts${r.duplicates ? `, ${n(r.duplicates)} duplicate rows` : ''}); no translation changed`);
    if (r.check.length) {
      console.log('    Check these lines: their {placeholders} or <tags> differ from the Japanese:');
      for (const jp of r.check.slice(0, 20)) console.log(`      ${JSON.stringify(jp)}`);
      if (r.check.length > 20) console.log(`      ...and ${r.check.length - 20} more`);
    }
  }

  step(2, 'Reading the game text');
  if (flag('--no-game')) console.log('  Skipped (--no-game); using the current master.csv.');
  else {
    try {
      await refreshMaster();
    } catch (e) {
      console.log(`  Could not read the game (${e.message}). Using the current master.csv.`);
    }
  }

  step(3, 'Writing the todo files');
  const master = read(MASTER);
  let left = 0;
  for (const lang of langs) left += todoAndReport(lang, master);

  console.log('');
  if (left) console.log('Translate lines in translations/todo/<code>.csv (fill the translation column), then run this again.');
  console.log('To publish: commit mods/localization/translations/<code>.csv and open a pull request.');
}

main().catch((e) => {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
});
