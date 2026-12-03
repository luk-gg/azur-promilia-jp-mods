'use strict';
/* Follow LUK.GG Studio modbuild.py and body_repair.py (MIT).
 * Append the saved waist surface to each native detail level and retain its skin bindings. */
const path = require('path');
const { Layout, weights, refreshBoneBounds } = require('./modbuild-mesh');
const { asVec, bonePaths, boneWorld, hash, inverse, matTo } = require('./modbuild-math');

const PART = 'Assets/ResourcesAssets/Character/Part/ast_1_05_cloth_016_lod0.asset';
const PROFILE = 'anais_016_waist';
const SAMPLE = [-0.08377018, 1.0118376, 0.07949593];
const FALLBACK = { Spine1: 'Spine', Spine: 'LowerBack', LowerBack: 'Hips' };

function validate(builder, entry) {
  if (entry.profile !== PROFILE || entry.part !== PART || entry.mesh !== 'mesh_clothtrans' ||
      !builder.mod.parts.includes(PART)) throw new Error('Body repair does not match this outfit.');
  const data = builder.load(entry.file);
  const { positions, normals, tangents, uv, triangles, weights: skin, names } = data;
  const n = positions?.shape[0], count = names?.shape[0];
  const shape = (a, rows, cols) => a?.shape.length === 2 && a.shape[0] === rows && a.shape[1] === cols;
  if (Object.keys(data).length !== 7 || !(n >= 3 && n <= 5000) || !(count >= 1 && count <= 64) ||
      !shape(positions, n, 3) || !shape(normals, n, 3) || !shape(tangents, n, 4) || !shape(uv, n, 2) ||
      names.shape.length !== 1 || !['U', 'S'].includes(names.kind) || new Set(names.data).size !== count ||
      !shape(skin, n, count) || !shape(triangles, triangles?.shape[0], 3) ||
      !['i', 'u'].includes(triangles.kind) || triangles.shape[0] < 1 || triangles.shape[0] > 10000 ||
      !triangles.data.every((x) => x >= 0 && x < n)) throw new Error('Invalid body repair arrays.');
  for (const a of [positions, normals, tangents, uv, skin]) {
    if (a.kind !== 'f' || !a.data.every(Number.isFinite)) throw new Error('Invalid body repair vertex values.');
  }
  const allowed = new Set(['Hips', 'LowerBack', 'Spine', 'Spine1', ...(builder.mod.jiggle || []).map((j) => j.bone)]);
  for (const side of ['Left', 'Right']) for (const name of ['FrontUpLegAssist', 'BackUpLegAssist', 'SideUpLegAssist', 'UpLegAdjust']) {
    allowed.add(side + name);
  }
  if (names.data.some((n) => !allowed.has(n))) throw new Error('Unsupported body repair carrier.');
  for (let r = 0; r < n; r++) {
    const row = skin.data.subarray(r * count, (r + 1) * count);
    if (row.some((x) => x < 0) || Math.abs(row.reduce((a, b) => a + b, 0) - 1) > 2e-5) {
      throw new Error('Body repair skin weights are not normalized.');
    }
  }
  return data;
}

function carrierSlots(builder, tree, bones, carriers) {
  const worlds = boneWorld(bones), fullPath = bonePaths(bones);
  const byName = new Map(bones.map((bone) => [bone.boneName, bone]));
  const slots = new Map(tree.m_BoneNameHashes.map((h, i) => [h >>> 0, i]));
  return carriers.map((original) => {
    let name = original;
    while (!byName.has(name)) {
      if (name === 'Hips') throw new Error('Missing Hips carrier in this detail level.');
      if (name.startsWith('AP_')) {
        const parent = builder.mod.jiggle?.find((j) => j.bone === name)?.parent;
        if (!parent) throw new Error('Missing body repair jiggle carrier.');
        name = parent;
      } else {
        const leg = (name.startsWith('Left') ? 'Left' : 'Right') + 'UpLeg';
        name = FALLBACK[name] || (byName.has(leg) ? leg : 'Hips');
      }
    }
    const bone = byName.get(name), h = hash(fullPath(bone.boneHash));
    if (!slots.has(h)) {
      slots.set(h, tree.m_BoneNameHashes.length);
      tree.m_BoneNameHashes.push(h);
      tree.m_BindPose.push(matTo(inverse(worlds.get(bone.boneHash))));
      tree.m_BonesAABB.push({ m_Min: asVec([0, 0, 0]), m_Max: asVec([0, 0, 0]) });
    }
    return slots.get(h);
  });
}

function append(builder, ref, bones, patch, prototype) {
  const tree = builder.tree(ref), [sub] = tree.m_SubMeshes;
  if (tree.m_SubMeshes.length !== 1 || sub.topology !== 0 || sub.firstByte !== 0) {
    throw new Error('Unexpected body repair submesh layout.');
  }
  const old = builder.layout(ref, tree, true);
  if (!old.channel(12) || !old.channel(13) || !old.channel(4)) throw new Error('Missing body repair skin or UV data.');
  const added = patch.positions.shape[0], n = old.n + added;
  const vd = tree.m_VertexData;
  vd.m_VertexCount = n;
  let bytes = 0;
  old.strides.forEach((stride) => { bytes = Math.ceil(bytes / 16) * 16 + n * stride; });
  vd.m_DataSize = Buffer.alloc(bytes);
  const expanded = new Layout(tree);
  old.strides.forEach((stride, stream) => {
    const src = old.starts[stream], dst = expanded.starts[stream];
    old.data.copy(expanded.data, dst, src, src + old.n * stride);
    for (let i = old.n; i < n; i++) {
      old.data.copy(expanded.data, dst + i * stride, src + prototype * stride, src + (prototype + 1) * stride);
    }
  });
  for (const [index, values] of [[0, patch.positions], [1, patch.normals], [2, patch.tangents], [4, patch.uv]]) {
    const ch = expanded.channel(index);
    if (!ch) continue;
    const width = values.shape[1];
    for (let i = 0; i < added; i++) ch.set(old.n + i, values.data.subarray(i * width, (i + 1) * width));
  }
  const slots = carrierSlots(builder, tree, bones, patch.names.data);
  const skin = weights(expanded), indices = expanded.channel(13);
  for (let r = 0; r < added; r++) {
    const columns = new Map();
    slots.forEach((slot, i) => columns.set(slot, (columns.get(slot) || 0) + patch.weights.data[r * slots.length + i]));
    const rank = [...columns].sort((a, b) => b[1] - a[1]).slice(0, skin.dims);
    const total = Math.max(1e-12, rank.reduce((sum, [, value]) => sum + value, 0));
    skin.set(old.n + r, Array.from({ length: skin.dims }, (_, i) => (rank[i]?.[1] || 0) / total));
    indices.set(old.n + r, Array.from({ length: indices.dims }, (_, i) => rank[i]?.[0] || 0));
  }
  const original = tree.m_IndexBuffer;
  const width = tree.m_IndexFormat === 0 ? 2 : 4, oldCount = original.length / width;
  const appendIndices = patch.triangles.data.map((i) => i + old.n - sub.baseVertex);
  if (appendIndices.some((i) => i > 65535)) tree.m_IndexFormat = 1;
  const newWidth = tree.m_IndexFormat === 0 ? 2 : 4, count = oldCount + appendIndices.length;
  const raw = Buffer.alloc(count * newWidth);
  if (width === newWidth) original.copy(raw);
  else for (let i = 0; i < oldCount; i++) raw.writeUInt32LE(original.readUInt16LE(2 * i), i * newWidth);
  const write = newWidth === 2 ? 'writeUInt16LE' : 'writeUInt32LE';
  appendIndices.forEach((i, k) => raw[write](i, (oldCount + k) * newWidth));
  tree.m_IndexBuffer = raw;
  sub.indexCount = count;
  sub.vertexCount = n - sub.firstVertex;
  const pos = expanded.channel(0), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let r = 0; r < n; r++) pos.row(r, 3).forEach((v, i) => {
    lo[i] = Math.min(lo[i], v);
    hi[i] = Math.max(hi[i], v);
  });
  const bounds = { m_Center: asVec(lo.map((v, k) => (v + hi[k]) / 2)),
    m_Extent: asVec(lo.map((v, k) => (hi[k] - v) / 2)) };
  tree.m_LocalAABB = sub.localAABB = bounds;
  refreshBoneBounds(tree, expanded);
  return { body_vertices_added: added, body_triangles_added: patch.triangles.shape[0] };
}

function repair(builder) {
  const entries = builder.mod.body_repairs ?? [];
  if (!Array.isArray(entries) || entries.length > 1) throw new Error('Invalid body repair list.');
  for (const entry of entries) {
    const patch = validate(builder, entry);
    if (!builder.mod.remove_skirt) continue;
    let lods = 0;
    for (const [part, holder] of builder.details(PART)) {
      const md = builder.tree(holder).meshDatas.find((m) => m.meshName === entry.mesh);
      const ref = md && builder.resolve(holder, md.mesh);
      if (!ref) continue;
      const layout = builder.layout(ref, builder.A.read(ref.b, ref.obj));
      const points = layout.channel(0);
      let prototype = 0, best = Infinity;
      for (let i = 0; i < layout.n; i++) {
        const distance = points.row(i, 3).reduce((d, v, k) => d + (v - SAMPLE[k]) ** 2, 0);
        if (distance < best) { best = distance; prototype = i; }
      }
      const counts = append(builder, ref, md.bones, patch, prototype);
      const used = new Set(builder.tree(ref).m_BoneNameHashes.map((h) => h >>> 0));
      const fullPath = bonePaths(md.bones);
      for (const bone of md.bones) if (used.has(hash(fullPath(bone.boneHash))) && !md.useBoneHashes.includes(bone.boneHash)) {
        md.useBoneHashes.push(bone.boneHash);
      }
      builder.meshes.push({ part: path.basename(part), mesh: entry.mesh, ...counts });
      lods++;
    }
    if (!lods) throw new Error('No installed detail level accepts this body repair.');
    builder.notes.push('Anais 016 waist restored in ' + lods + ' mesh detail levels');
  }
}

module.exports = { repair };
