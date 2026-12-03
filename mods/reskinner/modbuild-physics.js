
'use strict';
// MagicaCloth2 and carrier skinning after LUK.GG Studio's modbuild.py (MIT).
const crypto = require('crypto');
const { clothPhysicsAsset } = require('./game-assets');
const { boneWorld, bonePaths, hash, transform, inverse, matTo, xyz, asVec, vec, norm, sub, transfer } = require('./modbuild-math');
const { weights } = require('./modbuild-mesh');
const SPRING = 10;
const GROUPS = ['chest', 'bust', 'butt', 'belly', 'thighs'];
const FIELDS = {
  springPower: [0.001, 0.5, 'springConstraint', 'springPower'],
  limitDistance: [0, 0.5, 'springConstraint', 'limitDistance'],
  normalLimitRatio: [0, 1, 'springConstraint', 'normalLimitRatio'],
  damping: [0, 1, 'damping', 'value'], gravity: [0, 10, 'gravity'], blendWeight: [0, 1, 'blendWeight'],
  localInertia: [0, 1, 'inertiaConstraint', 'localInertia'], worldInertia: [0, 1, 'inertiaConstraint', 'worldInertia'],
  movementSpeedLimit: [0, 20, 'inertiaConstraint', 'movementSpeedLimit', 'value'],
  localMovementSpeedLimit: [0, 20, 'inertiaConstraint', 'localMovementSpeedLimit', 'value'],
};
// MagicaCloth selection points are in Unity's left-handed space: x is mirrored from the rig worlds
const unity = (p) => [-p[0], p[1], p[2]];
const scaleVec = (p, scale) => asVec(vec(p).map((v) => v * scale));
const nullRotation = () => ({ x: 0, y: 0, z: 0, w: 1 });
const unitScale = () => asVec([1, 1, 1]);
const pick = (nodes, value) => nodes.find((n) => n === value) ?? nodes[0];

function jiggleEntries(builder, bones) {
  const world = boneWorld(bones), path = bonePaths(bones);
  const names = new Map(bones.map((b) => [b.boneHash, b.boneName]));
  for (const b of bones) if (!builder.ancestry.has(b.boneHash)) builder.ancestry.set(b.boneHash, b.parentHash);
  return (builder.mod.jiggle || []).map((j) => {
    let parentHash = hash(j.parent) | 0;
    const seen = new Set();
    while (!world.has(parentHash) && builder.ancestry.has(parentHash) && !seen.has(parentHash)) {
      seen.add(parentHash);
      parentHash = builder.ancestry.get(parentHash);
    }
    const parent = world.get(parentHash);
    if (!parent) throw new Error('Missing jiggle parent ' + j.parent);
    const inverseParent = inverse(parent);
    // The homogeneous matrix-vector dot combines both column pairs before rounding.
    const local = [0, 4, 8].map((i) =>
      (inverseParent[i] * j.head[0] + inverseParent[i + 2] * j.head[2]) +
      (inverseParent[i + 1] * j.head[1] + inverseParent[i + 3]));
    const position = transform(parent, local);
    const matrix = parent.slice();
    [matrix[3], matrix[7], matrix[11]] = position;
    return {
      jiggle: { ...j, parent: names.get(parentHash) },
      bone: { boneName: j.bone, boneHash: hash(j.bone) | 0, parentHash,
        localPosition: asVec(local), localEulerAngles: asVec([0, 0, 0]), localScale: unitScale() },
      matrix, pathHash: hash(path(parentHash) + '/' + j.bone),
    };
  });
}

function skin(tree, layout, md, entries, edit) {
  const path = bonePaths(md.bones);
  const named = new Map(md.bones.map((b) => [hash(path(b.boneHash)), b.boneName]));
  const names = tree.m_BoneNameHashes.map((h) => named.get(h >>> 0));
  const base = names.length;
  entries.forEach(({ pathHash, matrix, bone }) => {
    tree.m_BoneNameHashes.push(pathHash);
    tree.m_BindPose.push(matTo(inverse(matrix)));
    tree.m_BonesAABB.push({ m_Min: asVec([0, 0, 0]), m_Max: asVec([0, 0, 0]) });
    if (!md.bones.some((b) => b.boneHash === bone.boneHash)) md.bones.push(bone);
    md.useBoneHashes.push(bone.boneHash);
  });
  if (!entries.length) return 0;
  const field = transfer(edit.lod0, edit.values, layout.channel(0, 0).rows(3));
  const wChannel = weights(layout), iChannel = layout.channel(13);
  const groups = edit.names.map((name) => {
    const by = new Map();
    entries.forEach(({ jiggle }, i) => {
      if (jiggle.group === name) by.set(jiggle.parent, base + i);
    });
    return names.map((n) => by.get(n));
  });
  const legacy = entries.map(({ jiggle }) => edit.names.indexOf(jiggle.bone));
  if (edit.carrier && !groups.some((g) => g.some((x) => x !== undefined))) return 0;
  let touched = 0;
  for (let r = 0; r < layout.n; r++) {
    const w = wChannel.row(r), ix = iChannel.row(r), row = field[r];
    const addW = [], addI = [];
    if (edit.carrier) {
      const take = w.map(() => 0), shares = [];
      groups.forEach((group, g) => {
        let best = -1, strongest = 0;
        for (let i = 0; i < w.length; i++) if (group[ix[i]] !== undefined && w[i] > strongest) {
          best = i;
          strongest = w[i];
        }
        if (best >= 0 && row[g] > 0.005) {
          shares.push([best, group[ix[best]], row[g]]);
          take[best] += row[g];
        }
      });
      if (shares.length) touched++;
      const scale = take.map((v) => v > 1 ? 1 / v : 1);
      for (const [i, slot, val] of shares) {
        addW.push(w[i] * val * scale[i]);
        addI.push(slot);
      }
      w.forEach((v, i) => { w[i] = v * (1 - take[i] * scale[i]); });
    } else {
      legacy.forEach((col, i) => { addW.push(col < 0 ? 0 : row[col]); addI.push(base + i); });
      if (Math.max(...addW) <= 0.005) continue;
      touched++;
      const keep = addW.reduce((v, x) => v * (1 - x), 1);
      w.forEach((v, i) => { w[i] = v * keep; });
    }
    const candidates = [...w, ...addW], slots = [...ix, ...addI];
    const order = candidates.map((_, i) => i).sort((a, b) => candidates[b] - candidates[a]).slice(0, w.length);
    const sum = Math.max(1e-9, order.reduce((v, i) => v + candidates[i], 0));
    wChannel.set(r, order.map((i) => candidates[i] / sum));
    iChannel.set(r, order.map((i) => candidates[i] ? slots[i] : 0));
  }
  return touched;
}

function clothHolder(builder, part) {
  const asset = clothPhysicsAsset(part);
  return asset && builder.withField(asset, 'magicaCloth2ComponentDatas');
}

function clothComponents(builder, part) {
  const holder = clothHolder(builder, part);
  if (!holder) return null;
  const all = [];
  for (const pointer of builder.read(holder).magicaCloth2ComponentDatas) {
    const ref = builder.resolve(holder, pointer);
    if (ref) all.push({ ref, value: builder.read(ref), pointer });
  }
  if (!all.length) throw new Error('Outfit has no MagicaCloth2 component: ' + part);
  const springs = all.filter((c) => c.value.clothType === SPRING);
  return { holder, chest: springs.find((c) => c.value.m_Name.endsWith('_XX')) || springs[0] || all[0], hasSpring: springs.length > 0 };
}

function applySettings(csd, params) {
  for (const [name, number] of Object.entries(params)) {
    if (!Object.prototype.hasOwnProperty.call(FIELDS, name) || !Number.isFinite(Number(number))) throw new Error('Unknown or invalid physics setting ' + name);
    const [lo, hi, ...keys] = FIELDS[name];
    const last = keys.pop();
    const target = keys.reduce((obj, k) => obj[k], csd);
    target[last] = Math.min(hi, Math.max(lo, Number(number)));
  }
}

function baseSpring(builder) {
  if (builder.spring) return builder.spring;
  const paths = [...builder.A.paths.keys()].filter((p) =>
    /^Assets\/ResourcesAssets\/Character\/MagicaCloth2\/ast_1_.*_cloth_.*\.asset$/.test(p)).sort();
  for (const asset of paths) {
    const holder = builder.withField(asset, 'magicaCloth2ComponentDatas');
    if (!holder) continue;
    for (const pointer of builder.read(holder).magicaCloth2ComponentDatas) {
      const ref = builder.resolve(holder, pointer);
      const spring = ref && builder.read(ref);
      if (spring?.clothType === SPRING) {
        builder.spring = spring;
        return spring;
      }
    }
  }
  throw new Error('The game has no BoneSpring template.');
}

function addPoint(comp, { bone, matrix }) {
  comp.rootTranHashList.push(bone.boneHash);
  comp.useTranHashList.push(bone.boneHash);
  comp.useTranPosList.push(bone.localPosition);
  comp.useTranQuaList.push(nullRotation());
  comp.useTranScaleList.push(unitScale());
  comp.selectionData.positions.push(asVec(xyz(matrix)));
  comp.selectionData.attributes.push({ Value: 1 });
}

function comparePointer(a, b) {
  if (a.m_FileID !== b.m_FileID) return a.m_FileID - b.m_FileID;
  const left = BigInt(a.m_PathID), right = BigInt(b.m_PathID);
  return left < right ? -1 : left > right ? 1 : 0;
}
const bundleRef = (b) => ({ b, obj: b.objects.find((o) => o.cls === 142) });
const rename = (name, suffix) => name.replace(/_[^_]*$/, '') + '_' + suffix;

function addSpring(builder, holder, chest, zone, entries, params) {
  const template = chest.value.clothType === SPRING ? chest.value : baseSpring(builder);
  const comp = builder.A.sf.read(builder.A.sf.write(chest.ref.obj.root, template), { ...chest.ref.obj, at: 0, size: Infinity });
  for (const key of ['m_GameObject', 'm_Enabled', 'm_Script', 'magicClothType']) {
    if (key in chest.value) comp[key] = chest.value[key];
  }
  const suffix = 'AP' + zone[0].toUpperCase() + zone.slice(1);
  comp.m_Name = rename(chest.value.m_Name, suffix);
  comp.nodeName = rename(chest.value.nodeName, suffix);
  comp.nodeHash = hash(comp.nodeName) | 0;
  comp.clothType = comp.clothSerializeData.clothType = SPRING;
  for (const key of ['rootTranHashList', 'useTranHashList', 'useTranPosList', 'useTranQuaList', 'useTranScaleList', 'colliderHashList']) comp[key] = [];
  comp.selectionData.positions = [];
  comp.selectionData.attributes = [];
  for (const entry of entries) addPoint(comp, entry);

  const { limitAxis = 'updown', ...fields } = params;
  const axis = { side: 0, updown: 1, frontback: 2 }[limitAxis];
  if (axis === undefined) throw new Error('Unknown spring limit axis ' + limitAxis);
  const counts = [0, 0, 0];
  for (const { matrix } of entries) {
    const basis = matrix.slice(axis * 4, axis * 4 + 3).map(Math.abs);
    counts[basis.indexOf(Math.max(...basis))]++;
  }
  comp.clothSerializeData.normalAxis = counts.indexOf(Math.max(...counts));
  applySettings(comp.clothSerializeData, fields);

  let id = crypto.createHash('sha1').update(comp.m_Name).digest().readBigInt64LE();
  const { b, obj } = chest.ref;
  const used = new Set([...builder.added.map((x) => x.pathId), ...(builder.previousAdded.get(b.id) || [])]);
  while (id === 0n || b.byId.has(String(id)) || used.has(String(id))) id++;
  const pathId = String(id);
  builder.added.push({ template: chest.ref, pathId, value: comp });

  const bundle = builder.tree(bundleRef(b));
  const local = { m_FileID: 0, m_PathID: pathId };
  const source = bundle.m_Container.find((p) => p.second.asset.m_PathID === obj.pathId);
  if (!source) throw new Error('Missing spring container entry.');
  const preloadIndex = bundle.m_PreloadTable.length;
  bundle.m_PreloadTable.push(comp.m_Script, local);
  bundle.m_Container.push({ first: rename(source.first, suffix) + '.asset',
    second: { preloadIndex, preloadSize: 2, asset: local } });
  bundle.m_Container.sort((a, b) => a.first < b.first ? -1 : a.first > b.first ? 1 : 0);

  const pointer = { m_FileID: chest.pointer.m_FileID, m_PathID: pathId };
  builder.tree(holder).magicaCloth2ComponentDatas.push(pointer);
  const list = builder.tree(bundleRef(holder.b));
  for (const { second } of list.m_Container) {
    if (second.asset.m_FileID !== 0 || second.asset.m_PathID !== holder.obj.pathId) continue;
    const { preloadIndex: start, preloadSize: size } = second;
    const span = list.m_PreloadTable.slice(start, start + size).concat(pointer).sort(comparePointer);
    list.m_PreloadTable.splice(start, size, ...span);
    second.preloadSize++;
    for (const { second: other } of list.m_Container) if (other !== second && other.preloadIndex > start) other.preloadIndex++;
  }
  builder.notes.push(zone + ': ' + entries.length + ' jiggle bones in ' + comp.m_Name);
}

function apply(builder, part, entries) {
  const { holder, chest, hasSpring } = clothComponents(builder, part);
  const settings = builder.mod.physics || {};
  const flat = Object.keys(settings).length > 0 && Object.keys(settings).every((k) => k in FIELDS);
  if (!flat && Object.keys(settings).some((k) => !GROUPS.includes(k))) throw new Error('Unknown physics group.');
  if (flat || builder.mod.physics_mode === 'shared') {
    const params = flat ? settings : settings.chest || {};
    if (!hasSpring) addSpring(builder, holder, chest, 'body', entries, params);
    else {
      const comp = builder.tree(chest.ref);
      for (const e of entries) if (!comp.useTranHashList.includes(e.bone.boneHash)) addPoint(comp, e);
      applySettings(comp.clothSerializeData, params);
    }
    return;
  }
  if (hasSpring && settings.chest) applySettings(builder.tree(chest.ref).clothSerializeData, settings.chest);
  const zones = new Map();
  for (const entry of entries) {
    const { zone } = entry.jiggle;
    if (!zones.has(zone)) zones.set(zone, []);
    zones.get(zone).push(entry);
  }
  for (const [zone, items] of zones) addSpring(builder, holder, chest, zone, items, settings[zone] || {});
}

function skirt(builder, scale) {
  let source;
  for (const part of builder.mod.parts) for (const [, ref] of builder.details(part)) {
    for (const md of builder.tree(ref).meshDatas) {
      const skirt = new Set(md.bones.filter((b) => b.boneName.toLowerCase().includes('skirt')).map((b) => b.boneHash));
      const selected = md.bones.filter((b) => skirt.has(b.boneHash) && skirt.has(b.parentHash));
      if (!selected.length) continue;
      const before = boneWorld(md.bones);
      for (const b of selected) b.localPosition = scaleVec(b.localPosition, scale);
      if (!source && part.includes('_cloth_')) {
        source = { part, before, after: boneWorld(md.bones), selected: new Set(selected.map((b) => b.boneHash)) };
      }
    }
  }
  if (!source) { builder.notes.push('Skirt length: no skirt bones in this outfit'); return; }
  const { part, before, after, selected } = source;
  const holder = clothHolder(builder, part);
  if (!holder) throw new Error('Missing skirt physics asset for ' + part);
  const moved = [...before.keys()].filter((h) => before.get(h).some((v, i) => Math.abs(v - after.get(h)[i]) > 1e-7));
  const movedSet = new Set(moved);
  for (const ptr of builder.read(holder).magicaCloth2ComponentDatas) {
    const ref = builder.resolve(holder, ptr);
    if (!ref || !builder.read(ref).useTranHashList.some((h) => movedSet.has(h))) continue;
    const tree = builder.tree(ref);
    tree.useTranHashList.forEach((h, i) => {
      if (selected.has(h)) tree.useTranPosList[i] = scaleVec(tree.useTranPosList[i], scale);
    });
    tree.selectionData.positions = tree.selectionData.positions.map((p) => {
      let best, distance = 1e-4;
      for (const h of moved) {
        const d = norm(sub(xyz(before.get(h)), vec(p)));
        if (d < distance) { distance = d; best = h; }
      }
      return best === undefined ? p : asVec(xyz(after.get(best)));
    });
  }
  builder.notes.push('Skirt length ×' + scale.toFixed(2) + ': ' + selected.size + ' bones moved');
}


// Field copies carry local physics holders and colliders. Reference objects are
// read through the original CABs. Every changed object belongs to the copy.
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const { mul, matFrom, field: mapField } = require('./modbuild-math');
const { rig, worlds, rebuilt } = require('./modbuild-height');
const { Layout, refreshBoneBounds, triangles } = require('./modbuild-mesh');
const { load } = require('./modbuild-npz');
const ptr = (id) => ({ m_FileID: 0, m_PathID: String(id) });
const objAt = (b, id) => b.byId.get(String(id));
const val = (b, o) => require('./serialized-file').read(b.main, o);
const datum = (r) => val(r.b, r.obj);
const arrays = (n) => Array.from({ length: n.shape[0] }, (_, i) => Array.from(n.data.subarray(i * n.shape[1], (i + 1) * n.shape[1])));

function springWeights(A, rest, copy, fieldCloth, mod, dir, log) {
  const abs = (r, p) => A.resolve(r.b, p, { readOnly: true });
  const list = (r) => datum(r).magicaCloth2ComponentDatas.map(pointer => ({ pointer, ref: abs(r, pointer) }))
    .filter(x => x.ref).map(x => ({ ...x, value: datum(x.ref) }));
 const springs = list(fieldCloth).filter(x => x.value.clothType === SPRING);
 const nativeSpring = springs.find(x => x.value.m_Name.endsWith('_XX')) || springs[0];
 if (!nativeSpring) throw new Error('The field outfit has no BoneSpring template.');
 const trees=new Map(), added=[];
 const builder={
   A,mod,added,previousAdded:new Map(),ancestry:new Map(),notes:[],
   withField:()=>fieldCloth,resolve:abs,
   read(ref){
     const v=datum(ref);
     if(ref===fieldCloth)v.magicaCloth2ComponentDatas=[nativeSpring.pointer];
     return v;
   },
   tree(ref){
     const k=ref.b.id+':'+ref.obj.pathId;
     if(!trees.has(k))trees.set(k,{ref,value:this.read(ref)});
     return trees.get(k).value;
   }
 };
 const cloth=copy.parts.find(x=>x.original.includes('_cloth_'));
 const orig=A.at(cloth.original);
 const part=cloth.b;
 const po=part.objects.find(o=>o.cls===114&&o.root.children.some(n=>n.name==='meshDatas'));
 const pt=val(part,po), oldPart=val(orig,objAt(orig,po.pathId));
 const changed=new Map(), usedCarriers=new Set();
 let springEntries;
 const exportRoot = dir && fs.realpathSync(dir);
 for(const edit of mod.edits.filter(e=>e.action==='skin'&&e.part===cloth.original)){
   const d=pt.meshDatas.find(m=>m.meshName===edit.mesh), obj=objAt(part,d.mesh.m_PathID), tree=val(part,obj);
   const original=val(orig,objAt(orig,oldPart.meshDatas.find(m=>m.meshName===edit.mesh).mesh.m_PathID));
   const oldL=new Layout(original);
   const lod0=oldL.channel(0,0).rows(3);
   const file = fs.realpathSync(path.resolve(exportRoot, edit.file));
   const relative = path.relative(exportRoot, file);
   if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
     throw new Error('Edit payload is outside its mod directory.');
   }
   const npz = load(file), sourcePoints = arrays(npz.orig), values = arrays(npz.weights);
   const l=new Layout(tree,Buffer.from(tree.m_VertexData.m_DataSize));
   const entries=jiggleEntries(builder,d.bones);
   springEntries ??= entries;
   assert.deepEqual(entries.map(e=>[e.bone.boneHash,e.bone.parentHash]),springEntries.map(e=>[e.bone.boneHash,e.bone.parentHash]));
   for(const [i,e] of entries.entries()){
     assert.ok(Math.hypot(...sub(xyz(e.matrix),xyz(springEntries[i].matrix)))<0.0001);
   }
   const old=tree.m_BindPose.length;
   const draft = { ...d, bones: d.bones.slice(), useBoneHashes: d.useBoneHashes.slice() };
   const touched=skin(tree,l,draft,entries,{lod0,values:mapField(sourcePoints,values,lod0),
     names:(npz.groups||npz.bones).data,carrier:!!npz.groups});
   if (!touched) continue;
   Object.assign(d, draft);

   // A changed weight mix can move a vertex even in the reference pose. Solve
   // for its new local position so the old and new weighted transforms agree.
   const sourceTree=val(part,obj);
   const sourceMesh=new Layout(sourceTree);
   const actualWorld=worlds(rest);
   const oldHashes = oldPart.meshDatas.find(m=>m.meshName===edit.mesh).useBoneHashes;
   const oldMatrices=sourceTree.m_BindPose.map((b,i)=>mul(actualWorld.get(oldHashes[i]),matFrom(b)));
   const springWorld=new Map(entries.map(e=>{
     const m=actualWorld.get(e.bone.parentHash);
     const p=transform(m,vec(e.bone.localPosition));
     const w=m.slice();
     [w[3],w[7],w[11]]=p;
     return [e.bone.boneHash,w];
   }));
   const nextMatrices=tree.m_BindPose.map((b,i)=>{
     const h=d.useBoneHashes[i];
     return mul(actualWorld.get(h)||springWorld.get(h),matFrom(b));
   });
   function weightedMatrix(layout,i,matrices){
     const sw=weights(layout), ix=layout.channel(13), ws=sw.row(i);
     const result=new Array(16).fill(0);
     const sum=ws.reduce((a,b)=>a+b,0);
     for(const [j,w] of ws.entries()){
       if(!w)continue;
       const m=matrices[ix.read(i,j)];
       for(let k=0;k<16;k++)result[k]+=m[k]*w/sum;
     }
     return result;
   }
   const p0=sourceMesh.channel(0,0), p1=l.channel(0,0);
   let afterError=0;
   for(let i=0;i<l.n;i++){
     const oldMat=weightedMatrix(sourceMesh,i,oldMatrices), newMat=weightedMatrix(l,i,nextMatrices);
     const wanted=transform(oldMat,p0.row(i,3));
     const current=transform(newMat,p1.row(i,3));
     const delta=norm(sub(current,wanted));
     if(delta>1e-7){
       p1.set(i,transform(inverse(newMat),wanted));
     }
     afterError=Math.max(afterError,norm(sub(transform(newMat,p1.row(i,3)),wanted)));
   }
   assert.ok(afterError < 0.00001, 'Jiggle changed the reference pose by more than 0.01 mm.');


   refreshBoneBounds(tree,l);
   tree.m_VertexData.m_DataSize=l.data;
   const wc=weights(l), ic=l.channel(13); let carriers=0;
   for(let i=0;i<l.n;i++){
     const v=wc.row(i), k=ic.row(i);
     assert.ok(Math.abs(v.reduce((a,b)=>a+b,0)-1)<0.01);
     for(let j=0;j<v.length;j++)if(v[j]>0&&k[j]>=old){carriers++;usedCarriers.add(d.useBoneHashes[k[j]]);}
   }
   log(edit.mesh + ': ' + touched + ' jiggle vertices, ' + carriers + ' carrier weights');
   changed.set(obj.pathId,A.sf.write(obj.root,tree));
 }
 if (!springEntries || !usedCarriers.size) return [{ from: nativeSpring.ref, value: nativeSpring.value }];
 changed.set(po.pathId,A.sf.write(po.root,pt));
 const meshOut=rebuilt(part,A.sf.withStudioObjects(part.main, changed));
 cloth.b = meshOut;
 for(const d of val(meshOut,objAt(meshOut,po.pathId)).meshDatas)if(d.bones.some(b=>usedCarriers.has(b.boneHash))){
   const o=objAt(meshOut,d.mesh.m_PathID);
   assert.equal(val(meshOut,o).m_BindPose.length,d.useBoneHashes.length);
 }
 apply(builder, cloth.original, springEntries);
 const source = trees.get(nativeSpring.ref.b.id + ':' + nativeSpring.ref.obj.pathId)?.value || nativeSpring.value;
 return [{ from: nativeSpring.ref, value: source }, ...added.map(({ template, value }) => ({ from: template, value }))];
}


// The prefab's renderers already carry a bone palette even though the part mesh
// itself is equipped later. Give each new spring slot a local Transform and
// extend the serialized renderer palette in the same order as the part mesh.
function bindSpringRenderers(A, b, r, worn, clothEntry, newId, save, added) {
  const carriers = new Map();
  for (const mesh of worn.meshDatas) {
    for (const bone of mesh.bones) {
      if (r.byHash.has(bone.boneHash) || carriers.has(bone.boneHash)) continue;
      const parent = r.byHash.get(bone.parentHash);
      if (!parent) throw new Error('Missing spring transform parent for ' + bone.boneName);
      const transform = ptr(newId()), gameObject = ptr(newId());
      const local = {
        ...parent.local, m_GameObject: gameObject, m_Father: ptr(parent.obj.pathId), m_Children: [],
        m_LocalPosition: bone.localPosition, m_LocalRotation: nullRotation(), m_LocalScale: bone.localScale,
      };
      const go = { ...parent.go, m_Name: bone.boneName, m_Component: [{ component: transform }] };
      added.push({ templatePathId: parent.obj.pathId, pathId: transform.m_PathID, data: A.sf.write(parent.obj.root, local) },
        { templatePathId: parent.goObj.pathId, pathId: gameObject.m_PathID, data: A.sf.write(parent.goObj.root, go) });
      parent.local.m_Children.push(transform);
      save(parent.obj, parent.local);
      r.t.data.bone.boneMap.m_entries.push({ isBaseBone: 0, transform, isSkinBone: 0,
        nameHash: bone.boneHash, parentHash: bone.parentHash });
      carriers.set(bone.boneHash, transform);
    }
  }
  for (const { renderer, name } of clothEntry.renderers) {
    const mesh = worn.meshDatas.find(m => m.meshName === name);
    if (!mesh || !mesh.useBoneHashes.some(h => carriers.has(h))) continue;
    const object = objAt(b, renderer.m_PathID), current = val(b, object);
    current.m_Bones = mesh.useBoneHashes.map(h => {
      const transform = carriers.get(h) || r.byHash.get(h)?.entry.transform;
      if (!transform) throw new Error('Missing renderer transform for ' + name + ' bone ' + h);
      return transform;
    });
    save(object, current);
  }
  return carriers.size;
}

// hairOnly: only the field hair's bone-cloth groups (and the colliders they use), for the pajama's
// hair bones of the same names; no cloth, skirt or jiggle physics.
function fieldPhysics(A, copy, target, field, dir, log, { full = true, hairOnly = false } = {}) {
 const name = target.variant;
 const source = A.at(field.prefab), b = copy.prefab.b;
 const ab = (r,p) => A.resolve(r.b,p,{ readOnly: true });
 const read = datum;
 const ref = (row, kind) => {
   const part = row.parts.find(p => p.includes('_' + kind + '_'));
   const asset = part?.replace('/Part/', '/MagicaCloth2/').replace('_lod0.asset', '.asset');
   if (!asset || !A.paths.has(asset)) return null;
   const b = A.at(asset);
   const obj = b.objects.find(o => o.cls === 114 && o.root.children.some(n => n.name === 'magicaCloth2ComponentDatas'));
   return obj && { b, obj };
 };
 const r = rig(b), f = rig(source), w1 = worlds(r), w0 = worlds(f);
 const mod = dir ? JSON.parse(fs.readFileSync(path.join(dir, 'mod.json'), 'utf8')) : { edits: [] };
 const changed=new Map(), add=[], local=[], used=new Set(b.objects.map(x=>x.pathId)), before=new Set(used);
 const newId=()=>{let x=-100n;while(used.has(String(x)))x--;used.add(String(x));return String(x);};
 const save=(o,v)=>changed.set(o.pathId,A.sf.write(o.root,v));
 const donorPhysics=f.t.data.magicaCloth2, targetPhysics=r.t.data.magicaCloth2;
 r.t.data.magicaCloth.isActive=0;
 targetPhysics.isActive=1;
 // Keep the copied prefab's external table. Only borrow types whose MonoScript
 // reference points to the same CAB and file slot in both serialized files.
 const xref=(ref,v)=> {
   // Array search, not iterator helpers: the launcher runs Electron 22 (Node 16).
   const dest=b.objects.externals.find((cab)=>cab===ref.b.objects.externals[v.m_Script.m_FileID-1]);
   if(!dest)throw Error('Clone needs an additional MonoScript external');
   const i=b.objects.externals.indexOf(dest);
   assert.equal(i+1,v.m_Script.m_FileID,'script file number differs');
 };
 const colliders=new Map(), colliderSources=new Map(), colliderAliases = new Map();
 const hairRef = full || hairOnly ? ref(field, 'hair') : null;
 const hairGroups = hairRef ? read(hairRef).magicaCloth2ComponentDatas.map(p => ab(hairRef, p)).filter(Boolean) : [];
 const hairColliders = new Set(hairGroups.flatMap(o => read(o).colliderHashList));
 const wantedColliders = full ? donorPhysics.colliderMap.m_entries : hairOnly ? donorPhysics.colliderMap.m_entries.filter(e => hairColliders.has(e.nameHash)) : [];
 for(const ent of wantedColliders){
   const o=ab({b:source},ent.component), v=read(o);
   const go=ab(o,v.m_GameObject), g=read(go), t=ab(go,g.m_Component[0].component), value=read(t);
   const parent=[...f.byHash].find(([,x])=>x.obj.pathId===value.m_Father.m_PathID)?.[0];
   if(!parent||!r.byHash.has(parent))continue;
   xref(o,v);
   const anchor=r.byHash.get(parent), gi=newId(), ti=newId(), ci=newId();
   value.m_GameObject=ptr(gi);value.m_Father=ptr(anchor.obj.pathId);value.m_Children=[];
   g.m_Component=[{component:ptr(ti)},{component:ptr(ci)}];
   anchor.local.m_Children.push(ptr(ti));
   save(anchor.obj,anchor.local);
   v.m_GameObject=ptr(gi);
   add.push({from:t,id:ti,value},{from:go,id:gi,value:g},{from:o,id:ci,value:v});
   colliders.set(ent.nameHash,ci);colliderSources.set(o.obj.pathId,v); colliderAliases.set(o.obj.pathId,ci); colliderAliases.set(go.obj.pathId,gi); colliderAliases.set(t.obj.pathId,ti);
   targetPhysics.colliderMap.m_entries.push({nameHash:ent.nameHash,component:ptr(ci)});
 }
 for(const v of colliderSources.values())if(v.symmetryTarget&&v.symmetryTarget.m_PathID!=='0'){
   const source=v.symmetryTarget.m_PathID;
   const remap = colliderAliases.get(source);
   if(!remap){ v.symmetryMode=0;v.autoDetectSymmetry=0; }
   v.symmetryTarget=ptr(remap||"0");
 }
 const holderOf=(h,kind,components)=>{
   assert.ok(components.length);
   const dst=read(h), id=newId();
   xref(h,dst);
   const partName=r.t.data.part.avatarPartMap.m_entries.find(p=>p.partName.includes('_'+kind+'_')).partName;
   dst.m_Name='apfield_'+kind+'_'+name;
   dst.partName=partName;
   dst.magicaCloth2ComponentDatas=components.map(ptr);
   // The clone supplies live scene colliders through the prefab collider map.
   // The donor holder's collider recipes use the donor's external file slots.
   for (const key of ['magicaCapsuleColliderDatas', 'magicaSphereColliderDatas', 'magicaPlaneColliderDatas']) dst[key] = [];
   add.push({from:h,id,value:dst});
   targetPhysics.clothPartMap.m_entries.push({avatar:ptr(r.entity.pathId),partName,magicaCloth2Asset:ptr(id)});
 };
 const component=(from,v,label)=>{
   const id=newId();
   xref(from,v);
   v.m_GameObject=ptr('0');
   v.m_Name=v.nodeName='apfield_'+label+'_'+name;
   v.nodeHash=hash(v.nodeName)|0;
   add.push({from,id,value:v});
   return id;
 };
 // Borrow a bone-cloth group only if it can resolve on the cloned hair rig.
 const hair=hairRef, hi=[];
 let extended=0;
 for(const [i,rr] of hairGroups.entries()){
   const c=read(rr);
   if(c.clothType!==1||!c.selectionData.positions.length)continue;
   // MagicaCloth gives each joint the attribute (fixed or moving) of its nearest selection point;
   // the points are in Unity's space and can sit centimetres off the prefab's pose
   const points=c.selectionData.positions.map(p=>unity(vec(p)));
   const attributeOf=new Map(c.useTranHashList.map(h=>{
     const at=xyz(w0.get(h));let best=0,bd=Infinity;
     points.forEach((p,k)=>{const d=norm(sub(at,p));if(d<bd){bd=d;best=k;}});
     return [h,c.selectionData.attributes[best]];
   }));
   if(hairOnly){
     // joints the pajama's hair lacks leave the group, with the joints below them
     const missing=new Set(c.useTranHashList.filter(h=>!r.byHash.has(h)));
     for(let grew=missing.size>0;grew;){
       grew=false;
       for(const h of c.useTranHashList)if(!missing.has(h)&&missing.has(f.byHash.get(h)?.entry.parentHash)){missing.add(h);grew=true;}
     }
     c.useTranHashList=c.useTranHashList.filter(h=>!missing.has(h));
     c.rootTranHashList=c.rootTranHashList.filter(h=>!missing.has(h));
   }
   const used=new Set(c.useTranHashList), roots=new Set(c.rootTranHashList);
   if(!used.size||!roots.size||c.useTranHashList.some(h=>!r.byHash.has(h)))continue;
   const parentOf=(rig,h)=>rig.byHash.get(h).entry.parentHash;
   if(c.useTranHashList.some(h=>parentOf(f,h)!==parentOf(r,h)&&(!roots.has(h)||used.has(parentOf(r,h)))))continue;
   if(hairOnly)c.colliderHashList=c.colliderHashList.filter(h=>colliders.has(h));
   else if(c.colliderHashList.some(h=>!colliders.has(h)))continue;
   // the pajama's hair can run longer than the field's: its extra joints below a simulated joint
   // move with the chain, with that joint's attribute
   for(let grew=hairOnly;grew;){
     grew=false;
     for(const [h,e] of r.byHash){
       if(used.has(h)||!used.has(e.entry.parentHash)||!/Hair/.test(e.go.m_Name)||f.byHash.has(h))continue;
       used.add(h);c.useTranHashList.push(h);attributeOf.set(h,attributeOf.get(e.entry.parentHash));
       extended++;grew=true;
     }
   }
   c.selectionData.positions=c.useTranHashList.map(h=>asVec(unity(xyz(w1.get(h)))));
   // a root is the chain's fixed anchor
   c.selectionData.attributes=c.useTranHashList.map(h=>roots.has(h)?{...attributeOf.get(h),Value:1}:{...attributeOf.get(h)});
   const live=c.useTranHashList.map(h=>r.byHash.get(h).local);
   c.useTranPosList=live.map(x=>x.m_LocalPosition);c.useTranQuaList=live.map(x=>x.m_LocalRotation);c.useTranScaleList=live.map(x=>x.m_LocalScale);
   hi.push(component(rr,c,'hair'+i));

 }
 if (hi.length) holderOf(hair,'hair',hi);
 if (hairOnly) {
   if (!hi.length) throw new Error(field.variant + "'s hair groups do not fit the pajama's hair bones");
   save(r.entity,r.t);
   const main=A.sf.withForeignObjects(A.sf.withStudioObjects(b.main, changed, local),new Map(),add), clone=preloadAdded(A, rebuilt(b,main), copy.prefab.original, before);
   assert.equal(rig(clone).t.data.magicaCloth2.clothPartMap.m_entries.length, 1);
   copy.prefab.b = clone;
   validateFieldPhysics(A, clone, add);
   log(name + ': ' + hi.length + ' of ' + hairGroups.length + ' field hair groups on the hair (' + extended + ' extra joints), ' + colliders.size + ' colliders');
   return;
 }

 const cloth = ref(field, 'cloth');
 if (!cloth) throw new Error(field.variant + ' has no field cloth physics template.');
 const sources = full ? read(cloth).magicaCloth2ComponentDatas.map(p => ab(cloth, p)).filter(Boolean) : [];
 const fallback = sources.find(o => read(o).clothType === 1 && read(o).m_Name.endsWith('_QZ'));
 const springs = springWeights(A, r, copy, cloth, mod, dir, log);
 const ci = springs.map(({ from, value }, i) => component(from, value, 'spring' + i));
 const descriptor = copy.parts.find(c => c.original.includes('_cloth_'));
 const cb = descriptor.b, worn = val(cb, objAt(cb, descriptor.partId));
 const clothEntry = r.t.data.part.avatarPartMap.m_entries.find(p => p.partName === worn.partName);
 const carrierCount = bindSpringRenderers(A, b, r, worn, clothEntry, newId, save, local);
 // An edit can leave the skin and bone list intact while clearing the triangles.
 // Generate secondary motion from weights on surviving faces.
 const influenced=new Set();
 for(const md of fallback ? worn.meshDatas : []){
   const mesh=val(cb,objAt(cb,md.mesh.m_PathID)), l=new Layout(mesh), wg=l.channel(12)?weights(l):null,ix=l.channel(13);
   if(!wg||!ix)continue;
   const active=new Set(triangles(mesh).filter(([a,b,c])=>a!==b&&a!==c&&b!==c).flat());
   for(const i of active){
     const row=wg.row(i);
     for(const [j,w] of row.entries())if(w>0)influenced.add(md.useBoneHashes[ix.read(i,j)]);
   }
 }
 for (const [label, pattern] of [['skirt',/cloth.*(?:Skirt|Dress)/i],['accessory',/cloth.*(?:Butterfly|Ribbon|Bow)/i]]) {
 const clothing=new Set([...r.byHash].filter(([h,e])=>pattern.test(e.go.m_Name)&&influenced.has(h)).map(([h])=>h));
 for(const h of [...clothing]) {
   for(let p=r.byHash.get(h)?.entry.parentHash;/cloth.*(?:Skirt|Dress)/i.test(r.byHash.get(p)?.go.m_Name||'');p=r.byHash.get(p).entry.parentHash)clothing.add(p);
 }
 const root=[...clothing].filter(h=>!clothing.has(r.byHash.get(h).entry.parentHash));
 const dynamic=[...clothing].filter(h=>!root.includes(h));
 if(dynamic.length&&fallback){
   const c=read(fallback);
   c.useTranHashList=[...root,...dynamic];
   c.rootTranHashList=root;
   c.useTranPosList=c.useTranHashList.map(h=>r.byHash.get(h).local.m_LocalPosition);
   c.useTranQuaList=c.useTranHashList.map(h=>r.byHash.get(h).local.m_LocalRotation);
   c.useTranScaleList=c.useTranHashList.map(h=>r.byHash.get(h).local.m_LocalScale);
   c.selectionData.positions=c.useTranHashList.map(h=>asVec(unity(xyz(w1.get(h)))));
   c.selectionData.attributes=[...root.map(()=>({Value:1})),...dynamic.map(()=>({Value:2}))];
   c.colliderHashList=label==='accessory'?[]:donorPhysics.colliderMap.m_entries.filter(e=>colliders.has(e.nameHash)&&/Hips|UpLeg/.test(read(ab({b:source},read(ab({b:source},e.component)).m_GameObject)).m_Name)).map(e=>e.nameHash);
   ci.push(component(fallback,c,label));
   log(name + ': ' + label + ' physics on ' + dynamic.length + ' bones');
 }
 }
 holderOf(cloth,'cloth',ci);
 save(r.entity,r.t);
 const withBones = A.sf.withStudioObjects(b.main, changed, local);
 const main=A.sf.withForeignObjects(withBones,new Map(),add), clone=preloadAdded(A, rebuilt(b,main), copy.prefab.original, before), test=rig(clone).t.data.magicaCloth2;
 const builtColl=new Set(test.colliderMap.m_entries.map(x=>x.nameHash));
 for(const ent of test.colliderMap.m_entries){
   const o=objAt(clone,ent.component.m_PathID), c=val(clone,o), go=val(clone,objAt(clone,c.m_GameObject.m_PathID));
   assert.ok(go.m_Component.some(x=>x.component.m_PathID===o.pathId));
 }
 assert.equal(test.clothPartMap.m_entries.length, hi.length ? 2 : 1);
 const clothBones=new Set(worn.meshDatas.flatMap(m=>m.bones.map(b=>b.boneHash)));
 for(const ent of test.clothPartMap.m_entries){
   const holder=val(clone,objAt(clone,ent.magicaCloth2Asset.m_PathID));
   for(const p of holder.magicaCloth2ComponentDatas){
     const c=val(clone,objAt(clone,p.m_PathID));
     assert.ok(c.colliderHashList.every(h=>builtColl.has(h))); const sc=A.resolve(clone,c.m_Script,{readOnly:true}); assert.ok(val(sc.b,sc.obj).m_ClassName.includes("Magica"));
     assert.ok(c.useTranHashList.every(h=>r.byHash.has(h)||clothBones.has(h)));
   }
 }
 copy.prefab.b = clone;
 validateFieldPhysics(A, clone, add);
 log(name + ': ' + carrierCount + ' spring transforms, ' + hi.length + ' hair groups, ' + ci.length + ' cloth/spring groups and ' + colliders.size + ' colliders');

}

// The prefab's AssetBundle entry preloads what the prefab needs, scripts included (a stock pajama
// prefab has no MagicaCloth, so none of those scripts): the new objects and their scripts join its
// span, or the game finds "the referenced script ... is missing" and crashes creating the hero.
function preloadAdded(A, clone, asset, before) {
  const header = clone.objects.find((o) => o.cls === 142);
  const bundle = val(clone, header);
  const entry = bundle.m_Container.find((r) => r.first.toLowerCase() === asset.toLowerCase());
  if (!entry) throw new Error('Missing AssetBundle container entry for ' + asset);
  const { preloadIndex: start, preloadSize: size } = entry.second;
  const key = (p) => p.m_FileID + ':' + p.m_PathID;
  const span = bundle.m_PreloadTable.slice(start, start + size), seen = new Set(span.map(key));
  const add = (p) => { if (p.m_PathID !== '0' && !seen.has(key(p))) { seen.add(key(p)); span.push(p); } };
  for (const o of clone.objects) {
    if (before.has(o.pathId)) continue;
    add({ m_FileID: 0, m_PathID: o.pathId });
    if (o.cls === 114) { const script = val(clone, o).m_Script; add({ m_FileID: script.m_FileID, m_PathID: script.m_PathID }); }
  }
  const grown = span.length - size;
  if (!grown) return clone;
  bundle.m_PreloadTable.splice(start, size, ...span); // (stock spans are not sorted: the new ones go last)
  for (const info of [...bundle.m_Container.map((r) => r.second), bundle.m_MainAsset]) {
    if (info.preloadIndex === start && info.preloadSize === size) info.preloadSize = span.length;
    else if (info.preloadIndex >= start + size) info.preloadIndex += grown;
  }
  return rebuilt(clone, A.sf.withObjects(clone.main, new Map([[header.pathId, A.sf.write(header.root, bundle)]])));
}

function validateFieldPhysics(A, clone, added) {
  const { t, byHash } = rig(clone);
  const { colliderMap, clothPartMap } = t.data.magicaCloth2;
  const colliderIds = new Set(colliderMap.m_entries.map(e => e.nameHash));
  const templates = new Map(added.map(({ id, from }) => [id, from]));
  const fail = (where, detail) => { throw new Error('Field clone physics ' + where + ': ' + detail); };
  if (colliderIds.size !== colliderMap.m_entries.length) fail('collider map', 'duplicate collider hash');
  for (const entry of clothPartMap.m_entries) {
    const holderRef = A.resolve(clone, entry.magicaCloth2Asset, { readOnly: true });
    if (!holderRef) fail(entry.partName, 'unresolved MagicaCloth2 holder');
    const holder = datum(holderRef);
    if (holder.partName !== entry.partName) fail(entry.partName, 'holder names part ' + holder.partName);
    for (const p of holder.magicaCloth2ComponentDatas) {
      const ref = A.resolve(holderRef.b, p, { readOnly: true });
      const template = templates.get(p.m_PathID);
      if (!ref || !template) fail(entry.partName, 'unresolved component or field template ' + p.m_PathID);
      const data = datum(ref), original = datum(template), name = data.m_Name;
      if (data.clothType !== original.clothType || data.clothSerializeData.clothType !== original.clothSerializeData.clothType) {
        fail(name, 'cloth type differs from the field template');
      }
      for (const sample of [original, data]) {
        const length = sample.useTranHashList.length;
        for (const field of ['useTranPosList', 'useTranQuaList', 'useTranScaleList']) {
          if (sample[field].length !== length) fail(name, field + ' length differs from useTranHashList');
        }
        const selection = sample.selectionData;
        if (selection.positions.length !== length || selection.attributes.length !== length) {
          fail(name, 'selection arrays differ in length from useTranHashList');
        }
      }
      const used = new Set(data.useTranHashList);
      if (used.size !== data.useTranHashList.length) fail(name, 'duplicate transform hash');
      for (const h of used) if (!byHash.has(h)) fail(name, 'unresolved transform hash ' + h);
      for (const h of data.rootTranHashList) if (!used.has(h)) fail(name, 'root hash ' + h + ' is outside the transform list');
      for (const h of data.colliderHashList) if (!colliderIds.has(h)) fail(name, 'unresolved collider hash ' + h);
    }
  }
}

module.exports = { clothComponents, jiggleEntries, skin, apply, skirt, fieldPhysics };
