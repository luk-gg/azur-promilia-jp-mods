'use strict';
// Read and write the game's encrypted UnityFS bundles ("UnityCN").
//
// Ported from ph1-st/ap-mod-launcher (src/ap_modding/unitycn.py, MIT licence). The block cipher
// is a nibble substitution applied only to LZ4 control bytes (tokens, length bytes, match
// offsets); the key and signature below were published in aruraune's research notes.
const crypto = require('crypto');
const lz4 = require('./lz4');

const BUNDLE_KEY = Buffer.from('z4l23bh5#35h&321', 'latin1');
const SIGNATURE = Buffer.from('#$manjuuunity*!@', 'latin1');
const ENCRYPTED_BLOCK = 0x100;
const COMPRESSION_MASK = 0x3f;
const CHUNK = 0x20000;

function ecbXor(key16, data16) {
  const c = crypto.createCipheriv('aes-128-ecb', BUNDLE_KEY, null);
  c.setAutoPadding(false);
  const mask = c.update(key16);
  const out = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) out[i] = data16[i] ^ mask[i];
  return out;
}

function makeCipher(cnBlob) {
  // cnBlob: u32 unknown, (16 data, 16 key, 1 pad), (16 signature data, 16 signature key, 1 pad)
  const data = cnBlob.subarray(4, 20);
  const key = cnBlob.subarray(20, 36);
  const sigData = cnBlob.subarray(37, 53);
  const sigKey = cnBlob.subarray(53, 69);
  if (!ecbXor(sigKey, sigData).equals(SIGNATURE)) throw new Error("The bundle key does not match this bundle's signature.");
  const plain = ecbXor(key, data);
  const nib = [];
  for (const b of plain) nib.push(b >> 4, b & 15);
  const index = nib.slice(0, 16);
  const sub = [];
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) sub.push(nib[16 + i * 4 + j]);
  if ([...index].sort((a, b) => a - b).join() !== [...Array(16).keys()].join()) {
    throw new Error('Bundle substitution table is not a permutation.');
  }
  const inverse = new Array(16);
  index.forEach((v, i) => (inverse[v] = i));
  const shift = (i) => sub[((i >> 2) & 3) + 4] + sub[i & 3] + sub[((i >> 4) & 3) + 8] + sub[((i & 0xff) >> 6) + 12];
  const dec = (c, i) => {
    const b = shift(i);
    return ((index[c & 15] - b) & 15) | (((index[c >> 4] - b) & 15) << 4);
  };
  const enc = (p, i) => {
    const b = shift(i);
    return inverse[((p & 15) + b) & 15] | (inverse[((p >> 4) + b) & 15] << 4);
  };
  const walk = (data, blockIndex, encrypt) => {
    const n = data.length;
    let offset = 0;
    let idx = blockIndex;
    while (offset < n) {
      let i = idx;
      let pos = offset;
      const step = () => {
        let plainByte;
        if (encrypt) {
          plainByte = data[pos];
          data[pos] = enc(plainByte, i);
        } else {
          data[pos] = dec(data[pos], i);
          plainByte = data[pos];
        }
        pos++;
        i++;
        return plainByte;
      };
      const token = step();
      let literal = token >> 4;
      if (literal === 15) {
        let b = 255;
        while (b === 255) {
          b = step();
          literal += b;
        }
      }
      pos += literal;
      if (pos < n) {
        step();
        step();
        if ((token & 15) === 15) {
          let b = 255;
          while (b === 255) b = step();
        }
      }
      offset = pos;
      idx++;
    }
    return data;
  };
  return {
    decrypt: (block, i) => walk(Buffer.from(block), i, false),
    encrypt: (block, i) => walk(Buffer.from(block), i, true),
  };
}

const align = (p, n = 16) => Math.ceil(p / n) * n;

function cstr(buf, pos) {
  const end = buf.indexOf(0, pos);
  if (end < 0) throw new Error('Unterminated string in bundle.');
  return [buf.toString('latin1', pos, end), end + 1];
}

function parse(buf) {
  let p;
  let signature;
  [signature, p] = cstr(buf, 0);
  if (signature !== 'UnityFS') throw new Error('Not a UnityFS bundle.');
  const version = buf.readUInt32BE(p);
  p += 4;
  let player;
  let engine;
  [player, p] = cstr(buf, p);
  [engine, p] = cstr(buf, p);
  const total = Number(buf.readBigInt64BE(p));
  const infoCSize = buf.readUInt32BE(p + 8);
  const infoUSize = buf.readUInt32BE(p + 12);
  const flags = buf.readUInt32BE(p + 16);
  p += 20;
  if (total !== buf.length) throw new Error(`Bundle size field ${total} does not match ${buf.length} bytes.`);
  if (flags & 0x80) throw new Error('Bundles with block info at the end are not supported.');
  if (!(flags & 0x400)) throw new Error('Bundle is not UnityCN encrypted (unexpected for this game).');
  const cnBlob = Buffer.from(buf.subarray(p, p + 70));
  p = align(p + 70);
  let info = buf.subarray(p, p + infoCSize);
  p += infoCSize;
  const infoComp = flags & COMPRESSION_MASK;
  if (infoComp === 2 || infoComp === 3) info = lz4.decompress(info, infoUSize);
  else if (infoComp !== 0) throw new Error('Unsupported bundle info compression.');
  let q = 16;
  const blockCount = info.readInt32BE(q);
  q += 4;
  const blocks = [];
  for (let k = 0; k < blockCount; k++) {
    blocks.push({ usize: info.readUInt32BE(q), csize: info.readUInt32BE(q + 4), flags: info.readUInt16BE(q + 8) });
    q += 10;
  }
  const nodeCount = info.readInt32BE(q);
  q += 4;
  const nodes = [];
  for (let k = 0; k < nodeCount; k++) {
    const offset = Number(info.readBigInt64BE(q));
    const size = Number(info.readBigInt64BE(q + 8));
    const nflags = info.readUInt32BE(q + 16);
    q += 20;
    let path;
    [path, q] = cstr(info, q);
    nodes.push({ offset, size, flags: nflags, path });
  }
  if (flags & 0x200) p = align(p);
  const raw = [];
  for (const b of blocks) {
    raw.push(buf.subarray(p, p + b.csize));
    p += b.csize;
  }
  if (p !== buf.length) throw new Error(`Unexpected ${buf.length - p} bytes after the bundle's blocks.`);
  return { signature, version, player, engine, flags, cnBlob, blocks, nodes, raw };
}

function payload(bundle, cipher) {
  return Buffer.concat(
    bundle.blocks.map((b, i) => {
      const comp = b.flags & COMPRESSION_MASK;
      let data = bundle.raw[i];
      if (b.flags & ENCRYPTED_BLOCK && comp) data = cipher.decrypt(data, i);
      if (comp === 2 || comp === 3) return lz4.decompress(data, b.usize);
      if (comp !== 0) throw new Error('Unsupported block compression.');
      return data;
    }),
  );
}

/**
 * A new bundle with the template's header and key blob, holding `files` [{ path, flags, data }].
 * Blocks whose content is unchanged from `templatePayload` keep the template's stored bytes.
 * { fast: true } compresses changed blocks with the fast LZ4 compressor (larger, much quicker),
 * for a bundle that need not fit back into its old slot.
 */
function build(template, cipher, files, templatePayload = null, { fast = false } = {}) {
  const pack = fast ? lz4.compressFast : lz4.compress;
  const parts = [];
  const nodes = [];
  let size = 0;
  for (const f of files) {
    nodes.push({ offset: size, size: f.data.length, flags: f.flags, path: f.path });
    parts.push(f.data);
    size += f.data.length;
  }
  const data = Buffer.concat(parts);
  const blockFlags = template.blocks.length ? template.blocks[0].flags : ENCRYPTED_BLOCK | 3;
  const comp = blockFlags & COMPRESSION_MASK;
  const blocks = [];
  const raw = [];
  let templateStart = 0;
  const templateAt = template.blocks.map((b) => {
    const s = templateStart;
    templateStart += b.usize;
    return s;
  });
  for (let start = 0, i = 0; start < data.length; start += CHUNK, i++) {
    const chunk = data.subarray(start, start + CHUNK);
    const tb = template.blocks[i];
    if (templatePayload && tb && templateAt[i] === start && tb.usize === chunk.length && templatePayload.subarray(start, start + chunk.length).equals(chunk)) {
      blocks.push({ ...tb });
      raw.push(Buffer.from(template.raw[i]));
      continue;
    }
    const packed = comp === 2 || comp === 3 ? pack(chunk) : null;
    if (packed && packed.length < chunk.length) {
      blocks.push({ usize: chunk.length, csize: packed.length, flags: blockFlags });
      raw.push(blockFlags & ENCRYPTED_BLOCK ? cipher.encrypt(packed, i) : packed);
    } else {
      blocks.push({ usize: chunk.length, csize: chunk.length, flags: blockFlags & ~(COMPRESSION_MASK | ENCRYPTED_BLOCK) });
      raw.push(Buffer.from(chunk));
    }
  }
  const infoParts = [Buffer.alloc(16)];
  const u32 = (v) => {
    const b = Buffer.alloc(4);
    b.writeInt32BE(v);
    return b;
  };
  infoParts.push(u32(blocks.length));
  for (const b of blocks) {
    const r = Buffer.alloc(10);
    r.writeUInt32BE(b.usize, 0);
    r.writeUInt32BE(b.csize, 4);
    r.writeUInt16BE(b.flags, 8);
    infoParts.push(r);
  }
  infoParts.push(u32(nodes.length));
  for (const n of nodes) {
    const r = Buffer.alloc(20);
    r.writeBigInt64BE(BigInt(n.offset), 0);
    r.writeBigInt64BE(BigInt(n.size), 8);
    r.writeUInt32BE(n.flags, 16);
    infoParts.push(r, Buffer.from(n.path + '\0', 'latin1'));
  }
  const info = Buffer.concat(infoParts);
  const infoComp = template.flags & COMPRESSION_MASK;
  const packedInfo = infoComp === 2 || infoComp === 3 ? lz4.compress(info) : info;

  const head = [Buffer.from(template.signature + '\0', 'latin1')];
  const ver = Buffer.alloc(4);
  ver.writeUInt32BE(template.version);
  head.push(ver, Buffer.from(template.player + '\0' + template.engine + '\0', 'latin1'));
  const fixed = Buffer.alloc(20);
  fixed.writeUInt32BE(packedInfo.length, 8);
  fixed.writeUInt32BE(info.length, 12);
  fixed.writeUInt32BE(template.flags, 16);
  head.push(fixed, template.cnBlob);
  let headBuf = Buffer.concat(head);
  const sizePos = headBuf.length - template.cnBlob.length - 20;
  headBuf = Buffer.concat([headBuf, Buffer.alloc(align(headBuf.length) - headBuf.length), packedInfo]);
  if (template.flags & 0x200) headBuf = Buffer.concat([headBuf, Buffer.alloc(align(headBuf.length) - headBuf.length)]);
  const out = Buffer.concat([headBuf, ...raw]);
  out.writeBigInt64BE(BigInt(out.length), sizePos);
  return out;
}

module.exports = { makeCipher, parse, payload, build };
