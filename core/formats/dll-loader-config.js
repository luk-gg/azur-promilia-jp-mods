'use strict';
// The DLL mod's data hook: two persistent calls of the static method CsHotfix.ApplyHotfix2 are
// added to the world camera's m_Transitions.m_OnCameraLive UnityEvent, which the game invokes on
// every camera-live transition (each world entry). ApplyHotfix2 is the game's own HybridCLR
// bootstrap stub: the first call loads the hotfix package from the game's LocalLow CodeRes folder
// (core/game-files/dll-package.js writes it), the second — still inside the same event dispatch —
// enters the replacement method in that package's DLL. The calls are plain serialized data, so
// this stays a data-only patch like the other game-file edits.
//
// The component no longer fits its slot afterwards and is relocated to the end of the file.
// SerializedFile v22 / blob type-tree layout: UnityPy (MIT), SerializedFile.py and
// TypeTreeNode.py. Only the supported little-endian, embedded-tree layout is accepted, and
// every field is found through the type tree, never at a hard-coded offset.
const ALIGN = 0x4000;
const COMMON = { 49: 'Array', 161: 'float', 263: 'MonoBehaviour', 374: 'm_GameObject', 427: 'm_Name', 490: 'm_Script', 840: 'string', 894: 'TypelessData' };
const align4 = (n) => Math.ceil(n / 4) * 4;

// What the hook calls and what the hotfix package must implement: the names the game's AOT
// binary declares. The data patch here, the shipped DLL (dll\src\CsHotfix.cs) and the generated
// manifest all use these; nothing may change on one side alone.
const ASSEMBLY = 'Assembly-CSharp';
const TYPE = 'CsHotfix';
const METHOD = 'ApplyHotfix2';

/** One serialized UnityEvent persistent call: TYPE, ASSEMBLY::METHOD, no arguments, RuntimeOnly. */
function persistentCall() {
  const i32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v, 0); return b; };
  const str = (s) => {
    const b = Buffer.alloc(4 + align4(s.length));
    b.writeUInt32LE(s.length, 0);
    b.write(s, 4, 'latin1');
    return b;
  };
  return Buffer.concat([
    Buffer.alloc(12), // m_Target PPtr: fileID 0, pathID 0 (a static-method call has no target)
    str(`${TYPE}, ${ASSEMBLY}`), // m_TypeName ("type, assembly", the game's own binding form)
    str(METHOD), // m_MethodName
    i32(1), // m_Mode: EventDefined
    Buffer.alloc(28), // ArgumentCache: PPtr (0,0), empty type name, int 0, float 0, empty string
    Buffer.alloc(4), // m_BoolArgument (0) + align pad
    i32(2), // m_CallState: RuntimeOnly
  ]);
}

/** The prefab's header: its type trees and object entries, with the file's own sanity checks. */
function parseCab(cab) {
  const need = (at, n) => {
    if (!Number.isSafeInteger(at) || at < 0 || n < 0 || at + n > cab.length) throw new Error('Invalid camera prefab bounds.');
  };
  need(0, 48);
  if (cab.readUInt32BE(8) !== 22 || cab[16] !== 0) throw new Error('Unsupported camera prefab serialization (expected little-endian v22).');
  const dataAt = Number(cab.readBigUInt64BE(32));
  if (dataAt < 48 || dataAt > cab.length) throw new Error('Invalid camera prefab header.');
  if (Number(cab.readBigUInt64BE(24)) !== cab.length) throw new Error('The camera prefab size field does not match the file.');
  let p = 48;
  const cstring = () => {
    const end = cab.indexOf(0, p);
    if (end < p) throw new Error('Unterminated camera prefab string.');
    p = end + 1;
  };
  cstring(); // Unity version
  need(p, 4);
  p += 4; // target platform
  need(p, 1);
  if (!cab[p++]) throw new Error('The camera prefab has no embedded type tree.');
  need(p, 4);
  const nTypes = cab.readInt32LE(p);
  p += 4;
  if (nTypes < 0 || nTypes > 10000) throw new Error('Invalid camera prefab type count.');
  const types = [];
  for (let i = 0; i < nTypes; i++) {
    need(p, 4);
    const classId = cab.readInt32LE(p);
    p += 4;
    need(p, 3 + (classId === 114 ? 16 : 0) + 16);
    p += 3 + (classId === 114 ? 16 : 0) + 16; // stripped, script index/guid, type hash
    need(p, 8);
    const nodes = cab.readInt32LE(p);
    const stringsLen = cab.readInt32LE(p + 4);
    p += 8;
    if (nodes < 0 || nodes > 100000 || stringsLen < 0 || stringsLen > 16 * 1024 * 1024) throw new Error('Invalid camera type tree.');
    const nodesAt = p;
    need(nodesAt, nodes * 32 + stringsLen);
    const stringsAt = nodesAt + nodes * 32;
    const text = (ref) => {
      if (ref & 0x80000000) return COMMON[ref & 0x7fffffff] || `#${ref & 0x7fffffff}`;
      const at = stringsAt + ref;
      const end = cab.indexOf(0, at);
      if (ref >= stringsLen || end < at || end >= stringsAt + stringsLen) throw new Error('Invalid camera type-tree string.');
      return cab.toString('utf8', at, end);
    };
    const roots = [];
    const stack = [];
    for (let j = 0; j < nodes; j++) {
      const at = nodesAt + j * 32;
      const level = cab[at + 2];
      const node = { type: text(cab.readUInt32LE(at + 4)), name: text(cab.readUInt32LE(at + 8)), size: cab.readInt32LE(at + 12), flags: cab.readUInt32LE(at + 20), children: [] };
      if (level > stack.length) throw new Error('Invalid camera type-tree nesting.');
      stack.length = level;
      if (level) stack[level - 1].children.push(node);
      else roots.push(node);
      stack.push(node);
    }
    p = stringsAt + stringsLen;
    need(p, 4);
    const deps = cab.readInt32LE(p);
    p += 4;
    if (deps < 0 || deps > 100000) throw new Error('Invalid camera prefab dependency count.');
    need(p, deps * 4);
    p += deps * 4;
    types.push({ classId, roots });
  }
  need(p, 4);
  const nEntries = cab.readInt32LE(p); // the object table comes straight after the types; each entry is aligned, the count is not
  p += 4;
  if (nEntries < 0 || nEntries > 1000000) throw new Error('Invalid camera prefab object count.');
  const entries = [];
  for (let i = 0; i < nEntries; i++) {
    p = align4(p);
    need(p, 24, dataAt);
    entries.push({
      at: p,
      byteOffset: Number(cab.readBigUInt64LE(p + 8)),
      byteSize: cab.readUInt32LE(p + 16),
      typeIdx: cab.readInt32LE(p + 20),
    });
    p += 24;
  }
  return { dataAt, types, entries };
}

/** Data offset of the field at `path` inside one object ('$count' stops at a vector's count). */
function fieldAt(cab, type, base, path) {
  const need = (at, n) => {
    if (!Number.isSafeInteger(at) || at < 0 || n < 0 || at + n > cab.length) throw new Error('Invalid camera prefab bounds.');
  };
  let at = base;
  let found = null;
  const step = (node, depth) => {
    need(at, 4);
    if (node.type === 'string') {
      at += 4 + cab.readInt32LE(at);
      at = align4(at);
    } else if (node.children.length && node.children[0].type === 'Array') {
      const array = node.children[0];
      if (depth < path.length && path[depth] === '$count') {
        if (node.name !== path[depth - 1]) throw new Error('Bad camera field path.');
        found = at;
        return;
      }
      const len = cab.readInt32LE(at);
      at += 4;
      for (let k = 0; k < len; k++) step(array.children[1], depth);
      if (array.flags & ALIGN) at = align4(at);
    } else if (node.children.length) {
      for (const child of node.children) {
        if (depth < path.length && path[depth] === child.name) {
          if (depth === path.length - 1) throw new Error('The camera field path ends on a container.');
          step(child, depth + 1);
        } else {
          step(child, depth);
        }
      }
    } else {
      at += node.size;
    }
    if (node.flags & ALIGN) at = align4(at);
  };
  const root = type.roots[0];
  for (const child of root.children) {
    if (child.name === path[0]) step(child, 1);
    else step(child, 0);
  }
  if (found === null) throw new Error(`Camera type-tree path not found: ${path.join('.')}.`);
  return found;
}

/**
 * The patched serialized camera node: the hook's two calls appended to the camera-live event's
 * call list. Refuses anything unexpected — a build always starts from the game's original
 * prefab, so any other shape means this game build is not the supported one.
 */
function patch(cab) {
  const { dataAt, types, entries } = parseCab(cab);
  const hits = entries.filter((e) => {
    const t = types[e.typeIdx];
    if (!t || t.classId !== 114 || !t.roots[0]) return false; // 114: MonoBehaviour
    const names = new Set();
    const visit = (n) => {
      names.add(n.name);
      n.children.forEach(visit);
    };
    visit(t.roots[0]);
    return names.has('m_OnCameraLive') && names.has('m_Transitions');
  });
  if (hits.length !== 1) throw new Error(`Expected one camera component with a camera-live event, found ${hits.length}.`);
  const e = hits[0];
  const type = types[e.typeIdx];
  const compAt = dataAt + e.byteOffset;
  if (!Number.isSafeInteger(compAt) || compAt < dataAt || e.byteSize <= 0 || compAt + e.byteSize > cab.length) throw new Error('Invalid camera component bounds.');
  const countAt = fieldAt(cab, type, compAt, ['m_Transitions', 'm_OnCameraLive', 'm_PersistentCalls', 'm_Calls', '$count']);
  if (cab.readUInt32LE(countAt) !== 0) {
    // another tool's hotfix trigger in the prefab (this build always starts from the original)
    throw new Error('The camera-live event already has calls: another hotfix patch is installed in the camera prefab. Use the game\'s resource check (Settings > Other > Resource Integrity) or the launcher\'s Full Repair, then try again.');
  }

  // splice the two calls in right after the call list's count, then set the count to 2
  const compEnd = compAt + e.byteSize;
  const calls = Buffer.concat([persistentCall(), persistentCall()]);
  const newComp = Buffer.concat([cab.subarray(compAt, countAt + 4), calls, cab.subarray(countAt + 4, compEnd)]);
  newComp.writeUInt32LE(2, countAt - compAt);
  const newCompSize = e.byteSize + calls.length;

  // the component no longer fits its slot: relocate it to the end of the file (+4 pad) and fix
  // the entry's offset/size and the file's own size field
  const pad = 4;
  const newOffset = cab.length + pad - dataAt;
  const out = Buffer.alloc(cab.length + pad + newCompSize);
  cab.copy(out, 0);
  newComp.copy(out, cab.length + pad);
  out.writeBigUInt64BE(BigInt(out.length), 24);
  out.writeBigUInt64LE(BigInt(newOffset), e.at + 8);
  out.writeUInt32LE(newCompSize, e.at + 16);
  return out;
}

/**
 * hotfix_manifest.xml: declares exactly the one method the shipped DLL implements. The loader
 * resolves the AOT tokens the manifest lists against the package, so a multi-entry manifest
 * (or one that names anything the image lacks) fails to bind. The bytes match the layout
 * verified in-game: UTF-8 BOM, LF line endings, a trailing newline.
 */
function manifest() {
  return (
    `\uFEFF<?xml version="1.0" encoding="utf-8"?>\n` +
    `<manifest>\n` +
    `  <assembly fullname="${ASSEMBLY}">\n` +
    `    <type fullname="${TYPE}">\n` +
    `      <method name="${METHOD}" />\n` +
    `    </type>\n` +
    `  </assembly>\n` +
    `</manifest>\n`
  );
}

module.exports = { ASSEMBLY, TYPE, METHOD, patch, manifest };
