'use strict';
// The Hide HUD controls mod's data patch: every text / image graphic of the key-hint
// prefabs gets its m_Color alpha set to 0, so the widgets render nothing wherever the game
// instantiates them. The runtime channel cannot hide these — the hub UI is unloaded before
// the world camera's event ever fires — but the prefabs are download-cache data, and the
// color is the one property the game's Lua binds never write (they set text, sprites and
// GameObject actives; the partShortKey part even re-enables components its binds manage).
// TMP texts render with their own m_fontColor / m_fontColor32 rather than the inherited
// m_Color, so those are zeroed too.
//
// Assets (each its own bundle, four packs):
//   UI/Pages/Main/ShortcutPc/cellKeyIcon.prefab      the translucent circle + key glyph cell
//   UI/Pages/Guide/cellKeyIcon.prefab                the same cell, guide-panel variant
//   UI/Pages/ShortCut/partShortKey.prefab            the pooled widget, Lua attach path
//                                                     (menus, world HUD); its animation
//                                                     components are disabled too, since
//                                                     its press / long-press clips re-write
//                                                     the images' colors at runtime
//   UI/Pages/ShortCut/pcShortKey.prefab              the pooled widget, C# side: the
//                                                     CellShortcutKey views the ShortcutGuide
//                                                     panel spawns (its keybg state is the
//                                                     white square behind a hold key)
//   UI/Pages/Main/ShortcutPc/cellShortcutGuideD.prefab  the ShortcutGuide cells: the world's
//   UI/Pages/Main/ShortcutPc/cellShortcutGuideR.prefab  right-side action lines ("Ride Kibo",
//                                                     "Hold: Manage Mounts" ...), shown one
//                                                     per action by ShortcutGuidePcManager
//
// SerializedFile v22 / blob type-tree layout: UnityPy (MIT), SerializedFile.py and
// TypeTreeNode.py. Only the supported little-endian, embedded-tree layout is accepted, and
// every field is found through the type tree, never at a hard-coded offset.
const ALIGN = 0x4000;
const COMMON = { 49: 'Array', 161: 'float', 263: 'MonoBehaviour', 349: 'm_Enabled', 374: 'm_GameObject', 427: 'm_Name', 490: 'm_Script', 840: 'string', 894: 'TypelessData' };
const align4 = (n) => Math.ceil(n / 4) * 4;

function parseCab(cab) {
  const need = (at, n) => {
    if (!Number.isSafeInteger(at) || at < 0 || n < 0 || at + n > cab.length) throw new Error('Invalid prefab bounds.');
  };
  need(0, 48);
  let p = 48;
  const cstring = () => { const e = cab.indexOf(0, p); need(p, e - p + 1); p = e + 1; };
  cstring();
  p += 4;
  if (!cab[p++]) throw new Error('no embedded type tree');
  const nTypes = cab.readInt32LE(p);
  p += 4;
  const types = [];
  for (let i = 0; i < nTypes; i++) {
    const classId = cab.readInt32LE(p);
    p += 4;
    p += 3 + (classId === 114 ? 16 : 0) + 16;
    const nodes = cab.readInt32LE(p);
    const stringsLen = cab.readInt32LE(p + 4);
    p += 8;
    need(p, nodes * 32 + stringsLen);
    const nodesAt = p;
    const stringsAt = nodesAt + nodes * 32;
    const text = (ref) => {
      if (ref & 0x80000000) return COMMON[ref & 0x7fffffff] || `#${ref & 0x7fffffff}`;
      const at = stringsAt + ref;
      return cab.toString('utf8', at, cab.indexOf(0, at));
    };
    const roots = [];
    const stack = [];
    for (let j = 0; j < nodes; j++) {
      const at = nodesAt + j * 32;
      const level = cab[at + 2];
      const node = { type: text(cab.readUInt32LE(at + 4)), name: text(cab.readUInt32LE(at + 8)), size: cab.readInt32LE(at + 12), flags: cab.readUInt32LE(at + 20), children: [] };
      stack.length = level;
      if (level) stack[level - 1].children.push(node);
      else roots.push(node);
      stack.push(node);
    }
    p = stringsAt + stringsLen;
    const deps = cab.readInt32LE(p);
    p += 4 + deps * 4;
    types.push({ classId, roots });
  }
  const nEntries = cab.readInt32LE(p);
  p += 4;
  const entries = [];
  for (let i = 0; i < nEntries; i++) {
    p = align4(p);
    entries.push({ pathId: cab.readBigInt64LE(p), byteOffset: Number(cab.readBigUInt64LE(p + 8)), byteSize: cab.readUInt32LE(p + 16), typeIdx: cab.readInt32LE(p + 20) });
    p += 24;
  }
  const dataAt = Number(cab.readBigUInt64BE(32));
  return { dataAt, types, entries };
}

/** The offset of one top-level field of a component (e.g. m_Color) inside its object data. */
function fieldAt(cab, type, base, name) {
  const need = (at, n) => {
    if (!Number.isSafeInteger(at) || at < 0 || n < 0 || at + n > cab.length) throw new Error('Invalid prefab bounds.');
  };
  let at = base;
  let found = null;
  const step = (node) => {
    need(at, 4);
    if (node.type === 'string') {
      at += 4 + cab.readInt32LE(at);
      at = align4(at);
    } else if (node.children.length && node.children[0].type === 'Array') {
      const array = node.children[0];
      const len = cab.readInt32LE(at);
      at += 4;
      for (let k = 0; k < len; k++) step(array.children[1]);
      if (array.flags & ALIGN) at = align4(at);
    } else if (node.children.length) {
      for (const child of node.children) {
        if (child.name === name && !found) { found = at; return; }
        step(child);
      }
    } else {
      at += node.size;
    }
    if (node.flags & ALIGN) at = align4(at);
  };
  const root = type.roots[0];
  for (const child of root.children) {
    if (child.name === name && !found) { found = at; break; }
    step(child);
  }
  if (found === null) throw new Error(`Field not found: ${name}`);
  return found;
}

/**
 * The patched prefab node: every text / image graphic (a MonoBehaviour whose type tree has
 * m_Sprite or m_text/m_Text — Lens LImage / LText and TMP like their UGUI bases) is disabled
 * (m_Enabled = 0) and gets its color alpha set to 0. The disable is the durable lever: Lens
 * animations (LAnimation) re-write image colors at runtime, but a disabled component renders
 * nothing whatever is written into it; the zeroed colors are the second lever for anything
 * that re-enables components. UGUI images and Texts render with their inherited m_Color;
 * TMP overrides the color property to its own m_fontColor (with a packed m_fontColor32
 * beside it), so all of them are zeroed. Colors are 4 floats (r, g, b, a — alpha last) or
 * packed 4-byte RGBA32, told apart by the node's declared size. In-place, so the bundle
 * keeps its size. Returns { changed, data, edits } like the camera config's write.
 */
function write(cab) {
  const { dataAt, types, entries } = parseCab(cab);
  const data = Buffer.from(cab);
  const edits = [];
  for (const e of entries) {
    const t = types[e.typeIdx];
    if (!t || t.classId !== 114 || !t.roots[0]) continue; // 114: MonoBehaviour
    const names = new Set(t.roots[0].children.map((c) => c.name));
    if (!names.has('m_Sprite') && !names.has('m_Text') && !names.has('m_text')) continue; // not a graphic
    const fields = new Map(); // name -> node, of the top-level color fields
    let tmp = false;
    for (const child of t.roots[0].children) {
      if (child.name === 'm_Color' && !fields.has('m_Color')) fields.set('m_Color', child);
      if (child.name === 'm_text') tmp = true; // TMP: its own colors below
    }
    if (tmp) {
      for (const name of ['m_fontColor', 'm_fontColor32']) {
        const node = t.roots[0].children.find((c) => c.name === name);
        if (node) fields.set(name, node);
      }
    }
    if (!fields.size) continue;
    const base = dataAt + e.byteOffset;
    const end = base + e.byteSize;
    let touched = false;
    // disable the graphic too: an animation (Lens LAnimation) can re-write the color at
    // runtime, but a disabled component does not render at all, whatever is written into it
    try {
      const on = fieldAt(data, t, base, 'm_Enabled');
      if (on >= base && on < end && data[on] !== 0) {
        const was = data[on];
        data[on] = 0;
        edits.push({ path: `#${e.pathId} m_Enabled`, before: was, after: 0 });
        touched = true;
      }
    } catch {}
    for (const [name, node] of fields) {
      let at;
      try {
        at = fieldAt(data, t, base, name);
      } catch {
        continue; // that field is not in this object: skip it rather than guess
      }
      let before;
      let setAlpha;
      if (node.size === 4) {
        // packed ColorRGBA32: alpha is the last byte
        before = data[at + 3];
        setAlpha = () => { data[at + 3] = 0; };
      } else {
        // Color: four floats, alpha last
        before = data.readFloatLE(at + 12);
        setAlpha = () => { data.writeFloatLE(0, at + 12); };
      }
      if (at + node.size > end) continue;
      if (before === 0) continue;
      setAlpha();
      edits.push({ path: `#${e.pathId} ${name}.a`, before, after: 0 });
      touched = true;
    }
    if (!touched) continue;
  }
  if (!edits.length) throw new Error('No text or image graphics found in the hint prefab; this game build is not the expected one.');
  return { changed: true, data, edits };
}

module.exports = { write };
