
'use strict';
// Read the numeric and Unicode NumPy arrays saved by Studio's Blender export.
const fs = require('fs');
const zlib = require('zlib');

function npy(raw) {
  if (raw[0] !== 0x93 || raw.toString('ascii', 1, 6) !== 'NUMPY' || ![1, 2, 3].includes(raw[6])) {
    throw new Error('Invalid NPY entry.');
  }
  const wide = raw[6] !== 1;
  const start = wide ? 12 : 10;
  const end = start + (wide ? raw.readUInt32LE(8) : raw.readUInt16LE(8));
  const header = raw.toString('utf8', start, end);
  const dtype = /'descr':\s*'([<|])([fiuUS])(\d+)'/.exec(header);
  const dims = /'shape':\s*\(([^)]*)\)/.exec(header);
  if (!dtype || !dims || !/'fortran_order':\s*False/.test(header)) throw new Error('Unsupported NPY layout.');
  const shape = dims[1].split(',').filter((x) => x.trim()).map(Number);
  const count = shape.reduce((size, d) => size * d, 1);
  const width = Number(dtype[3]) * (dtype[2] === 'U' ? 4 : 1);
  if (!shape.every((d) => Number.isSafeInteger(d) && d >= 0) || count * width !== raw.length - end) {
    throw new Error('Invalid NPY array length.');
  }
  if (dtype[2] === 'S') {
    const data = Array.from({ length: count }, (_, i) =>
      raw.toString('utf8', end + i * width, end + (i + 1) * width).replace(/\0+$/, ''));
    return { shape, kind: 'S', data };
  }
  if (dtype[2] === 'U') {
    const data = new Array(count);
    for (let i = 0; i < count; i++) {
      let value = '';
      for (let p = end + i * width; p < end + (i + 1) * width; p += 4) {
        const code = raw.readUInt32LE(p);
        if (code) value += String.fromCodePoint(code);
      }
      data[i] = value;
    }
    return { shape, kind: dtype[2], data };
  }
  const read = { f4: 'readFloatLE', f8: 'readDoubleLE', i1: 'readInt8', u1: 'readUInt8',
    i2: 'readInt16LE', u2: 'readUInt16LE', i4: 'readInt32LE', u4: 'readUInt32LE',
    i8: 'readBigInt64LE', u8: 'readBigUInt64LE' }[dtype[2] + dtype[3]];
  if (!read) throw new Error('Unsupported NPY number type.');
  const data = new Float64Array(count);
  for (let i = 0; i < count; i++) data[i] = Number(raw[read](end + i * width));
  return { shape, kind: dtype[2], data };
}

function load(file) {
  const zip = fs.readFileSync(file);
  let end = zip.length - 22;
  while (end >= Math.max(0, zip.length - 65557) && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < Math.max(0, zip.length - 65557)) throw new Error('Invalid NPZ archive.');
  const result = Object.create(null);
  let entry = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    if (zip.readUInt32LE(entry) !== 0x02014b50) throw new Error('Invalid NPZ directory.');
    const method = zip.readUInt16LE(entry + 10);
    const size = zip.readUInt32LE(entry + 20);
    const length = zip.readUInt16LE(entry + 28);
    const file = zip.toString('utf8', entry + 46, entry + 46 + length);
    const local = zip.readUInt32LE(entry + 42);
    if (zip.readUInt32LE(local) !== 0x04034b50 || ![0, 8].includes(method)) throw new Error('Unsupported NPZ entry.');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    if (file.endsWith('.npy')) result[file.slice(0, -4)] = npy(method === 8 ? zlib.inflateRawSync(data) : data);
    entry += 46 + length + zip.readUInt16LE(entry + 30) + zip.readUInt16LE(entry + 32);
  }
  return result;
}

module.exports = { load };
