'use strict';
// The Reskinner's work off the launcher's main thread (reskinner.js starts one per job):
//   workerData: { job: 'prime' | 'index-part' | 'catalog' | 'icons' | 'model' | 'rigged' | 'stage', modDir, gameDir, ...job fields }
// Posts { log } lines and { done } or { error }.
const path = require('path');
const fs = require('fs');
const { parentPort, workerData } = require('worker_threads');

const log = (m) => parentPort.postMessage({ log: m });

// Character icons: the face close-ups of the game's party list (HeroS; the player character has
// only per-outfit ones, _1 is the first), else the larger bust (HeroM).
const ICON_ROOTS = ['Assets/Arts/UI/Icon/', 'Assets/ResourcesAssets/UI/Icon/'];
const iconCandidates = (id) => [
  ...[`HeroS/tex_icon_hero_s_${id}.png`, `HeroS/tex_icon_hero_s_${id}_1.png`].flatMap((p) => ICON_ROOTS.map((r) => ({ path: r + p, face: true }))),
  ...ICON_ROOTS.map((r) => ({ path: `${r}HeroM/tex_icon_hero_m_${id}.png`, face: false })),
];
// The square of a face icon shown in the round frame (a share of the texture, from its top): the
// face sits in the upper middle of the texture, which fades out toward its edges. The game shows
// the whole texture in its round party-list frame (the art is framed for it); a little closer than
// that, so every face sits as it does there. A tighter crop magnifies how the faces are placed.
const FACE = { size: 0.82, top: 0.05 };

/** Character icons (128 px PNGs) into `out`: <id>.png, or <id>.none when the game has none. */
function icons(A, ids, out) {
  const textures = require('./textures');
  fs.mkdirSync(out, { recursive: true });
  let made = 0;
  for (const id of ids) {
    try {
      const found = iconCandidates(id).find((c) => A.paths.has(c.path));
      if (!found) throw new Error('no icon');
      const asset = found.path;
      const b = A.at(asset);
      const sprite = b.objects.find((o) => o.cls === 213);
      const sv = sprite && A.read(b, sprite);
      let tex = sv && A.resolve(b, sv.m_RD.texture);
      if (!tex) {
        const t = b.objects.find((o) => o.cls === 28);
        tex = t && { b, obj: t };
      }
      if (!tex) throw new Error('no texture');
      const tv = A.read(tex.b, tex.obj);
      const pixels = tv['image data'] && tv['image data'].length ? tv['image data'] : A.stream(tex.b, tv.m_StreamData);
      const image = pixels && textures.decode(tv.m_TextureFormat, pixels, tv.m_Width, tv.m_Height, 0);
      if (!image) throw new Error(`texture format ${tv.m_TextureFormat}`);
      let r = sv && sv.m_RD.textureRect && sv.m_RD.textureRect.width > 0 ? sv.m_RD.textureRect : { x: 0, y: 0, width: image.w, height: image.h };
      if (found.face) {
        // the whole texture is laid out for the round frame (the sprite rect only trims its fade)
        const side = Math.round(Math.min(image.w, image.h) * FACE.size);
        r = { x: Math.round((image.w - side) / 2), y: Math.max(0, image.h - side - Math.round(image.h * FACE.top)), width: side, height: side };
      }
      fs.writeFileSync(path.join(out, `${id}.png`), textures.png(crop(image, r, 128)));
      made++;
    } catch (e) {
      fs.writeFileSync(path.join(out, `${id}.none`), String(e.message));
    }
  }
  return { made };
}

/** The rect (Unity's: from the bottom) of a bottom-up image, top-down and fit into `size` px. */
function crop({ rgba, w }, rect, size) {
  const rx = Math.max(0, Math.floor(rect.x));
  const ry = Math.max(0, Math.floor(rect.y));
  const rw = Math.max(1, Math.round(rect.width));
  const rh = Math.max(1, Math.round(rect.height));
  const k = Math.min(1, size / Math.max(rw, rh));
  const ow = Math.max(1, Math.round(rw * k));
  const oh = Math.max(1, Math.round(rh * k));
  const out = Buffer.alloc(ow * oh * 4);
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const sum = [0, 0, 0, 0];
      let n = 0;
      for (let yy = Math.floor(y / k); yy < Math.max(Math.floor(y / k) + 1, Math.floor((y + 1) / k)); yy++) {
        for (let xx = Math.floor(x / k); xx < Math.max(Math.floor(x / k) + 1, Math.floor((x + 1) / k)); xx++) {
          const i = ((ry + yy) * w + rx + xx) * 4;
          const a = rgba[i + 3];
          for (let c = 0; c < 3; c++) sum[c] += rgba[i + c] * a;
          sum[3] += a;
          n++;
        }
      }
      const o = ((oh - 1 - y) * ow + x) * 4; // bottom-up rows -> top-down image
      if (sum[3]) for (let c = 0; c < 3; c++) out[o + c] = Math.round(sum[c] / sum[3]);
      out[o + 3] = Math.round(sum[3] / n);
    }
  }
  return { rgba: out, w: ow, h: oh };
}

/** A preview model into `out` (written whole, then renamed). */
function writeModel(A, parts, out) {
  const glb = require('./models').exportGlb(A, parts);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(`${out}.writing`, glb);
  fs.renameSync(`${out}.writing`, out);
}

// A preview worker of the unpacking pool: it stays open and exports one model per message
// ({ parts, out } -> { made: out } or { failed, error }), so the launcher decides the order.
if (workerData.job === 'previews') {
  const A = require('./game-assets').open({ modDir: workerData.modDir, gameDir: workerData.gameDir, light: true });
  parentPort.on('message', (m) => {
    try {
      writeModel(A, m.parts, m.out);
      parentPort.postMessage({ made: m.out });
    } catch (e) {
      parentPort.postMessage({ failed: m.out, error: e.message });
    }
  });
  parentPort.postMessage({ ready: true });
} else (async () => {
  const d = workerData;
  const A = require('./game-assets').open({ modDir: d.modDir, gameDir: d.gameDir, light: d.job === 'index-part' });
  let result;
  if (d.job === 'prime') {
    A.index();
    result = { ok: true };
  } else if (d.job === 'index-part') {
    // one share of the CAB index (reskinner.js runs several at once and writes the file)
    if (A.hasIndex()) result = { done: true };
    else result = { file: A.indexFile, count: A.bundleCount, entries: A.indexPart(A.packGroups(d.of)[d.part]) };
  } else if (d.job === 'catalog') {
    result = require('./catalog').build(A, { modDir: d.modDir, log });
  } else if (d.job === 'icons') {
    result = icons(A, d.ids, d.out);
  } else if (d.job === 'model') {
    writeModel(A, d.parts, d.out);
    result = { file: d.out };
  } else if (d.job === 'rigged') {
    // a custom version's edit project: skeleton and skin weights (models.js exportRigged)
    const glb = require('./models').exportGlb(A, d.parts, { rigged: true });
    fs.mkdirSync(path.dirname(d.out), { recursive: true });
    fs.writeFileSync(`${d.out}.writing`, glb);
    fs.renameSync(`${d.out}.writing`, d.out);
    result = { file: d.out, bytes: glb.length };
  } else if (d.job === 'editor-data') {
    // a custom version for the AP editor window: the outfit as LUK.GG Studio exports it, the
    // original weights its proportion preview restores, and the outfit's test animations
    const E = require('./editor-data');
    const glb = require('./models').exportGlb(A, d.parts, { rigged: true, studio: true });
    fs.mkdirSync(path.dirname(d.glb), { recursive: true });
    fs.writeFileSync(`${d.glb}.writing`, glb);
    fs.renameSync(`${d.glb}.writing`, d.glb);
    // records of this game build only (an update can change the meshes)
    const build = path.basename(A.manifestFile, '.bytes');
    const store = path.join(d.bindingsStore, build);
    try {
      for (const old of fs.readdirSync(d.bindingsStore)) if (old !== build) fs.rmSync(path.join(d.bindingsStore, old), { recursive: true, force: true });
    } catch {}
    const records = E.bindings(A, d.parts, glb, store);
    E.writeBindings(store, d.bindingsFile, { build });
    // the test animations: made in a staging folder and published whole, marked with the game
    // build (a failure part-way leaves no folder that looks complete)
    let motions = 'none';
    if (d.motionsDir) {
      const marker = path.join(d.motionsDir, '.complete');
      let have = false;
      try {
        have = fs.readFileSync(marker, 'utf8') === build;
      } catch {}
      if (have) motions = 'kept';
      else {
        const staging = `${d.motionsDir}.writing`;
        fs.rmSync(staging, { recursive: true, force: true });
        motions = E.motions(A, d.parts, d.ids, staging).length;
        fs.writeFileSync(path.join(staging, '.complete'), build);
        fs.rmSync(d.motionsDir, { recursive: true, force: true });
        fs.renameSync(staging, d.motionsDir);
      }
    }
    // the outfit's height for the editor when Studio's list does not have it (measured as Studio
    // measures a previously unlisted appearance)
    let height = 'listed';
    if (d.heights) height = E.ensureHeight(A, d.parts, d.heights, { ...d.heightRow, build });
    result = { glb: d.glb, bytes: glb.length, bindings: records, motions, height };
  } else if (d.job === 'build-custom') {
    // the saved custom outfits' edits built into the game's files (LUK.GG Studio's builder, modbuild.js)
    // built in a staging folder that replaces the last build only when complete (a failed build
    // leaves no folder that looks like one)
    const staging = `${d.out}.writing`;
    fs.rmSync(staging, { recursive: true, force: true });
    try {
      result = await require('./modbuild').build(A, d.modDirs, { outDir: staging, log });
    } catch (e) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw e;
    }
    fs.rmSync(d.out, { recursive: true, force: true });
    if (result.stage) {
      fs.renameSync(staging, d.out);
      result.stage = d.out;
    } else fs.rmSync(staging, { recursive: true, force: true });
  } else if (d.job === 'merge-custom') {
    // single custom outfit builds put together (modbuild-merge.js); { stage: null } when they
    // change the same bundles and must be built together
    const staging = `${d.out}.writing`;
    fs.rmSync(staging, { recursive: true, force: true });
    let merged;
    try {
      merged = require('./modbuild-merge').merge(A, d.stages, staging);
    } catch (e) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw e;
    }
    fs.rmSync(d.out, { recursive: true, force: true });
    if (merged) {
      fs.renameSync(staging, d.out);
      result = { ...merged, stage: d.out };
    } else {
      fs.rmSync(staging, { recursive: true, force: true });
      result = { stage: null };
    }
  } else if (d.job === 'stage') {
    const build = require('./build');
    const clonePaths = new Map();
    const clones = [];
    const chosen = new Set();
    for (const [variant, dir] of d.fieldOutfits) {
      const target = d.rows.find(row => row.variant === variant);
      const field = build.fieldDefault(d.rows, target);
      if (!field) throw new Error('No compatible field rig for ' + target.label);
      const changed = dir ? require('./modbuild').build(A, [dir], { objectsOnly: true, log }).changed : new Map();
      const { fieldPose, validateFieldClone } = require('./modbuild-height');
      // In place: the pajama's own prefab and part bundles get the field fix (its stock names
      // keep the game's part LOD registry working; new addresses are not registered there).
      const copy = fieldPose(A, target, field, changed, chosen, log, { rebind: d.fieldLevel !== 'copy', inPlace: true });
      if (d.fieldLevel === 'jiggle' || d.fieldLevel === 'full') {
        // Physics is extra: an outfit whose field outfit has nothing to borrow (e.g. Metsa's field
        // default has no BoneSpring) is still built, without it. fieldPhysics only replaces
        // copy.prefab once everything it adds has passed its checks.
        try {
          require('./modbuild-physics').fieldPhysics(A, copy, target, field, dir, log, { full: d.fieldLevel === 'full' });
        } catch (e) {
          log(`${target.variant}: built without hair, cloth and jiggle physics (${e.message})`);
        }
      } else if (d.fieldLevel === 'rebind') {
        // the field hair's bone cloth on the pajama's hair (the pajama prefab has no physics)
        try {
          require('./modbuild-physics').fieldPhysics(A, copy, target, field, dir, log, { full: false, hairOnly: true });
        } catch (e) {
          log(`${target.variant}: built without hair physics (${e.message})`);
        }
      }
      validateFieldClone(A, copy, target.variant, log);
      clones.push(copy.prefab, ...copy.parts);
    }
    result = build.stage(A, { reskins: d.reskins, rows: d.rows, outDir: d.out, clonePaths });
    // Another character's ultimate: its cut-in (a timeline with its own copy of the character)
    // under the replaced character's cut-in path, which the replaced character's skill plays.
    if (d.cutinStage) {
      const redirects = build.cutins(A, { reskins: d.reskins, rows: d.rows });
      fs.rmSync(d.cutinStage, { recursive: true, force: true });
      if (redirects.length) {
        const staging = d.cutinStage + '.writing';
        fs.rmSync(staging, { recursive: true, force: true });
        try {
          require('./modbuild-pack').stageClones(A, redirects.map((r) => ({ original: r.from, alias: r.path, replace: true, b: A.at(r.from) })), staging);
          fs.renameSync(staging, d.cutinStage);
        } catch (error) {
          fs.rmSync(staging, { recursive: true, force: true });
          throw error;
        }
        result.cutinStage = d.cutinStage;
        result.cutins = redirects.map((r) => r.who);
      }
    }
    if (clones.length) {
      const staging = d.fieldStage + '.writing';
      fs.rmSync(staging, { recursive: true, force: true });
      try {
        const inPlace = new Map();
        for (const c of clones) {
          const id = A.at(c.original).id;
          if (inPlace.has(id)) throw new Error('Two pajama field assets share bundle ' + id);
          inPlace.set(id, { main: c.b.main, objects: new Map(), added: [] });
        }
        const report = { meshes: [], bundles: 0, packs: [], notes: [] };
        require('./modbuild-pack').stage(A, inPlace, staging, report);
        fs.rmSync(d.fieldStage, { recursive: true, force: true });
        fs.renameSync(staging, d.fieldStage);
      } catch (error) {
        fs.rmSync(staging, { recursive: true, force: true });
        throw error;
      }
      result.fieldStage = d.fieldStage;
    }
  } else {
    throw new Error(`Unknown job ${d.job}`);
  }
  parentPort.postMessage({ done: result });
})().catch((e) => parentPort.postMessage({ error: e && e.message ? e.message : String(e), stack: e && e.stack }));
