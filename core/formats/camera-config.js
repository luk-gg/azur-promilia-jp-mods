'use strict';
// The camera prefabs hold the fields this module edits, each located by name through the
// prefab's embedded Unity type tree (never an archive byte offset):
//   - the fade controller (void_start_angle, void_distance, ...) fades the player and NPCs;
//   - the Cinemachine vertical axis (m_VerticalAxis.m_MinValue / m_MaxValue) clamps the pitch.
// SerializedFile v22 / blob type-tree layout: UnityPy (MIT), SerializedFile.py
// and TypeTreeNode.py. Only the supported little-endian, embedded-tree layout is
// accepted. Unknown objects and every byte outside the written floats remain unchanged.
const ALIGN = 0x4000;
const COMMON = { 49: 'Array', 161: 'float', 263: 'MonoBehaviour', 374: 'm_GameObject', 427: 'm_Name', 490: 'm_Script', 840: 'string', 894: 'TypelessData' };
const FADE_SIGNATURE = ['void_start_angle', 'void_max_angle', 'void_npc_distance', 'applyCollision', 'cameraOwner'];
const align4 = (n) => Math.ceil(n / 4) * 4;

/** A fade angle or pitch clamp is a degree value; the other fields are distances or radii. */
function checkValue(name, value) {
  if (!Number.isFinite(value)) throw new Error(`The camera field ${name} needs a finite number.`);
  // angle fields carry 'angle' in their name (void_start_angle, void_start_angle_mount, ...)
  const angle = name === 'm_MinValue' || name === 'm_MaxValue' || /angle/i.test(name);
  if (angle && (value < -180 || value > 180)) throw new Error(`The camera field ${name} must be between -180 and 180.`);
}

function controller(cab) {
  let p = 48;
  const need = (at, n, end = cab.length) => {
    if (!Number.isSafeInteger(at) || n < 0 || at < 0 || at + n > end) throw new Error('Invalid camera prefab bounds.');
  };
  const i32 = () => { need(p, 4); const n = cab.readInt32LE(p); p += 4; return n; };
  const count = (max) => { const n = i32(); if (n < 0 || n > max) throw new Error('Invalid camera prefab count.'); return n; };
  const cstring = () => { const end = cab.indexOf(0, p); if (end < p) throw new Error('Unterminated camera prefab string.'); p = end + 1; };
  need(0, 48);
  if (cab.readUInt32BE(8) !== 22 || cab[16] !== 0) throw new Error('Unsupported camera prefab serialization (expected little-endian v22).');
  const dataAt = Number(cab.readBigUInt64BE(32));
  if (Number(cab.readBigUInt64BE(24)) !== cab.length || dataAt < 48 || dataAt > cab.length) throw new Error('Invalid camera prefab header.');
  cstring(); // Unity version; the JP client can store 0.0.0 here.
  i32(); // target platform
  need(p, 1);
  if (!cab[p++]) throw new Error('The camera prefab has no embedded type tree.');
  const types = [];
  for (let i = 0, n = count(10000); i < n; i++) {
    const classId = i32();
    need(p, 3 + (classId === 114 ? 16 : 0) + 16);
    p += 3 + (classId === 114 ? 16 : 0) + 16; // stripped, script index, script GUID, type hash
    const nodes = count(100000);
    const strings = count(16 * 1024 * 1024);
    const nodeAt = p;
    need(nodeAt, nodes * 32 + strings);
    const stringsAt = nodeAt + nodes * 32;
    const text = (ref) => {
      if (ref & 0x80000000) return COMMON[ref & 0x7fffffff] || `#${ref & 0x7fffffff}`;
      const at = stringsAt + ref;
      const end = cab.indexOf(0, at);
      if (ref >= strings || end < at || end >= stringsAt + strings) throw new Error('Invalid camera type-tree string.');
      return cab.toString('utf8', at, end);
    };
    const roots = [];
    const stack = [];
    for (let j = 0; j < nodes; j++) {
      const at = nodeAt + j * 32;
      const level = cab[at + 2];
      const node = { type: text(cab.readUInt32LE(at + 4)), name: text(cab.readUInt32LE(at + 8)), size: cab.readInt32LE(at + 12), flags: cab.readUInt32LE(at + 20), children: [] };
      if (level > stack.length) throw new Error('Invalid camera type-tree nesting.');
      stack.length = level;
      if (level) stack[level - 1].children.push(node); else roots.push(node);
      stack.push(node);
    }
    p = stringsAt + strings;
    const dependencies = count(100000);
    need(p, dependencies * 4);
    p += dependencies * 4;
    types.push({ classId, roots });
  }
  const fade = {}; // fade controller: field name -> { at, value }
  const axis = {}; // vertical axis: 'min' / 'max' -> { at, value }
  let fadeCount = 0;
  let axisCount = 0;
  for (let i = 0, n = count(1000000); i < n; i++) {
    p = align4(p);
    need(p, 24, dataAt);
    const relative = Number(cab.readBigUInt64LE(p + 8));
    const bytes = cab.readUInt32LE(p + 16);
    const type = types[cab.readInt32LE(p + 20)];
    p += 24;
    need(dataAt + relative, bytes);
    if (!type) throw new Error('Invalid camera prefab type index.');
    if (type.classId !== 114 || type.roots.length !== 1) continue;
    const root = type.roots[0];
    const names = new Set(root.children.map((c) => c.name));
    const fadeHit = FADE_SIGNATURE.every((name) => names.has(name));
    let axisNode = null;
    if (!fadeHit) {
      axisNode = root.children.find((c) => c.name === 'm_VerticalAxis' && c.children.length) || null;
      if (axisNode && !['m_MinValue', 'm_MaxValue'].every((name) => axisNode.children.some((c) => c.name === name))) axisNode = null;
    }
    if (!fadeHit && !axisNode) continue;
    const base = dataAt + relative;
    const limit = base + bytes;
    const spans = new Map();
    function walk(node, at, top = false) {
      const begin = at;
      if (node.type === 'string') {
        need(at, 4, limit);
        const len = cab.readInt32LE(at);
        need(at + 4, len, limit);
        at = align4(at + 4 + len);
      } else if (node.children.length && node.children[0].type === 'Array') {
        const array = node.children[0];
        if (array.children.length !== 2) throw new Error('Unsupported camera array.');
        need(at, 4, limit);
        const len = cab.readInt32LE(at);
        if (len < 0 || len > 1000000) throw new Error('Invalid camera array count.');
        at += 4;
        for (let k = 0; k < len; k++) at = walk(array.children[1], at);
        if (array.flags & ALIGN) at = align4(at);
      } else if (node.children.length) {
        for (const child of node.children) {
          const first = at;
          at = walk(child, at);
          if (top) spans.set(child.name, { at: first, end: at, type: child.type });
        }
      } else {
        if (node.size < 0) throw new Error('Unsupported variable camera field.');
        at += node.size;
      }
      if (node.flags & ALIGN) at = align4(at);
      need(begin, at - begin, limit);
      return at;
    }
    if (walk(root, base, true) !== limit) throw new Error('The camera controller has an unexpected serialized size.');
    if (fadeHit) {
      if (++fadeCount > 1) throw new Error(`Expected one camera fade controller, found ${fadeCount}.`);
      for (const [name, span] of spans) {
        if (span.type !== 'float' || span.end - span.at !== 4) continue;
        const value = cab.readFloatLE(span.at);
        if (!Number.isFinite(value)) throw new Error(`The camera field ${name} is not a finite float.`);
        fade[name] = { at: span.at, value };
      }
    } else {
      if (++axisCount > 1) throw new Error(`Expected one camera vertical axis, found ${axisCount}.`);
      const span = spans.get('m_VerticalAxis');
      if (!span) throw new Error('The camera vertical axis is missing.');
      // walk the axis struct itself, with the same machinery, to locate its fields
      if (walk(axisNode, span.at, true) !== span.end) throw new Error('The camera vertical axis has an unexpected serialized size.');
      for (const which of ['min', 'max']) {
        const name = which === 'min' ? 'm_MinValue' : 'm_MaxValue';
        const field = spans.get(name);
        if (!field || field.type !== 'float' || field.end - field.at !== 4) throw new Error(`The camera ${name} is not a float.`);
        const value = cab.readFloatLE(field.at);
        if (!Number.isFinite(value)) throw new Error(`The camera ${name} is not a finite float.`);
        axis[which] = { at: field.at, value };
      }
    }
  }
  return { fade: fadeCount ? fade : null, axis: axisCount ? axis : null };
}

/** { fade: { <field>: value } | null, axis: { min, max } | null } — every float field by name. */
function read(cab) { return controller(cab); }

/**
 * Write float fields: changes = { fade?: { <field>: value }, axis?: { min?, max? } }.
 * Returns { data, changed, edits }; edits lists { path, before, after } for every request.
 */
function write(cab, changes) {
  const c = controller(cab);
  const edits = [];
  const fadeChanges = changes && changes.fade;
  if (fadeChanges) {
    if (!c.fade) throw new Error('This camera has no fade controller.');
    for (const [name, value] of Object.entries(fadeChanges)) {
      const field = c.fade[name];
      if (!field) throw new Error(`The camera fade controller has no float field "${name}".`);
      checkValue(name, value);
      edits.push({ path: name, at: field.at, before: field.value, after: value });
    }
  }
  const axisChanges = changes && changes.axis;
  if (axisChanges) {
    if (!c.axis) throw new Error('This camera has no vertical axis config (m_VerticalAxis).');
    for (const [which, value] of Object.entries(axisChanges)) {
      const name = which === 'min' ? 'm_MinValue' : which === 'max' ? 'm_MaxValue' : null;
      const field = name && c.axis[which];
      if (!field) throw new Error(`The camera vertical axis has no field "${which}".`);
      checkValue(name, value);
      edits.push({ path: `m_VerticalAxis.${name}`, at: field.at, before: field.value, after: value });
    }
  }
  const data = Buffer.from(cab);
  for (const e of edits) data.writeFloatLE(e.after, e.at);
  return { data, changed: edits.some((e) => e.before !== e.after), edits };
}

module.exports = { read, write, checkValue };
