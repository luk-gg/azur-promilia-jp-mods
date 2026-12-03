
'use strict';
// Vertex edits after LUK.GG Studio's modbuild.py (MIT).
const { asVec, bonePaths, hash, matFrom, transform, norm, sub, cross, dot, transfer } = require('./modbuild-math');
const SIZES = [4, 2, 1, 1, 2, 2, 1, 1, 2, 2, 4, 4];
const READ = ['readFloatLE', null, 'readUInt8', 'readInt8', 'readUInt16LE', 'readInt16LE',
  'readUInt8', 'readInt8', 'readUInt16LE', 'readInt16LE', 'readUInt32LE', 'readInt32LE'];
const WRITE = ['writeFloatLE', null, 'writeUInt8', 'writeInt8', 'writeUInt16LE', 'writeInt16LE',
  'writeUInt8', 'writeInt8', 'writeUInt16LE', 'writeInt16LE', 'writeUInt32LE', 'writeInt32LE'];

function half(v) {
  const sign = v & 0x8000 ? -1 : 1;
  const e = (v >>> 10) & 31;
  const m = v & 1023;
  return e === 31 ? (m ? NaN : sign * Infinity) : sign * (e ? (1024 + m) * 2 ** (e - 25) : m * 2 ** -24);
}

function roundEven(n) {
  const lo = Math.floor(n);
  return n - lo === 0.5 ? lo + (lo & 1) : Math.round(n);
}

function toHalf(n) {
  const sign = n < 0 || Object.is(n, -0) ? 0x8000 : 0;
  const v = Math.abs(n);
  if (v === 0) return sign;
  if (v >= 65520) return sign | 0x7c00;
  if (v < 2 ** -14) return sign | roundEven(v * 2 ** 24);
  const e = Math.floor(Math.log2(v));
  return sign | ((e + 14) * 1024 + roundEven(v * 2 ** (10 - e)));
}

class Layout {
  constructor(tree, data = tree.m_VertexData.m_DataSize) {
    this.n = tree.m_VertexData.m_VertexCount;
    this.channels = tree.m_VertexData.m_Channels;
    this.data = data;
    this.strides = [];
    this.starts = [];
    for (const c of this.channels) {
      const dim = c.dimension & 15;
      if (dim) this.strides[c.stream] = Math.max(this.strides[c.stream] || 0, c.offset + dim * SIZES[c.format]);
    }
    let p = 0;
    this.strides.forEach((stride, i) => {
      p = Math.ceil(p / 16) * 16;
      this.starts[i] = p;
      p += stride * this.n;
    });
    this.total = p;
    if (data.length < p) throw new Error('Truncated vertex data for ' + tree.m_Name);
  }

  channel(i, format = this.channels[i]?.format) {
    const c = this.channels[i];
    const dims = c ? c.dimension & 15 : 0;
    if (!dims) return null;
    const { data, n } = this;
    const stride = this.strides[c.stream];
    const start = this.starts[c.stream] + c.offset;
    const size = SIZES[format];
    const at = (r, k) => start + r * stride + k * size;
    const read = format === 1 ? (r, k) => half(data.readUInt16LE(at(r, k))) : (r, k) => data[READ[format]](at(r, k));
    const write = format === 1 ? (r, k, v) => data.writeUInt16LE(toHalf(v), at(r, k)) : (r, k, v) => data[WRITE[format]](v, at(r, k));
    return {
      dims, format, read, write,
      row(r, limit = dims) { return Array.from({ length: limit }, (_, k) => read(r, k)); },
      rows(limit = dims) { return Array.from({ length: n }, (_, r) => this.row(r, limit)); },
      set(r, v) { v.forEach((value, k) => write(r, k, value)); },
    };
  }
}

function weights(layout) {
  const ch = layout.channel(12);
  const max = { 2: 255, 4: 65535 }[ch.format];
  if (!max && ch.format !== 0 && ch.format !== 1) throw new Error('Unsupported blend-weight format.');
  return {
    dims: ch.dims,
    row(r) { return max ? ch.row(r).map((x) => x / max) : ch.row(r); },
    set(r, row) {
      if (max) {
        const sum = row.reduce((a, b) => a + b, 0);
        if (!sum) throw new Error('Compressed blend weights must have a positive sum.');
        const strongest = row.indexOf(Math.max(...row));
        row = row.map((v) => roundEven(v / sum * max));
        row[strongest] += max - row.reduce((a, b) => a + b, 0);
      }
      ch.set(r, row);
    },
  };
}

function validateSkin(tree, vertexData, fail) {
  const count = tree.m_BindPose.length;
  if (tree.m_BoneNameHashes.length !== count || tree.m_BonesAABB.length !== count) {
    fail('bindposes, bone hashes and bone bounds have different lengths');
  }
  const channels = tree.m_VertexData.m_Channels;
  if (!((channels[13]?.dimension || 0) & 15)) {
    if ((channels[12]?.dimension || 0) & 15) fail('blend weights have no bone-index channel');
    return count;
  }
  const layout = new Layout(tree, vertexData);
  const indices = layout.channel(13), blend = layout.channel(12) ? weights(layout) : null;
  if (blend && blend.dims !== indices.dims) fail('blend weight and index channels have different dimensions');
  for (let i = 0; i < layout.n; i++) {
    for (let j = 0; j < indices.dims; j++) {
      const slot = indices.read(i, j);
      if (!Number.isInteger(slot) || slot < 0 || slot >= count) {
        fail(`vertex ${i} bone index ${slot} is outside the ${count}-slot palette`);
      }
    }
    if (blend && blend.row(i).some(w => !Number.isFinite(w) || w < 0)) fail('invalid blend weight at vertex ' + i);
  }
  return count;
}

function triangles(tree) {
  const size = tree.m_IndexFormat === 0 ? 2 : 4;
  const raw = Buffer.from(tree.m_IndexBuffer);
  const read = size === 2 ? 'readUInt16LE' : 'readUInt32LE';
  const out = [];
  for (const s of tree.m_SubMeshes) {
    if (s.topology !== 0) continue;
    for (let i = 0; i < s.indexCount; i += 3) {
      const p = s.firstByte + i * size;
      out.push([raw[read](p) + s.baseVertex, raw[read](p + size) + s.baseVertex,
        raw[read](p + 2 * size) + s.baseVertex]);
    }
  }
  return out;
}

function smoothNormals(pos, tris) {
  const weld = new Map();
  const accum = pos.map((p) => {
    const key = p.map((v) => roundEven(v * 1e5)).join(',');
    if (!weld.has(key)) weld.set(key, [0, 0, 0]);
    return weld.get(key);
  });
  const faces = tris.map(([a, b, c]) => cross(sub(pos[b], pos[a]), sub(pos[c], pos[a])));
  for (let corner = 0; corner < 3; corner++) for (let i = 0; i < tris.length; i++) {
    const n = accum[tris[i][corner]];
    const f = faces[i];
    for (let k = 0; k < 3; k++) n[k] += f[k];
  }
  return accum.map((a) => {
    const length = norm(a) + 1e-12;
    return a.map((v) => v / length);
  });
}

function shape(tree, layout, src, values) {
  const channel = layout.channel(0, 0);
  const old = channel.rows(3);
  const delta = transfer(src, values, old);
  const moved = delta.reduce((n, d) => n + (norm(d) > 1e-7), 0);
  if (!moved) return 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const next = old.map((p, i) => {
    const q = p.map((v, k) => {
      const x = v + delta[i][k];
      lo[k] = Math.min(lo[k], x);
      hi[k] = Math.max(hi[k], x);
      return x;
    });
    channel.set(i, q);
    return q;
  });
  const tris = triangles(tree);
  if (tris.length) {
    const before = smoothNormals(old, tris), after = smoothNormals(next, tris);
    for (const ch of [layout.channel(1, 0), layout.channel(2, 0)]) {
      if (!ch) continue;
      for (let i = 0; i < old.length; i++) {
        const a = before[i], b = after[i];
        if (norm(sub(a, b)) <= 1e-6) continue;
        const v = ch.row(i, 3);
        const axis = cross(a, b), c = dot(a, b), kv = cross(axis, v), projection = dot(axis, v);
        ch.set(i, v.map((x, k) => x * c + kv[k] + axis[k] * projection / Math.max(1 + c, 1e-6)));
      }
    }
  }
  tree.m_LocalAABB = { m_Center: asVec(lo.map((v, k) => (v + hi[k]) / 2)),
    m_Extent: asVec(lo.map((v, k) => (hi[k] - v) / 2)) };
  return moved;
}

function refreshBoneBounds(tree, layout) {
  const indices = layout.channel(13);
  if (!indices || !layout.channel(12)) return;
  const weight = weights(layout);
  const positions = layout.channel(0, 0).rows(3);
  const binds = tree.m_BindPose.map(matFrom);
  const bounds = binds.map(() => [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]]);
  for (let i = 0; i < layout.n; i++) {
    const row = weight.row(i);
    for (let k = 0; k < row.length; k++) {
      if (!(row[k] > 0)) continue;
      const j = indices.read(i, k);
      const p = transform(binds[j], positions[i]);
      const [lo, hi] = bounds[j];
      p.forEach((v, x) => { lo[x] = Math.min(lo[x], v); hi[x] = Math.max(hi[x], v); });
    }
  }
  tree.m_BonesAABB.forEach((box, j) => {
    const [lo, hi] = bounds[j];
    if (lo.every(Number.isFinite)) {
      box.m_Min = asVec(lo);
      box.m_Max = asVec(hi);
    }
  });
}

function removeTriangles(tree, layout, bones, keyword) {
  const indices = layout.channel(13);
  if (!indices || !layout.channel(12)) return 0;
  const path = bonePaths(bones);
  const names = new Map(bones.map((b) => [hash(path(b.boneHash)), b.boneName.toLowerCase()]));
  const hits = tree.m_BoneNameHashes.map((h) => {
    const name = names.get(h >>> 0) || '';
    return name.includes(keyword) && (keyword !== 'tail' || !name.includes('hair'));
  });
  const weight = weights(layout);
  const gone = Uint8Array.from({ length: layout.n }, (_, i) =>
    weight.row(i).reduce((sum, w, k) => sum + (hits[Math.max(0, indices.read(i, k))] ? w : 0), 0) >= 0.3);
  if (!gone.includes(1)) return 0;
  const size = tree.m_IndexFormat === 0 ? 2 : 4;
  const raw = Buffer.from(tree.m_IndexBuffer);
  const read = size === 2 ? 'readUInt16LE' : 'readUInt32LE';
  const write = size === 2 ? 'writeUInt16LE' : 'writeUInt32LE';
  let count = 0;
  for (const s of tree.m_SubMeshes) {
    if (s.topology !== 0) continue;
    for (let i = 0; i < s.indexCount; i += 3) {
      const p = s.firstByte + i * size;
      const a = raw[read](p);
      const verts = [a, raw[read](p + size), raw[read](p + 2 * size)];
      if (verts.some((v) => gone[Math.min(gone.length - 1, Math.max(0, v + s.baseVertex))])) {
        raw[write](a, p + size);
        raw[write](a, p + 2 * size);
        count++;
      }
    }
  }
  tree.m_IndexBuffer = raw;
  return count;
}

module.exports = { Layout, weights, validateSkin, triangles, smoothNormals, shape, refreshBoneBounds, removeTriangles };
