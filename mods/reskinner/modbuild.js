
'use strict';
// Character mod builder after LUK.GG Studio's modbuild.py and selection.py (MIT).
const fs = require('fs');
const path = require('path');
const { stage } = require('./modbuild-pack');
const { load } = require('./modbuild-npz');
const { field, sub } = require('./modbuild-math');
const mesh = require('./modbuild-mesh');
const physics = require('./modbuild-physics');
const height = require('./modbuild-height');
const { repair } = require('./modbuild-repair');

const suffixes = ['lod0', 'lod1', 'lod2', 'lod3', 'lod4', 'lod5', 'extra', 'extramobile'];
const detail = /_(?:lod[0-5]|extra|extramobile)\.asset$/;
const bodyType = /\/ast_1_(04|05|06|07)_/;
const key = ({ b, obj }) => b.id + ':' + obj.pathId;

function clone(value) {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clone(v)]));
  return value;
}

function arrayRows(array, cols) {
  if (!array || array.shape.length !== 2 || (cols !== undefined && array.shape[1] !== cols)) {
    throw new Error('Unexpected dimensions in mesh edit.');
  }
  const width = array.shape[1];
  return Array.from({ length: array.shape[0] }, (_, i) => Array.from(array.data.subarray(i * width, (i + 1) * width)));
}

class Builder {
  constructor(A, dir, mod, previous, log) {
    this.A = A;
    this.dir = dir;
    this.mod = mod;
    this.previous = previous;
    this.log = log;
    this.trees = new Map();
    this.added = [];
    this.ancestry = new Map();
    this.previousAdded = new Map();
    this.encoded = new Map();
    this.meshes = [];
    this.notes = [];
  }

  read(ref) {
    const bytes = this.previous.get(ref.b.id)?.objects.get(ref.obj.pathId);
    return bytes ? this.A.sf.read(bytes, { ...ref.obj, at: 0, size: bytes.length }) : this.A.read(ref.b, ref.obj);
  }

  patchAnimation(ref, patch) {
    const { b, obj } = ref;
    const bytes = this.previous.get(b.id)?.objects.get(obj.pathId);
    const tree = bytes ? this.A.sf.read(bytes, { ...obj, at: 0, size: bytes.length }) : this.A.sf.read(b.main, obj);
    if (!patch(tree)) return false;
    if (!this.encoded.has(b.id)) this.encoded.set(b.id, new Map());
    this.encoded.get(b.id).set(obj.pathId, this.A.sf.write(obj.root, tree));
    return true;
  }

  tree(ref) {
    const id = key(ref);
    if (!this.trees.has(id)) this.trees.set(id, { ref, value: clone(this.read(ref)) });
    return this.trees.get(id).value;
  }

  resolve(ref, pointer) {
    return this.A.resolve(ref.b, pointer, { readOnly: true });
  }

  refs(asset, cls) {
    if (!this.A.paths.has(asset)) return [];
    const b = this.A.at(asset);
    return b.objects.filter((obj) => cls === undefined || obj.cls === cls).map((obj) => ({ b, obj }));
  }

  asset(path, cls, optional = false) {
    try {
      for (const bundle of this.refs(path, 142)) {
        const item = this.read(bundle).m_Container.find(({ first }) => first.toLowerCase() === path.toLowerCase());
        if (!item) continue;
        const ref = this.resolve(bundle, item.second.asset);
        if (ref?.obj.cls === cls) return ref;
      }
    } catch (error) {
      if (!optional || !error.message.includes('not downloaded')) throw error;
    }
    return null;
  }

  withField(asset, fieldName) {
    return this.refs(asset, 114).find((r) => r.obj.root.children.some((n) => n.name === fieldName));
  }

  part(asset) {
    return this.withField(asset, 'meshDatas');
  }

  *details(part) {
    if (!detail.test(part)) throw new Error('Unsupported character part detail suffix: ' + part);
    const stem = part.replace(detail, '');
    for (const suffix of suffixes) {
      const asset = stem + '_' + suffix + '.asset';
      const ref = this.part(asset);
      if (ref) yield [asset, ref];
    }
  }

  layout(ref, tree, writable = false) {
    const inline = tree.m_VertexData.m_DataSize;
    const data = inline.length ? inline : this.A.stream(ref.b, tree.m_StreamData);
    if (!data) throw new Error('Missing vertex data in ' + tree.m_Name);
    if (writable && !inline.length) throw new Error('Streamed vertex editing is unsupported for ' + tree.m_Name);
    return new mesh.Layout(tree, writable ? Buffer.from(data) : data);
  }

  load(file) {
    const target = fs.realpathSync(path.resolve(this.dir, file));
    const relative = path.relative(fs.realpathSync(this.dir), target);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('Edit payload is outside its mod directory.');
    }
    return load(target);
  }

  deletedMeshes() {
    const edits = [];
    for (const [part, present] of Object.entries(this.mod.present_meshes || {})) {
      const ref = this.part(part);
      if (!ref) throw new Error('Missing character part ' + part);
      for (const md of this.read(ref).meshDatas) {
        if (!present.includes(md.meshName) &&
            !this.mod.edits.some((e) => e.part === part && e.mesh === md.meshName && e.action === 'remove')) {
          edits.push({ part, mesh: md.meshName, action: 'remove' });
          this.notes.push(md.meshName + ': deleted in Blender');
        }
      }
    }
    return edits;
  }

  fields(edits, part) {
    const fields = new Map();
    for (const edit of edits) {
      if (edit.action === 'remove') continue;
      if (edit.action !== 'shape' && edit.action !== 'skin') throw new Error('Unknown mesh edit ' + edit.action);
      const md = this.read(part).meshDatas.find((m) => m.meshName === edit.mesh);
      const ref = md && this.resolve(part, md.mesh);
      if (!ref) throw new Error('Missing source mesh ' + edit.mesh);
      const tree = this.read(ref);
      const lod0 = this.layout(ref, tree).channel(0, 0).rows(3);
      const data = this.load(edit.file);
      const points = arrayRows(data.orig, 3);
      const values = edit.action === 'shape' ?
        arrayRows(data.new, 3).map((v, i) => sub(v, points[i])) : arrayRows(data.weights);
      fields.set(edit.mesh + ':' + edit.action,
        { lod0, values: field(points, values, lod0), names: (data.groups || data.bones)?.data, carrier: !!data.groups });
    }
    return fields;
  }

  build() {
    for (const part of new Set([...this.mod.parts, ...this.mod.edits.map((e) => e.part), ...Object.keys(this.mod.present_meshes || {})])) {
      if (!bodyType.test(part)) throw new Error('Unsupported character part ' + part);
    }
    const scale = Number(this.mod.skirt_length ?? 1);
    if (!(scale >= 0.3 && scale <= 2)) throw new Error('skirt_length must be between 0.3 and 2.0.');
    const families = new Map();
    const springs = new Map();
    const skippedSkin = new Set();
    for (const e of [...this.mod.edits, ...this.deletedMeshes()]) {
      // Field clones add their spring carriers after rebinding to the field rest pose.
      if (e.action === 'skin' && this.isolated) continue;
      if (e.action === 'skin' && !physics.clothComponents(this, e.part)) {
        skippedSkin.add(e.part);
        continue;
      }
      if (!families.has(e.part)) families.set(e.part, []);
      families.get(e.part).push(e);
    }
    for (const part of skippedSkin) {
      const note = 'Jiggle skipped: no MagicaCloth2 component list for ' + part;
      this.notes.push(note);
      this.log(note);
    }
    for (const [part, edits] of families) {
      const ref = this.part(part);
      if (!ref) throw new Error('Missing character part ' + part);
      const fields = this.fields(edits, ref);
      const skin = edits.some((e) => e.action === 'skin');
      for (const [asset, detailRef] of this.details(part)) {
        const partTree = skin ? this.tree(detailRef) : this.read(detailRef);
        for (const md of partTree.meshDatas) {
          const name = md.meshName;
          const mine = edits.filter((e) => e.mesh === name);
          if (!mine.length) continue;
          const meshRef = this.resolve(detailRef, md.mesh);
          if (!meshRef) continue;
          const tree = this.tree(meshRef);
          const note = { part: path.basename(asset), mesh: name, vertices: tree.m_VertexData.m_VertexCount };
          if (mine.some((e) => e.action === 'remove')) {
            tree.m_IndexBuffer = Buffer.alloc(tree.m_IndexBuffer.length);
            note.removed = true;
          }
          const shape = fields.get(name + ':shape'), skinned = fields.get(name + ':skin');
          if (shape || skinned) {
            const layout = this.layout(meshRef, tree, true);
            if (shape) note.moved = mesh.shape(tree, layout, shape.lod0, shape.values);
            if (skinned) {
              const entries = physics.jiggleEntries(this, md.bones);
              if (!springs.has(part)) springs.set(part, entries);
              note.skinned = physics.skin(tree, layout, md, entries, skinned);
            }
            mesh.refreshBoneBounds(tree, layout);
            tree.m_VertexData.m_DataSize = layout.data;
          }
          this.meshes.push(note);
        }
      }
    }
    for (const keyword of ['skirt', 'tail']) {
      if (!this.mod['remove_' + keyword]) continue;
      let removed = 0;
      for (const part of new Set(this.mod.parts)) {
        if (!bodyType.test(part) || !/_cloth_/.test(part) && !(keyword === 'tail' && /_tail_/.test(part))) continue;
        for (const [, ref] of this.details(part)) {
          for (const md of this.read(ref).meshDatas) {
            const target = this.resolve(ref, md.mesh);
            if (!target) continue;
            const tree = this.tree(target);
            removed += mesh.removeTriangles(tree, this.layout(target, tree), md.bones, keyword);
          }
        }
      }
      this.notes.push(keyword + ': ' + removed + ' triangles removed');
    }
    if (Math.abs(scale - 1) > 1e-6) physics.skirt(this, scale);
    for (const [part, entries] of springs) physics.apply(this, part, entries);
    repair(this);
    height.apply(this);
  }
}

function editedParts(mod) {
  const edits = [...mod.edits, ...(mod.body_repairs || [])].map((e) => e.part);
  if (mod.jiggle?.length || mod.skirt_length) edits.push(...mod.parts.filter((part) => part.includes('_cloth_')));
  return new Set(edits);
}

function build(A, modDirs, { outDir, log = () => {}, objectsOnly = false } = {}) {
  if (!Array.isArray(modDirs) || !modDirs.length) throw new Error('Select at least one character mod.');
  const changed = new Map(), owners = new Map(), heightOwners = new Map();
  const report = { meshes: [], bundles: 0, packs: [], notes: [] };
  const builders = [];
  for (const dir of modDirs) {
    const mod = JSON.parse(fs.readFileSync(path.join(dir, 'mod.json'), 'utf8'));
    if (['english', 'outfit-swap', 'character-swap'].includes(mod.kind)) continue;
    if (!Array.isArray(mod.parts) || !Array.isArray(mod.edits)) throw new Error('Invalid Studio character mod: ' + dir);
    delete mod.remove_fade;
    const name = path.basename(dir);
    for (const part of [...editedParts(mod)].sort()) {
      if (!owners.has(part)) continue;
      if (part.includes('_cloth_')) throw new Error(name + ' and ' + owners.get(part) + ' both change ' + part);
      mod.edits = mod.edits.filter((e) => e.part !== part);
      if (mod.present_meshes) delete mod.present_meshes[part];
      log(part + ' is shared with ' + owners.get(part));
    }
    for (const part of editedParts(mod)) owners.set(part, name);
    const builder = new Builder(A, dir, mod, changed, log);
    builder.isolated = objectsOnly;
    height.share(builder, heightOwners);
    builders.push(builder);
  }
  function edits(id) {
    if (!changed.has(id)) changed.set(id, { objects: new Map(), added: [] });
    return changed.get(id);
  }
  for (const builder of builders) {
    log('Building ' + path.basename(builder.dir));
    for (const [id, { added }] of changed) {
      if (added.length) builder.previousAdded.set(id, added.map((entry) => entry.pathId));
    }
    builder.build();
    for (const { ref, value } of builder.trees.values()) {
      edits(ref.b.id).objects.set(ref.obj.pathId, A.sf.write(ref.obj.root, value));
    }
    for (const [id, objects] of builder.encoded) {
      const target = edits(id).objects;
      for (const [pathId, bytes] of objects) target.set(pathId, bytes);
    }
    builder.encoded.clear();
    for (const { template, pathId, value } of builder.added) {
      edits(template.b.id).added.push({ templatePathId: template.obj.pathId, pathId, data: A.sf.write(template.obj.root, value) });
    }
    builder.trees.clear();
    builder.added.length = 0;
    report.meshes.push(...builder.meshes);
    report.notes.push(...builder.notes);
  }
  if (objectsOnly) return { changed, report };
  log('Rebuilding ' + changed.size + ' bundles');
  if (changed.size) stage(A, changed, outDir, report);
  return { stage: report.bundles ? outDir : null, report };
}

module.exports = { build };
