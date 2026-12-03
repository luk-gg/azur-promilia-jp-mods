'use strict';
/* Follow LUK.GG Studio modbuild.py, character_height.py and proportions.py (MIT).
 * Compensate the rig in rest and animation space, then normalize its visual height. */
const fs = require('fs');
const path = require('path');
const catalog = require('./editor/src/ap_modding/data/character_heights.json');
const { asVec, vec, hash, boneWorld, bonePaths, inverse, mul, transform, norm } = require('./modbuild-math');
const { weights, validateSkin } = require('./modbuild-mesh');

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
const { motionClips } = require('./editor-data');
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
  const enlisted = [];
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
    const currentBone = { entry: newEntry, obj: { ...parent.obj, pathId: trId }, local: m, goObj: { ...parent.goObj, pathId: goId }, go };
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
    added.push({templatePathId:parent.obj.pathId,pathId:trId,data:A.sf.write(parent.obj.root,m)});
    added.push({templatePathId:parent.goObj.pathId,pathId:goId,data:A.sf.write(parent.goObj.root,go)});
    enlisted.push([go.m_Name,helpers.length]);
  }
  const newWorld = worlds(proposed);
  update(proposed.entity, proposed.t);
  const prefab = rebuilt(b, sf.withStudioObjects(b.main, changed, added)), reconstructed = rig(prefab);
  const resolved = new Set([...reconstructed.byHash.keys()].map((k)=>hash(reconstructed.name(k))));
  const unresolved = selected.filter(([p])=>!resolved.has(hash(p)));
  assert.deepEqual(unresolved, []);
  log(name + ': rebound ' + selected.length + ' animated paths and added ' + enlisted.length + ' joints');
  return { prefab, native, proposed, nativeWorld, newWorld };
}

function rebindMeshes(A, old, tree, patches, { native, proposed, nativeWorld, newWorld }) {
  for(const md of tree.meshDatas){
    assert.equal(md.mesh.m_FileID, 0,'meshes must be local');
    const o = objAt(old,md.mesh.m_PathID), mesh = val(old,o), before=mesh.m_BindPose.map(matFrom);
    assert.equal(md.useBoneHashes.length,before.length);
    for(let i=0;i<before.length;i++){
      const h=md.useBoneHashes[i];
      assert.equal(mesh.m_BoneNameHashes[i],hash(native.name(h)));
      mesh.m_BindPose[i]=matTo(mul(inverse(newWorld.get(h)),mul(nativeWorld.get(h),before[i])));
      mesh.m_BoneNameHashes[i]=hash(proposed.name(h));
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
  const { entity, t } = rig(rebound);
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
  for (const entry of t.data.part.avatarPartMap.m_entries) {
    const old=target.parts.find(p=>path.basename(p)==='ast_'+entry.partName+'_extra.asset');
    if (old) entry.partName=path.basename(aliases.get(old)).slice(4,-'_extra.asset'.length);
  }

  const prefabPatch = new Map([[entity.pathId, sf.write(entity.root, t)]]);
  const prefab = rebuilt(rebound, sf.withObjects(rebound.main, prefabPatch));
  const parts = [];
  for(const part of target.parts){
    const old = get(part), p = old.objects.find(o=>o.cls===114&&o.root.children.some(n=>n.name==='meshDatas')), tree = val(old,p);
    const pa = aliases.get(part), patches = new Map();
    tree.partName = path.basename(pa).slice(4,-'_extra.asset'.length);
    tree.m_Name = path.basename(pa,'.asset');
    if (pose) rebindMeshes(A, old, tree, patches, pose);
    patches.set(p.pathId,A.sf.write(p.root,tree));
    parts.push({ original: part, alias: pa,
      b: rebuilt(old, sf.withObjects(old.main, patches)), partId: p.pathId });
  }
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
