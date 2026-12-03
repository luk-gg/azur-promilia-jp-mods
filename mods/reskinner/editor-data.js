'use strict';
// The game data the AP editor window (editor\, from LUK.GG Studio) reads, made from the installed
// game in JavaScript (ports of Studio's ap_modding/anim.py and preview_bindings.py, MIT):
//   motions(A, parts, clips, outDir)  test animations: <clip>.npz with Unity-space world matrices
//                                      of every bone at 30 frames per second (anim.export_motions)
//   bindings(A, parts, glb, storeDir) the original game weights of the outfit's unskinned meshes
//                                      that the editor's proportion preview restores
//   writeBindings(storeDir, file)     preview-bindings.npz from every outfit's records
const fs = require('fs');
const path = require('path');
const { npz } = require('./npz');
const { collect, vertexData, euler, crc32 } = require('./models');

const TRANSFORM = 4;
const DIMS = { 1: 3, 2: 4, 3: 3, 4: 3 }; // position, quaternion, scale, euler

// The clips LUK.GG Studio exports for the editor's Test animation, and where it looks for them.
const MOTION_CLIPS = ['Idle', 'Walk', 'Run', 'FastRun', 'RunStart', 'SlowWalk_Loop', 'Jump', 'DoubleJump', 'FallHigh',
  'Personal1', 'Personal2', 'Personal3', 'FormationAdmission', 'Evade_Front', 'Skill1'];

/** The clip asset paths of an outfit (Studio's library.prepare search order). */
function motionClips(A, { modelId, heroId, body }) {
  const bases = [`3C/${modelId}/Base`, `3C/${heroId}/Base`, `3C/1${body}0/Base`];
  const all = [...A.paths.keys()].filter((p) => p.startsWith('Assets/Arts/Character/Animation/3C/') && p.endsWith('.anim'));
  const out = [];
  for (const clip of MOTION_CLIPS) {
    for (const base of bases) {
      const prefix = `Assets/Arts/Character/Animation/${base}/`;
      const hits = all.filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/') && p.endsWith(`@${clip}.anim`)).sort();
      if (hits.length) {
        out.push(hits[0]);
        break;
      }
    }
  }
  return out;
}

// ---- matrices: row-major arrays of 16, Unity space
const mul = (a, b) => {
  const o = new Float64Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c];
  return o;
};
/** anim._trs: rotation (normalized quaternion x, y, z, w) times scale per column, then position. */
function trs(p, q, s) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) + 1e-12;
  const [x, y, z, w] = [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
  return Float64Array.of(
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y - z * w) * s[1], 2 * (x * z + y * w) * s[2], p[0],
    2 * (x * y + z * w) * s[0], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z - x * w) * s[2], p[1],
    2 * (x * z - y * w) * s[0], 2 * (y * z + x * w) * s[1], (1 - 2 * (x * x + y * y)) * s[2], p[2],
    0, 0, 0, 1,
  );
}

/** The outfit's skeleton: bones in parent-first order with rest values (anim.Skeleton). */
function skeleton(A, parts) {
  const { bones } = collect(A, parts);
  const parentOf = (h) => {
    const p = bones.get(h).parent;
    return p !== h && bones.has(p) ? p : undefined;
  };
  const order = [];
  const seen = new Set();
  const visit = (h) => {
    if (seen.has(h)) return;
    const p = parentOf(h);
    if (p !== undefined) visit(p);
    seen.add(h);
    order.push(h);
  };
  for (const h of bones.keys()) visit(h);
  const pathOf = (h) => {
    const names = [];
    for (let k = h; k !== undefined; k = parentOf(k)) names.push(bones.get(k).name);
    return names.reverse().join('/');
  };
  return { bones, order, parentOf, pathOf };
}

/** Every curve of one clip, evaluated at any time (anim.Curves). */
function curves(clip) {
  const data = clip.m_MuscleClip.m_Clip.data;
  const streamed = data.m_StreamedClip;
  const dense = data.m_DenseClip;
  const nStreamed = streamed.curveCount;
  const nDense = dense.m_CurveCount;
  const constant = data.m_ConstantClip.data || [];
  const rate = dense.m_SampleRate || 30;
  const begin = dense.m_BeginTime;
  const frames = dense.m_FrameCount;
  const samples = dense.m_SampleArray || [];
  const keys = new Map();
  const raw = Buffer.from(Uint32Array.from(streamed.data || []).buffer);
  for (let pos = 0; pos + 8 <= raw.length; ) {
    const time = raw.readFloatLE(pos);
    const count = raw.readInt32LE(pos + 4);
    pos += 8;
    for (let k = 0; k < count && pos + 20 <= raw.length; k++) {
      const index = raw.readInt32LE(pos);
      const key = [time, raw.readFloatLE(pos + 4), raw.readFloatLE(pos + 8), raw.readFloatLE(pos + 12), raw.readFloatLE(pos + 16)];
      pos += 20;
      if (Number.isFinite(time) && Math.abs(time) < 1e6) {
        if (!keys.has(index)) keys.set(index, []);
        keys.get(index).push(key);
      }
    }
  }
  for (const list of keys.values()) list.sort((a, b) => a[0] - b[0]);
  return (index, t) => {
    if (index < nStreamed) {
      const list = keys.get(index);
      if (!list || !list.length) return null;
      // the last key at or before t (bisect_right - 1, at least the first)
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid][0] <= t) lo = mid + 1;
        else hi = mid;
      }
      const [time, a, b, c, d] = list[Math.max(lo - 1, 0)];
      const dt = Math.max(t - time, 0);
      return ((a * dt + b) * dt + c) * dt + d;
    }
    index -= nStreamed;
    if (index < nDense) {
      if (!frames || !nDense) return null;
      const f = (t - begin) * rate;
      const f0 = Math.min(Math.max(Math.floor(f), 0), frames - 1);
      const f1 = Math.min(f0 + 1, frames - 1);
      const w = Math.min(Math.max(f - f0, 0), 1);
      return (1 - w) * samples[f0 * nDense + index] + w * samples[f1 * nDense + index];
    }
    index -= nDense;
    return index < constant.length ? constant[index] : null;
  };
}

/** World matrices (Unity space) of every bone at every frame of a clip (anim.sample_clip). */
function sampleClip(clip, sk, fps = 30) {
  const value = curves(clip);
  const start = clip.m_MuscleClip.m_StartTime;
  const stop = clip.m_MuscleClip.m_StopTime;
  const count = Math.max(0, Math.ceil((stop + 1e-6 - start) / (1 / fps)));
  const byPath = new Map([...sk.bones.keys()].map((h) => [crc32(Buffer.from(sk.pathOf(h), 'utf8')) >>> 0, h]));
  const channels = [];
  let index = 0;
  for (const b of clip.m_ClipBindingConstant.genericBindings) {
    const transform = b.typeID === TRANSFORM;
    const dims = transform ? DIMS[b.attribute] || 1 : 1;
    const h = byPath.get(Number(b.path) >>> 0);
    if (transform && h !== undefined) channels.push([h, b.attribute, index]);
    index += dims;
  }
  const slot = new Map(sk.order.map((h, i) => [h, i]));
  const parents = sk.order.map((h) => {
    const p = sk.parentOf(h);
    return p === undefined ? -1 : slot.get(p);
  });
  const rest = sk.order.map((h) => {
    const b = sk.bones.get(h);
    return { pos: [b.position.x, b.position.y, b.position.z], rot: b.rotation.slice(), scale: [b.scale.x, b.scale.y, b.scale.z] };
  });
  const N = sk.order.length;
  const worlds = (locals, out, at) => {
    const w = [];
    for (let i = 0; i < N; i++) {
      w[i] = parents[i] < 0 ? locals[i] : mul(w[parents[i]], locals[i]);
      out.set(w[i], at + i * 16);
    }
  };
  const restWorld = new Float64Array(N * 16);
  worlds(rest.map((r) => trs(r.pos, r.rot, r.scale)), restWorld, 0);
  const world = new Float64Array(count * N * 16);
  for (let f = 0; f < count; f++) {
    const t = start + f * (1 / fps);
    const pose = rest.map((r) => ({ pos: r.pos.slice(), rot: r.rot.slice(), scale: r.scale.slice() }));
    for (const [h, attribute, first] of channels) {
      const n = DIMS[attribute];
      const v = [];
      for (let k = 0; k < n; k++) v.push(value(first + k, t));
      if (v.some((x) => x === null || x === undefined)) continue;
      const p = pose[slot.get(h)];
      if (attribute === 1) p.pos = v;
      else if (attribute === 2) p.rot = v;
      else if (attribute === 3) p.scale = v;
      else p.rot = euler(v[0], v[1], v[2]);
    }
    worlds(pose.map((p) => trs(p.pos, p.rot, p.scale)), world, f * N * 16);
  }
  return {
    names: { strings: sk.order.map((h) => sk.bones.get(h).name) },
    parents: { dtype: '<i8', shape: [N], data: BigInt64Array.from(parents.map(BigInt)) },
    rest_world: { dtype: '<f8', shape: [N, 4, 4], data: restWorld },
    world: { dtype: '<f8', shape: [count, N, 4, 4], data: world },
    fps,
    animated: { dtype: '<i8', shape: [], data: BigInt64Array.of(BigInt(channels.length)) },
  };
}

/** Write the outfit's test animations into outDir (<clip>.npz); returns [[name, frames]]. */
function motions(A, parts, ids, outDir) {
  const sk = skeleton(A, parts);
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const clipPath of motionClips(A, ids)) {
    const b = A.at(clipPath);
    const obj = b.objects.find((o) => o.cls === 74);
    if (!obj) continue;
    const clip = A.read(b, obj);
    const data = sampleClip(clip, sk);
    const name = String(clip.m_Name).split('@').pop();
    const file = path.join(outDir, `${name}.npz`);
    fs.writeFileSync(`${file}.writing`, npz({ name: { strings: [name], shape: [] }, ...data }));
    fs.renameSync(`${file}.writing`, file);
    written.push([name, data.world.shape[0]]);
  }
  return written;
}

// ---- original weights for the editor's proportion preview (preview_bindings)

const ALLOWED = path.join(__dirname, 'editor', 'src', 'ap_modding', 'data', 'preview_binding_meshes.json');

/** The (part, mesh) of every unskinned mesh node of a .glb. */
function unskinned(glb) {
  const doc = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
  const out = new Set();
  for (const node of doc.nodes || []) {
    if (node.mesh === undefined || node.skin !== undefined) continue;
    const extra = (doc.meshes[node.mesh] || {}).extras || node.extras || {};
    if (extra.ap_part && extra.ap_mesh_name) out.add(`${extra.ap_part}|${extra.ap_mesh_name}`);
  }
  return out;
}

/**
 * The original game weights of the outfit's unskinned meshes that the preview restores (the
 * set Studio lists), kept as one JSON record per mesh in storeDir. Returns how many.
 */
function bindings(A, parts, glb, storeDir) {
  const allowed = new Set(JSON.parse(fs.readFileSync(ALLOWED, 'utf8')).meshes);
  const wanted = new Set([...unskinned(glb)].filter((id) => allowed.has(id)));
  if (!wanted.size) return 0;
  // bones of every part, first one wins (proportions.original_model)
  const byHash = new Map();
  const pending = [];
  for (const asset of [...new Set(parts)].sort()) {
    const b = A.at(asset);
    for (const o of b.objects) {
      if (o.cls !== 114) continue;
      const v = A.read(b, o);
      if (!Array.isArray(v.meshDatas)) continue;
      for (const md of v.meshDatas) {
        for (const bone of md.bones || []) if (!byHash.has(bone.boneHash)) byHash.set(bone.boneHash, bone);
        pending.push({ asset, b, md });
      }
      break;
    }
  }
  const pathOf = (h) => {
    const names = [];
    const seen = new Set();
    for (let k = h; byHash.has(k) && !seen.has(k); k = byHash.get(k).parentHash) {
      seen.add(k);
      names.push(byHash.get(k).boneName);
    }
    return names.reverse().join('/');
  };
  const nameByPath = new Map([...byHash.keys()].map((h) => [crc32(Buffer.from(pathOf(h), 'utf8')) >>> 0, byHash.get(h).boneName]));
  const parents = {};
  for (const bone of byHash.values()) parents[bone.boneName] = byHash.has(bone.parentHash) ? byHash.get(bone.parentHash).boneName : null;
  fs.mkdirSync(storeDir, { recursive: true });
  let count = 0;
  for (const { asset, b, md } of pending) {
    const identity = `${asset}|${md.meshName}`;
    if (!wanted.has(identity)) continue;
    const ref = A.resolve(b, md.mesh);
    if (!ref) continue;
    const mesh = A.read(ref.b, ref.obj);
    const vd = vertexData(A, ref.b, mesh);
    const jn = vd.dims(13);
    if (!jn) continue;
    const joints = vd.read(13);
    const wn = vd.dims(12);
    // Studio keeps a record only when its weights have the joints' shape (preview_bindings._valid)
    if (wn && wn !== jn) continue;
    const weights = wn ? vd.read(12) : null;
    const n = vd.count;
    const slots = new Array(n * jn);
    const w = new Array(n * jn);
    for (let v = 0; v < n; v++) {
      for (let k = 0; k < jn; k++) {
        slots[v * jn + k] = joints[v * jn + k];
        w[v * jn + k] = weights ? weights[v * wn + k] : 1;
      }
    }
    const names = (mesh.m_BoneNameHashes || []).map((h) => nameByPath.get(h >>> 0) || `__unmapped_${h >>> 0}`);
    const record = { identity, names, jn, slots, weights: w, parents };
    const file = path.join(storeDir, `${require('crypto').createHash('sha1').update(identity).digest('hex')}.json`);
    fs.writeFileSync(file, JSON.stringify(record));
    count++;
  }
  return count;
}

/** preview-bindings.npz (Studio's layout) from every stored record; written whole or not at all. */
function writeBindings(storeDir, file, game = {}) {
  let records = [];
  try {
    records = fs.readdirSync(storeDir).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(fs.readFileSync(path.join(storeDir, n), 'utf8')));
  } catch {}
  records.sort((a, b) => (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0));
  const manifest = {};
  const arrays = {};
  records.forEach((r, number) => {
    const prefix = `mesh_${number}`;
    manifest[r.identity] = { prefix, parents: r.parents };
    const n = r.slots.length / r.jn;
    arrays[`${prefix}_names`] = { strings: r.names };
    arrays[`${prefix}_slots`] = { dtype: '<u2', shape: [n, r.jn], data: Uint16Array.from(r.slots) };
    arrays[`${prefix}_weights`] = { dtype: '<f4', shape: [n, r.jn], data: Float32Array.from(r.weights) };
  });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.writing`, npz({ manifest: JSON.stringify(manifest), game: JSON.stringify(game), ...arrays }));
  fs.renameSync(`${file}.writing`, file);
  return records.length;
}

// ---- character height for an appearance Studio's list does not have (studio_roster.prepare_height_model)

const HEIGHTS = path.join(__dirname, 'editor', 'src', 'ap_modding', 'data', 'character_heights.json');

/**
 * Make sure the editor knows this appearance's height: listed in Studio's character_heights.json,
 * else measured here and kept in `file` (data\reskinner\editor\height-models.json, one game build).
 * Measured as Studio measures it: the bounds of every mesh of the parts at neutral proportions,
 * i.e. their own vertices (height = top - bottom, floor = bottom). Returns 'listed', 'kept',
 * 'measured' or why it could not.
 */
/** Whether a height-models.json `game` key names the game build `A` was opened from. */
function sameHeightBuild(A, game) {
  return game != null && (String(game) === String(A.m.build) ||
    (A.manifestFile != null && String(game) === path.basename(A.manifestFile, '.bytes')));
}

function ensureHeight(A, parts, file, row) {
  const listed = JSON.parse(fs.readFileSync(HEIGHTS, 'utf8')).models;
  if (listed.some((r) => r.id === row.modelId && r.skin === row.skin)) return 'listed';
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  // keyed by the manifest's build (what the builder checks); files from before this used the
  // manifest's file name, which names the same build only when it is this game's manifest
  if (!sameHeightBuild(A, saved.game)) saved = { models: [] };
  saved.game = String(A.m.build);
  if (!Array.isArray(saved.models)) saved.models = [];
  if (saved.models.some((r) => r.id === row.modelId && r.skin === row.skin)) return 'kept';
  let lo = Infinity;
  let hi = -Infinity;
  for (const asset of [...new Set(parts)].sort()) {
    const b = A.at(asset);
    const part = b.objects.find((o) => o.cls === 114 && Array.isArray(A.read(b, o).meshDatas));
    if (!part) continue;
    for (const md of A.read(b, part).meshDatas) {
      const ref = A.resolve(b, md.mesh);
      if (!ref) continue;
      const p = vertexData(A, ref.b, A.read(ref.b, ref.obj)).read(0);
      if (!p) continue;
      for (let i = 1; i < p.length; i += 3) {
        if (p[i] < lo) lo = p[i];
        if (p[i] > hi) hi = p[i];
      }
    }
  }
  const height = hi - lo;
  if (!(height > 0.5 && height < 4)) return `not measured (unexpected height ${height})`;
  const record = {
    id: row.modelId, hero_id: row.heroId, name: row.name, body: row.body, skin: row.skin,
    height, floor: lo, folder: `${row.name} (${row.heroId})`, prefab: row.prefab,
    animation_ids: [...new Set([row.heroId, row.modelId])],
  };
  saved.models = saved.models.filter((r) => !(r.id === record.id && r.skin === record.skin)).concat(record);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.writing`, JSON.stringify(saved, null, 1));
  fs.renameSync(`${file}.writing`, file);
  return 'measured';
}

module.exports = { motions, motionClips, sampleClip, bindings, writeBindings, ensureHeight, sameHeightBuild, MOTION_CLIPS };
