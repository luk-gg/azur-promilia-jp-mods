'use strict';
const assert = require('assert/strict');
// A copy of the core's formats/serialized-file.js with additions for the outfit builder (modbuild.js):
// objects(buf, true) and withStudioObjects(). The mod keeps its own copy so it works with the installed core.
// Unity SerializedFiles (version 22, embedded type trees), as stored inside the game's bundles.
//
// Layout from UnityPy (MIT licence): SerializedFile.py, TypeTreeNode.py, CommonString.py.
//   header   u32 x4 (legacy), endian byte at 16, u32BE metadata size at 20, u64BE file size at 24,
//            u64BE data offset at 32, 8 reserved; then the metadata (little-endian):
//   metadata Unity version string, u32 platform, bool type trees, the types (class ID, stripped,
//            script index, script hash for MonoBehaviour, type hash, the type tree: node count,
//            string bytes, nodes (32 bytes each), strings, dependencies), the objects (path ID
//            aligned to 4, u64 offset from the data offset, u32 size, i32 type index), script
//            types, externals, reference types, user info.
// A type tree node: u16 version, u8 level, u8 flags, u32 type name, u32 name (bit 31: an offset
// into Unity's shared strings below), i32 size, i32 index, u32 meta flags (0x4000: align to 4),
// u64 reference type hash.
//
//   objects(buf)          [{ pathId, cls, at, size, type, root }] with .externals (CAB names)
//   read(buf, obj)        the object's fields as plain values
//   write(root, value)    the bytes of a value read with read() (for changed objects)
//   withObjects(buf, map) a copy of the file with some objects' bytes replaced (pathId -> Buffer)

const SHARED = [
  'AABB', 'AnimationClip', 'AnimationCurve', 'AnimationState', 'Array', 'Base', 'BitField', 'bitset', 'bool', 'char',
  'ColorRGBA', 'Component', 'data', 'deque', 'double', 'dynamic_array', 'FastPropertyName', 'first', 'float', 'Font',
  'GameObject', 'Generic Mono', 'GradientNEW', 'GUID', 'GUIStyle', 'int', 'list', 'long long', 'map', 'Matrix4x4f',
  'MdFour', 'MonoBehaviour', 'MonoScript', 'm_ByteSize', 'm_Curve', 'm_EditorClassIdentifier', 'm_EditorHideFlags',
  'm_Enabled', 'm_ExtensionPtr', 'm_GameObject', 'm_Index', 'm_IsArray', 'm_IsStatic', 'm_MetaFlag', 'm_Name',
  'm_ObjectHideFlags', 'm_PrefabInternal', 'm_PrefabParentObject', 'm_Script', 'm_StaticEditorFlags', 'm_Type',
  'm_Version', 'Object', 'pair', 'PPtr<Component>', 'PPtr<GameObject>', 'PPtr<Material>', 'PPtr<MonoBehaviour>',
  'PPtr<MonoScript>', 'PPtr<Object>', 'PPtr<Prefab>', 'PPtr<Sprite>', 'PPtr<TextAsset>', 'PPtr<Texture>',
  'PPtr<Texture2D>', 'PPtr<Transform>', 'Prefab', 'Quaternionf', 'Rectf', 'RectInt', 'RectOffset', 'second', 'set',
  'short', 'size', 'SInt16', 'SInt32', 'SInt64', 'SInt8', 'staticvector', 'string', 'TextAsset', 'TextMesh', 'Texture',
  'Texture2D', 'Transform', 'TypelessData', 'UInt16', 'UInt32', 'UInt64', 'UInt8', 'unsigned int', 'unsigned long long',
  'unsigned short', 'vector', 'Vector2f', 'Vector3f', 'Vector4f', 'm_ScriptingClassIdentifier', 'Gradient', 'Type*',
  'int2_storage', 'int3_storage', 'BoundsInt', 'm_CorrespondingSourceObject', 'm_PrefabInstance', 'm_PrefabAsset',
  'FileSize', 'Hash128', 'RenderingLayerMask',
];
const COMMON = new Map();
for (let i = 0, at = 0; i < SHARED.length; at += SHARED[i].length + 1, i++) COMMON.set(at, SHARED[i]);
// checked against offsets this game's files are known to use
for (const [at, name] of [[49, 'Array'], [106, 'data'], [161, 'float'], [427, 'm_Name'], [795, 'size'], [840, 'string'], [894, 'TypelessData']]) {
  if (COMMON.get(at) !== name) throw new Error('Unity shared string table is wrong.');
}

const ALIGN = 0x4000;
const align4 = (n) => Math.ceil(n / 4) * 4;
const SIGNED = new Set(['SInt8', 'SInt16', 'short', 'int', 'SInt32', 'long long', 'SInt64', 'char']);

/** Objects of a SerializedFile: [{ pathId, cls, at, size, type, root }], with .externals. */
function objects(buf, studio = false) {
  if (buf.readUInt32BE(8) !== 22 || buf[16] !== 0) throw new Error('Unsupported serialized file.');
  const dataAt = Number(buf.readBigUInt64BE(32));
  let p = buf.indexOf(0, 48) + 1 + 4;
  if (!buf[p++]) throw new Error('The serialized file has no type trees.');
  const i32 = () => {
    const v = buf.readInt32LE(p);
    p += 4;
    return v;
  };
  const types = [];
  for (let i = 0, n = i32(); i < n; i++) {
    const cls = i32();
    p += 3 + (cls === 114 ? 16 : 0) + 16;
    const count = i32();
    const strings = i32();
    const na = p;
    const sa = na + count * 32;
    const text = (r) => (r & 0x80000000 ? COMMON.get(r & 0x7fffffff) || `#${r & 0x7fffffff}` : buf.toString('utf8', sa + r, buf.indexOf(0, sa + r)));
    const roots = [];
    const stack = [];
    for (let j = 0; j < count; j++) {
      const a = na + j * 32;
      const level = buf[a + 2];
      const node = { type: text(buf.readUInt32LE(a + 4)), name: text(buf.readUInt32LE(a + 8)), size: buf.readInt32LE(a + 12), flags: buf.readUInt32LE(a + 20), children: [] };
      stack.length = level;
      if (level) stack[level - 1].children.push(node);
      else roots.push(node);
      stack.push(node);
    }
    p = sa + strings;
    const deps = i32();
    p += deps * 4; // dependencies
    types.push({ cls, root: roots[0], na, sa, strings });
  }
  const out = [];
  const countAt = p;
  out.tableAt = null;
  for (let i = 0, n = i32(); i < n; i++) {
    p = align4(p);
    if (out.tableAt === null) out.tableAt = p;
    const t = types[buf.readInt32LE(p + 20)];
    out.push({ pathId: String(buf.readBigInt64LE(p)), entry: p, cls: t.cls, at: dataAt + Number(buf.readBigUInt64LE(p + 8)), size: buf.readUInt32LE(p + 16), type: t.root.type, root: t.root });
    p += 24;
  }
  if (studio) Object.assign(out, { countAt, tableEnd: p, types });
  for (let i = 0, n = i32(); i < n; i++) p = align4(p + 4) + 8; // script types
  out.externals = [];
  for (let i = 0, n = i32(); i < n; i++) {
    p = buf.indexOf(0, p) + 1 + 16 + 4;
    const end = buf.indexOf(0, p);
    out.externals.push(buf.toString('utf8', p, end).split('/').pop().toLowerCase());
    p = end + 1;
  }
  out.dataAt = dataAt;
  return out;
}

const isArray = (node) => node.children.length && node.children[0].type === 'Array';

/** One object's fields: numbers, strings, Buffers (byte arrays, TypelessData), 8-byte integers as strings. */
function read(buf, obj) {
  let at = obj.at;
  const end = obj.at + obj.size;
  function val(node) {
    let v;
    if (at > end) throw new Error('Object read past its end.');
    if (node.type === 'string') {
      const n = buf.readInt32LE(at);
      v = buf.toString('utf8', at + 4, at + 4 + n);
      at += 4 + n;
      if (node.children[0] && node.children[0].flags & ALIGN) at = align4(at);
    } else if (isArray(node)) {
      const arr = node.children[0];
      const n = buf.readInt32LE(at);
      at += 4;
      const el = arr.children[1];
      if (el.size === 1 && !el.children.length) {
        v = buf.subarray(at, at + n);
        at += n;
      } else {
        v = new Array(n);
        for (let k = 0; k < n; k++) v[k] = val(el);
      }
      if (arr.flags & ALIGN) at = align4(at);
    } else if (node.type === 'TypelessData') {
      const n = buf.readInt32LE(at);
      v = buf.subarray(at + 4, at + 4 + n);
      at += 4 + n;
    } else if (node.children.length) {
      v = {};
      for (const c of node.children) v[c.name] = val(c);
    } else {
      const s = node.size;
      const signed = SIGNED.has(node.type);
      if (node.type === 'float') v = buf.readFloatLE(at);
      else if (node.type === 'double') v = buf.readDoubleLE(at);
      else if (s === 1) v = signed ? buf.readInt8(at) : buf[at];
      else if (s === 2) v = signed ? buf.readInt16LE(at) : buf.readUInt16LE(at);
      else if (s === 4) v = signed || node.type !== 'unsigned int' && node.type !== 'UInt32' ? buf.readInt32LE(at) : buf.readUInt32LE(at);
      else if (s === 8) v = String(signed ? buf.readBigInt64LE(at) : buf.readBigUInt64LE(at));
      else v = null;
      at += Math.max(0, s);
    }
    if (node.flags & ALIGN) at = align4(at);
    return v;
  }
  return val(obj.root);
}

/** The bytes of `value` (as read() returns it) serialized with type tree `root`. */
function write(root, value) {
  // Count the bytes first, then write directly into one buffer. Large animation arrays
  // previously kept a separate Buffer object for every scalar until the object was complete.
  let out = null;
  let at = 0;
  const i32 = (n) => {
    if (out) out.writeInt32LE(n, at);
    at += 4;
  };
  const bytes = (v) => {
    if (out) out.set(v, at);
    at += v.length;
  };
  function put(node, v) {
    if (node.type === 'string') {
      const size = Buffer.byteLength(v, 'utf8');
      i32(size);
      if (out) out.write(v, at, size, 'utf8');
      at += size;
      if (node.children[0] && node.children[0].flags & ALIGN) at = align4(at);
    } else if (isArray(node)) {
      const arr = node.children[0];
      const el = arr.children[1];
      i32(v.length);
      if (el.size === 1 && !el.children.length) bytes(v);
      else for (const x of v) put(el, x);
      if (arr.flags & ALIGN) at = align4(at);
    } else if (node.type === 'TypelessData') {
      i32(v.length);
      bytes(v);
    } else if (node.children.length) {
      for (const c of node.children) put(c, v[c.name]);
    } else {
      const s = node.size;
      if (out) {
        const signed = SIGNED.has(node.type);
        if (node.type === 'float') out.writeFloatLE(v, at);
        else if (node.type === 'double') out.writeDoubleLE(v, at);
        else if (s === 1) signed ? out.writeInt8(v, at) : (out[at] = v);
        else if (s === 2) signed ? out.writeInt16LE(v, at) : out.writeUInt16LE(v, at);
        else if (s === 4) out.writeUInt32LE(v >>> 0, at);
        else if (s === 8) signed ? out.writeBigInt64LE(BigInt(v), at) : out.writeBigUInt64LE(BigInt(v), at);
      }
      at += Math.max(0, s);
    }
    if (node.flags & ALIGN) at = align4(at);
  }
  put(root, value);
  out = Buffer.alloc(at);
  at = 0;
  put(root, value);
  return out;
}

/** A copy of the file with the objects in `changed` (pathId -> bytes) replaced; later objects move (8-byte aligned). */
function withObjects(buf, changed) {
  const list = objects(buf);
  const ordered = [...list].sort((a, b) => a.at - b.at);
  const head = Buffer.from(buf.subarray(0, list.dataAt));
  const chunks = [];
  let offset = 0;
  for (const o of ordered) {
    const pad = (8 - (offset % 8)) % 8;
    if (pad) chunks.push(Buffer.alloc(pad));
    offset += pad;
    const data = changed.has(o.pathId) ? changed.get(o.pathId) : buf.subarray(o.at, o.at + o.size);
    head.writeBigUInt64LE(BigInt(offset), o.entry + 8);
    head.writeUInt32LE(data.length, o.entry + 16);
    chunks.push(data);
    offset += data.length;
  }
  const out = Buffer.concat([head, ...chunks]);
  out.writeBigUInt64BE(BigInt(out.length), 24);
  return out;
}

/** UnityPy-compatible serialization of existing objects and clones of local object types. */
function withStudioObjects(buf, changed, added = []) {
  const list = objects(buf, true);
  const types = new Map(list.map((o) => [o.pathId, buf.readInt32LE(o.entry + 20)]));
  const used = new Set(types.keys());
  const rows = list.map((o) => ({
    pathId: BigInt(o.pathId), type: types.get(o.pathId),
    data: changed.get(o.pathId) ?? buf.subarray(o.at, o.at + o.size),
  }));
  for (const o of added) {
    if (used.has(o.pathId)) throw new Error(`Invalid appended SerializedFile object: path ID ${o.pathId} is already in use.`);
    if (!types.has(o.templatePathId)) throw new Error(`Invalid appended SerializedFile object: its template ${o.templatePathId} is not in this file.`);
    used.add(o.pathId);
    rows.push({ pathId: BigInt(o.pathId), type: types.get(o.templatePathId), data: o.data });
  }
  rows.sort((a, b) => a.pathId < b.pathId ? -1 : a.pathId > b.pathId ? 1 : 0);
  const oldMetaEnd = 48 + buf.readUInt32BE(20);
  const metadata = [];
  let metaSize = 0, previous = 0;
  function emit(bytes) {
    metadata.push(bytes);
    metaSize += bytes.length;
  }
  for (const { na, sa, strings } of list.types) {
    const nodes = Buffer.from(buf.subarray(na, sa));
    const local = buf.subarray(sa, sa + strings);
    const offsets = new Map();
    const names = [];
    let length = 0;
    for (let at = 0; at < nodes.length; at += 32) for (const field of [at + 4, at + 8]) {
      const ref = nodes.readUInt32LE(field);
      if (ref > 0x80000000) continue;
      // UnityPy stores common-string offset zero (AABB) in the local string table.
      const name = ref === 0x80000000 ? 'AABB' : local.toString('utf8', ref, local.indexOf(0, ref));
      if (!offsets.has(name)) {
        const text = Buffer.from(name + '\0');
        offsets.set(name, length);
        names.push(text);
        length += text.length;
      }
      nodes.writeUInt32LE(offsets.get(name), field);
    }
    const prefix = Buffer.from(buf.subarray(previous, na));
    prefix.writeInt32LE(length, prefix.length - 4);
    emit(prefix);
    emit(nodes);
    for (const name of names) emit(name);
    previous = sa + strings;
  }
  emit(buf.subarray(previous, list.countAt + 4));
  const tableAt = align4(metaSize);
  const size = tableAt + 24 * rows.length + oldMetaEnd - list.tableEnd;
  const dataAt = Math.ceil(size / 16) * 16;
  const head = Buffer.alloc(dataAt);
  Buffer.concat(metadata, metaSize).copy(head);
  head.writeInt32LE(rows.length, metaSize - 4);
  let entry = tableAt;
  let offset = 0;
  const payload = [];
  for (const row of rows) {
    head.writeBigInt64LE(row.pathId, entry);
    head.writeBigUInt64LE(BigInt(offset), entry + 8);
    head.writeUInt32LE(row.data.length, entry + 16);
    head.writeInt32LE(row.type, entry + 20);
    const pad = (8 - row.data.length % 8) % 8;
    payload.push(row.data);
    if (pad) payload.push(Buffer.alloc(pad));
    offset += row.data.length + pad;
    entry += 24;
  }
  buf.copy(head, entry, list.tableEnd, oldMetaEnd);
  head.writeUInt32BE(size - 48, 20);
  head.writeBigUInt64BE(BigInt(dataAt + offset), 24);
  head.writeBigUInt64BE(BigInt(dataAt), 32);
  return Buffer.concat([head, ...payload], dataAt + offset);
}

// Append objects with self-contained type trees from another SerializedFile.
// Script indices are rebased into the receiving file's script table.
function metadata(buf){
 const list=objects(buf, true), countAt=buf.indexOf(0,48)+6;
 let offset=countAt+4;
 const types=list.types.map(t=>{
   const start=offset, dep=buf.readUInt32LE(t.sa+t.strings),end=t.sa+t.strings+4+dep*4;
   offset=end;return {start,end,script:buf.readInt16LE(start+5),dep};
 });
 assert.equal(offset,list.countAt);
 const st=list.tableEnd,n=buf.readInt32LE(st), scripts=[];
 let p=st+4;
 for(let i=0;i<n;i++){const file=buf.readInt32LE(p);p=(p+7)&~3;const id=String(buf.readBigInt64LE(p));p+=8;scripts.push([file,id]);}
 return {list,countAt,types,scripts,eat:p};
}
function withForeignObjects(main, changes, added){
 const m=metadata(main), scripts=m.scripts.slice(), types=[], imported=new Map();
 const records=m.list.map(o=>({id:o.pathId,cls:main.readInt32LE(o.entry+20),data:changes.get(o.pathId)||main.subarray(o.at,o.at+o.size)}));
 for(const x of added){
   const key=x.from.b.id+':'+x.from.b.main.readInt32LE(x.from.obj.entry+20);
   const raw=x.from.b.main;
   let cls=imported.get(key);
   if(cls===undefined){
     const f=metadata(raw), idx=raw.readInt32LE(x.from.obj.entry+20), t=f.types[idx];
     const type=Buffer.from(raw.subarray(t.start,t.end));
     assert.equal(t.dep,0,'new type with foreign dependencies');
     if(t.script>=0){
       const script=f.scripts[t.script];
       assert.deepEqual(script,[x.value.m_Script.m_FileID,x.value.m_Script.m_PathID]);
       let i=scripts.findIndex(s=>s[0]===script[0]&&s[1]===script[1]);
       if(i<0){scripts.push(script);i=scripts.length-1;}
       type.writeInt16LE(i,5);
     }
     cls=m.list.types.length+types.length;
     imported.set(key,cls);
     types.push(type);
   }
   records.push({id:x.id,cls,data:write(x.from.obj.root, x.value)});
 }
 records.sort((a,b)=>BigInt(a.id)<BigInt(b.id)?-1:1);
 const prefix=Buffer.concat([main.subarray(0,m.list.countAt),...types]);
 prefix.writeInt32LE(m.list.types.length+types.length,m.countAt);
 const tableAt=(prefix.length+4+3)&~3, tableEnd=tableAt+records.length*24;
 const scriptData=Buffer.alloc(4+12*scripts.length);
 scriptData.writeInt32LE(scripts.length);
 scripts.forEach(([f,h],i)=>{scriptData.writeInt32LE(f,4+12*i);scriptData.writeBigInt64LE(BigInt(h),8+12*i);});
 const suffix=main.subarray(m.eat,48+main.readUInt32BE(20));
 const end=tableEnd+scriptData.length+suffix.length;
 const dataAt=(end+15)&~15, head=Buffer.alloc(dataAt);
 prefix.copy(head);head.writeInt32LE(records.length,prefix.length);
 scriptData.copy(head,tableEnd);suffix.copy(head,tableEnd+scriptData.length);
 let pos=0;
 const payload=[];
 records.forEach((o,i)=>{
   const p=tableAt+i*24;
   head.writeBigInt64LE(BigInt(o.id),p);
   head.writeBigUInt64LE(BigInt(pos),p+8);
   head.writeUInt32LE(o.data.length,p+16);
   head.writeInt32LE(o.cls,p+20);
   payload.push(o.data);
   const n=(8-o.data.length%8)%8;
   if(n)payload.push(Buffer.alloc(n));
   pos+=o.data.length+n;
 });
 head.writeUInt32BE(end-48,20);head.writeBigUInt64BE(BigInt(dataAt+pos),24);head.writeBigUInt64BE(BigInt(dataAt),32);
 return Buffer.concat([head,...payload]);
}

module.exports = { SHARED, objects, read, write, withObjects, withStudioObjects, withForeignObjects };
