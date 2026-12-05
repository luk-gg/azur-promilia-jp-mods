'use strict';
// Texture decoding for the Reskinner's previews: BC7 (25, the game's character textures), DXT1
// (10), DXT5 (12), RGB24 (3), RGBA32 (4), ARGB32 (5) and Alpha8 (1); a mip level small enough for
// a preview is decoded and written as a PNG. Rows stay in Unity's order (bottom row first), so
// Unity's texture coordinates can be used as they are.
// BC7 follows the format specification (Khronos Data Format, BPTC); its partition tables were
// read back from a reference decoder (one digit per pixel: the pixel's subset).
const zlib = require('zlib');

const P2 = '0011001100110011000100010001000101110111011101110001001100110111000000010001001100110111011111110001001101111111000000010011011100000000000100110011011111111111000000010111111100000000000101110001011111111111000000001111111100001111111111110000000000001111000010001110111101110001000000000000000010001110011100110001000000110001000000000000100011001110000000001000110001110011001100010011000100010000000010001000110001100110011001100011011001101100000101111110100000001111111100000111000110001110001110011001110001010101010101010000111100001111010110100101101000110011110011000011110000111100010101011010101001101001011010010101101010100101011100111100111000010011110010000011001001001100001110111101110001101001100101100011110011000011011001101001100100000110011000000100111001000000001001110010000000000010011100100000010011100100011011001001001100110110110010010110001110011100001110011100011001101100110010010110001100111001011111101000000100011000111001110000111100110011001100111111000000100010111011100100010001110111';
const P3 = '0011001102212222000100112211222100002001221122110222002200110111000000001122112200110011002200220022002211111111001100112211221100000000111122220000111111112222000011112222222200120012001200120112011201120112012201220122012200110112112212220011200122002220000100110112112201110011200122000000112211221122002200220022111101110111022202220001000122212221000000110122012200001100221022100122012200110000001200121122222201101221122101100000011012211221002211021102002201100110200222220011012201220011000020002211222100000002112212220222002200120011001100120022022201200120012001200000111122220000012012012012012001202012120101200011220011220011001111222200001101010101222222220000000021212121002211220022112200220011002200110220122102201221010122222222010100002121212121210101010101012222022201110222011100021112000211120000211221122112022201110111022200021112111200020110011001102222000000002112211201100110222222220022001100110022002211221122002200000000000021120002000100020001022212220222122201012222222222220111201122012220';
const A2 = [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2,
  15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2, 2, 15, 15, 15, 15, 15, 2, 2, 15];
const A3a = [3, 3, 15, 15, 8, 3, 15, 15, 8, 8, 6, 6, 6, 5, 3, 3, 3, 3, 8, 15, 3, 3, 6, 10, 5, 8, 8, 6, 8, 5, 15, 15,
  8, 15, 3, 5, 6, 10, 8, 15, 15, 3, 15, 5, 15, 15, 15, 15, 3, 15, 5, 5, 5, 8, 5, 10, 5, 10, 8, 13, 15, 12, 3, 3];
const A3b = [15, 8, 8, 3, 15, 15, 3, 8, 15, 15, 15, 15, 15, 15, 15, 8, 15, 8, 15, 3, 15, 8, 15, 8, 3, 15, 6, 10, 15, 15, 10, 8,
  15, 3, 15, 10, 10, 8, 9, 10, 6, 15, 8, 15, 3, 6, 6, 8, 15, 3, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 3, 15, 15, 8];
const W = { 2: [0, 21, 43, 64], 3: [0, 9, 18, 27, 37, 46, 55, 64], 4: [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64] };
// subsets, partition bits, rotation bits, index selection bits, colour bits, alpha bits,
// per-endpoint p-bits, shared p-bits, index bits, second index bits
const MODES = [
  [3, 4, 0, 0, 4, 0, 1, 0, 3, 0], [2, 6, 0, 0, 6, 0, 0, 1, 3, 0], [3, 6, 0, 0, 5, 0, 0, 0, 2, 0], [2, 6, 0, 0, 7, 0, 1, 0, 2, 0],
  [1, 0, 2, 1, 5, 6, 0, 0, 2, 3], [1, 0, 2, 0, 7, 8, 0, 0, 2, 2], [1, 0, 0, 0, 7, 7, 1, 0, 4, 0], [2, 6, 0, 0, 5, 5, 1, 0, 2, 0],
];

/** One 16-byte BC7 block into out (RGBA of a w x h image, the block's corner at x0, y0). */
function bc7Block(src, at, out, w, h, x0, y0) {
  // the 128 bits as four 32-bit words, read least significant bit first
  const words = [src.readUInt32LE(at), src.readUInt32LE(at + 4), src.readUInt32LE(at + 8), src.readUInt32LE(at + 12)];
  let pos = 0;
  const bits = (n) => {
    let v = 0;
    for (let i = 0; i < n; i++, pos++) v |= ((words[pos >> 5] >>> (pos & 31)) & 1) << i;
    return v;
  };
  let mode = 0;
  while (mode < 8 && !bits(1)) mode++;
  const put = (k, r, g, b, a) => {
    const x = x0 + (k & 3);
    const y = y0 + (k >> 2);
    if (x >= w || y >= h) return;
    const o = (y * w + x) * 4;
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    out[o + 3] = a;
  };
  if (mode === 8) {
    for (let k = 0; k < 16; k++) put(k, 0, 0, 0, 0);
    return;
  }
  const [ns, pb, rb, isb, cb, ab, epb, spb, ib, ib2] = MODES[mode];
  const part = bits(pb);
  const rot = bits(rb);
  const sel = bits(isb);
  const ep = [];
  for (let i = 0; i < ns * 2; i++) ep.push([0, 0, 0, 255]);
  for (let c = 0; c < 3; c++) for (let i = 0; i < ns * 2; i++) ep[i][c] = bits(cb);
  if (ab) for (let i = 0; i < ns * 2; i++) ep[i][3] = bits(ab);
  const pbits = [];
  if (epb) for (let i = 0; i < ns * 2; i++) pbits.push(bits(1));
  if (spb) {
    for (let s = 0; s < ns; s++) {
      const p = bits(1);
      pbits[s * 2] = p;
      pbits[s * 2 + 1] = p;
    }
  }
  const expand = (v, n) => {
    v <<= 8 - n;
    return (v | (v >> n)) & 255;
  };
  for (let i = 0; i < ns * 2; i++) {
    for (let c = 0; c < 4; c++) {
      if (c === 3 && !ab) continue;
      const n = c === 3 ? ab : cb;
      ep[i][c] = pbits.length ? expand((ep[i][c] << 1) | pbits[i], n + 1) : expand(ep[i][c], n);
    }
  }
  const subset = (k) => (ns === 2 ? +P2[part * 16 + k] : ns === 3 ? +P3[part * 16 + k] : 0);
  const anchor = (k) => k === 0 || (ns === 2 && k === A2[part]) || (ns === 3 && (k === A3a[part] || k === A3b[part]));
  const idx = [];
  for (let k = 0; k < 16; k++) idx.push(bits(anchor(k) ? ib - 1 : ib));
  const idx2 = [];
  if (ib2) for (let k = 0; k < 16; k++) idx2.push(bits(k === 0 ? ib2 - 1 : ib2));
  const lerp = (a, b, wt) => ((64 - wt) * a + wt * b + 32) >> 6;
  for (let k = 0; k < 16; k++) {
    const s = subset(k);
    const e0 = ep[s * 2];
    const e1 = ep[s * 2 + 1];
    let ci = idx[k];
    let cbits = ib;
    let ai = idx[k];
    let abits = ib;
    if (ib2) {
      if (sel) [ci, cbits, ai, abits] = [idx2[k], ib2, idx[k], ib];
      else [ai, abits] = [idx2[k], ib2];
    }
    const wc = W[cbits][ci];
    const wa = W[abits][ai];
    let px = [lerp(e0[0], e1[0], wc), lerp(e0[1], e1[1], wc), lerp(e0[2], e1[2], wc), lerp(e0[3], e1[3], wa)];
    if (rot === 1) px = [px[3], px[1], px[2], px[0]];
    else if (rot === 2) px = [px[0], px[3], px[2], px[1]];
    else if (rot === 3) px = [px[0], px[1], px[3], px[2]];
    put(k, px[0], px[1], px[2], px[3]);
  }
}

function rgb565(c) {
  return [((c >> 11) & 31) * 255 / 31, ((c >> 5) & 63) * 255 / 63, (c & 31) * 255 / 31];
}

function dxtBlock(src, at, out, w, h, x0, y0, dxt5) {
  const alpha = new Array(16).fill(255);
  let c = at;
  if (dxt5) {
    const a0 = src[at];
    const a1 = src[at + 1];
    const pal = [a0, a1];
    if (a0 > a1) for (let k = 1; k < 7; k++) pal.push(((7 - k) * a0 + k * a1) / 7);
    else {
      for (let k = 1; k < 5; k++) pal.push(((5 - k) * a0 + k * a1) / 5);
      pal.push(0, 255);
    }
    let bits = src.readUInt32LE(at + 2) + src.readUInt16LE(at + 6) * 4294967296;
    for (let k = 0; k < 16; k++) {
      alpha[k] = pal[bits % 8];
      bits = Math.floor(bits / 8);
    }
    c = at + 8;
  }
  const c0 = src.readUInt16LE(c);
  const c1 = src.readUInt16LE(c + 2);
  const p0 = rgb565(c0);
  const p1 = rgb565(c1);
  const cols = [p0, p1];
  if (dxt5 || c0 > c1) cols.push(p0.map((x, i) => (2 * x + p1[i]) / 3), p0.map((x, i) => (x + 2 * p1[i]) / 3));
  else cols.push(p0.map((x, i) => (x + p1[i]) / 2), [0, 0, 0]);
  const idx = src.readUInt32LE(c + 4);
  for (let k = 0; k < 16; k++) {
    const x = x0 + (k & 3);
    const y = y0 + (k >> 2);
    if (x >= w || y >= h) continue;
    const ci = (idx >> (2 * k)) & 3;
    const o = (y * w + x) * 4;
    out[o] = cols[ci][0];
    out[o + 1] = cols[ci][1];
    out[o + 2] = cols[ci][2];
    out[o + 3] = !dxt5 && c0 <= c1 && ci === 3 ? 0 : alpha[k];
  }
}

// ---- Crunch (format 28, DXT1 crunched): the file is unpacked to plain DXT1 blocks. This follows
// Unity's crunch (its crn_decomp.h): canonical Huffman codes, a palette of endpoint pairs and one
// of selectors, and per level each block's endpoints by reference (new, left or above) and its
// selectors by palette index.

/** Bits MSB first, zeros past the end. */
function crnBits(buf, start, end) {
  let p = start * 8;
  const bit = () => {
    const i = p >> 3;
    const v = i < end ? (buf[i] >> (7 - (p & 7))) & 1 : 0;
    p++;
    return v;
  };
  const bits = (n) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 2 + bit();
    return v;
  };
  return { bit, bits };
}

/** A decoder for the canonical code with these code lengths (one per symbol). */
function crnHuffman(sizes) {
  const count = new Array(17).fill(0);
  for (const s of sizes) count[s]++;
  count[0] = 0;
  const first = [];
  const offset = [];
  let code = 0;
  let off = 0;
  for (let n = 1; n <= 16; n++) {
    first[n] = code;
    offset[n] = off;
    off += count[n];
    code = (code + count[n]) << 1;
  }
  const order = [];
  for (let n = 1; n <= 16; n++) sizes.forEach((s, i) => s === n && order.push(i));
  return (r) => {
    let c = 0;
    for (let n = 1; n <= 16; n++) {
      c = c * 2 + r.bit();
      if (c - first[n] < count[n]) return order[offset[n] + c - first[n]];
    }
    throw new Error('Crunch: bad Huffman code');
  };
}

const CRN_LENGTH_ORDER = [17, 18, 19, 20, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15, 16];

/** A Huffman model as crunch sends it: code lengths, themselves coded. */
function crnModel(r) {
  const total = r.bits(14);
  if (!total) return null;
  const lengths = new Array(21).fill(0);
  const n = r.bits(5);
  for (let i = 0; i < n; i++) lengths[CRN_LENGTH_ORDER[i]] = r.bits(3);
  const lengthCode = crnHuffman(lengths);
  const sizes = new Array(total).fill(0);
  let at = 0;
  while (at < total) {
    const c = lengthCode(r);
    if (c <= 16) sizes[at++] = c;
    else if (c === 17) at += r.bits(3) + 3;
    else if (c === 18) at += r.bits(7) + 11;
    else {
      const len = c === 19 ? r.bits(2) + 3 : r.bits(6) + 7;
      for (let i = 0; i < len; i++) sizes[at + i] = sizes[at - 1];
      at += len;
    }
  }
  if (at !== total) throw new Error('Crunch: bad code lengths');
  return crnHuffman(sizes);
}

/** Mip level `level` of a crunched DXT1 texture, as plain DXT1 blocks (null for other kinds). */
function crunchToDxt1(buf, level = 0) {
  if (buf.length < 74 || buf.readUInt16BE(0) !== 0x4878) return null;
  const u24 = (o) => buf.readUIntBE(o, 3);
  const width = buf.readUInt16BE(12);
  const height = buf.readUInt16BE(14);
  const levels = buf[16];
  const faces = buf[17];
  const format = buf[18];
  if (format !== 0 || faces !== 1 || level >= levels) return null; // DXT1, one face
  const pal = (o) => ({ ofs: u24(o), size: u24(o + 3), num: buf.readUInt16BE(o + 6) });
  const endpointsP = pal(33);
  const selectorsP = pal(41);
  const tablesSize = buf.readUInt16BE(65);
  const tablesOfs = u24(67);
  const levelOfs = (i) => buf.readUInt32BE(70 + 4 * i);

  let r = crnBits(buf, tablesOfs, tablesOfs + tablesSize);
  const refCode = crnModel(r);
  const endpointDelta = crnModel(r);
  const selectorCode = crnModel(r);

  r = crnBits(buf, endpointsP.ofs, endpointsP.ofs + endpointsP.size);
  const d5 = crnModel(r);
  const d6 = crnModel(r);
  const endpoints = new Uint32Array(endpointsP.num);
  let a = 0, b = 0, c = 0, d = 0, e = 0, f = 0;
  for (let i = 0; i < endpointsP.num; i++) {
    a = (a + d5(r)) & 31;
    b = (b + d6(r)) & 63;
    c = (c + d5(r)) & 31;
    d = (d + d5(r)) & 31;
    e = (e + d6(r)) & 63;
    f = (f + d5(r)) & 31;
    endpoints[i] = (c | (b << 5) | (a << 11) | (f << 16) | (e << 21) | (d << 27)) >>> 0;
  }

  r = crnBits(buf, selectorsP.ofs, selectorsP.ofs + selectorsP.size);
  const sm = crnModel(r);
  const selectors = new Uint32Array(selectorsP.num);
  let s = 0;
  for (let i = 0; i < selectorsP.num; i++) {
    for (let j = 0; j < 32; j += 4) s = (s ^ (sm(r) << j)) >>> 0;
    // linear order (0..3 from the first colour to the second) to DXT1's (0, 1 the ends)
    selectors[i] = ((((s ^ (s << 1)) & 0xaaaaaaaa) | ((s >>> 1) & 0x55555555)) >>> 0);
  }

  const w = Math.max(1, width >> level);
  const h = Math.max(1, height >> level);
  const bw = (w + 3) >> 2;
  const bh = (h + 3) >> 2;
  const start = levelOfs(level);
  const end = level + 1 < levels ? levelOfs(level + 1) : buf.length;
  r = crnBits(buf, start, end);
  const out = Buffer.alloc(bw * bh * 8);
  const W2 = (bw + 1) & ~1;
  const H2 = (bh + 1) & ~1;
  const aboveRef = new Uint8Array(W2);
  const aboveIdx = new Uint32Array(W2);
  let idx = 0;
  let group = 0;
  for (let y = 0; y < H2; y++) {
    for (let x = 0; x < W2; x++) {
      if (!(y & 1) && !(x & 1)) group = refCode(r);
      let ref;
      if (y & 1) ref = aboveRef[x];
      else {
        ref = group & 3;
        group >>= 2;
        aboveRef[x] = group & 3;
        group >>= 2;
      }
      if (ref === 0) {
        idx += endpointDelta(r);
        if (idx >= endpoints.length) idx -= endpoints.length;
        aboveIdx[x] = idx;
      } else if (ref === 1) aboveIdx[x] = idx;
      else idx = aboveIdx[x];
      const sel = selectorCode(r);
      if (x < bw && y < bh) {
        const o = (y * bw + x) * 8;
        out.writeUInt32LE(endpoints[idx], o);
        out.writeUInt32LE(selectors[sel], o + 4);
      }
    }
  }
  return { data: out, w, h };
}

const BLOCK = { 10: 8, 12: 16, 25: 16 };
const PIXEL = { 1: 1, 3: 3, 4: 4, 5: 4 };

/** Bytes of one mip level. */
function levelSize(format, w, h) {
  if (BLOCK[format]) return Math.ceil(w / 4) * Math.ceil(h / 4) * BLOCK[format];
  return w * h * PIXEL[format];
}

/** RGBA of mip level `level` of a texture: { rgba, w, h }, or null for an unknown format. */
function decode(format, data, width, height, level = 0) {
  if (format === 28) {
    const t = crunchToDxt1(Buffer.from(data.buffer, data.byteOffset, data.length), level);
    return t && decode(10, t.data, t.w, t.h);
  }
  if (!BLOCK[format] && !PIXEL[format]) return null;
  let at = 0;
  let w = width;
  let h = height;
  for (let l = 0; l < level; l++) {
    at += levelSize(format, w, h);
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
  }
  if (at + levelSize(format, w, h) > data.length) return null;
  const out = Buffer.alloc(w * h * 4);
  if (BLOCK[format]) {
    const bw = Math.ceil(w / 4);
    const bh = Math.ceil(h / 4);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        const b = at + (by * bw + bx) * BLOCK[format];
        if (format === 25) bc7Block(data, b, out, w, h, bx * 4, by * 4);
        else dxtBlock(data, b, out, w, h, bx * 4, by * 4, format === 12);
      }
    }
  } else {
    const n = PIXEL[format];
    for (let i = 0; i < w * h; i++) {
      const s = at + i * n;
      const o = i * 4;
      if (format === 1) {
        out.fill(255, o, o + 3);
        out[o + 3] = data[s];
      } else if (format === 5) {
        out[o] = data[s + 1];
        out[o + 1] = data[s + 2];
        out[o + 2] = data[s + 3];
        out[o + 3] = data[s];
      } else {
        out[o] = data[s];
        out[o + 1] = data[s + 1];
        out[o + 2] = data[s + 2];
        out[o + 3] = n === 4 ? data[s + 3] : 255;
      }
    }
  }
  return { rgba: out, w, h };
}

/** The first mip level no larger than `max` pixels on its longest side. */
function previewLevel(width, height, mips, max) {
  let level = 0;
  while (level < (mips || 1) - 1 && Math.max(width >> level, height >> level) > max) level++;
  return level;
}

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return (buf) => {
    let c = -1;
    for (let i = 0; i < buf.length; i++) c = t[(c ^ buf[i]) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
})();

function png({ rgba, w, h }) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(CRC(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 3 })), chunk('IEND', Buffer.alloc(0))]);
}

module.exports = { decode, previewLevel, levelSize, png, bc7Block };
