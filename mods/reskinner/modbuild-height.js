'use strict';
/* Follow LUK.GG Studio modbuild.py, character_height.py and proportions.py (MIT).
 * Compensate the rig in rest and animation space, then normalize its visual height. */
const fs = require('fs');
const path = require('path');
const catalog = require('./editor/src/ap_modding/data/character_heights.json');
const { asVec, vec, hash, boneWorld, bonePaths, inverse, mul, transform, norm } = require('./modbuild-math');
const { Layout, weights, validateSkin, refreshBoneBounds } = require('./modbuild-mesh');

const limits = {
  body_width: [0.70, 1.30], body_depth: [0.70, 1.30], head_size: [0.75, 1.25],
  head_width: [0.85, 1.15], head_depth: [0.85, 1.15], torso_size: [0.85, 1.15],
  neck_size: [0.85, 1.15], arm_size: [0.80, 1.20], upper_arm_size: [0.85, 1.15],
  forearm_size: [0.85, 1.15], leg_size: [0.80, 1.20], upper_leg_size: [0.85, 1.15],
  lower_leg_size: [0.85, 1.15], hand_size: [0.85, 1.15], foot_size: [0.85, 1.15],
};
const different = (v) => Math.abs(v - 1) > 1e-7;
const controlNames = Object.keys(limits).filter((k) => k !== 'body_width' && k !== 'body_depth');
const nonneutral = (p) => controlNames.some((k) => different(p[k]));
const factorVector = (f) => Array.isArray(f) ? f : [f, f, f];
const key = ({ b, obj }) => b.id + ':' + obj.pathId;
const scaleVector = (v, f) => asVec(vec(v).map((n, i) => n * f[i]));
// a measured row's prefab is written without the Assets/ResourcesAssets/ prefix (reskinner.js heightRow)
const prefabPath = (p) => (p && !p.startsWith('Assets/') ? 'Assets/ResourcesAssets/' + p : p);

function validate(builder) {
  const { character_height: spec, parts } = builder.mod;
  if (spec == null) return null;
  if (![1, 2].includes(spec.version)) throw new Error('Unsupported character_height version.');
  const cid = String(spec.character_id);
  const matches = (r) => r.id === cid && r.skin === spec.skin;
  let row = catalog.models.find(matches);
  if (!row && builder.A.dataDir) {
    const file = path.join(builder.A.dataDir, 'reskinner', 'editor', 'height-models.json');
    try {
      const extra = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (require('./editor-data').sameHeightBuild(builder.A, extra.game) && Array.isArray(extra.models)) row = extra.models.find(matches);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const native = Number(spec.source_height);
  if (!row || !Number.isFinite(native) || Math.abs(native - row.height) > 1e-6 ||
      !parts.some((p) => p.replace(/_(?:lod[0-5]|extra|extramobile)\.asset$/, '').endsWith('_' + row.skin)) ||
      (spec.prefab && spec.prefab !== row.prefab)) {
    throw new Error('Height source measurement does not match this character/outfit.');
  }
  const requested = Number(spec.height), lo = catalog.minimum.height, hi = catalog.maximum.height;
  if (!(requested >= lo - 1e-6 && requested <= hi + 1e-6)) throw new Error('Height is outside the playable model range.');
  const height = Math.max(lo, Math.min(hi, requested));
  const scale = height / native;
  if (spec.scale !== undefined && !(Math.abs(Number(spec.scale) - scale) <= 1e-6)) {
    throw new Error('Height scale and requested height disagree.');
  }
  const values = spec.proportions ?? {};
  if (typeof values !== 'object' || Array.isArray(values) ||
      Object.keys(values).some((k) => !Object.prototype.hasOwnProperty.call(limits, k))) {
    throw new Error('Unknown character proportion controls.');
  }
  const proportions = Object.fromEntries(Object.entries(limits).map(([k, [min, max]]) => {
    const v = Number(values[k] ?? 1);
    if (!(v >= min - 1e-6 && v <= max + 1e-6)) throw new Error(k + ' is outside its supported range.');
    return [k, Math.max(min, Math.min(max, v))];
  }));
  if (Math.abs(scale - 1) < 1e-7 && Object.values(proportions).every((v) => Math.abs(v - 1) < 1e-7)) return null;
  return { cid, row, scale, height, proportions, version: spec.version, proportionedHeight: spec.proportioned_height };
}

function share(builder, owners) {
  const spec = builder.height = validate(builder);
  if (!spec) return;
  const { cid, row, scale, proportions } = spec;
  const name = require('path').basename(builder.dir);
  const mine = prefabPath(row.prefab);
  let owner = owners.get(cid);
  if (!owner) {
    owner = { name, scale, proportions, prefabs: new Set(), all: false };
    owners.set(cid, owner);
  } else {
    if (Math.abs(scale - owner.scale) > 1e-6 ||
        Object.keys(proportions).some((k) => Math.abs(proportions[k] - owner.proportions[k]) > 1e-6)) {
      throw new Error(name + ' and ' + owner.name + ' request different proportions for ' + cid);
    }
    builder.skipHeight = owner.all || owner.prefabs.has(mine);
    builder.skipPrefabs = new Set(owner.prefabs);
    builder.log('Sharing height/proportions for ' + cid + ' with ' + owner.name);
  }
  if (mine) owner.prefabs.add(mine);
  else owner.all = true;
  builder.skipAnimations = new Set();
  if (nonneutral(proportions)) for (const id of row.animation_ids || [cid]) {
    const idKey = 'animation:' + id;
    const previous = owners.get(idKey);
    if (!previous) owners.set(idKey, { name, proportions });
    else {
      if (controlNames.some((k) => Math.abs(previous.proportions[k] - proportions[k]) > 1e-6)) {
        throw new Error(name + ' and ' + previous.name + ' request different proportions for shared animations.');
      }
      builder.skipAnimations.add(id);
    }
  }
}

function relativeScales(parents, values, worlds) {
  const anchors = new Map();
  const torso = ['LowerBack', 'Spine', 'Spine1'].find((n) => parents.has(n));
  const paired = (name) => ['Left' + name, 'Right' + name];
  for (const [control, names, overall] of [
    ['torso_size', [torso]], ['neck_size', ['Neck']], ['head_size', ['Head']],
    ['arm_size', paired('Arm')], ['leg_size', paired('UpLeg')],
    ['hand_size', paired('Hand')], ['foot_size', paired('Foot')],
    ['upper_arm_size', paired('Arm'), 'arm_size'], ['forearm_size', paired('ForeArm'), 'arm_size'],
    ['upper_leg_size', paired('UpLeg'), 'leg_size'], ['lower_leg_size', paired('Leg'), 'leg_size'],
  ]) {
    for (const name of names) {
      if (parents.has(name)) anchors.set(name, values[control] * (overall ? values[overall] : 1));
      else if (different(values[control])) throw new Error(control + ': this rig is missing ' + (name || 'a torso bone'));
    }
  }
  const factors = new Map();
  for (const [name, desired] of anchors) {
    let ancestor = parents.get(name);
    const seen = new Set([name]);
    while (ancestor && !anchors.has(ancestor)) {
      if (seen.has(ancestor)) throw new Error('Cyclic rig hierarchy.');
      seen.add(ancestor);
      ancestor = parents.get(ancestor);
    }
    const factor = desired / (anchors.get(ancestor) || 1);
    if (different(factor)) factors.set(name, factorVector(factor));
  }
  if (different(values.head_width) || different(values.head_depth)) {
    const matrix = worlds.get('Head');
    if (!matrix) throw new Error('The rig has no Head bone.');
    const columns = [0, 1, 2].map((i) => [matrix[i], matrix[i + 4], matrix[i + 8]]);
    const scores = (axis) => columns.map((v) => Math.abs(v[axis]) / Math.max(norm(v), 1e-12));
    const across = scores(0), deep = scores(2);
    const a = across.indexOf(Math.max(...across)), d = deep.indexOf(Math.max(...deep));
    if (a === d || across[a] < 0.85 || deep[d] < 0.85) throw new Error('Head axes do not align with width and depth.');
    const head = factors.get('Head') || factorVector(1);
    head[a] *= values.head_width;
    head[d] *= values.head_depth;
    factors.set('Head', head);
  }
  return factors;
}

function originalModel(builder) {
  const byHash = new Map(), meshes = [];
  for (const path of [...new Set(builder.mod.parts)].sort()) {
    const part = builder.asset(path, 114);
    if (!part) throw new Error('Missing character part ' + path);
    for (const md of builder.read(part).meshDatas) {
      for (const bone of md.bones) if (!byHash.has(bone.boneHash)) byHash.set(bone.boneHash, bone);
      const ref = builder.resolve(part, md.mesh);
      if (ref) meshes.push(ref);
    }
  }
  const bones = [...byHash.values()];
  const matrices = boneWorld(bones), bonePath = bonePaths(bones);
  const worlds = new Map(bones.map((b) => [b.boneName, matrices.get(b.boneHash)]));
  const parents = new Map(bones.map((b) => [b.boneName, byHash.get(b.parentHash)?.boneName]));
  const names = new Map(bones.map((b) => [hash(bonePath(b.boneHash)), b.boneName]));
  return { worlds, parents, meshes, names };
}

function modelBounds(builder, { worlds, parents, meshes, names }, factors) {
  const updated = new Map(), deformation = new Map(), inverses = new Map();
  for (const [name, matrix] of worlds) inverses.set(name, inverse(matrix));
  function visit(name) {
    if (updated.has(name)) return updated.get(name);
    const parent = parents.get(name);
    const matrix = worlds.get(name);
    const local = parent ? mul(inverses.get(parent), matrix) : matrix.slice();
    const f = factors.get(name);
    if (f) for (let i = 0; i < 12; i++) if (i % 4 < 3) local[i] *= f[i % 4];
    const world = parent ? mul(visit(parent), local) : local;
    updated.set(name, world);
    return world;
  }
  for (const name of worlds.keys()) deformation.set(name, mul(visit(name), inverses.get(name)));
  let low = Infinity, high = -Infinity;
  for (const ref of meshes) {
    const tree = builder.read(ref), layout = builder.layout(ref, tree);
    const points = layout.channel(0, 0), slots = layout.channel(13);
    const skin = slots && layout.channel(12) ? weights(layout) : null;
    const transforms = tree.m_BoneNameHashes.map((h) => deformation.get(names.get(h >>> 0)));
    for (let r = 0; r < layout.n; r++) {
      const point = points.row(r, 3);
      let y = point[1], total = 0, sum = 0;
      if (slots) for (let i = 0, w = skin?.row(r); i < slots.dims; i++) {
        const weight = w ? w[i] : 1;
        if (weight === 0) continue;
        const m = transforms[slots.read(r, i)];
        total += weight * (m ? transform(m, point)[1] : y);
        sum += weight;
      }
      if (sum > 1e-9) y = total / sum;
      low = Math.min(low, y);
      high = Math.max(high, y);
    }
  }
  if (!Number.isFinite(high - low) || high <= low) throw new Error('Invalid proportioned model bounds.');
  return [low, high];
}

function applyPartScales(builder, factors) {
  let count = 0;
  for (const part of [...new Set(builder.mod.parts)].sort()) for (const [, ref] of builder.details(part)) {
    const original = builder.read(ref).meshDatas.flatMap((m) => m.bones);
    if (!original.some((b) => factors.has(b.boneName))) continue;
    const byHash = new Map(original.map((b) => [b.boneHash, b]));
    for (const m of builder.tree(ref).meshDatas) for (const bone of m.bones) {
      const f = factors.get(bone.boneName);
      if (f) bone.localScale = scaleVector(byHash.get(bone.boneHash).localScale, f);
    }
    count++;
  }
  return count;
}

function modelTarget(builder, path) {
  const root = builder.asset(path, 1);
  if (!root) throw new Error('Missing prefab root ' + path);
  const component = (go) => builder.read(go).m_Component.map((p) => builder.resolve(go, p.component))
    .find((ref) => ref?.obj.cls === 4);
  const rootTransform = component(root);
  const father = (ref) => builder.resolve(ref, builder.read(ref).m_Father);
  const targets = [];
  for (const entity of builder.refs(path, 114)) {
    if (!entity.obj.root.children.some((n) => n.name === 'data')) continue;
    const tree = builder.read(entity);
    const entries = tree.data?.bone?.boneMap?.m_entries;
    const roots = entries?.filter((b) => b.parentHash === 0);
    if (!roots?.length) continue;
    const ancestors = new Set();
    for (let ref = component(builder.resolve(entity, tree.m_GameObject)); ref; ref = father(ref)) {
      if (ancestors.has(key(ref))) throw new Error('Cyclic prefab transform hierarchy.');
      ancestors.add(key(ref));
    }
    if (!ancestors.has(key(rootTransform))) continue;
    const parents = roots.map((bone) => father(builder.resolve(entity, bone.transform)));
    const model = parents[0];
    if (model?.obj.cls !== 4 || parents.some((p) => !p || key(p) !== key(model)) ||
        key(model) === key(rootTransform) || !father(model) || key(father(model)) !== key(rootTransform)) {
      throw new Error('Cannot isolate visual scale from the entity transform for ' + path);
    }
    targets.push({ model, entity, entries });
  }
  if (targets.length !== 1) throw new Error(path + ': expected one visual-model height target, found ' + targets.length);
  return targets[0];
}

function applyPrefabScales(builder, target, factors) {
  const { entity, entries } = target;
  for (const entry of entries) {
    const ref = builder.resolve(entity, entry.transform);
    const value = builder.read(ref);
    const go = builder.resolve(ref, value.m_GameObject);
    const factor = factors.get(builder.read(go).m_Name);
    if (factor) builder.tree(ref).m_LocalScale = scaleVector(value.m_LocalScale, factor);
  }
}

function scaleAnimation(tree, factors) {
  const channels = new Map();
  let index = 0;
  for (const b of tree.m_ClipBindingConstant.genericBindings) {
    const factor = factors.get(b.path);
    if (factor && b.typeID === 4 && b.attribute === 3) factor.forEach((f, i) => channels.set(index + i, f));
    index += b.typeID === 4 ? ({ 1: 3, 2: 4, 3: 3, 4: 3 }[b.attribute] || 1) : 1;
  }
  if (!channels.size) return false;
  const { m_StreamedClip: stream, m_DenseClip: dense, m_ConstantClip: constant } = tree.m_MuscleClip.m_Clip.data;
  const raw = Buffer.allocUnsafe(stream.data.length * 4);
  stream.data.forEach((n, i) => raw.writeUInt32LE(n, i * 4));
  for (let p = 0; p < raw.length;) {
    if (p + 8 > raw.length) throw new Error('Truncated streamed animation frame.');
    const count = raw.readInt32LE(p + 4);
    p += 8;
    if (count < 0 || p + 20 * count > raw.length) throw new Error('Invalid streamed animation key count.');
    for (let i = 0; i < count; i++, p += 20) {
      const factor = channels.get(raw.readInt32LE(p));
      if (factor !== undefined) for (let at = p + 4; at < p + 20; at += 4) {
        const value = raw.readFloatLE(at);
        if (!Number.isNaN(value)) raw.writeFloatLE(value * factor, at);
      }
    }
  }
  stream.data = Array.from(stream.data, (_, i) => raw.readUInt32LE(i * 4));
  const ns = stream.curveCount, nd = dense.m_CurveCount;
  for (const [channel, f] of channels) {
    if (channel < ns) continue;
    if (channel < ns + nd) {
      for (let i = channel - ns; i < dense.m_FrameCount * nd; i += nd) dense.m_SampleArray[i] *= f;
    } else constant.data[channel - ns - nd] *= f;
  }
  return true;
}

function animations(builder, ids, names, factors) {
  const paths = new Map([...names].filter(([, name]) => factors.has(name)).map(([h, name]) => [h, factors.get(name)]));
  const signatures = [...paths.keys()].map((h) => {
    const buf = Buffer.alloc(8);
    buf.writeUInt32LE(h);
    buf.writeUInt32LE(3, 4);
    return buf;
  });
  let changed = 0, scanned = 0;
  const seen = new Set();
  for (const cid of ids) {
    const pattern = new RegExp('/' + cid + '(?:_[^/]+)?/');
    const candidates = [...builder.A.paths.keys()].filter((p) => p.startsWith('Assets/Arts/Character/Animation/') &&
      p.endsWith('.anim') && pattern.test(p)).sort();
    for (const path of candidates) {
      const ref = builder.asset(path, 74, true);
      if (!ref || seen.has(key(ref))) continue;
      seen.add(key(ref));
      scanned++;
      const raw = ref.b.main.subarray(ref.obj.at, ref.obj.at + ref.obj.size);
      if (!signatures.some((s) => raw.includes(s))) continue;
      if (builder.patchAnimation(ref, (tree) => scaleAnimation(tree, paths))) changed++;
    }
  }
  builder.log('Animation clips: ' + scanned + ' read, ' + changed + ' adjusted');
  return changed;
}

function apply(builder) {
  const spec = builder.height;
  if (!spec) return;
  const { row, proportions: p, scale, height, cid } = spec;
  let modelScale = scale, offset = spec.version === 2 ? row.floor * (1 - scale) : 0;
  let rig, factors = new Map();
  if (nonneutral(p)) {
    rig = originalModel(builder);
    factors = relativeScales(rig.parents, p, rig.worlds);
    const [low, high] = modelBounds(builder, rig, factors);
    const span = high - low;
    if (spec.proportionedHeight !== undefined && Math.abs(spec.proportionedHeight - span) > 0.003) {
      throw new Error('Editor and game rig disagree on proportioned height (' + span + ').');
    }
    modelScale = height / span;
    offset = row.floor - modelScale * low;
    const count = applyPartScales(builder, factors);
    builder.notes.push('Proportions: ' + factors.size + ' compensated bone scales in ' + count + ' part assets');
  }
  if (builder.skipHeight) return;
  const pattern = new RegExp('/pre_1_' + row.body + '_' + cid + '(?:_[a-zA-Z0-9]+)*\\.prefab$');
  const paths = row.prefab ? [prefabPath(row.prefab)] : [...builder.A.paths.keys()].filter((path) =>
    path.startsWith('Assets/ResourcesAssets/Character/Prefab/') && pattern.test(path)).sort();
  if (!paths.length) throw new Error('Missing character prefab for ' + cid);
  const targets = paths.filter((path) => !builder.skipPrefabs?.has(path)).map((path) => modelTarget(builder, path));
  const seen = new Set();
  for (const target of targets) {
    const { model, entity } = target;
    if (seen.has(key(model))) continue;
    seen.add(key(model));
    const tree = builder.tree(model);
    tree.m_LocalScale = scaleVector(builder.read(model).m_LocalScale, [modelScale * p.body_width, modelScale, modelScale * p.body_depth]);
    if (Math.abs(offset) > 1e-9) tree.m_LocalPosition.y += offset;
    if (factors.size) applyPrefabScales(builder, target, factors);
    if ('halfHeight' in builder.read(entity).data) builder.tree(entity).data.halfHeight = builder.read(entity).data.halfHeight * scale;
  }
  if (factors.size && !builder.isolated) {
    const count = animations(builder, (row.animation_ids || [cid]).filter((id) => !builder.skipAnimations.has(id)), rig.names, factors);
    builder.notes.push('Proportions retained in ' + count + ' character animation clips');
  }
}

// Rebind field-only copies. Preserve world * bind for each skin slot in the
// reference pose, and give the original twist helpers the field joint as parent.
const assert = require('assert/strict');
const sf = require('./serialized-file');
const { euler, trs } = require('./models');
const { motionClips, sampleClip } = require('./editor-data');
const { xyz, matFrom, matTo } = require('./modbuild-math');

const objAt = (b, id) => b.byId.get(String(id));
const val = (b, o) => sf.read(b.main, o);
const ptr = (id) => ({ m_FileID: 0, m_PathID: String(id) });
const rot = (v) => { const q = [v.x, v.y, v.z, v.w]; const n = Math.hypot(...q); return q.map((x) => x / n); };
const xform = (v) => trs(v.m_LocalPosition, rot(v.m_LocalRotation), v.m_LocalScale);
const toQuat = (m) => {
  const s = [0, 1, 2].map((i) => Math.hypot(m[i], m[i + 4], m[i + 8]));
  const n = m.map((v, i) => i % 4 === 3 ? v : v / s[i % 4]);
  const axis = [n[0], n[5], n[10]];
  const w2 = (1 + axis[0] + axis[1] + axis[2]) / 4;
  let q;
  if (w2 > 1e-6) {
    const w = Math.sqrt(w2);
    q = [(n[9] - n[6]) / (4*w), (n[2] - n[8]) / (4*w), (n[4] - n[1]) / (4*w), w];
  } else {
    const i = axis.indexOf(Math.max(...axis)), j = (i + 1) % 3, k = (i + 2) % 3;
    const a = Math.sqrt((1 + axis[i] - axis[j] - axis[k]) / 4);
    q = []; q[i] = a; q[j] = (n[4*i+j] + n[4*j+i]) / (4*a);
    q[k] = (n[4*i+k] + n[4*k+i]) / (4*a); q[3] = (n[4*k+j]-n[4*j+k]) / (4*a);
  }
  return { m_LocalPosition: asVec(xyz(m)), m_LocalRotation: { ...asVec(q), w: q[3] }, m_LocalScale: asVec(s) };
};
function unityEuler(t) {
  const m = trs(asVec([0, 0, 0]), rot(t.m_LocalRotation), asVec([1, 1, 1]));
  const x = Math.asin(Math.max(-1, Math.min(1, -m[6])));
  const [y, z] = Math.abs(Math.cos(x)) > 0.001 ? [Math.atan2(m[2], m[10]), Math.atan2(m[4], m[5])] : [Math.atan2(-m[8], m[0]), 0];
  const angles = [x, y, z].map((a) => a * 180 / Math.PI);
  const q = euler(...angles), dot = q.reduce((sum, v, i) => sum + v * rot(t.m_LocalRotation)[i], 0);
  assert.ok(Math.abs(Math.abs(dot) - 1) < 2e-5, 'Euler conversion '+JSON.stringify([m,rot(t.m_LocalRotation),angles,dot]));
  return asVec(angles);
}
function rig(b) {
  const entity = b.objects.find((o) => o.cls === 114 && o.root.children.some((k) => k.name === 'data' && k.children.some((a) => a.name === 'bone')));
  const t = val(b, entity), byHash = new Map();
  for (const entry of t.data.bone.boneMap.m_entries) {
    const obj = objAt(b, entry.transform.m_PathID), local = val(b, obj);
    const goObj = objAt(b, local.m_GameObject.m_PathID), go = val(b, goObj);
    byHash.set(entry.nameHash, { entry, obj, local, goObj, go });
  }
  function name(h) {
    const names = [], seen = new Set();
    for (let current = h; byHash.has(current);) {
      if (seen.has(current)) throw new Error('Cycle in field clone bone map at hash ' + current);
      seen.add(current);
      const bone = byHash.get(current);
      names.push(bone.go.m_Name);
      current = bone.entry.parentHash;
      if (!current) break;
    }
    return names.reverse().join('/');
  }
  const byPath = new Map([...byHash.keys()].map((h) => [name(h), byHash.get(h)]));
  return { entity, t, byPath, byHash, name };
}
function worlds(r) {
  const out = new Map();
  function visit(h) {
    if (!out.has(h)) {
      const b = r.byHash.get(h);
      const local = xform(b.local);
      const p = b.entry.parentHash;
      out.set(h, r.byHash.has(p) ? mul(visit(p), local) : local);
    }
    return out.get(h);
  }
  for (const h of r.byHash.keys()) visit(h);
  return out;
}
function clippedPaths(A, row) {
  const keys = new Set();
  const [,, body, modelId] = row.variant.split('_');
  for (const clip of motionClips(A, { modelId, heroId: row.id, body })) {
    const b = A.at(clip), obj = b.objects.find((o) => o.cls === 74);
    assert.ok(obj);
    for (const c of val(b, obj).m_ClipBindingConstant.genericBindings) if (c.typeID === 4) keys.add(c.path);
  }
  return keys;
}
function rebuilt(b, main) {
  const objects = sf.objects(main);
  return { ...b, main, objects, byId: new Map(objects.map((o) => [o.pathId, o])) };
}

// Joints the field clips do not key move with whatever they hang from. Dorm outfits hang some of
// theirs where only the dorm's own clips make them move right, e.g. the sleeves of Chiyo's pajama
// (LeftClothShoulder/LeftClothArm/... off Spine1, keyed by the dorm clips exactly like LeftShoulder,
// LeftArm, ...) or the lower half of Metsa's stockings (LeftStocking…06-13 off the thigh, keyed by
// the dorm clips like the shin). In the field those stay in the rest pose while the body moves.
// attach() moves a joint under another one at the same rest place.
function attacher(proposed, pending, update) {
  const fresh = new Set(pending.map((p) => String(p.pathId)));
  const save = (bone) => { if (!fresh.has(String(bone.obj.pathId))) update(bone.obj, bone.local); };
  const world = worlds(proposed);
  const above = (bone, ancestor) => {
    for (let h = bone.entry.parentHash; h && proposed.byHash.has(h); h = proposed.byHash.get(h).entry.parentHash) {
      if (h === ancestor.entry.nameHash) return true;
    }
    return false;
  };
  return (bone, parent) => {
    const old = proposed.byHash.get(bone.entry.parentHash);
    if (!old || parent === old || parent === bone || above(parent, bone)) return false;
    const local = toQuat(mul(inverse(world.get(parent.entry.nameHash)), world.get(bone.entry.nameHash)));
    Object.assign(bone.local, local, { m_Father: ptr(parent.obj.pathId) });
    old.local.m_Children = old.local.m_Children.filter((c) => String(c.m_PathID) !== String(bone.obj.pathId));
    parent.local.m_Children.push(ptr(bone.obj.pathId));
    bone.entry.parentHash = parent.entry.nameHash;
    for (const b of [bone, old, parent]) save(b);
    return true;
  };
}

// Each unanimated "…Cloth…" joint whose twin (the name without "Cloth") is in the rig goes under it.
function followTwins(proposed, keys, attach) {
  const byName = new Map();
  for (const bone of proposed.byHash.values()) byName.set(bone.go.m_Name, byName.has(bone.go.m_Name) ? null : bone);
  let count = 0;
  for (const bone of [...proposed.byHash.values()]) {
    const twin = byName.get(bone.go.m_Name.replace('Cloth', ''));
    if (!twin || twin === bone || keys.has(hash(proposed.name(bone.entry.nameHash)))) continue;
    if (attach(bone, twin)) count++;
  }
  return count;
}

// From the outfit's own dorm clips: an unanimated joint that moves (to within a centimetre and a
// few degrees, sampled at its rest place) with one joint the field clips key, and clearly not with
// the keyed joint it hangs from now, goes under that joint. Joints moved before (twins, twist
// helpers) and everything under them are left alone; so is a joint no single keyed joint explains
// (hair or skirts the dorm clips key on their own, joints between two keyed ones).
function followDorm(A, native, proposed, keys, variant, attach) {
  const modelId = String(variant).split('_')[3];
  const prefix = 'Assets/Arts/Character/Animation/Cinematic/' + modelId + '/';
  const clips = [...A.paths.keys()].filter((p) => p.startsWith(prefix) && p.endsWith('.anim')).sort().slice(0, 8);
  if (!clips.length) return 0;
  const bones = new Map();
  for (const [h, b] of native.byHash) {
    bones.set(h, { name: b.go.m_Name, parent: b.entry.parentHash || h, position: b.local.m_LocalPosition, rotation: rot(b.local.m_LocalRotation), scale: b.local.m_LocalScale });
  }
  const parentOf = (h) => { const p = bones.get(h).parent; return p !== h && bones.has(p) ? p : undefined; };
  const order = [], seen = new Set();
  const visit = (h) => { if (seen.has(h)) return; const p = parentOf(h); if (p !== undefined) visit(p); seen.add(h); order.push(h); };
  for (const h of bones.keys()) visit(h);
  const sk = { bones, order, parentOf, pathOf: (h) => native.name(h) };
  const N = order.length, slot = new Map(order.map((h, i) => [h, i]));
  const keyed = order.map((h) => keys.has(hash(native.name(h))));
  // a joint whose parent changed already (twins, twist helpers), and everything under it
  const settled = order.map(() => false);
  order.forEach((h, i) => {
    const p = parentOf(h), now = proposed.byHash.get(h);
    settled[i] = (p !== undefined && settled[slot.get(p)]) || !now || now.entry.parentHash !== native.byHash.get(h).entry.parentHash;
  });
  const candidates = order.map((h, i) => i).filter((i) => keyed[i]);
  const free = order.map((h, i) => i).filter((i) => !keyed[i] && !settled[i] && parentOf(order[i]) !== undefined);
  if (!candidates.length || !free.length) return 0;
  const sums = new Map(free.map((i) => [i, new Float64Array(candidates.length * 2)]));
  let frames = 0, restInverse = null, restPos = null;
  for (const p of clips) {
    const cb = A.at(p), obj = cb.objects.find((o) => o.cls === 74);
    if (!obj) continue;
    const s = sampleClip(val(cb, obj), sk), F = s.world.shape[0];
    if (!restInverse) {
      const rest = (i) => Array.from(s.rest_world.data.subarray(i * 16, i * 16 + 16));
      restInverse = order.map((h, i) => inverse(rest(i)));
      restPos = order.map((h, i) => [s.rest_world.data[i * 16 + 3], s.rest_world.data[i * 16 + 7], s.rest_world.data[i * 16 + 11]]);
    }
    for (let f = 0; f < F; f += Math.max(1, Math.floor(F / 6))) {
      const delta = (i) => mul(Array.from(s.world.data.subarray((f * N + i) * 16, (f * N + i + 1) * 16)), restInverse[i]);
      const D = candidates.map(delta);
      for (const x of free) {
        const dx = delta(x), at = restPos[x], px = transform(dx, at), sum = sums.get(x);
        D.forEach((dy, k) => {
          const py = transform(dy, at);
          let trace = 0;
          for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) trace += dx[r * 4 + c] * dy[r * 4 + c];
          sum[2 * k] += Math.hypot(px[0] - py[0], px[1] - py[1], px[2] - py[2]);
          sum[2 * k + 1] += Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * 180 / Math.PI;
        });
      }
      frames++;
    }
  }
  if (!frames) return 0;
  const column = new Map(candidates.map((i, k) => [i, k]));
  const cm = (x, y) => sums.get(x)[2 * column.get(y)] / frames * 100;
  const deg = (x, y) => sums.get(x)[2 * column.get(y) + 1] / frames;
  const score = (x, y) => cm(x, y) + deg(x, y) / 5;
  const anchor = new Map();
  let count = 0;
  for (const x of free) {
    const p = slot.get(parentOf(order[x]));
    const now = keyed[p] ? p : anchor.get(p);
    if (now === undefined) continue;
    let best = now;
    for (const y of candidates) if (score(x, y) < score(x, best)) best = y;
    if (best !== now && score(x, best) < score(x, now) / 2 && cm(x, best) < 1 && deg(x, best) < 8 &&
        attach(proposed.byHash.get(order[x]), proposed.byHash.get(order[best]))) {
      anchor.set(x, best);
      count++;
    } else anchor.set(x, now);
  }
  return count;
}

function rebindRig(A, b, field, name, log) {
  const fieldRig = rig(A.at(field.prefab));
  const native = rig(b), proposed = rig(b), nativeWorld = worlds(native);
  const changed = new Map(), added = [], keys = clippedPaths(A, field);
  const selected = [...fieldRig.byPath].filter(([p]) => keys.has(hash(p)));
  if (!selected.length) throw new Error('No transform bindings found for ' + field.variant);
  const used = new Set(b.objects.map((o) => o.pathId));
  const createId = () => {
    let id = -1n;
    while (used.has(String(id))) id--;
    used.add(String(id));
    return String(id);
  };
  const update = (o,v) => changed.set(o.pathId,A.sf.write(o.root,v));
  const enlisted = [], pending = [];
  for (const [p, entry] of selected) {
    const exact = proposed.byPath.get(p);
    if (exact) {
      for (const k of ['m_LocalPosition','m_LocalRotation']) exact.local[k] = entry.local[k];
      update(exact.obj, exact.local);
      continue;
    }
    const parentPath = p.slice(0, p.lastIndexOf('/')), parent = proposed.byPath.get(parentPath);
    assert.ok(parent, 'No safe parent for animated path '+p);
    assert.ok(!proposed.byHash.has(entry.entry.nameHash), 'Name is already bound elsewhere '+p);
    const trId = createId(), goId = createId(), m = JSON.parse(JSON.stringify(entry.local)), go = JSON.parse(JSON.stringify(entry.go));
    m.m_GameObject = ptr(goId);
    m.m_Father = ptr(parent.obj.pathId);
    m.m_Children = [];
    go.m_Component = [{ component: ptr(trId) }];
    const newEntry = { ...entry.entry, transform: ptr(trId) };
    // A new joint is serialized like an object already in the file: under a joint added in this
    // same pass (two missing joints in a row, e.g. a leg and its twist), that is the parent's own
    // template, not the parent's new (not yet written) path ID.
    const templates = parent.templates || { tr: parent.obj.pathId, go: parent.goObj.pathId };
    const currentBone = { entry: newEntry, obj: { ...parent.obj, pathId: trId }, local: m, goObj: { ...parent.goObj, pathId: goId }, go, templates };
    proposed.byHash.set(newEntry.nameHash, currentBone);
    proposed.byPath.set(p, currentBone);
    proposed.t.data.bone.boneMap.m_entries.push(newEntry);
    parent.local.m_Children.push(ptr(trId));
    const helpers = /Twist$/.test(go.m_Name) ? [...proposed.byHash.values()].filter(child =>
      child.entry.parentHash === parent.entry.nameHash && child.go.m_Name.startsWith(go.m_Name) &&
      /^[0-9]{2}$/.test(child.go.m_Name.slice(go.m_Name.length))) : [];
    for (const child of helpers) {
      const local = toQuat(mul(inverse(xform(m)), xform(child.local)));
      Object.assign(child.local,local,{m_Father:ptr(trId)});
      child.entry.parentHash = newEntry.nameHash;
      parent.local.m_Children = parent.local.m_Children.filter(a=>a.m_PathID!==child.obj.pathId);
      m.m_Children.push(ptr(child.obj.pathId));
      update(child.obj,child.local);
    }
    update(parent.obj,parent.local);
    // written after the loop: a joint added later under this one still joins its child list
    pending.push({templatePathId:templates.tr,pathId:trId,root:parent.obj.root,value:m});
    pending.push({templatePathId:templates.go,pathId:goId,root:parent.goObj.root,value:go});
    enlisted.push([go.m_Name,helpers.length]);
  }
  const followed = followTwins(proposed, keys, attacher(proposed, pending, update)) +
    followDorm(A, native, proposed, keys, name, attacher(proposed, pending, update));
  for (const p of pending) added.push({ templatePathId: p.templatePathId, pathId: p.pathId, data: A.sf.write(p.root, p.value) });
  const newWorld = worlds(proposed);
  update(proposed.entity, proposed.t);
  const prefab = rebuilt(b, sf.withStudioObjects(b.main, changed, added)), reconstructed = rig(prefab);
  const resolved = new Set([...reconstructed.byHash.keys()].map((k)=>hash(reconstructed.name(k))));
  const unresolved = selected.filter(([p])=>!resolved.has(hash(p)));
  assert.deepEqual(unresolved, []);
  log(name + ': rebound ' + selected.length + ' animated paths, added ' + enlisted.length + ' joints and attached ' + followed + ' unanimated joints to the joints the dorm clips move them with');
  const keyed = new Set([...native.byHash.keys()].filter((h) => keys.has(hash(native.name(h)))));
  return { prefab, native, proposed, nativeWorld, newWorld, keyed };
}

// Weight transfer, after the APMI field mods for the dorm outfits (e.g. "도산소옥 숙소 기본옷 필드 모드"
// on arca.live): the pajama keeps its shape, and each vertex takes the bone weights of the nearest
// vertex of the character's field outfit, so it bends with the joints the field animations (and
// field helpers such as the arm and leg twists and assists) move, the way the field outfit does.
// A vertex weighted to the outfit's own hair, tail, skirt or frill chains keeps its weights (those
// hang from the body and field physics can move them). Only field vertices skinned to joints of the
// rebound rig count, so a field outfit's hair, ribbons and skirt do not lend their weights to the
// pajama's shoulders or legs. Face meshes are left as they are.
const KEEP = /Hair|Tail|Weiba|Skirt|Smalls/i;
const FACE = /head|face|eye|brow|mouth|teeth|tongue/i;
const LOOSE = /Hair|Tail|Weiba|Skirt|Ribbon|Sleeve|Smalls/i;
const CELL = 0.02, BLEND = 6;

function fieldSkin(A, field, proposed, native) {
  const fb = A.at(field.prefab), fr = rig(fb);
  const stock = new Set([...native.byHash.keys()].map((h) => hash(native.name(h)) >>> 0));
  const rigByPath = new Map([...proposed.byHash.keys()].map((h) => [hash(proposed.name(h)) >>> 0, h]).filter(([p]) => stock.has(p)));
  // Only joints the stock pajama rig has: the joints the rebind adds (the field's own twists and
  // breast joints) stay unweighted, so a field joint missing from the pajama counts as its nearest
  // ancestor that the pajama has, unless the chain hangs loose (hair, tail, skirt, ribbon, sleeve).
  const toRig = new Map();
  for (const h of fr.byHash.keys()) {
    let k = h;
    while (k && fr.byHash.has(k) && !rigByPath.has(hash(fr.name(k)) >>> 0)) {
      if (LOOSE.test(fr.byHash.get(k).go.m_Name)) { k = 0; break; }
      k = fr.byHash.get(k).entry.parentHash;
    }
    if (k && fr.byHash.has(k)) toRig.set(hash(fr.name(h)) >>> 0, rigByPath.get(hash(fr.name(k)) >>> 0));
  }
  const grid = new Map();
  let count = 0;
  for (const { partName } of fr.t.data.part.avatarPartMap.m_entries) {
    const asset = ['_extra.asset', '_lod0.asset'].map((x) => 'Assets/ResourcesAssets/Character/Part/ast_' + partName + x).find((p) => A.paths.has(p));
    if (!asset) continue;
    const pb = A.at(asset), po = pb.objects.find((o) => o.cls === 114 && o.root.children.some((n) => n.name === 'meshDatas'));
    for (const md of po ? val(pb, po).meshDatas : []) {
      const ref = FACE.test(md.meshName) ? null : A.resolve(pb, md.mesh, { readOnly: true });
      if (!ref) continue;
      const mesh = sf.read(ref.b.main, ref.obj);
      const data = mesh.m_VertexData.m_DataSize.length ? mesh.m_VertexData.m_DataSize : A.stream(ref.b, mesh.m_StreamData);
      if (!data) continue;
      const L = new Layout(mesh, data), idx = L.channel(13);
      if (!idx) continue;
      const wt = L.channel(12) ? weights(L) : null, pos = L.channel(0, 0);
      const slots = mesh.m_BoneNameHashes.map((h) => toRig.get(h >>> 0));
      for (let v = 0; v < L.n; v++) {
        const ix = idx.row(v), w = wt ? wt.row(v) : ix.map((x, k) => (k ? 0 : 1)), map = new Map();
        let ok = true;
        w.forEach((x, k) => { if (x > 0) { const h = slots[ix[k]]; if (h === undefined) ok = false; else map.set(h, (map.get(h) || 0) + x); } });
        if (!ok || !map.size) continue;
        const p = pos.row(v, 3), key = p.map((x) => Math.floor(x / CELL)).join(',');
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push({ p, map });
        count++;
      }
    }
  }
  // the nearest few field vertices (within a centimetre of the nearest one), blended by inverse
  // distance, so neighbouring pajama vertices do not jump between unrelated field surfaces
  const nearest = (p) => {
    const c = p.map((x) => Math.floor(x / CELL));
    let found = [];
    for (let r = 1; r <= 4 && !found.length; r++) {
      for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (let d = -r; d <= r; d++) {
        for (const q of grid.get([c[0] + a, c[1] + b, c[2] + d].join(',')) || []) {
          found.push([Math.hypot(q.p[0] - p[0], q.p[1] - p[1], q.p[2] - p[2]), q]);
        }
      }
    }
    if (!found.length) return null;
    found.sort((x, y) => x[0] - y[0]);
    found = found.filter(([dd]) => dd <= found[0][0] + 0.01).slice(0, BLEND);
    const map = new Map();
    let total = 0;
    for (const [dd, q] of found) {
      const k = 1 / (dd + 0.002);
      total += k;
      for (const [h, x] of q.map) map.set(h, (map.get(h) || 0) + k * x);
    }
    for (const [h, x] of map) map.set(h, x / total);
    return { map };
  };
  return { count, nearest };
}

function transferSkin(mesh, md, { native, proposed, nativeWorld, newWorld, skin, keyed }) {
  const data = mesh.m_VertexData.m_DataSize;
  if (!skin || FACE.test(md.meshName) || !data.length) return null;
  const L = new Layout(mesh, Buffer.from(data)), idx = L.channel(13);
  if (!idx || !L.channel(12)) return null;
  const wt = weights(L), pos = L.channel(0, 0), dims = idx.dims;
  const limit = { 2: 256, 3: 128, 8: 65536, 9: 32768, 10: 2 ** 31, 11: 2 ** 31 }[idx.format] || 256;
  const old = md.useBoneHashes.slice(), oldBind = mesh.m_BindPose.map(matFrom);
  const follow = old.map((h, i) => mul(newWorld.get(h), oldBind[i]));
  const keep = old.map((h) => KEEP.test(native.byHash.get(h).go.m_Name) && !keyed.has(h));
  const palette = [], slot = new Map();
  const slotOf = (h) => { if (!slot.has(h)) { slot.set(h, palette.length); palette.push(h); } return slot.get(h); };
  old.forEach(slotOf); // the stock order first (the renderer holds it too); new joints are appended
  const rows = [];
  let moved = 0;
  for (let v = 0; v < L.n; v++) {
    const ix = idx.row(v), w = wt.row(v), p = pos.row(v, 3), out = new Map();
    let kept = false;
    const at = [0, 0, 0];
    w.forEach((x, k) => {
      if (!(x > 0)) return;
      const q = transform(follow[ix[k]], p);
      at[0] += x * q[0]; at[1] += x * q[1]; at[2] += x * q[2];
      if (keep[ix[k]]) kept = true;
    });
    const near = kept || !w.some((x) => x > 0) ? null : skin.nearest(at);
    if (near) {
      for (const [h, x] of near.map) out.set(h, x);
      moved++;
    } else {
      w.forEach((x, k) => { if (x > 0) out.set(old[ix[k]], (out.get(old[ix[k]]) || 0) + x); });
    }
    const top = [...out].sort((a, b) => b[1] - a[1]).slice(0, dims);
    const sum = top.reduce((a, [, x]) => a + x, 0) || 1;
    rows.push(top.map(([h, x]) => [slotOf(h), x / sum]));
  }
  if (palette.length > limit) return null;
  rows.forEach((row, v) => {
    const ix = Array.from({ length: dims }, (_, k) => (row[k] ? row[k][0] : 0));
    const w = Array.from({ length: dims }, (_, k) => (row[k] ? row[k][1] : 0));
    idx.set(v, ix);
    wt.set(v, w);
  });
  const nativeSlot = new Map(old.map((h, i) => [h, i]));
  mesh.m_BindPose = palette.map((h) => matTo(nativeSlot.has(h) ?
    mul(inverse(newWorld.get(h)), mul(nativeWorld.get(h), oldBind[nativeSlot.get(h)])) :
    mul(inverse(newWorld.get(h)), mul(nativeWorld.get(old[0]), oldBind[0]))));
  mesh.m_BoneNameHashes = palette.map((h) => hash(proposed.name(h)));
  mesh.m_BonesAABB = palette.map(() => ({ m_Min: asVec([0, 0, 0]), m_Max: asVec([0, 0, 0]) }));
  mesh.m_VertexData.m_DataSize = L.data;
  refreshBoneBounds(mesh, L);
  md.useBoneHashes = palette;
  const present = new Set(md.bones.map((b) => b.boneHash));
  for (const h of palette) {
    if (present.has(h)) continue;
    const r = proposed.byHash.get(h);
    md.bones.push({ boneName: r.go.m_Name, boneHash: h, parentHash: r.entry.parentHash,
      localEulerAngles: unityEuler(r.local), localPosition: r.local.m_LocalPosition, localScale: r.local.m_LocalScale });
    present.add(h);
  }
  return moved;
}

function rebindMeshes(A, old, tree, patches, pose) {
  const { native, proposed, nativeWorld, newWorld } = pose;
  let moved = 0;
  for(const md of tree.meshDatas){
    assert.equal(md.mesh.m_FileID, 0,'meshes must be local');
    const o = objAt(old,md.mesh.m_PathID), mesh = val(old,o), before=mesh.m_BindPose.map(matFrom);
    assert.equal(md.useBoneHashes.length,before.length);
    for(let i=0;i<before.length;i++) assert.equal(mesh.m_BoneNameHashes[i],hash(native.name(md.useBoneHashes[i])));
    const transferred = transferSkin(mesh, md, pose);
    moved += transferred || 0;
    if (transferred === null) {
      for(let i=0;i<before.length;i++){
        const h=md.useBoneHashes[i];
        mesh.m_BindPose[i]=matTo(mul(inverse(newWorld.get(h)),mul(nativeWorld.get(h),before[i])));
        mesh.m_BoneNameHashes[i]=hash(proposed.name(h));
      }
    }
    const present = new Set(md.bones.map(b=>b.boneHash));
    for(const d of md.bones){
      const r=proposed.byHash.get(d.boneHash);
      d.parentHash=r.entry.parentHash;
      d.localPosition=r.local.m_LocalPosition;
      d.localScale=r.local.m_LocalScale;
      d.localEulerAngles=unityEuler(r.local);
    }
    for(const d of md.bones.slice()){
      for(let p=d.parentHash;p&&proposed.byHash.has(p)&&!present.has(p);) {
        const r=proposed.byHash.get(p);
        md.bones.push({boneName:r.go.m_Name,boneHash:p,parentHash:r.entry.parentHash,
          localEulerAngles:unityEuler(r.local),localPosition:r.local.m_LocalPosition,localScale:r.local.m_LocalScale});
        present.add(p);
        p=r.entry.parentHash;
      }
    }
    patches.set(o.pathId,A.sf.write(o.root,mesh));
  }
  return moved;
}

function fieldPose(A, target, field, changedObjects, chosen, log, { rebind = true, inPlace = false } = {}) {
  const get = (asset) => {
    const original = A.at(asset);
    const patch = changedObjects.get(original.id);
    return patch ? rebuilt(original, sf.withStudioObjects(original.main, patch.objects, patch.added)) : original;
  };
  const b = get(target.prefab);
  const pose = rebind ? rebindRig(A, b, field, target.variant, log) : null;
  const rebound = pose ? pose.prefab : b;
  if (pose) pose.skin = fieldSkin(A, field, pose.proposed, pose.native);
  const { entity, t, byHash } = rig(rebound);
  // In place (the pajama's own assets are rebuilt): names and addresses stay the stock ones,
  // so the game's part LOD registry still finds them. The dorm variants that share these
  // assets then use the field rebind too while the reskin is on.
  const alias = inPlace ? target.prefab : target.prefab.replace(/\.prefab$/, '_apfield.prefab');

  // The part loader derives addresses from partName and a detail suffix. Allocate
  // unused names in the game's numeric format so these copies have distinct lookups.
  const aliases = new Map(inPlace ? target.parts.map(p => [p, p]) : []);
  for (const oldPath of inPlace ? [] : target.parts) {
    const stem = oldPath.replace(/_\d+_extra\.asset$/, '');
    assert.notEqual(stem,oldPath);
    let id;
    for (let serial=900; serial<=999; serial++) {
      const trial=stem+'_'+serial;
      if (!chosen.has(trial) && !['extra','extramobile','lod0','lod1','lod2','lod3','lod4','lod5'].some(suffix=>A.paths.has(trial+'_'+suffix+'.asset'))) {
        id=trial;
        break;
      }
    }
    assert.ok(id, oldPath);
    chosen.add(id);
    aliases.set(oldPath,id+'_extra.asset');
  }
  const entries = new Map();
  for (const entry of t.data.part.avatarPartMap.m_entries) {
    const old=target.parts.find(p=>path.basename(p)==='ast_'+entry.partName+'_extra.asset');
    if (old) { entries.set(old, entry); entry.partName=path.basename(aliases.get(old)).slice(4,-'_extra.asset'.length); }
  }

  const prefabPatch = new Map([[entity.pathId, sf.write(entity.root, t)]]);
  const parts = [];
  let transferred = 0;
  for(const part of target.parts){
    const old = get(part), p = old.objects.find(o=>o.cls===114&&o.root.children.some(n=>n.name==='meshDatas')), tree = val(old,p);
    const pa = aliases.get(part), patches = new Map();
    // In place, the part keeps its stock name (also when the catalog chose its _lod0 file, e.g.
    // Peipei's pajama: cutting "_extra.asset" off that file name gave "1_01_cloth_022_l").
    if (!inPlace) {
      tree.partName = path.basename(pa).slice(4,-'_extra.asset'.length);
      tree.m_Name = path.basename(pa,'.asset');
    }
    if (pose) transferred += rebindMeshes(A, old, tree, patches, pose);
    // the prefab's renderers hold the part's bone palette too, in the same order
    for (const { renderer, name } of pose ? entries.get(part)?.renderers || [] : []) {
      const md = tree.meshDatas.find((m) => m.meshName === name);
      if (!md) continue;
      const object = objAt(rebound, renderer.m_PathID), value = val(rebound, object);
      value.m_Bones = md.useBoneHashes.map((h) => {
        assert.ok(byHash.has(h), target.variant + ' ' + name + ': no prefab joint for bone ' + h);
        return byHash.get(h).entry.transform;
      });
      prefabPatch.set(object.pathId, sf.write(object.root, value));
    }
    patches.set(p.pathId,A.sf.write(p.root,tree));
    parts.push({ original: part, alias: pa,
      b: rebuilt(old, sf.withObjects(old.main, patches)), partId: p.pathId });
  }
  const prefab = rebuilt(rebound, sf.withObjects(rebound.main, prefabPatch));
  if (pose) log(target.variant + ': ' + transferred + ' vertices took the weights of ' + field.variant + "'s nearest vertices (" + pose.skin.count + ')');
  return { prefab: { original: target.prefab, alias, b: prefab }, parts };
}

function validateFieldClone(A, copy, variant, log) {
  const fail = (where, detail) => { throw new Error(`Field clone ${variant} ${where}: ${detail}`); };
  const { b } = copy.prefab, transforms = new Map();
  let pointerCount = 0, meshCount = 0;

  for (const asset of [copy.prefab, ...copy.parts]) {
    const seen = new Set();
    const walk = (value, location) => {
      if (!value || typeof value !== 'object' || Buffer.isBuffer(value)) return;
      if ('m_FileID' in value && 'm_PathID' in value) {
        if (value.m_PathID === '0') return;
        pointerCount++;
        const key = value.m_FileID + ':' + value.m_PathID;
        if (!seen.has(key) && !A.resolve(asset.b, value, { readOnly: true })) {
          fail(asset.alias + ' ' + location, 'unresolved PPtr ' + key);
        }
        seen.add(key);
        return;
      }
      for (const [name, field] of Object.entries(value)) walk(field, location + '.' + name);
    };
    for (const o of asset.b.objects) walk(val(asset.b, o), o.type + ' ' + o.pathId);
  }

  for (const o of b.objects) if (o.cls === 4 || o.cls === 224) transforms.set(o.pathId, val(b, o));
  const roots = [], childParents = new Map();
  for (const [id, t] of transforms) {
    const go = !t.m_GameObject.m_FileID && objAt(b, t.m_GameObject.m_PathID);
    if (!go || go.cls !== 1 || !val(b, go).m_Component.some(x => !x.component.m_FileID && x.component.m_PathID === id)) {
      fail('Transform ' + id, 'GameObject component link is missing');
    }
    if (t.m_Father.m_FileID || (t.m_Father.m_PathID !== '0' && !transforms.has(t.m_Father.m_PathID))) {
      fail('Transform ' + id, 'parent is outside the prefab hierarchy');
    }
    if (t.m_Father.m_PathID === '0') roots.push(id);
    for (const p of t.m_Children) {
      const child = !p.m_FileID && transforms.get(p.m_PathID);
      if (!child || child.m_Father.m_FileID || child.m_Father.m_PathID !== id || childParents.has(p.m_PathID)) {
        fail('Transform ' + id, 'child ' + p.m_PathID + ' has a missing, duplicate or mismatched parent link');
      }
      childParents.set(p.m_PathID, id);
    }
  }
  if (roots.length !== 1) fail('hierarchy', 'expected one root, found ' + roots.length);
  for (const [id, t] of transforms) {
    if (id !== roots[0] && childParents.get(id) !== t.m_Father.m_PathID) {
      fail('Transform ' + id, 'missing from parent ' + t.m_Father.m_PathID + ' child list');
    }
  }
  const reached = new Set(), pending = roots.slice();
  while (pending.length) {
    const id = pending.pop();
    if (reached.has(id)) fail('hierarchy', 'cycle at Transform ' + id);
    reached.add(id);
    for (const child of transforms.get(id).m_Children) pending.push(child.m_PathID);
  }
  if (reached.size !== transforms.size) fail('hierarchy', 'disconnected or cyclic Transform chain');

  const { t, byHash, name: bonePath } = rig(b), checked = new Set();
  if (byHash.size !== t.data.bone.boneMap.m_entries.length) fail('bone map', 'duplicate bone hash');
  function renderer(value, id, label, expected) {
    if (value.m_RootBone.m_FileID || !transforms.has(value.m_RootBone.m_PathID)) fail(label, 'rootBone is not a local Transform');
    for (const p of value.m_Bones) {
      if (p.m_FileID || !transforms.has(p.m_PathID)) fail(label, 'bone PPtr ' + p.m_PathID + ' is not a local Transform');
    }
    if (expected && (value.m_Bones.length !== expected.length ||
        value.m_Bones.some((p, i) => p.m_PathID !== byHash.get(expected[i])?.obj.pathId))) {
      fail(label, `renderer palette (${value.m_Bones.length}) differs from the part bindpose palette (${expected.length})`);
    }
    if (value.m_Mesh.m_PathID !== '0') {
      const ref = A.resolve(b, value.m_Mesh, { readOnly: true });
      if (!ref || checkMesh(ref.b, ref.obj, label) !== value.m_Bones.length) fail(label, 'bound mesh does not match renderer bones');
    } else if (!expected) fail(label, 'renderer has neither a bound mesh nor a part palette');
    checked.add(id);
  }
  function checkMesh(file, object, label) {
    if (object.cls !== 43) fail(label, 'expected a Mesh');
    const mesh = val(file, object);
    const data = mesh.m_VertexData.m_DataSize;
    return validateSkin(mesh, data.length ? data : A.stream(file, mesh.m_StreamData) || data, reason => fail(label, reason));
  }
  for (const part of copy.parts) {
    const info = val(part.b, objAt(part.b, part.partId));
    const equipped = t.data.part.avatarPartMap.m_entries.find(p => p.partName === info.partName);
    if (!equipped) fail(part.alias, 'part has no prefab avatar link');
    for (const md of info.meshDatas) {
      const label = part.alias + ' ' + md.meshName;
      const ref = A.resolve(part.b, md.mesh, { readOnly: true });
      if (!ref || checkMesh(ref.b, ref.obj, label) !== md.useBoneHashes.length) fail(label, 'part bone count differs from bindposes');
      const mesh = val(ref.b, ref.obj);
      for (const [i, h] of md.useBoneHashes.entries()) {
        if (!byHash.has(h)) fail(label, 'part bone hash ' + h + ' is missing from prefab');
        if (mesh.m_BoneNameHashes[i] !== hash(bonePath(h))) {
          fail(label, 'mesh path hash differs at bone slot ' + i);
        }
      }
      const rendered = equipped.renderers.find(r => r.name === md.meshName);
      const object = rendered && objAt(b, rendered.renderer.m_PathID);
      if (!object || object.cls !== 137) fail(label, 'missing skinned renderer');
      renderer(val(b, object), object.pathId, label, md.useBoneHashes);
      meshCount++;
    }
  }
  for (const o of b.objects) if (o.cls === 137 && !checked.has(o.pathId)) renderer(val(b, o), o.pathId, 'renderer ' + o.pathId);
  log(`Reskinner: ${variant} validation passed (${transforms.size} transforms, ${pointerCount} PPtrs, ${meshCount} part skin palettes)`);
}

module.exports = { apply, share, fieldPose, rig, worlds, rebuilt, validateFieldClone };
