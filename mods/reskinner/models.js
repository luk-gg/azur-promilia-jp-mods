'use strict';
// A character appearance as a .glb for the Reskinner's preview, or rigged (skeleton and skin
// weights, exportRigged) as the edit project of a custom version, read from the game's own files
// (after ap-mod-launcher's export_gltf.py and LUK.GG Studio's preview_materials.py, both MIT):
//   - each avatar part asset (ast_1_<part>_lod0.asset) is a MonoBehaviour with meshDatas: the
//     Mesh, its materials, and the part's bones (name, hash, parent hash, local transform);
//   - a mesh names its skin bones by the CRC-32 of the bone's path ("Global/Hips/..."), and
//     vertices are skinned to the bones' rest pose (bone world matrix x bind pose);
//   - Unity is left-handed (X right, Y up, Z forward): X is negated and triangles reversed;
//   - each material's base colour texture (a mip level up to 256 px; 2048 in the edit project), hair maps tinted from their
//     colour ramp, hair, brows, lashes and see-through parts cut out by alpha.
const zlib = require('zlib');
const textures = require('./textures');

const BASE_COLOR = ['_BaseMap', '_MainTex', '_BaseColorMap', '_DiffuseMap', '_Albedo'];
const FORMAT_SIZE = [4, 2, 1, 1, 2, 2, 1, 1, 2, 2, 4, 4];
// (hair maps' alpha is a mask, never coverage)
const CUTOUT = /eyebrow|eyelash|trans/i;
// a face's dye map: red is the eyelid line, green the soft shading around the eyes (lit by the
// game's lighting, too strong baked in whole), blue the lips
const DYE_STRENGTH = [1, 0.3, 1];
// eye meshes (mesh_eyel, mesh_eyer)
const EYE = /^mesh_eye[lr]?$/i;
// an outfit colour map's alpha is a material id; skin is 38 (of 255)
const SKIN_ALPHA = [30, 46];
const PREVIEW_TEXTURE = 256; // largest texture side in a preview (a mip level up to it); the edit project keeps 2048

// ---- matrices (4x4, row-major arrays of 16)
const mul = (a, b) => {
  const o = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return o;
};
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
/** Unity's Quaternion.Euler: Z, then X, then Y. */
function euler(x, y, z) {
  const axis = (i, deg) => {
    const q = [0, 0, 0, Math.cos((deg * Math.PI) / 360)];
    q[i] = Math.sin((deg * Math.PI) / 360);
    return q;
  };
  return qmul(qmul(axis(1, y), axis(0, x)), axis(2, z));
}
function trs(p, q, s) {
  const [x, y, z, w] = q;
  return [
    (1 - 2 * (y * y + z * z)) * s.x, 2 * (x * y - z * w) * s.y, 2 * (x * z + y * w) * s.z, p.x,
    2 * (x * y + z * w) * s.x, (1 - 2 * (x * x + z * z)) * s.y, 2 * (y * z - x * w) * s.z, p.y,
    2 * (x * z - y * w) * s.x, 2 * (y * z + x * w) * s.y, (1 - 2 * (x * x + y * y)) * s.z, p.z,
    0, 0, 0, 1,
  ];
}
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// ---- mesh data

/** Vertex channels of a Unity Mesh: { count, read(channel) -> Float32Array | null, dims(channel) }. */
function vertexData(A, b, mesh) {
  const vd = mesh.m_VertexData;
  const count = vd.m_VertexCount;
  let data = vd.m_DataSize;
  if ((!data || !data.length) && mesh.m_StreamData) data = A.stream(b, mesh.m_StreamData);
  if (!data) throw new Error(`${mesh.m_Name} has no vertex data.`);
  const channels = vd.m_Channels;
  const streams = [];
  let offset = 0;
  const streamCount = Math.max(0, ...channels.map((c) => c.stream + 1));
  for (let s = 0; s < streamCount; s++) {
    let stride = 0;
    for (const c of channels) if (c.stream === s && (c.dimension & 15)) stride += FORMAT_SIZE[c.format] * (c.dimension & 15);
    streams.push({ offset, stride });
    offset += count * stride;
    offset = (offset + 15) & ~15;
  }
  const dims = (i) => (channels[i] ? channels[i].dimension & 15 : 0);
  function read(i) {
    const c = channels[i];
    const n = dims(i);
    if (!n) return null;
    const { offset: so, stride } = streams[c.stream];
    const size = FORMAT_SIZE[c.format];
    const out = new Float32Array(count * n);
    const get = [
      (p) => data.readFloatLE(p),
      (p) => half(data.readUInt16LE(p)),
      (p) => data[p] / 255,
      (p) => Math.max(data.readInt8(p) / 127, -1),
      (p) => data.readUInt16LE(p) / 65535,
      (p) => Math.max(data.readInt16LE(p) / 32767, -1),
      (p) => data[p],
      (p) => data.readInt8(p),
      (p) => data.readUInt16LE(p),
      (p) => data.readInt16LE(p),
      (p) => data.readUInt32LE(p),
      (p) => data.readInt32LE(p),
    ][c.format];
    for (let v = 0; v < count; v++) {
      const base = so + v * stride + c.offset;
      for (let k = 0; k < n; k++) out[v * n + k] = get(base + k * size);
    }
    return out;
  }
  return { count, read, dims };
}

function half(h) {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 31;
  const f = h & 1023;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * 2 ** (e - 15);
}

// ---- export

/**
 * The bones and meshes of an appearance's parts: { bones: Map(hash -> { name, parent, local,
 * position, rotation, scale }), meshes: [{ b, md, asset }], world(hash), byPath: Map(crc -> hash) }.
 * `scales` (optional): Map(crc32 of a bone path -> scale factor) applied on top of the rest pose.
 */
function collect(A, parts, scales) {
  const bones = new Map();
  const meshes = [];
  for (const asset of parts) {
    const b = A.at(asset);
    for (const o of b.objects) {
      if (o.cls !== 114) continue;
      const v = A.read(b, o);
      if (!Array.isArray(v.meshDatas)) continue;
      for (const md of v.meshDatas) {
        for (const bone of md.bones || []) {
          if (bones.has(bone.boneHash)) continue;
          const e = bone.localEulerAngles;
          const rotation = euler(e.x, e.y, e.z);
          bones.set(bone.boneHash, { name: bone.boneName, parent: bone.parentHash, local: trs(bone.localPosition, rotation, bone.localScale), position: bone.localPosition, rotation, scale: bone.localScale });
        }
        if (String(md.mesh.m_PathID) !== '0') meshes.push({ b, md, asset, partType: v.partType | 0 });
      }
    }
  }
  // a bone whose parent is itself is a root; a longer loop is not a skeleton
  const parentOf = (h) => {
    const p = bones.get(h).parent;
    return p !== h && bones.has(p) ? p : undefined;
  };
  for (const h of bones.keys()) {
    const seen = new Set();
    for (let k = h; k !== undefined; k = parentOf(k)) {
      if (seen.has(k)) throw new Error(`The bones of this outfit loop (${bones.get(k).name}).`);
      seen.add(k);
    }
  }
  const worlds = new Map();
  const world = (h) => {
    if (worlds.has(h)) return worlds.get(h);
    const p = parentOf(h);
    const w = p !== undefined ? mul(world(p), bones.get(h).local) : bones.get(h).local;
    worlds.set(h, w);
    return w;
  };
  const pathOf = (h) => {
    const names = [];
    for (let k = h; k !== undefined; k = parentOf(k)) names.push(bones.get(k).name);
    return names.reverse().join('/');
  };
  const byPath = new Map();
  for (const h of bones.keys()) byPath.set(crc32(Buffer.from(pathOf(h), 'utf8')), h);
  if (scales) {
    for (const [crc, f] of scales) {
      const bone = bones.get(byPath.get(crc));
      if (bone) bone.local = mul(bone.local, trs({ x: 0, y: 0, z: 0 }, [0, 0, 0, 1], { x: f, y: f, z: f }));
    }
  }
  return { bones, meshes, world, byPath };
}

/**
 * The .glb of an appearance: `parts` are its part asset paths. Returns a Buffer.
 * The preview (default): every mesh skinned to the rest pose, no skeleton; opts.boneScales (Map(crc32
 * of a bone path -> factor)) scales bones, e.g. the ones a pose hides; opts.prefab (the
 * character prefab) adds what the game sets on the materials at runtime: the face map, skin and
 * makeup colours (matParams). `rigged`: the edit project for Blender (exportRigged).
 */
function exportGlb(A, parts, opts = {}) {
  if (opts.rigged) return exportRigged(A, parts, opts);
  const { meshes, world, byPath } = collect(A, parts, opts.boneScales);

  const out = { prims: [], images: [], materials: [], textureOf: new Map(), params: matParams(A, opts.prefab) };
  const face = faceWeights(A, opts.prefab);
  for (const { b, md, partType } of meshes) {
    const ref = A.resolve(b, md.mesh);
    if (!ref) continue;
    const mesh = A.read(ref.b, ref.obj);
    const vd = vertexData(A, ref.b, mesh);
    let pos = vd.read(0);
    if (!pos) continue;
    if (face) pos = shaped(mesh, pos, face);
    const nrm = vd.read(1);
    const uv = vd.read(4);
    const uvDims = vd.dims(4);
    const weights = vd.read(12);
    const joints = vd.read(13);
    const wn = vd.dims(12);
    const jn = vd.dims(13);
    // skin matrices: bone world x bind pose (identity for a bone the parts do not have)
    const skin = (mesh.m_BindPose || []).map((bp, i) => {
      const h = byPath.get(mesh.m_BoneNameHashes[i] >>> 0);
      if (h === undefined) return IDENTITY;
      const m = [bp.e00, bp.e01, bp.e02, bp.e03, bp.e10, bp.e11, bp.e12, bp.e13, bp.e20, bp.e21, bp.e22, bp.e23, bp.e30, bp.e31, bp.e32, bp.e33];
      return mul(world(h), m);
    });
    const n = vd.count;
    const P = new Float32Array(n * 3);
    const N = new Float32Array(n * 3);
    const U = new Float32Array(n * 2);
    const M = new Array(16);
    for (let v = 0; v < n; v++) {
      let m = IDENTITY;
      if (skin.length && weights && joints) {
        M.fill(0);
        let total = 0;
        if (wn === 0 && jn === 1) {
          m = skin[joints[v]] || IDENTITY;
        } else {
          for (let k = 0; k < Math.min(4, wn, jn); k++) {
            const w = weights[v * wn + k];
            const s = w > 0 && skin[joints[v * jn + k]];
            if (!s) continue;
            total += w;
            for (let e = 0; e < 16; e++) M[e] += s[e] * w;
          }
          if (total > 0) {
            for (let e = 0; e < 16; e++) M[e] /= total;
            m = M;
          }
        }
      }
      const x = pos[v * 3];
      const y = pos[v * 3 + 1];
      const z = pos[v * 3 + 2];
      P[v * 3] = -(m[0] * x + m[1] * y + m[2] * z + m[3]);
      P[v * 3 + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
      P[v * 3 + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
      if (nrm) {
        const a = nrm[v * 3];
        const c = nrm[v * 3 + 1];
        const d = nrm[v * 3 + 2];
        const nx = -(m[0] * a + m[1] * c + m[2] * d);
        const ny = m[4] * a + m[5] * c + m[6] * d;
        const nz = m[8] * a + m[9] * c + m[10] * d;
        const l = Math.hypot(nx, ny, nz) || 1;
        N[v * 3] = nx / l;
        N[v * 3 + 1] = ny / l;
        N[v * 3 + 2] = nz / l;
      } else {
        N[v * 3 + 1] = 1;
      }
      if (uv) {
        U[v * 2] = uv[v * uvDims];
        U[v * 2 + 1] = uv[v * uvDims + 1];
      }
    }
    const ib = mesh.m_IndexBuffer;
    const wide = mesh.m_IndexFormat === 1;
    (mesh.m_SubMeshes || []).forEach((sm, i) => {
      if (sm.topology !== 0 || !sm.indexCount) return;
      const idx = new Uint32Array(sm.indexCount);
      const first = sm.firstByte / (wide ? 4 : 2);
      for (let k = 0; k < sm.indexCount; k += 3) {
        // reversed winding for the mirrored (right-handed) result
        for (const [to, from] of [[0, 0], [1, 2], [2, 1]]) {
          const at = (first + k + from) * (wide ? 4 : 2);
          idx[k + to] = (wide ? ib.readUInt32LE(at) : ib.readUInt16LE(at)) + (sm.baseVertex || 0);
        }
      }
      const matPtr = (md.materials || [])[i] || md.material;
      out.prims.push({ P, N, U, idx, material: material(A, b, matPtr, out, { partType, renderer: md.meshName || mesh.m_Name }), name: md.meshName || mesh.m_Name });
    });
  }
  if (!out.prims.length) throw new Error('This outfit has no meshes to show.');
  return glb(out);
}

// ---- rigged export (the edit project for Blender)
//
// After LUK.GG Studio's export_gltf.py (CharacterExporter): the skeleton as nodes, each mesh in
// its bind space with JOINTS_0 / WEIGHTS_0 and a skin (the mesh's bind poses as inverse bind
// matrices), so Blender imports an armature with weighted meshes. Unity -> glTF: positions and
// directions negate X, rotations (x, -y, -z, w), matrices S*M*S with S = diag(-1, 1, 1, 1),
// triangles reversed; images top-down with V flipped. Mesh nodes keep their source in "extras".

/** Row-major 4x4 -> glTF's column-major list, mirrored (S*M*S). */
const gltfMatrix = (m) => {
  const s = [-1, 1, 1, 1];
  const out = new Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[c * 4 + r] = m[r * 4 + c] * s[r] * s[c];
  return out;
};

/** Inverse of a row-major 4x4 matrix, or null when it has none. */
function invert(m) {
  const a = m.slice();
  const inv = IDENTITY.slice();
  for (let c = 0; c < 4; c++) {
    let p = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(a[r * 4 + c]) > Math.abs(a[p * 4 + c])) p = r;
    if (!(Math.abs(a[p * 4 + c]) >= 1e-12)) return null;
    for (let k = 0; k < 4; k++) {
      [a[c * 4 + k], a[p * 4 + k]] = [a[p * 4 + k], a[c * 4 + k]];
      [inv[c * 4 + k], inv[p * 4 + k]] = [inv[p * 4 + k], inv[c * 4 + k]];
    }
    const d = a[c * 4 + c];
    for (let k = 0; k < 4; k++) {
      a[c * 4 + k] /= d;
      inv[c * 4 + k] /= d;
    }
    for (let r = 0; r < 4; r++) {
      if (r === c) continue;
      const f = a[r * 4 + c];
      if (!f) continue;
      for (let k = 0; k < 4; k++) {
        a[r * 4 + k] -= f * a[c * 4 + k];
        inv[r * 4 + k] -= f * inv[c * 4 + k];
      }
    }
  }
  return inv;
}

/**
 * The rigged .glb of an appearance (Buffer). `maxTexture`: largest texture side (a mip level up to
 * it). Its asset extras list the parts; each mesh node names its part, mesh and vertex count.
 * `studio`: exactly as LUK.GG Studio's exporter writes it for the AP editor: a mesh is skinned only
 * when it has bone weights (single-bone meshes such as eyes stay in place, unskinned: the editor
 * restores their game weights from the preview bindings), mesh nodes are named
 * "<part>:<mesh>", and each mesh names the CAB file it comes from (for the game builder).
 */
function exportRigged(A, parts, { maxTexture = 2048, studio = false, prefab = null } = {}) {
  const { bones, meshes, world, byPath } = collect(A, parts);
  const out = { images: [], materials: [], textureOf: new Map(), maxTexture, topDown: true, params: matParams(A, prefab) };
  const nodes = [];
  const boneNode = new Map();
  for (const [h, bone] of bones) {
    const p = bone.position;
    const q = bone.rotation;
    const s = bone.scale;
    nodes.push({ name: bone.name, translation: [-p.x, p.y, p.z], rotation: [q[0], -q[1], -q[2], q[3]], scale: [s.x, s.y, s.z], extras: { ap_bone_hash: h >>> 0 } });
    boneNode.set(h, nodes.length - 1);
  }
  let roots = [];
  for (const [h, bone] of bones) {
    if (bone.parent !== h && boneNode.has(bone.parent)) (nodes[boneNode.get(bone.parent)].children ||= []).push(boneNode.get(h));
    else roots.push(boneNode.get(h));
  }
  // Every skin's joints must share an ancestor: several skeleton roots (or none, with rebuilt
  // bones) go under one identity node. The game's outfits have exactly one root.
  const rootBone = roots.length === 1 ? [...bones.keys()].find((h) => boneNode.get(h) === roots[0]) : undefined;
  let rootNode = roots.length === 1 ? roots[0] : undefined;
  const commonRoot = () => {
    if (rootNode !== undefined) return rootNode;
    nodes.push({ name: 'Root', children: roots.slice() });
    rootNode = nodes.length - 1;
    roots = [rootNode];
    return rootNode;
  };
  if (roots.length > 1) commonRoot();
  // a skin bone the parts do not list: rebuilt from its bind pose under the root
  const synthetic = new Map(); // path hash -> { node, bind }
  const syntheticBone = (pathHash, bind, meshName) => {
    const known = synthetic.get(pathHash);
    if (known) {
      if (known.bind.some((x, i) => Math.abs(x - bind[i]) > 1e-4)) throw new Error(`${meshName}: a missing bone (${pathHash.toString(16)}) has two different bind poses.`);
      return known.node;
    }
    const parent = commonRoot();
    const inverse = invert(bind);
    if (!inverse) throw new Error(`${meshName}: the bind pose of a missing bone (${pathHash.toString(16)}) cannot be inverted.`);
    let local = inverse;
    if (rootBone !== undefined) {
      const rootInverse = invert(world(rootBone));
      if (!rootInverse) throw new Error('The root bone of this outfit cannot be inverted.');
      local = mul(rootInverse, inverse);
    }
    nodes.push({ name: `unknown_${pathHash.toString(16).padStart(8, '0')}`, matrix: gltfMatrix(local), extras: { ap_bone_path_hash: pathHash, ap_synthetic: true } });
    const i = nodes.length - 1;
    (nodes[parent].children ||= []).push(i);
    synthetic.set(pathHash, { node: i, bind });
    return i;
  };

  const groups = []; // { name, extras, P, N, U, J, W, skin: { joints, ibm } | null, prims: [{ idx, material }] }
  for (const { b, md, asset, partType } of meshes) {
    const ref = A.resolve(b, md.mesh);
    if (!ref) continue;
    const mesh = A.read(ref.b, ref.obj);
    const vd = vertexData(A, ref.b, mesh);
    const pos = vd.read(0);
    if (!pos) continue;
    const nrm = vd.read(1);
    const uv = vd.read(4);
    const uvDims = vd.dims(4);
    const weights = vd.read(12);
    const joints = vd.read(13);
    const wn = vd.dims(12);
    const jn = vd.dims(13);
    const n = vd.count;
    const P = new Float32Array(n * 3);
    const N = new Float32Array(n * 3);
    const U = new Float32Array(n * 2);
    for (let v = 0; v < n; v++) {
      P[v * 3] = -pos[v * 3];
      P[v * 3 + 1] = pos[v * 3 + 1];
      P[v * 3 + 2] = pos[v * 3 + 2];
      if (nrm) {
        const x = -nrm[v * 3];
        const y = nrm[v * 3 + 1];
        const z = nrm[v * 3 + 2];
        const l = Math.hypot(x, y, z);
        if (l > 0) [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]] = [x / l, y / l, z / l];
        else N[v * 3 + 1] = 1;
      } else N[v * 3 + 1] = 1;
      if (uv) {
        U[v * 2] = uv[v * uvDims];
        U[v * 2 + 1] = 1 - uv[v * uvDims + 1];
      }
    }
    let skin = null;
    let J = null;
    let W = null;
    const binds = (mesh.m_BindPose || []).map((bp) => [bp.e00, bp.e01, bp.e02, bp.e03, bp.e10, bp.e11, bp.e12, bp.e13, bp.e20, bp.e21, bp.e22, bp.e23, bp.e30, bp.e31, bp.e32, bp.e33]);
    const meshName = md.meshName || mesh.m_Name;
    // skinned: bind poses and joints, with weights (or one implicit joint per vertex, weight 1);
    // joints without weights for several slots are not a skin (raw, as the preview shows it)
    if (binds.length && joints && (wn > 0 || (jn === 1 && !studio))) {
      const hashes = mesh.m_BoneNameHashes || [];
      if (hashes.length < binds.length) throw new Error(`${meshName}: its bind poses and bone names do not match.`);
      const jointNodes = binds.map((bind, i) => {
        const pathHash = hashes[i] >>> 0;
        const h = byPath.get(pathHash);
        return h === undefined ? syntheticBone(pathHash, bind, meshName) : boneNode.get(h);
      });
      if (new Set(jointNodes).size !== jointNodes.length) throw new Error(`${meshName}: two of its skin bones are the same bone.`);
      const joint = (j) => {
        if (!(j >= 0 && j < binds.length)) throw new Error(`${meshName}: a vertex names skin bone ${j}, but the mesh has ${binds.length}.`);
        return j;
      };
      J = new Uint16Array(n * 4);
      W = new Float32Array(n * 4);
      const slots = Math.min(wn, jn);
      for (let v = 0; v < n; v++) {
        if (wn === 0) {
          J[v * 4] = joint(joints[v]);
          W[v * 4] = 1;
          continue;
        }
        // the influences of this vertex: one per bone (repeats added up), the four strongest kept
        const by = new Map();
        for (let k = 0; k < slots; k++) {
          const w = weights[v * wn + k];
          if (w > 0) by.set(joint(joints[v * jn + k]), (by.get(joint(joints[v * jn + k])) || 0) + w);
        }
        const top = [...by].sort((x, y) => y[1] - x[1]).slice(0, 4);
        const total = top.reduce((t, [, w]) => t + w, 0);
        if (total > 0) {
          top.forEach(([j, w], k) => {
            J[v * 4 + k] = j;
            W[v * 4 + k] = w / total;
          });
        } else {
          // no weight at all: its first bone (as LUK.GG Studio's exporter does)
          J[v * 4] = slots ? joint(joints[v * jn]) : 0;
          W[v * 4] = 1;
        }
      }
      const ibm = new Float32Array(binds.length * 16);
      binds.forEach((bind, i) => ibm.set(gltfMatrix(bind), i * 16));
      skin = { joints: jointNodes, ibm };
    }
    const extras = { ap_part: asset, ap_mesh_name: meshName, ap_mesh_path_id: String(ref.obj.pathId), ap_vertex_count: n };
    if (studio) {
      const file = (ref.b.nodes || []).find((x) => x.data === ref.b.main); // the serialized file the mesh is in
      if (file) extras.ap_mesh_cab = file.path.split('/').pop();
    }
    const group = {
      name: studio ? `${asset.split('/').pop().replace(/\.[^.]+$/, '')}:${meshName}` : meshName,
      extras,
      P, N, U, J, W, skin, prims: [],
    };
    const ib = mesh.m_IndexBuffer;
    const wide = mesh.m_IndexFormat === 1;
    (mesh.m_SubMeshes || []).forEach((sm, i) => {
      if (sm.topology !== 0 || !sm.indexCount) return;
      const idx = new Uint32Array(sm.indexCount);
      const first = sm.firstByte / (wide ? 4 : 2);
      for (let k = 0; k < sm.indexCount; k += 3) {
        for (const [to, from] of [[0, 0], [1, 2], [2, 1]]) {
          const at = (first + k + from) * (wide ? 4 : 2);
          idx[k + to] = (wide ? ib.readUInt32LE(at) : ib.readUInt16LE(at)) + (sm.baseVertex || 0);
        }
      }
      group.prims.push({ idx, material: material(A, b, (md.materials || [])[i] || md.material, out, { partType, renderer: meshName }) });
    });
    if (group.prims.length) groups.push(group);
  }
  if (!groups.length) throw new Error('This outfit has no meshes to edit.');

  // the document
  const chunks = [];
  let length = 0;
  const views = [];
  const view = (buf, target) => {
    views.push({ buffer: 0, byteOffset: length, byteLength: buf.length, ...(target ? { target } : {}) });
    chunks.push(buf);
    length += buf.length;
    const pad = (4 - (length % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      length += pad;
    }
    return views.length - 1;
  };
  const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  const accessors = [];
  const accessor = (a, type, componentType, count, target, bounds) => {
    accessors.push({ bufferView: view(bytes(a), target), componentType, count, type, ...(bounds || {}) });
    return accessors.length - 1;
  };
  const boundsOf = (P) => {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) {
      if (P[i + k] < min[k]) min[k] = P[i + k];
      if (P[i + k] > max[k]) max[k] = P[i + k];
    }
    return { min, max };
  };
  const gltfMeshes = [];
  const skins = [];
  const meshNodes = [];
  for (const g of groups) {
    const count = g.P.length / 3;
    const attributes = {
      POSITION: accessor(g.P, 'VEC3', 5126, count, 34962, boundsOf(g.P)),
      NORMAL: accessor(g.N, 'VEC3', 5126, count, 34962),
      TEXCOORD_0: accessor(g.U, 'VEC2', 5126, count, 34962),
    };
    let skinIndex;
    if (g.skin) {
      attributes.JOINTS_0 = accessor(g.J, 'VEC4', 5123, count, 34962);
      attributes.WEIGHTS_0 = accessor(g.W, 'VEC4', 5126, count, 34962);
      skins.push({ joints: g.skin.joints, inverseBindMatrices: accessor(g.skin.ibm, 'MAT4', 5126, g.skin.joints.length) });
      skinIndex = skins.length - 1;
    }
    gltfMeshes.push({ name: g.extras.ap_mesh_name, primitives: g.prims.map((p) => ({ attributes, indices: accessor(p.idx, 'SCALAR', 5125, p.idx.length, 34963), material: p.material })), extras: g.extras });
    nodes.push({ name: g.name, mesh: gltfMeshes.length - 1, ...(skinIndex !== undefined ? { skin: skinIndex } : {}), extras: g.extras });
    meshNodes.push(nodes.length - 1);
  }
  const imageEntries = out.images.map((png) => ({ bufferView: view(png), mimeType: 'image/png' }));
  const doc = {
    asset: { version: '2.0', generator: 'LUK.GG Reskinner (rigged)', extras: { ap_parts: parts } },
    scene: 0,
    scenes: [{ nodes: [...roots, ...meshNodes] }],
    nodes,
    meshes: gltfMeshes,
    skins,
    materials: out.materials,
    textures: out.images.map((_, i) => ({ source: i, sampler: 0 })),
    samplers: [{ magFilter: 9729, minFilter: 9987 }],
    images: imageEntries,
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: length }],
  };
  for (const k of ['skins', 'textures', 'samplers', 'images']) if (!doc[k].length) delete doc[k];
  if (!doc.textures) delete doc.samplers;
  return pack(doc, chunks, length);
}

/** The .glb container: JSON chunk, then the binary chunk. */
function pack(doc, chunks, length) {
  let js = Buffer.from(JSON.stringify(doc), 'utf8');
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + js.length + 8 + length, 8);
  head.writeUInt32LE(js.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, js, binHead, ...chunks]);
}

/**
 * The character's resting face: its idle face animation's blend shape weights, Map(shape name hash
 * -> weight, 0-100), or null. The Starborn rest with mouth_daily (their mouth's base shape is a
 * pucker); most characters rest on their base shapes. Constant and first-frame (dense) values.
 */
function faceWeights(A, prefab) {
  const id = prefab && (/\/pre_\d+_\d+_(\d+)((?:_[a-z]+\d*)?)\.prefab$/.exec(prefab) || null);
  if (!id) return null;
  const root = 'Assets/Arts/Character/Animation/3C/';
  const IDLE = /\/(Head|Face)\/[^/]+\/anim_[^/@]+@([^/@]*_)?Idle\.anim$/;
  let clipPath = null;
  for (const dir of [`${root}${id[1]}${id[2]}/`, `${root}${id[1]}/`]) {
    for (const p of A.paths.keys ? A.paths.keys() : A.paths) {
      if (p.startsWith(dir) && IDLE.test(p) && (!clipPath || p.length < clipPath.length)) clipPath = p;
    }
    if (clipPath) break;
  }
  if (!clipPath) return null;
  try {
    const b = A.at(clipPath);
    const o = b.objects.find((x) => x.cls === 74);
    const c = o && A.read(b, o);
    const clip = c && c.m_MuscleClip.m_Clip.data;
    if (!clip) return null;
    const streamed = clip.m_StreamedClip.curveCount;
    const dense = clip.m_DenseClip.m_CurveCount;
    const first = clip.m_DenseClip.m_SampleArray || [];
    const constant = clip.m_ConstantClip.data || [];
    const SIZE = { 1: 3, 2: 4, 3: 3, 4: 3 }; // transform position, rotation, scale, euler
    const out = new Map();
    let at = 0;
    for (const g of c.m_ClipBindingConstant.genericBindings || []) {
      const type = Number(g.typeID);
      if (type === 137 && at >= streamed) {
        const v = at < streamed + dense ? first[at - streamed] : constant[at - streamed - dense];
        if (Number(v)) out.set(Number(g.attribute) >>> 0, Number(v));
      }
      at += type === 4 ? SIZE[Number(g.attribute)] || 1 : 1;
    }
    return out.size ? out : null;
  } catch {
    return null;
  }
}

/**
 * A mesh's positions with the face weights' blend shapes added (a copy; the same array when none
 * apply). The normals stay: the shapes' normal changes shade the cheeks in dark smears here.
 */
function shaped(mesh, pos, weights) {
  const s = mesh.m_Shapes;
  const channels = (s && s.channels) || [];
  let P = pos;
  for (const ch of channels) {
    const w = weights.get(ch.nameHash >>> 0);
    if (!w || !ch.frameCount) continue;
    // the frame at or above the weight (a single full frame for these faces), scaled
    let f = ch.frameIndex;
    while (f < ch.frameIndex + ch.frameCount - 1 && s.fullWeights[f] < w) f++;
    const shape = s.shapes[f];
    const k = w / (s.fullWeights[f] || 100);
    if (!shape) continue;
    if (P === pos) P = Float32Array.from(pos);
    for (let i = shape.firstVertex; i < shape.firstVertex + shape.vertexCount; i++) {
      const v = s.vertices[i];
      const at = v.index * 3;
      P[at] += v.vertex.x * k;
      P[at + 1] += v.vertex.y * k;
      P[at + 2] += v.vertex.z * k;
    }
  }
  return P;
}

/**
 * What the game sets on a character's materials at runtime (its prefab's CustomMatParamAsset):
 * [{ partType (a mask of part types), renderers (mesh names, none = all), colors: Map, textures:
 * Map(name -> texture ref), floats: Map }], or [] (no prefab, or none there).
 */
function matParams(A, prefab) {
  if (!prefab) return [];
  try {
    const b = A.at(prefab);
    for (const o of b.objects) {
      if (o.cls !== 114) continue;
      let v;
      try {
        v = A.read(b, o);
      } catch {
        continue;
      }
      const pptr = v && v.data && v.data.material && v.data.material.matParamAsset;
      const r = pptr && String(pptr.m_PathID) !== '0' && A.resolve(b, pptr);
      if (!r) continue;
      const out = [];
      for (const d of A.read(r.b, r.obj).data || []) {
        const rule = (e) => ({ partType: e.partType | 0, renderers: e.rendererNames || [] });
        const none = { colors: new Map(), textures: new Map(), floats: new Map() };
        for (const c of d.customColors || []) out.push({ ...rule(c), ...none, colors: new Map([[c.key, c.value]]) });
        for (const f of d.customFloats || []) out.push({ ...rule(f), ...none, floats: new Map([[f.key, +f.value]]) });
        for (const t of d.customTextures || []) {
          const tex = String(t.value.m_PathID) !== '0' && A.resolve(r.b, t.value);
          if (tex) out.push({ ...rule(t), ...none, textures: new Map([[t.key, tex]]) });
        }
      }
      return out;
    }
  } catch {}
  return [];
}

/** The glTF material index of a Unity material (made once per material and runtime overrides). */
function material(A, b, pptr, out, use = {}) {
  const ref = pptr && A.resolve(b, pptr);
  // the eyes sit in the lashes' part but take the eye (16) settings
  const partType = (use.partType | 0) | (EYE.test(use.renderer || '') ? 16 : 0);
  const rules = (out.params || []).filter((p) => (p.partType & partType) && (!p.renderers.length || p.renderers.includes(use.renderer)));
  const key = (ref ? `${ref.b.id}/${ref.obj.pathId}` : 'none') + (rules.length ? `|${use.partType}|${use.renderer}` : '');
  if (out.textureOf.has(key)) return out.textureOf.get(key);
  const entry = { pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.8 }, doubleSided: true };
  if (ref) {
    const mat = A.read(ref.b, ref.obj);
    entry.name = mat.m_Name;
    const envs = new Map((mat.m_SavedProperties.m_TexEnvs || []).map((e) => [e.first, e.second]));
    const colors = new Map((mat.m_SavedProperties.m_Colors || []).map((e) => [e.first, e.second]));
    const floats = new Map((mat.m_SavedProperties.m_Floats || []).map((e) => [e.first, +e.second]));
    // a texture slot's texture (null when empty); the runtime overrides win, for the properties
    // the material's shader has (the game sets them on every renderer of the part: an eye ignores
    // the face map)
    const given = new Map();
    for (const r of rules) {
      for (const [k, c] of r.colors) if (colors.has(k)) colors.set(k, c);
      for (const [k, t] of r.textures) if (envs.has(k)) given.set(k, t);
      for (const [k, f] of r.floats) if (floats.has(k)) floats.set(k, f);
    }
    const texOf = (name) => given.get(name) || (envs.has(name) && String(envs.get(name).m_Texture.m_PathID) !== '0' ? A.resolve(ref.b, envs.get(name).m_Texture) : null);
    let slot = BASE_COLOR.find((s) => texOf(s));
    let tex = slot ? texOf(slot) : null;
    if (!tex) {
      for (const [, env] of envs) {
        const t = A.resolve(ref.b, env.m_Texture);
        if (t && /_d_/.test(`${A.read(t.b, t.obj).m_Name}_`)) {
          tex = t;
          break;
        }
      }
    }
    let coverage = false; // whether the colour map's alpha looks like coverage (cut-out), not a mask
    let flat = false; // a flat grey map: the colour comes from the shading ramp
    if (tex) {
      const tv = A.read(tex.b, tex.obj);
      const pixels = pixelsOf(A, tex.b, tv);
      const level = textures.previewLevel(tv.m_Width, tv.m_Height, tv.m_MipCount, out.maxTexture || PREVIEW_TEXTURE);
      const image = pixels && textures.decode(tv.m_TextureFormat, pixels, tv.m_Width, tv.m_Height, level);
      if (image) {
        // the hair diffuse holds a red-channel tint ramp, not final colours
        const tinted = slot === '_DiffuseMap' && colors.has('_ColorMinR') && colors.has('_ColorMaxR');
        if (tinted) hairColors(image.rgba, colors.get('_ColorMinR'), colors.get('_ColorMaxR'), colors.get('_PartColor'));
        // an eye's map is painted (_UseDiffuse 1) or coded: red the iris shade, green its glint,
        // blue its rim
        const eye = slot === '_DiffuseMap' && !tinted && floats.get('_UseDiffuse') === 0 && colors.has('_ColorMin') && colors.has('_ColorMax');
        if (eye) eyeColors(image.rgba, colors, floats);
        // an eye's highlights (the white glints), added over it
        if (slot === '_DiffuseMap' && envs.has('_HighLightTex1')) {
          for (const k of [1, 2, 3]) {
            const h = texOf(`_HighLightTex${k}`);
            const strength = floats.has(`_HighlightIntensity${k}`) ? floats.get(`_HighlightIntensity${k}`) : 1;
            if (h && strength > 0) addLight(A, h, image, Math.min(strength, 1.5));
          }
        }
        // a face's makeup: its dye map's red, green and blue mark where each dye colour goes
        const dye = texOf('_DyeingTex');
        if (dye && colors.has('_DyeingColorR')) dyeColors(A, dye, image, ['_DyeingColorR', '_DyeingColorG', '_DyeingColorB'].map((k) => colors.get(k)), DYE_STRENGTH);
        // an outfit's dye layer (the Starborn's outfits): red, green, blue and alpha of its dye map
        // take the four dye colours
        else if (dye && colors.has('_DyeingColor')) dyeColors(A, dye, image, ['_DyeingColor', '_DyeingColor2', '_DyeingColor3', '_DyeingColor4'].map((k) => colors.get(k)), [1, 1, 1, 1]);
        // an outfit's bare skin: its colour map's alpha marks it (about 0.15), tinted with the skin colour
        const bare = colors.get('_SkinColor');
        if (bare && bare.a > 0 && /cloth|ear/i.test(mat.m_Name || '')) skinColors(image.rgba, bare);
        const s = stats(image.rgba);
        coverage = s.opaque > 0.25;
        flat = !tinted && !eye && s.range < 24;
        if (!(flat && envs.has('_ColorRamp'))) {
          out.images.push(textures.png(out.topDown ? flipRows(image) : image));
          entry.pbrMetallicRoughness.baseColorTexture = { index: out.images.length - 1 };
        }
      }
    }
    // the face's skin colour tints its (near-white) map, as the face shader does; a face with
    // no colour map takes it whole
    const skin = colors.get('_SkinColor');
    const isSkin = skin && skin.a > 0 && /head|face|body/i.test(mat.m_Name || '');
    if (isSkin) entry.pbrMetallicRoughness.baseColorFactor = [skin.r, skin.g, skin.b, 1];
    // brows: a grey map in the character's brow colour
    const brow = colors.get('_DayColor');
    if (brow && /eyebrow/i.test(mat.m_Name || '')) entry.pbrMetallicRoughness.baseColorFactor = [brow.r, brow.g, brow.b, 1];
    const ramp = texOf('_ColorRamp');
    const rv = ramp && A.read(ramp.b, ramp.obj);
    const data = rv && pixelsOf(A, ramp.b, rv);
    const rampImage = data && textures.decode(rv.m_TextureFormat, data, rv.m_Width, rv.m_Height, 0);
    if (rampImage) {
      // the toon shadow tone: the dark end of the ramp's first (skin) row (v = 0); previews shade with it
      const shade = average(rampImage, 0, rampImage.w >> 3, 0, 1);
      entry.extras = { shade: shade.map((v) => Math.round(v * 1000) / 1000) };
      // a face (shaded in the game by its SDF map, evenly lit from the front) is not toon-shaded:
      // a shadow edge from its surface would cross the cheeks
      const ilm = texOf('_ILMMap');
      if (ilm && /sdf/i.test(A.read(ilm.b, ilm.obj).m_Name || '')) entry.extras.shade = [1, 1, 1];
      // a flat colour map (dropped): the average of the shading ramp's lit half
      if (!entry.pbrMetallicRoughness.baseColorTexture && !isSkin) {
        entry.pbrMetallicRoughness.baseColorFactor = average(rampImage, rampImage.w >> 1, rampImage.w, 0, rampImage.h).concat(1);
      }
    }
    // hair, brows, lashes and see-through parts are cut out where their alpha is coverage
    if (CUTOUT.test(mat.m_Name || '') && coverage && entry.pbrMetallicRoughness.baseColorTexture) {
      entry.alphaMode = 'MASK';
      entry.alphaCutoff = 0.05;
    }
  }
  out.materials.push(entry);
  out.textureOf.set(key, out.materials.length - 1);
  return out.materials.length - 1;
}

/** Multiplies the skin pixels of a colour map (alpha about 0.15) by the skin colour, in place. */
function skinColors(rgba, skin) {
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] < SKIN_ALPHA[0] || rgba[i + 3] > SKIN_ALPHA[1]) continue;
    rgba[i] = Math.round(rgba[i] * skin.r);
    rgba[i + 1] = Math.round(rgba[i + 1] * skin.g);
    rgba[i + 2] = Math.round(rgba[i + 2] * skin.b);
  }
}

/** Multiplies a decoded image (in place) by up to four colours, each where its channel of the dye map is (times its strength). */
function dyeColors(A, dye, image, tints, strength) {
  const dv = A.read(dye.b, dye.obj);
  const data = pixelsOf(A, dye.b, dv);
  const level = textures.previewLevel(dv.m_Width, dv.m_Height, dv.m_MipCount, image.w);
  const mask = data && textures.decode(dv.m_TextureFormat, data, dv.m_Width, dv.m_Height, level);
  if (!mask) return;
  const { rgba, w, h } = image;
  for (let y = 0; y < h; y++) {
    const my = Math.min(mask.h - 1, Math.floor((y * mask.h) / h));
    for (let x = 0; x < w; x++) {
      const mi = (my * mask.w + Math.min(mask.w - 1, Math.floor((x * mask.w) / w))) * 4;
      const i = (y * w + x) * 4;
      tints.forEach((t, c) => {
        const k = t ? (mask.rgba[mi + c] / 255) * strength[c] : 0;
        if (!k) return;
        rgba[i] = Math.round(rgba[i] * (1 - k + k * t.r));
        rgba[i + 1] = Math.round(rgba[i + 1] * (1 - k + k * t.g));
        rgba[i + 2] = Math.round(rgba[i + 2] * (1 - k + k * t.b));
      });
    }
  }
}

/** Adds a glow map (an eye highlight) to a decoded image, in place, times `strength`. */
function addLight(A, ref, image, strength) {
  const tv = A.read(ref.b, ref.obj);
  const data = pixelsOf(A, ref.b, tv);
  const level = textures.previewLevel(tv.m_Width, tv.m_Height, tv.m_MipCount, image.w);
  const light = data && textures.decode(tv.m_TextureFormat, data, tv.m_Width, tv.m_Height, level);
  if (!light) return;
  const { rgba, w, h } = image;
  for (let y = 0; y < h; y++) {
    const ly = Math.min(light.h - 1, Math.floor((y * light.h) / h));
    for (let x = 0; x < w; x++) {
      const li = (ly * light.w + Math.min(light.w - 1, Math.floor((x * light.w) / w))) * 4;
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) rgba[i + c] = Math.min(255, Math.round(rgba[i + c] + light.rgba[li + c] * strength));
    }
  }
}

/** The mean colour (0-1) of an image's pixels in columns [x0, x1) and rows [y0, y1). */
function average(image, x0, x1, y0, y1) {
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * image.w + x) * 4;
      for (let c = 0; c < 3; c++) sum[c] += image.rgba[i + c];
      n++;
    }
  }
  return sum.map((v) => (n ? v / n / 255 : 1));
}

/** A decoded (bottom-up) image with its rows top-down, as image editors show it. */
function flipRows({ rgba, w, h }) {
  const out = Buffer.alloc(rgba.length);
  for (let y = 0; y < h; y++) rgba.copy(out, (h - 1 - y) * w * 4, y * w * 4, (y + 1) * w * 4);
  return { rgba: out, w, h };
}

const pixelsOf = (A, b, tv) => (tv['image data'] && tv['image data'].length ? tv['image data'] : A.stream(b, tv.m_StreamData));

/** Share of pixels with alpha above half, and the largest colour channel spread (2nd-98th percentile). */
function stats(rgba) {
  let opaque = 0;
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  const n = rgba.length / 4;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] > 127) opaque++;
    hist[0][rgba[i]]++;
    hist[1][rgba[i + 1]]++;
    hist[2][rgba[i + 2]]++;
  }
  let range = 0;
  for (const h of hist) {
    let lo = 0;
    let hi = 255;
    for (let a = 0, k = 0; k < 256; k++) if ((a += h[k]) > n * 0.02) {
      lo = k;
      break;
    }
    for (let a = 0, k = 255; k >= 0; k--) if ((a += h[k]) > n * 0.02) {
      hi = k;
      break;
    }
    range = Math.max(range, hi - lo);
  }
  return { opaque: opaque / n, range };
}

/**
 * An eye's coded map, as the eye shader reads it: red is the iris shade, from _ColorMin to
 * _ColorMax between _Min and _Max (and darkens it towards the pupil); green and blue blend in
 * _ColorG and _ColorB.
 */
function eyeColors(rgba, colors, floats) {
  const C = (k) => { const c = colors.get(k); return c ? [c.r, c.g, c.b] : [1, 1, 1]; };
  const F = (k, d) => (floats.has(k) ? floats.get(k) : d);
  const L = C('_ColorMin'), H = C('_ColorMax'), G = C('_ColorG'), B = C('_ColorB');
  const lo = F('_Min', 0), hi = Math.max(F('_Max', 1), lo + 1e-3);
  const gk = F('_GLerpIntensity', 1), bk = F('_BLerpIntensity', 1);
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i] / 255, g = (rgba[i + 1] / 255) * gk, b = (rgba[i + 2] / 255) * bk;
    const t = Math.min(1, Math.max(0, (r - lo) / (hi - lo)));
    for (let c = 0; c < 3; c++) {
      let v = (L[c] + t * (H[c] - L[c])) * Math.min(1, r * 1.4);
      v = v * (1 - b) + B[c] * b;
      v = v * (1 - g) + G[c] * g;
      rgba[i + c] = Math.round(Math.min(1, Math.max(0, v)) * 255);
    }
  }
}

function hairColors(rgba, low, high, part) {
  const L = [low.r, low.g, low.b];
  const H = [high.r, high.g, high.b];
  const T = part ? [part.r, part.g, part.b] : [0, 0, 0];
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i] / 255;
    const g = part ? rgba[i + 1] / 255 : 0;
    for (let c = 0; c < 3; c++) {
      const v = (L[c] + r * (H[c] - L[c])) * (1 - g) + T[c] * g;
      rgba[i + c] = Math.round(Math.min(1, Math.max(0, v)) * 255);
    }
  }
}

function glb({ prims, images, materials }) {
  const chunks = [];
  let length = 0;
  const views = [];
  const view = (buf) => {
    views.push({ buffer: 0, byteOffset: length, byteLength: buf.length });
    chunks.push(buf);
    length += buf.length;
    const pad = (4 - (length % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      length += pad;
    }
    return views.length - 1;
  };
  const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  const accessors = [];
  const accessor = (a, type, componentType, count) => {
    accessors.push({ bufferView: view(bytes(a)), componentType, count, type });
    return accessors.length - 1;
  };
  const meshes = [];
  const shared = new Map();
  for (const p of prims) {
    if (!shared.has(p.P)) {
      const count = p.P.length / 3;
      shared.set(p.P, { POSITION: accessor(p.P, 'VEC3', 5126, count), NORMAL: accessor(p.N, 'VEC3', 5126, count), TEXCOORD_0: accessor(p.U, 'VEC2', 5126, count) });
    }
    // 16-bit indices when the mesh allows (every game mesh so far): half the size
    const small = p.P.length / 3 <= 65535;
    const idx = small ? Uint16Array.from(p.idx) : p.idx;
    meshes.push({ ...(p.name ? { name: p.name } : {}), primitives: [{ attributes: shared.get(p.P), indices: accessor(idx, 'SCALAR', small ? 5123 : 5125, p.idx.length), material: p.material }] });
  }
  const imageEntries = images.map((png) => ({ bufferView: view(png), mimeType: 'image/png' }));
  const doc = {
    asset: { version: '2.0', generator: 'LUK.GG Reskinner' },
    scene: 0,
    scenes: [{ nodes: meshes.map((_, i) => i) }],
    nodes: meshes.map((_, i) => ({ mesh: i })),
    meshes,
    materials,
    textures: images.map((_, i) => ({ source: i })),
    images: imageEntries,
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: length }],
  };
  if (!images.length) (delete doc.textures, delete doc.images);
  let js = Buffer.from(JSON.stringify(doc), 'utf8');
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + js.length + 8 + length, 8);
  head.writeUInt32LE(js.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, js, binHead, ...chunks]);
}

const crc32 = (buf) => zlib.crc32 ? zlib.crc32(buf) : crcTable(buf);
const TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crcTable(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

module.exports = { exportGlb, collect, vertexData, euler, trs, crc32 };
