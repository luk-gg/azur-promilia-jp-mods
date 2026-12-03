
'use strict';
// Skeleton and transfer math after Studio's modbuild.py and spatial_transfer.py (MIT).
const { euler, crc32 } = require('./models');
const { select } = require('./modbuild-select');

const axes = ['x', 'y', 'z'];
const vec = (v) => [v.x, v.y, v.z];
const asVec = (v) => ({ x: v[0], y: v[1], z: v[2] });
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => (a[0] * b[0] + a[2] * b[2]) + a[1] * b[1];
const norm = (a) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
const sub = (a, b) => a.map((v, k) => v - b[k]);
const xyz = (m) => [m[3], m[7], m[11]];
const matFrom = (m) => Array.from({ length: 16 }, (_, k) => m['e' + (k >> 2) + (k & 3)]);
const matTo = (m) => Object.fromEntries(m.map((v, k) => ['e' + (k >> 2) + (k & 3), v]));
const hash = (s) => crc32(Buffer.from(s));

function mul(a, b) {
  const out = new Array(16).fill(0);
  for (let i = 0; i < 16; i++) {
    const row = i & ~3;
    const col = i & 3;
    for (let k = 0; k < 4; k++) out[i] += a[row + k] * b[4 * k + col];
  }
  return out;
}

function transform(m, p) {
  return [0, 4, 8].map((i) => dot(m.slice(i, i + 3), p) + m[i + 3]);
}

function inverse(m) {
  const a = m.slice(0, 3);
  const b = m.slice(4, 7);
  const c = m.slice(8, 11);
  const cols = [cross(b, c), cross(c, a), cross(a, b)];
  const det = dot(a, cols[0]);
  if (!det) throw new Error('Singular bone transform.');
  const pos = xyz(m);
  const out = [];
  for (let i = 0; i < 3; i++) {
    const row = cols.map((v) => v[i] / det);
    out.push(...row, -dot(row, pos));
  }
  return out.concat([0, 0, 0, 1]);
}

function localMatrix(bone) {
  const [x, y, z, w] = euler(...vec(bone.localEulerAngles));
  const s = bone.localScale;
  const p = bone.localPosition;
  return [
    (1 - 2 * (y * y + z * z)) * s.x, 2 * (x * y - z * w) * s.y, 2 * (x * z + y * w) * s.z, p.x,
    2 * (x * y + z * w) * s.x, (1 - 2 * (x * x + z * z)) * s.y, 2 * (y * z - x * w) * s.z, p.y,
    2 * (x * z - y * w) * s.x, 2 * (y * z + x * w) * s.y, (1 - 2 * (x * x + y * y)) * s.z, p.z,
    0, 0, 0, 1,
  ];
}

function boneWorld(bones) {
  const by = new Map(bones.map((b) => [b.boneHash, b]));
  const cache = new Map();
  const active = new Set();
  function visit(h) {
    if (cache.has(h)) return cache.get(h);
    if (active.has(h)) throw new Error('Cyclic skeleton.');
    active.add(h);
    const bone = by.get(h);
    const local = localMatrix(bone);
    const world = by.has(bone.parentHash) ? mul(visit(bone.parentHash), local) : local;
    active.delete(h);
    cache.set(h, world);
    return world;
  }
  for (const h of by.keys()) visit(h);
  return cache;
}

function bonePaths(bones) {
  const by = new Map(bones.map((b) => [b.boneHash, b]));
  return (h) => {
    const names = [];
    for (let b = by.get(h); b; b = by.get(b.parentHash)) {
      if (names.length === bones.length) throw new Error('Cyclic skeleton.');
      names.push(b.boneName);
    }
    return names.reverse().join('/');
  };
}

const f32 = Math.fround;
const legacyD2 = (a, b) => {
  const x = f32(a[0] - b[0]);
  const y = f32(a[1] - b[1]);
  const z = f32(a[2] - b[2]);
  return f32(f32(f32(x * x) + f32(y * y)) + f32(z * z));
};

function nearest(points) {
  function split(ids, depth) {
    if (ids.length <= 12) return { ids };
    const axis = depth % 3;
    ids.sort((a, b) => points[a][axis] - points[b][axis] || a - b);
    const mid = ids.length >> 1;
    return { axis, pivot: points[ids[mid]][axis], left: split(ids.slice(0, mid), depth + 1),
      right: split(ids.slice(mid), depth + 1) };
  }
  const tree = split(points.map((_, i) => i), 0);
  function query(p, k) {
    const ids = new Int32Array(k);
    const dists = new Float64Array(k).fill(Infinity);
    function visit(node) {
      if (node.ids) {
        for (const i of node.ids) {
          const a = points[i];

          const d = legacyD2(p, a);
          if (d > dists[k - 1]) continue;
          let at = k - 1;
          while (at > 0 && (d < dists[at - 1] || (d === dists[at - 1] && i < ids[at - 1]))) {
            ids[at] = ids[at - 1];
            dists[at] = dists[at - 1];
            at--;
          }
          if (d < dists[at] || i < ids[at]) {
            ids[at] = i;
            dists[at] = d;
          }
        }
      } else {
        const d = p[node.axis] - node.pivot;
        visit(d < 0 ? node.left : node.right);
        if (f32(f32(d) ** 2) <= dists[k - 1]) visit(d < 0 ? node.right : node.left);
      }
    }
    visit(tree);
    return { ids, dists };
  }
  query.boundaryDiffers = (point, distance, value, values) => {
    function visit(node) {
      if (node.ids) return node.ids.some((i) => legacyD2(point, points[i]) === distance &&
        values[i].some((v, c) => v !== value[c]));
      const delta = point[node.axis] - node.pivot;
      const near = delta < 0 ? node.left : node.right;
      const far = delta < 0 ? node.right : node.left;
      return visit(near) || (f32(f32(delta) ** 2) <= distance && visit(far));
    }
    return visit(tree);
  };
  return query;
}

function orderedNeighbors(query, points, values, point, count) {
  const { ids, dists } = query(point, Math.min(count + 1, points.length));
  const boundary = dists[count - 1];
  if (dists[count] === boundary && query.boundaryDiffers(point, boundary, values[ids[count - 1]], values)) {
    return select(Float32Array.from(points, (other) => legacyD2(point, other)), count);
  }
  return ids.subarray(0, count);
}

function field(points, values, lod0) {
  if (!points.length || points.length !== values.length) throw new Error('Invalid mesh edit field.');
  const src = points.map((p) => p.map(f32));
  const query = nearest(src);
  const zero = values[0].map(() => 0);
  return lod0.map((p) => {
    const ids = orderedNeighbors(query, src, values, p, 1);
    return norm(sub(points[ids[0]], p)) < 1e-4 ? values[ids[0]] : zero;
  });
}

function transfer(src, values, dst) {
  const query = nearest(src);
  const count = Math.min(4, src.length);
  const zeros = values[0].map(() => 0);
  const memo = new Map();
  return dst.map((p) => {
    const key = p.join(',');
    if (memo.has(key)) return memo.get(key);
    const ids = orderedNeighbors(query, src, values, p, count);
    let sum = 0;
    const weights = Array.from(ids, (id) => {
      const w = f32(1 / f32(legacyD2(p, src[id]) + f32(1e-10)));
      sum = f32(sum + w);
      return w;
    });
    const result = zeros.slice();
    for (let i = 0; i < count; i++) {
      const w = f32(weights[i] / sum);
      const v = values[ids[i]];
      for (let c = 0; c < result.length; c++) result[c] += w * v[c];
    }
    memo.set(key, result);
    return result;
  });
}

module.exports = { axes, vec, asVec, cross, dot, norm, sub, xyz, matFrom, matTo, hash, mul, transform,
  inverse, boneWorld, bonePaths, field, transfer };
