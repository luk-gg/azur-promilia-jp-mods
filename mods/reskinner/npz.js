'use strict';
// NumPy .npz files (a zip of .npy arrays), written without NumPy, for the AP editor's data
// (motions and preview bindings, read in Blender with numpy.load(allow_pickle=False)).
//   npz({ name: value, ... }) -> Buffer
// value: { dtype: '<f8' | '<f4' | '<i8' | '<u2', shape: [..], data: TypedArray } for numbers,
//        { strings: [..], shape: [] | [n] } for text (numpy '<U' arrays),
//        or a plain number (a 0-d float64) / string (a 0-d '<U').
const zlib = require('zlib');

const TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};

/** One .npy file (format version 1.0). */
function npy(value) {
  let descr;
  let shape;
  let body;
  if (typeof value === 'number') value = { dtype: '<f8', shape: [], data: Float64Array.of(value) };
  if (typeof value === 'string') value = { strings: [value], shape: [] };
  if (value.strings) {
    const width = Math.max(1, ...value.strings.map((s) => [...s].length));
    descr = `<U${width}`;
    shape = value.shape || [value.strings.length];
    body = Buffer.alloc(4 * width * value.strings.length);
    value.strings.forEach((s, i) => {
      [...s].forEach((ch, k) => body.writeUInt32LE(ch.codePointAt(0), 4 * (i * width + k)));
    });
  } else {
    descr = value.dtype;
    shape = value.shape;
    body = Buffer.from(value.data.buffer, value.data.byteOffset, value.data.byteLength);
  }
  const dims = shape.length === 1 ? `(${shape[0]},)` : `(${shape.join(', ')})`;
  let header = `{'descr': '${descr}', 'fortran_order': False, 'shape': ${dims}, }`;
  const total = 10 + header.length + 1;
  header += ' '.repeat((64 - (total % 64)) % 64) + '\n';
  const head = Buffer.alloc(10);
  Buffer.from([0x93]).copy(head, 0);
  head.write('NUMPY', 1, 'latin1');
  head[6] = 1;
  head[7] = 0;
  head.writeUInt16LE(header.length, 8);
  return Buffer.concat([head, Buffer.from(header, 'latin1'), body]);
}

/** The .npz (deflated zip) of named arrays. */
function npz(arrays) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, value] of Object.entries(arrays)) {
    const raw = npy(value);
    const packed = zlib.deflateRawSync(raw, { level: 6 });
    const file = Buffer.from(`${name}.npy`, 'utf8');
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // file names in UTF-8
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(0, 10); // time, date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(file.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, file, packed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8); // file names in UTF-8
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(0, 12);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(file.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, file);
    offset += 30 + file.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  const count = Object.keys(arrays).length;
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

module.exports = { npz, npy };
