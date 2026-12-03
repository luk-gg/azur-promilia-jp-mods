'use strict';
// The global string pool ("VString", Assets/ResourcesAssets/Config/VString/vstring.bytes).
//
// Decrypted layout (all positions absolute):
//   0x1018  hash section: u32 total, u32 start (=0x1018), u32 bucket offsets, u32 bucket data,
//           u32 bucket count, u32 entry count
//   start + total  string section: u32 total, u32 start, u32 offsets table, u32 strings, u32 count
//           u32[count] absolute position of each string; string = i32 length (-1 = null) + UTF-8
// The string section ends at end of file. Strings are deduplicated, so one ID can be used by
// many table rows.
//
// Replacements keep their original IDs and hashes. Appends can add reverse lookup entries.
const { BODY_START } = require('./mmap-cipher');

const SELF_PATH = 'Assets/ResourcesAssets/Config/VString/vstring.bytes';

// Bob Jenkins' public-domain SpookyHash V2 (burtleburtle.net/bob/c/SpookyV2.h).
// VString uses the first 64 bits with both seeds zero, on UTF-8 bytes. The caller
// chooses the lookup text: asset addresses are lowercased, table strings keep their case.
const SPOOKY_CONSTANT = 0xdeadbeefdeadbeefn;
const MASK64 = (1n << 64n) - 1n;
const SHORT_MIX = [50n, 52n, 30n, 41n, 54n, 48n, 38n, 37n, 62n, 34n, 5n, 36n];
const SHORT_END = [15n, 52n, 26n, 51n, 28n, 9n, 47n, 54n, 32n, 25n, 63n];
const LONG_MIX = [11n, 32n, 43n, 31n, 17n, 28n, 39n, 57n, 55n, 54n, 22n, 46n];
const LONG_END = [44n, 15n, 34n, 21n, 38n, 33n, 10n, 13n, 38n, 53n, 42n, 54n];
const rotate64 = (v, n) => ((v << n) & MASK64) | (v >> (64n - n));

function shortHash(buf) {
  const h = [0n, 0n, SPOOKY_CONSTANT, SPOOKY_CONSTANT];
  let offset = 0;
  while (offset + 16 <= buf.length) {
    h[2] = (h[2] + buf.readBigUInt64LE(offset)) & MASK64;
    h[3] = (h[3] + buf.readBigUInt64LE(offset + 8)) & MASK64;
    for (const [i, shift] of SHORT_MIX.entries()) {
      const current = (i + 2) % 4;
      h[current] = (rotate64(h[current], shift) + h[(current + 1) % 4]) & MASK64;
      h[(current + 2) % 4] ^= h[current];
    }
    offset += 16;
    if (offset + 16 > buf.length) break;
    h[0] = (h[0] + buf.readBigUInt64LE(offset)) & MASK64;
    h[1] = (h[1] + buf.readBigUInt64LE(offset + 8)) & MASK64;
    offset += 16;
  }
  h[3] = (h[3] + (BigInt(buf.length) << 56n)) & MASK64;
  if (offset === buf.length) {
    h[2] = (h[2] + SPOOKY_CONSTANT) & MASK64;
    h[3] = (h[3] + SPOOKY_CONSTANT) & MASK64;
  }
  for (let i = 0; offset + i < buf.length; i++) {
    const word = 2 + (i >> 3);
    h[word] = (h[word] + (BigInt(buf[offset + i]) << BigInt((i % 8) * 8))) & MASK64;
  }
  for (const [i, shift] of SHORT_END.entries()) {
    const from = (i + 2) % 4, to = (i + 3) % 4;
    h[to] ^= h[from];
    h[from] = rotate64(h[from], shift);
    h[to] = (h[to] + h[from]) & MASK64;
  }
  return h[0];
}

function longHash(buf) {
  const h = Array.from({ length: 12 }, (_, i) => i % 3 === 2 ? SPOOKY_CONSTANT : 0n);
  const block = 96;
  let offset = 0;
  for (; offset + block <= buf.length; offset += block) {
    for (const [i, shift] of LONG_MIX.entries()) {
      const previous = (i + 11) % 12;
      h[i] = (h[i] + buf.readBigUInt64LE(offset + i * 8)) & MASK64;
      h[(i + 2) % 12] ^= h[(i + 10) % 12];
      h[previous] ^= h[i];
      h[i] = rotate64(h[i], shift);
      h[previous] = (h[previous] + h[(i + 1) % 12]) & MASK64;
    }
  }

  const tail = Buffer.alloc(block);
  buf.copy(tail, 0, offset);
  tail[block - 1] = buf.length - offset;
  for (let i = 0; i < h.length; i++) h[i] = (h[i] + tail.readBigUInt64LE(i * 8)) & MASK64;
  for (let round = 0; round < 3; round++) {
    for (const [i, shift] of LONG_END.entries()) {
      const add = (i + 11) % 12, rotate = (i + 1) % 12;
      h[add] = (h[add] + h[rotate]) & MASK64;
      h[(i + 2) % 12] ^= h[add];
      h[rotate] = rotate64(h[rotate], shift);
    }
  }
  return h[0];
}

function nativeHash(text) {
  const buf = Buffer.from(text, 'utf8');
  return buf.length < 192 ? shortHash(buf) : longHash(buf);
}

function parse(buf) {
  const hTotal = buf.readUInt32LE(BODY_START);
  const hStart = buf.readUInt32LE(BODY_START + 4);
  const hIndex = buf.readUInt32LE(BODY_START + 8);
  const nBuckets = buf.readUInt32LE(BODY_START + 16);
  const hBody = buf.readUInt32LE(BODY_START + 12);
  if (hStart !== BODY_START || hIndex !== hStart + 24 || hBody !== hIndex + 4 * nBuckets) {
    throw new Error('Unexpected string pool layout (hash section).');
  }
  const s = BODY_START + hTotal;
  if (s + 20 > buf.length) throw new Error('Unexpected string pool layout (string header).');
  const total = buf.readUInt32LE(s);
  const start = buf.readUInt32LE(s + 4);
  const offsets = buf.readUInt32LE(s + 8);
  const strings = buf.readUInt32LE(s + 12);
  const count = buf.readUInt32LE(s + 16);
  if (start !== s || offsets !== s + 20 || strings !== offsets + 4 * count || s + total !== buf.length) {
    throw new Error('Unexpected string pool layout (string section).');
  }
  return { header: s, total, offsets, strings, count };
}

function offsetOf(buf, info, id) {
  return buf.readUInt32LE(info.offsets + 4 * id);
}

function get(buf, info, id) {
  const o = offsetOf(buf, info, id);
  const n = buf.readInt32LE(o);
  return n < 0 ? null : buf.toString('utf8', o + 4, o + 4 + n);
}

/** Raw bytes of a string (no decoding), or null. */
function bytes(buf, info, id) {
  const o = offsetOf(buf, info, id);
  const n = buf.readInt32LE(o);
  return n < 0 ? null : buf.subarray(o + 4, o + 4 + n);
}

/** The ID of an exact string, by linear scan (fast enough for a handful of lookups). */
function find(buf, info, text) {
  const want = Buffer.from(text, 'utf8');
  for (let id = 1; id < info.count; id++) {
    const o = offsetOf(buf, info, id);
    if (buf.readInt32LE(o) === want.length && buf.compare(want, 0, want.length, o + 4, o + 4 + want.length) === 0) {
      return id;
    }
  }
  return -1;
}

/**
 * A new decrypted pool with replacements and an ordered suffix of { text, hash? }.
 * The suffix is addressable by ID. Supply a native unsigned 64-bit hash (decimal
 * string) for entries that also need the pool's reverse lookup. Callers must
 * choose the same casing that the game uses for their kind of string.
 */
function patch(buf, info, replacements, appended = []) {
  const buckets = new Map();
  const bucketCount = buf.readUInt32LE(BODY_START + 16);
  const index = buf.readUInt32LE(BODY_START + 8);
  let hashExtra = 0;
  appended.forEach(({ hash }, i) => {
    if (hash === undefined) return;
    if (!/^[0-9]{1,20}$/.test(hash) || BigInt(hash) >= 1n << 64n || !bucketCount) throw new Error('Invalid string hash.');
    const key = BigInt(hash);
    const bucket = Number(key % BigInt(bucketCount));
    if (!buckets.has(bucket)) {
      const at = buf.readUInt32LE(index + 4 * bucket);
      const size = at ? buf.readUInt32LE(at) : 0;
      if (at && (at < index + 4 * bucketCount || at + 4 + size * 12 > info.header)) throw new Error('Invalid string hash bucket.');
      const entries = at ? buf.subarray(at + 4, at + 4 + size * 12) : Buffer.alloc(0);
      buckets.set(bucket, { entries, added: [] });
      if (!at) hashExtra += 4;
    }
    const { entries, added } = buckets.get(bucket);
    for (let j = 0; j < entries.length; j += 12) {
      if (entries.readBigUInt64LE(j) === key) throw new Error('Duplicate string hash.');
    }
    if (added.some((e) => e.key === key)) throw new Error('Duplicate string hash.');
    added.push({ key, id: info.count + i });
    hashExtra += 12;
  });
  const unique = new Map();
  let extra = 0;
  for (const text of [...replacements.values(), ...appended.map((entry) => entry.text)]) {
    if (!unique.has(text)) {
      const b = Buffer.from(text, 'utf8');
      unique.set(text, { b, at: 0 });
      extra += 4 + b.length;
    }
  }
  const indexExtra = 4 * appended.length;
  const out = Buffer.alloc(buf.length + hashExtra + indexExtra + extra);
  const offsets = info.offsets + hashExtra;
  const textShift = hashExtra + indexExtra;
  buf.copy(out, 0, 0, info.header);
  buf.copy(out, info.header + hashExtra, info.header, info.strings);
  buf.copy(out, info.strings + textShift, info.strings);
  if (textShift) {
    out.writeUInt32LE(info.header - BODY_START + hashExtra, BODY_START);
    const indexed = appended.filter(entry => entry.hash !== undefined).length;
    out.writeUInt32LE(buf.readUInt32LE(BODY_START + 20) + indexed, BODY_START + 20);
    out.writeUInt32LE(info.header + hashExtra, info.header + hashExtra + 4);
    out.writeUInt32LE(offsets, info.header + hashExtra + 8);
    out.writeUInt32LE(info.strings + textShift, info.header + hashExtra + 12);
    out.writeUInt32LE(info.count + appended.length, info.header + hashExtra + 16);
    for (let id = 0; id < info.count; id++) out.writeUInt32LE(offsetOf(buf, info, id) + textShift, offsets + 4 * id);
  }
  if (buckets.size) {
    // Rewrite the body in native bucket order. Each nonempty bucket has one
    // absolute offset and one contiguous run of 12-byte entries.
    let cursor = index + 4 * bucketCount;
    for (let bucket = 0; bucket < bucketCount; bucket++) {
      const slot = index + 4 * bucket;
      const at = buf.readUInt32LE(slot);
      const added = buckets.get(bucket)?.added;
      if (!at && !added) continue;
      const count = at ? buf.readUInt32LE(at) : 0;
      out.writeUInt32LE(cursor, slot);
      out.writeUInt32LE(count + (added?.length || 0), cursor);
      cursor += 4;
      if (count) {
        buf.copy(out, cursor, at + 4, at + 4 + count * 12);
        cursor += count * 12;
      }
      if (added) {
        for (const { key, id } of added) {
          out.writeBigUInt64LE(key, cursor);
          out.writeUInt32LE(id, cursor + 8);
          cursor += 12;
        }
      }
    }
    if (cursor !== info.header + hashExtra) throw new Error('Unexpected string pool hash body size.');
  }
  let at = buf.length + textShift;
  for (const entry of unique.values()) {
    entry.at = at;
    out.writeInt32LE(entry.b.length, at);
    entry.b.copy(out, at + 4);
    at += 4 + entry.b.length;
  }
  for (const [id, text] of replacements) {
    if (id <= 0 || id >= info.count) throw new Error(`String ID ${id} is out of range.`);
    out.writeUInt32LE(unique.get(text).at, offsets + 4 * id);
  }
  appended.forEach(({ text }, i) => out.writeUInt32LE(unique.get(text).at, offsets + 4 * (info.count + i)));
  out.writeUInt32LE(info.total + indexExtra + extra, info.header + hashExtra);
  return out;
}

module.exports = { SELF_PATH, nativeHash, parse, get, bytes, find, patch };
