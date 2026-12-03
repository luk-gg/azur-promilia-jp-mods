'use strict';
const [cameraSetting] = require('./mod.json').settings;

// Camera options, one checkbox each, on the game's two cameras: pre_worldVirtualCamera
// (normal gameplay) and pre_photoCamera (photo mode). Each checked option writes "never"
// values, confirmed in-game: the pitch fade only fully kicks in at void_max_angle, so moving
// the whole band to -90 puts it past any pitch the camera can reach; void_distance -1 never
// fades by distance; while mounted the fade uses its own angle band; the pitch is clamped by
// the Cinemachine vertical axis (m_VerticalAxis.m_MinValue / m_MaxValue, ±70 in the game).
// The fade that appears while zooming in on a mount is not in any prefab — it is driven by
// the game's code, and out of reach for a data-only mod.
const OPTIONS = {
  noPlayerPitchFade: { void_start_angle: -90, void_max_angle: -90 },
  noPlayerDistanceFade: { void_distance: -1 },
  noMountFade: { void_start_angle_mount: -90, void_max_angle_mount: -90 },
  noNpcFade: { void_npc_angle: -90, void_npc_distance: -1 },
  noPitchClamp: { 'm_VerticalAxis.m_MinValue': -90, 'm_VerticalAxis.m_MaxValue': 90 },
};

function prepare() {
  // the core's fingerprint already covers the settings; this marks the mod's logic version
  return { fingerprint: 'camera:v14' };
}

/** The checked cells: [[camera, option], ...]. */
function wanted(cells) {
  const on = [];
  for (const [camera, cols] of Object.entries(cells || {})) {
    for (const [col, checked] of Object.entries(cols || {})) {
      if (checked === true) on.push([camera, col]);
    }
  }
  return on;
}

function edits({ settings }) {
  const on = wanted(settings.cells);
  const edits = {};
  if (on.length) {
    edits['camera-config'] = (editor) => {
      const stats = {};
      for (const [camera, option] of on) {
        const cam = editor.cameras[camera];
        if (!cam) throw new Error(`Unknown camera "${camera}".`);
        const changes = OPTIONS[option];
        if (!changes) throw new Error(`Unknown camera option "${option}".`);
        stats[camera] = stats[camera] || {};
        for (const [path, value] of Object.entries(changes)) {
          stats[camera][path] = { before: cam.get(path), after: value };
          cam.set(path, value);
        }
      }
      return stats;
    };
  }
  // hides the key hints next to icons (the circle with the key inside): a data patch on
  // their prefabs (hud-controls-config), independent of the camera options
  if (settings.hideHudControls === true) edits['hud-controls-config'] = (editor) => editor.patch();
  return edits;
}

const count = ({ settings }) => wanted(settings.cells).length;
const plural = (n) => `option${n === 1 ? '' : 's'}`;
const summary = (ctx) => {
  const n = count(ctx);
  const parts = [];
  if (n) parts.push(`${n} camera ${plural(n)} on.`);
  if (ctx.settings.hideHudControls === true) parts.push('Key hints hidden.');
  return parts.join(' ') || 'The game\'s original camera.';
};

function brief({ settings }) {
  const cells = settings.cells || {};
  const labels = cameraSetting.simple
    .filter(({ cols }) => cameraSetting.rows.every(({ value }) => cols.every((col) => cells[value]?.[col] === true)))
    .map((group) => group.brief);
  return labels.join(', ');
}

module.exports = { prepare, edits, summary, brief };
