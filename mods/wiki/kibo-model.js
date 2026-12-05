'use strict';
// A Kibo's 3D look for the wiki's viewer, read from the installed game (runs in a worker thread of
// the wiki window, wiki.js kiboModel()).
//
// A Kibo prefab (Character/Prefab/pre_2_81_<id>.prefab) names its mesh parts in its BiologyAvatar
// (data.part.avatarPartMap) and its looks in a material-parameter asset (data.material.matParamAsset):
//   colorType 10  the body: _DiffuseMap, and _DyeingTex whose R/G/B/A mark where _DyeingColor 1-4
//                 are multiplied in (the variant prefabs, pre_..._s<n>, have other dye colours);
//   colorType 17  Starlit: the "Lens Render Pipeline/Effect/Crystal" material drawn over a body
//                 mesh (one entry per mesh), blended by one channel of its _MaskTex. The Starlit
//                 colour (pet_color) sets its _InnerTex1 (Character/Starcolor/...), gradient,
//                 hue/saturation/value, flow and tint colours. The viewer (wiki.html KV_FS) redoes
//                 the shader's math with the parameters read here.
const path = require('path');

const PART_ROOT = 'Assets/ResourcesAssets/Character/Part/';
const MAX_TEXTURE = 512; // the viewer is small

function open({ modDir, gameDir }) {
  const ga = require(path.join(modDir, 'mods', 'reskinner', 'game-assets.js'));
  return ga.open({ modDir, gameDir, light: true });
}

/** The prefab's BiologyAvatar data (with part and material), or null. */
function avatar(A, b) {
  for (const o of b.objects) {
    if (o.cls !== 114) continue;
    const v = A.read(b, o);
    if (v.data && v.data.part && v.data.material) return v.data;
  }
  return null;
}

/** The meshes the prefab has switched off (their object inactive): not shown in the game. */
function hiddenMeshes(A, b) {
  const byId = new Map(b.objects.map((o) => [String(o.pathId), o]));
  const out = [];
  for (const o of b.objects) {
    if (o.cls !== 137 && o.cls !== 23) continue;
    const r = A.read(b, o);
    const go = byId.get(String(r.m_GameObject && r.m_GameObject.m_PathID));
    const g = go && A.read(b, go);
    if (g && (!g.m_IsActive || !r.m_Enabled)) out.push(g.m_Name);
  }
  return out;
}

/**
 * The parts' effect meshes (mesh_bodyeffect: Rainy's glowing water, an additive effect shader the
 * viewer cannot draw; as a plain mesh it would hide the body under a white shell).
 */
function effectMeshes(A, parts) {
  const out = [];
  for (const asset of parts) {
    const b = A.at(asset);
    for (const o of b.objects) {
      if (o.cls !== 114) continue;
      for (const md of A.read(b, o).meshDatas || []) if (/effect/i.test(md.meshName || '')) out.push(md.meshName);
    }
  }
  return out;
}

/**
 * Bones the Kibo's Idle animation shrinks away (a constant scale near 0, e.g. Krisha's wheat), as
 * Map(crc32 of the bone path -> that scale) for models.js; null when there are none.
 */
function idleScales(A, prefab) {
  const id = (/pre_2_81_(\d+)\.prefab$/.exec(prefab) || [])[1];
  const clipPath = id && `Assets/Arts/Character/Animation/3C/${id}/Base/anim_${id}@Idle.anim`;
  if (!clipPath || !A.paths.has(clipPath)) return null;
  const b = A.at(clipPath);
  const o = b.objects.find((x) => x.cls === 74);
  if (!o) return null;
  const c = A.read(b, o);
  const clip = c.m_MuscleClip.m_Clip.data;
  // curves: the streamed ones, then the dense ones, then the constant ones
  const first = clip.m_StreamedClip.curveCount + clip.m_DenseClip.m_CurveCount;
  const values = clip.m_ConstantClip.data;
  const SIZE = { 1: 3, 2: 4, 3: 3, 4: 3 }; // transform position, rotation, scale, euler
  const out = new Map();
  let at = 0;
  for (const g of c.m_ClipBindingConstant.genericBindings || []) {
    const transform = Number(g.typeID) === 4;
    if (transform && Number(g.attribute) === 3 && at >= first) {
      const v = values.slice(at - first, at - first + 3);
      const f = Math.max(...v.map(Math.abs));
      if (v.length === 3 && f < 0.05) out.set(Number(g.path) >>> 0, f);
    }
    at += transform ? SIZE[Number(g.attribute)] || 1 : 1;
  }
  return out.size ? out : null;
}

function partAsset(A, part) {
  for (const suffix of ['lod0', 'lod1', 'lod2', 'lod3', 'lod4', 'lod5']) {
    const p = `${PART_ROOT}ast_${part}_${suffix}.asset`;
    if (A.paths.has(p)) return p;
  }
  return null;
}

function png(A, tx, ref) {
  if (!ref) return null;
  const tv = A.read(ref.b, ref.obj);
  let pixels = tv['image data'];
  if (!pixels || !pixels.length) pixels = A.stream(ref.b, tv.m_StreamData);
  if (!pixels) return null;
  const level = tx.previewLevel(tv.m_Width, tv.m_Height, tv.m_MipCount, MAX_TEXTURE);
  const image = tx.decode(tv.m_TextureFormat, pixels, tv.m_Width, tv.m_Height, level);
  return image ? tx.png(image) : null;
}

const rgb = (c) => [c.r, c.g, c.b].map(Number);

/** A colour as the shader gets it: materials keep them in gamma space, the game renders in linear. */
const linear = (v) => (v <= 0.04045 ? v / 12.92 : v <= 1 ? ((v + 0.055) / 1.055) ** 2.4 : v ** 2.2);

// the Crystal material's numbers the viewer uses (the shader's names, less the leading _)
const CRYSTAL_FLOATS = ['InnerDepth1', 'InnerDepth2', 'InnerDepth3', 'InnerDepth4', 'FlowDepth', 'InnerTex1Contrast1', 'InnerTex1Hue', 'InnerTex1Saturation', 'InnerTex1Value',
  'InnerTex1Smoothness', 'InnerTex2Smoothness', 'InnerTex1OffsetTime', 'InnerTex2OffsetTime', 'InnerTex1UseVsUV', 'InnerTex2UseVsUV', 'InnerTex2UVMirror', 'FlowUseVsUV', 'FlowUVMirror',
  'Layer2Mode', 'Inner1UseGradualColor', 'Layer1GradualScale', 'Layer1GradualMin', 'Layer1GradualMax', 'UseNoiseMask', 'NoiseScale', 'NoiseSpeed', 'NoiseIntensity',
  'FlowSpeed', 'FlowFadeIntensity', 'TintRange', 'RimPower', 'RimIntensity', 'ScaleOffset', 'Cutoff', 'AlphaClipOn'];
const CRYSTAL_COLORS = ['InnerLayerColor1', 'InnerLayerColor2', 'InnerLayerColor3', 'InnerLayerColor4', 'FlowColor', 'TintColor', 'Layer1GradualColor1', 'Layer1GradualColor2', 'DarkSideColor'];
const CRYSTAL_VECTORS = ['Layer1GradualVector', 'InnerScaleOffset3', 'InnerScaleOffset4'];

/** A Starlit material's parameters, and its star map and flow noise textures. */
function crystal(A, tx, props, texRef) {
  const f = new Map((props.m_Floats || []).map((e) => [e.first, Number(e.second)]));
  const c = new Map((props.m_Colors || []).map((e) => [e.first, e.second]));
  const envs = new Map((props.m_TexEnvs || []).map((e) => [e.first, e.second]));
  const num = (v) => +Number(v).toFixed(5);
  const out = { f: {}, c: {}, v: {}, st: {} };
  for (const k of CRYSTAL_FLOATS) out.f[k] = num(f.get('_' + k) || 0);
  if (!f.has('_ScaleOffset')) out.f.ScaleOffset = 1;
  for (const k of CRYSTAL_COLORS) {
    const x = c.get('_' + k);
    out.c[k] = x ? [...rgb(x).map((v) => num(linear(v))), num(x.a)] : [1, 1, 1, 1];
  }
  for (const k of CRYSTAL_VECTORS) {
    const x = c.get('_' + k);
    out.v[k] = x ? [x.r, x.g, x.b, x.a].map(num) : [1, 1, 0, 0];
  }
  for (const k of ['BaseMap', 'InnerTex1', 'InnerTex2', 'InnerFlowTex']) {
    const e = envs.get('_' + k);
    out.st[k] = e ? [e.m_Scale.x, e.m_Scale.y, e.m_Offset.x, e.m_Offset.y].map(num) : [1, 1, 0, 0];
  }
  out.stars = png(A, tx, texRef('_InnerTex2'));
  out.flow = png(A, tx, texRef('_InnerFlowTex'));
  return out;
}

/** A Starlit colour's own texture (pet_color configId, "Character/Starcolor/....png"), as a PNG. */
function starlitTexture(A, { texture, modDir }) {
  const tx = require(path.join(modDir, 'mods', 'reskinner', 'textures.js'));
  const p = `Assets/ResourcesAssets/${texture}`;
  if (!/^Character\/Starcolor\/[\w.-]+\.png$/.test(texture) || !A.paths.has(p)) throw new Error('Unknown Starlit texture.');
  const b = A.at(p);
  const name = path.basename(texture, '.png');
  const o = b.objects.filter((x) => x.cls === 28).find((x) => A.read(b, x).m_Name === name);
  return png(A, tx, o && { b, obj: o });
}

/** A texture of the material a part gives one of its meshes (when the parameters set none). */
function partTexture(A, parts, renderer, key) {
  for (const asset of parts || []) {
    const b = A.at(asset);
    for (const o of b.objects) {
      if (o.cls !== 114) continue;
      for (const md of A.read(b, o).meshDatas || []) {
        if (md.meshName !== renderer) continue;
        const ref = A.resolve(b, (md.materials || [])[0] || md.material);
        if (!ref) continue;
        const env = (A.read(ref.b, ref.obj).m_SavedProperties.m_TexEnvs || []).find((e) => e.first === key);
        const t = env && String(env.second.m_Texture.m_PathID) !== '0' ? A.resolve(ref.b, env.second.m_Texture) : null;
        if (t) return t;
      }
    }
  }
  return null;
}

/** The material parameters: { body: { renderers, diffuse, dye, colors }, starlit: { renderers, mask, ... } }. */
function looks(A, tx, b, data, { textures = true, parts = [] } = {}) {
  const mp = A.resolve(b, data.material.matParamAsset);
  if (!mp) return {};
  const m = A.read(mp.b, mp.obj);
  const out = {};
  for (const d of m.data || []) {
    if (d.colorType === 10 && !out.body) {
      const tex = (key) => {
        const t = d.customTextures.find((x) => x.key === key);
        return (t && A.resolve(mp.b, t.value)) || partTexture(A, parts, d.rendererNames[0], key);
      };
      const colors = [1, 2, 3, 4].map((i) => {
        const c = d.customColors.find((x) => x.key === (i === 1 ? '_DyeingColor' : `_DyeingColor${i}`));
        return c ? rgb(c.value) : [1, 1, 1];
      });
      const dyeOn = d.customKeywords.some((k) => k.key === '_DYE_LAYER_ON' && k.value) || d.customFloats.some((f) => f.key === '_DyeingOn' && f.value);
      const diffuse = tex('_DiffuseMap');
      out.body = {
        renderers: d.rendererNames,
        diffuseName: diffuse ? A.read(diffuse.b, diffuse.obj).m_Name : '',
        colors: dyeOn ? colors : null,
      };
      if (textures) {
        out.body.diffuse = png(A, tx, diffuse);
        // a dye channel on everywhere tints the whole body (Fifi's red over a white colour map)
        out.body.dye = dyeOn ? png(A, tx, tex('_DyeingTex')) : null;
      }
    } else if (d.colorType === 17 && textures) {
      const matRef = d.customMaterials[0] && A.resolve(mp.b, d.customMaterials[0].value);
      if (!matRef) continue;
      const props = A.read(matRef.b, matRef.obj).m_SavedProperties;
      const f = new Map((props.m_Floats || []).map((e) => [e.first, Number(e.second)]));
      const envs = new Map((props.m_TexEnvs || []).map((e) => [e.first, e.second]));
      const texRef = (key) => {
        const e = envs.get(key);
        return e && String(e.m_Texture.m_PathID) !== '0' ? A.resolve(matRef.b, e.m_Texture) : null;
      };
      if (!out.starlit) out.starlit = { parts: [], masks: {}, ...crystal(A, tx, props, texRef) };
      const maskRef = texRef('_MaskTex');
      const maskName = maskRef ? A.read(maskRef.b, maskRef.obj).m_Name : '';
      if (maskName && !(maskName in out.starlit.masks)) out.starlit.masks[maskName] = png(A, tx, maskRef);
      const channel = ['_MaskUseR', '_MaskUseG', '_MaskUseB', '_MaskUseA'].findIndex((k) => f.get(k) === 1);
      out.starlit.parts.push({ renderers: d.rendererNames, mask: maskName, channel: channel < 0 ? 0 : channel });
    }
  }
  return out;
}

/**
 * The look of a Kibo: { glb (Buffer), body, starlit, variants: [{ colors, diffuse? } | null], hidden:
 * [mesh names the game does not show] }.
 * `prefab` and `variants` are asset paths (Assets/ResourcesAssets/Character/Prefab/...).
 */
function kiboModel(A, { prefab, variants = [], modDir }) {
  const mdir = path.join(modDir, 'mods', 'reskinner');
  const exporter = require(path.join(mdir, 'models.js'));
  const tx = require(path.join(mdir, 'textures.js'));
  if (!A.paths.has(prefab)) throw new Error('This Kibo has no model in the game files.');
  const b = A.at(prefab);
  const data = avatar(A, b);
  if (!data) throw new Error('This Kibo model has an unknown layout.');
  const parts = (data.part.avatarPartMap.m_entries || [])
    .map((e) => String(e.partName || ''))
    .filter((n) => n && !n.includes('_shadowproxy_'))
    .map((n) => partAsset(A, n))
    .filter(Boolean);
  if (!parts.length) throw new Error('This Kibo model has no mesh parts.');
  const glb = exporter.exportGlb(A, parts, { maxTexture: MAX_TEXTURE, boneScales: idleScales(A, prefab) });
  const look = looks(A, tx, b, data, { parts });
  const alts = (variants || []).map((variant) => {
    if (!variant || !A.paths.has(variant)) return null;
    const vb = A.at(variant);
    const vd = avatar(A, vb);
    const v = vd && looks(A, tx, vb, vd, { textures: false, parts });
    if (!v || !v.body) return null;
    const alt = { colors: v.body.colors };
    // a variant with its own colour map
    if (look.body && v.body.diffuseName && v.body.diffuseName !== look.body.diffuseName) alt.diffuse = looks(A, tx, vb, vd, { parts }).body.diffuse;
    return alt;
  });
  return { glb, body: look.body || null, starlit: look.starlit || null, variants: alts, hidden: [...hiddenMeshes(A, b), ...effectMeshes(A, parts)] };
}

module.exports = { open, kiboModel, starlitTexture };

// ------------------------------------------------------------ as a worker thread (wiki.js)
const { isMainThread, workerData, parentPort } = require('worker_threads');
if (!isMainThread && workerData && workerData.op === 'kibo-model') {
  let A = null;
  parentPort.on('message', ({ id, prefab, variants, texture }) => {
    try {
      if (!A) A = open(workerData);
      const { modDir } = workerData;
      const r = texture ? starlitTexture(A, { texture, modDir }) : kiboModel(A, { prefab, variants, modDir });
      parentPort.postMessage({ id, result: r });
    } catch (e) {
      parentPort.postMessage({ id, error: e.message || String(e) });
    }
  });
}
