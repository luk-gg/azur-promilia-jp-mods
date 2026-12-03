'use strict';
// A character's skill, battle, field and menu voice lines in the voice of another character.
//
// The hero's voice id (hero.voice) only picks the lines the game names from a template
// (Play_VO_Battle_{}_HPLow). Skills name their lines themselves (Play_VO_Battle_107002_UltimateSkill),
// in skill data the Reskinner cannot change. Those names are looked up in Wwise's sound bank
// catalogue, SoundbanksInfo.bytes (raw_base_package, one file in its own pack):
//   u32 record count, u32 flags, then 49-byte records:
//     @0  u32 event name (string pool ID)    @8  u32 sound bank name (string pool ID)
//     @16-28 durations                       @32 u32 Wwise event ID (FNV-1 of the lowercase name)
// A replaced character's records take the other character's record for the same line (its bank,
// event ID and durations), keeping only their own name: the skill asks for its own line and the
// game plays the other character's. Story lines (VO_Narrative) are not changed.
const RECORD = 49;
const ASSET = 'Assets/ResourcesAssets/WwiseData/BaseData/Config/Windows/SoundbanksInfo.bytes';
const LINE = /^((?:Play|Stop)_VO_(?:Battle|Explore|System))_(.+)$/;

const fnv1 = (text) => {
  let h = 2166136261;
  for (const c of Buffer.from(text.toLowerCase(), 'utf8')) h = ((Math.imul(h, 16777619) >>> 0) ^ c) >>> 0;
  return h;
};

/** The catalogue's records: Map<name, offset>. Throws when the layout is not the expected one. */
function records(A, buf) {
  const count = buf.readUInt32LE(0);
  if (8 + count * RECORD > buf.length) throw new Error('The sound bank catalogue has an unexpected size.');
  const out = new Map();
  let checked = 0;
  for (let i = 0; i < count; i++) {
    const at = 8 + i * RECORD;
    const name = A.text(buf.readUInt32LE(at));
    if (!name) continue;
    if (fnv1(name) === buf.readUInt32LE(at + 32)) checked++;
    if (!out.has(name)) out.set(name, at);
  }
  if (checked < count * 0.9) throw new Error('The sound bank catalogue has an unexpected layout.');
  return out;
}

/** The other character's line for `rest` (a line name after the voice id), or null. */
function lineFor(byName, prefix, voice, rest) {
  const has = (r) => byName.has(`${prefix}_${voice}_${r}`) ? `${prefix}_${voice}_${r}` : null;
  const plain = rest.replace(/(Elf|FR)$/, ''); // a form's special line: its plain one
  const base = plain.replace(/_0*\d+$/, ''); // a numbered variant: the line or another variant
  if (has(rest) || has(plain) || has(base)) return has(rest) || has(plain) || has(base);
  const like = `${prefix}_${voice}_${base}_`;
  for (const name of byName.keys()) if (name.startsWith(like)) return name;
  return null;
}

/**
 * The patched catalogue for voice swaps [{ from, to }] (voice ids, e.g. '107002' -> '104001'),
 * or null when nothing changes. Returns { file, original, data, bundle, pack, lines, missing }.
 */
function patch(A, swaps) {
  const list = swaps.filter((s) => s.from && s.to && s.from !== s.to);
  if (!list.length) return null;
  const { manifest } = A;
  const fs = require('fs');
  const m = manifest.load(A.files.resDir(A.gameDir), 'raw_base_package');
  let bundleId = -1;
  for (let i = 0; i < m.assets.count && bundleId < 0; i++) {
    const r = manifest.record(m, 'assets', i);
    if (A.text(r.readUInt32LE(4)) === ASSET) bundleId = r.readUInt32LE(0);
  }
  if (bundleId < 0) throw new Error('The game has no sound bank catalogue.');
  const bundle = manifest.bundle(m, bundleId);
  const pack = manifest.pack(m, bundle.pack);
  const file = A.files.cachePath(A.gameDir, 'raw_base_package', pack.name);
  if (!fs.existsSync(file)) throw new Error('The sound bank catalogue is not in the download cache.');
  const original = A.original(file);
  if (bundle.offset !== 0 || bundle.size !== original.length || pack.size !== original.length) {
    throw new Error('The sound bank catalogue has an unexpected pack.');
  }
  const byName = records(A, original);
  const data = Buffer.from(original);
  let lines = 0;
  const missing = [];
  // the replaced characters' lines, each from the original catalogue (two swaps may cross)
  const sources = new Map(list.map((s) => [s.from, s.to]));
  for (const [name, at] of byName) {
    const parts = LINE.exec(name);
    if (!parts) continue;
    const voice = [...sources.keys()].find((v) => parts[2].startsWith(v + '_'));
    if (!voice) continue;
    const rest = parts[2].slice(voice.length + 1);
    const theirs = lineFor(byName, parts[1], sources.get(voice), rest);
    if (!theirs) {
      missing.push(name);
      continue;
    }
    original.copy(data, at + 4, byName.get(theirs) + 4, byName.get(theirs) + RECORD);
    lines++;
  }
  if (!lines) return null;
  return { file, original, data, bundle, pack, lines, missing };
}

module.exports = { patch, ASSET };
