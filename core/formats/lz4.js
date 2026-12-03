'use strict';
// LZ4 block format (no frame), as used inside Unity bundles.

function decompress(src, size) {
  const out = Buffer.alloc(size);
  let s = 0;
  let d = 0;
  while (s < src.length) {
    const token = src[s++];
    let lit = token >>> 4;
    if (lit === 15) {
      let b;
      do {
        b = src[s++];
        lit += b;
      } while (b === 255);
    }
    src.copy(out, d, s, s + lit);
    s += lit;
    d += lit;
    if (s >= src.length) break;
    const off = src[s] | (src[s + 1] << 8);
    s += 2;
    if (off === 0 || off > d) throw new Error('Corrupt LZ4 data.');
    let len = token & 15;
    if (len === 15) {
      let b;
      do {
        b = src[s++];
        len += b;
      } while (b === 255);
    }
    len += 4;
    for (let k = 0; k < len; k++, d++) out[d] = out[d - off];
  }
  if (d !== size) throw new Error(`LZ4 data decoded to ${d} bytes, expected ${size}.`);
  return out;
}

// Compressor: hash-chain match finder plus an optimal parse (shortest output for the matches
// found), the same idea as LZ4HC's highest levels. The output is a standard LZ4 block; it does
// not have to match the game's own compressor byte for byte, it only has to be as small, because
// a rebuilt bundle must fit back into its original slot.
const MIN_MATCH = 4;
const LAST_LITERALS = 5;
const MF_LIMIT = 12; // a match must start at least this far before the end
const MAX_OFFSET = 65535;
const HASH_LOG = 17;
const ALL_LENGTHS_UP_TO = 40; // try every match length up to this; beyond it, only the longest

const extraLen = (n) => (n < 15 ? 0 : 1 + Math.floor((n - 15) / 255));

function writeLen(out, pos, n) {
  while (n >= 255) {
    out[pos++] = 255;
    n -= 255;
  }
  out[pos++] = n;
  return pos;
}

function findMatches(src, depth) {
  const n = src.length;
  const limit = n - MF_LIMIT;
  const matchLimit = n - LAST_LITERALS;
  const head = new Int32Array(1 << HASH_LOG).fill(-1);
  const chain = new Int32Array(65536).fill(-1); // ring: positions > 64 KiB back are never used
  const hash = (p) => Math.imul(src.readUInt32LE(p), 2654435761) >>> (32 - HASH_LOG);
  // For each position: candidate (length, offset) pairs with strictly increasing length.
  const lens = [];
  const offs = [];
  for (let p = 0; p < limit; p++) {
    const h = hash(p);
    let cand = head[h];
    chain[p & 0xffff] = cand;
    head[h] = p;
    let longest = MIN_MATCH - 1;
    let tries = depth;
    let ls = null;
    let os = null;
    while (cand >= 0 && tries-- > 0 && p - cand <= MAX_OFFSET) {
      if (src[cand + longest] === src[p + longest] && src.readUInt32LE(cand) === src.readUInt32LE(p)) {
        let len = 4;
        while (p + len < matchLimit && src[cand + len] === src[p + len]) len++;
        if (len > longest) {
          longest = len;
          if (!ls) {
            ls = [];
            os = [];
          }
          ls.push(len);
          os.push(p - cand);
          if (p + len >= matchLimit) break;
        }
      }
      const next = chain[cand & 0xffff];
      if (next >= cand) break;
      cand = next;
    }
    lens.push(ls);
    offs.push(os);
  }
  return { lens, offs };
}

function compress(src, depth = 1024) {
  const n = src.length;
  const out = Buffer.alloc(n + Math.ceil(n / 255) + 16);
  if (n < MF_LIMIT + 1) {
    let o = writeToken(out, 0, src, 0, n, 0, 0);
    return out.subarray(0, o);
  }
  const { lens, offs } = findMatches(src, depth);

  // cost[i]: fewest output bytes for src[0, i). Each sequence's token and offset are charged
  // with its match; literal-length extension bytes are charged as the literal run grows.
  const INF = 0x7fffffff;
  const cost = new Int32Array(n + 1).fill(INF);
  const run = new Int32Array(n + 1); // literal run length when reached through a literal
  const fromLen = new Int32Array(n + 1); // 0 = literal step, else match length
  const fromOff = new Int32Array(n + 1);
  cost[0] = 0;
  for (let i = 0; i < n; i++) {
    const c = cost[i];
    if (c === INF) continue;
    // one more literal
    const r = (fromLen[i] ? 0 : run[i]) + 1;
    const lc = c + 1 + (r >= 15 && (r - 15) % 255 === 0 ? 1 : 0);
    if (lc < cost[i + 1]) {
      cost[i + 1] = lc;
      run[i + 1] = r;
      fromLen[i + 1] = 0;
    }
    const ls = i < lens.length ? lens[i] : null;
    if (!ls) continue;
    const os = offs[i];
    let lo = MIN_MATCH;
    for (let k = 0; k < ls.length; k++) {
      const L = ls[k];
      const off = os[k];
      const tryLen = (len) => {
        const mc = c + 3 + extraLen(len - MIN_MATCH);
        const j = i + len;
        if (mc < cost[j]) {
          cost[j] = mc;
          fromLen[j] = len;
          fromOff[j] = off;
        }
      };
      for (let len = lo; len <= Math.min(L, ALL_LENGTHS_UP_TO); len++) tryLen(len);
      if (L > ALL_LENGTHS_UP_TO) {
        // lengths where the extension byte count changes, then the full length
        for (let len = Math.max(lo, ALL_LENGTHS_UP_TO + 1); len < L; len += 255) {
          const edge = MIN_MATCH + 15 + 255 * Math.ceil((len - MIN_MATCH - 15) / 255) - 1;
          if (edge > lo && edge < L) tryLen(edge);
        }
        tryLen(L);
      }
      lo = L + 1;
    }
  }

  // walk back to recover the sequences
  const steps = [];
  for (let j = n; j > 0; ) {
    const len = fromLen[j];
    if (len) {
      steps.push([j - len, len, fromOff[j]]);
      j -= len;
    } else {
      j--;
    }
  }
  steps.reverse();
  let o = 0;
  let anchor = 0;
  for (const [start, len, off] of steps) {
    o = writeToken(out, o, src, anchor, start, len, off);
    anchor = start + len;
  }
  o = writeToken(out, o, src, anchor, n, 0, 0);
  return out.subarray(0, o);
}

// Fast compressor: one hash probe per position and greedy matches (as LZ4's default level).
// Larger output than compress(), many times faster; for blocks that need not fit an old slot.
const FAST_HASH_LOG = 16;
function compressFast(src) {
  const n = src.length;
  const out = Buffer.alloc(n + Math.ceil(n / 255) + 16);
  if (n < MF_LIMIT + 1) return out.subarray(0, writeToken(out, 0, src, 0, n, 0, 0));
  const table = new Int32Array(1 << FAST_HASH_LOG).fill(-1);
  const limit = n - MF_LIMIT;
  const matchLimit = n - LAST_LITERALS;
  let o = 0;
  let anchor = 0;
  let p = 0;
  while (p < limit) {
    const v = src.readUInt32LE(p);
    const h = Math.imul(v, 2654435761) >>> (32 - FAST_HASH_LOG);
    const cand = table[h];
    table[h] = p;
    if (cand < 0 || p - cand > MAX_OFFSET || src.readUInt32LE(cand) !== v) {
      p++;
      continue;
    }
    let len = 4;
    while (p + len < matchLimit && src[cand + len] === src[p + len]) len++;
    o = writeToken(out, o, src, anchor, p, len, p - cand);
    // index a position near the match's end, as LZ4 does, so the next match is found
    const q = p + len - 2;
    if (q < limit) table[Math.imul(src.readUInt32LE(q), 2654435761) >>> (32 - FAST_HASH_LOG)] = q;
    p += len;
    anchor = p;
  }
  o = writeToken(out, o, src, anchor, n, 0, 0);
  return out.subarray(0, o);
}

function writeToken(out, o, src, litStart, litEnd, matchLen, offset) {
  const lit = litEnd - litStart;
  const tokenPos = o++;
  let token = (lit >= 15 ? 15 : lit) << 4;
  if (lit >= 15) o = writeLen(out, o, lit - 15);
  src.copy(out, o, litStart, litEnd);
  o += lit;
  if (matchLen) {
    out[o++] = offset & 255;
    out[o++] = offset >>> 8;
    const m = matchLen - MIN_MATCH;
    token |= m >= 15 ? 15 : m;
    if (m >= 15) o = writeLen(out, o, m - 15);
  }
  out[tokenPos] = token;
  return o;
}

module.exports = { decompress, compress, compressFast };
