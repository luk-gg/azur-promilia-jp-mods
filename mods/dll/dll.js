'use strict';

// The DLL mod loader. The core adds the hook as data (two persistent calls of the game's own
// HybridCLR bootstrap, CsHotfix.ApplyHotfix2, on the world camera's camera-live event —
// core/formats/dll-loader-config.js) and writes the hotfix package the game then loads
// (dll\Assembly-CSharp.dll + a generated manifest — core/game-files/dll-package.js). Enter the
// world once and the game runs the DLL; the event fires on every world entry, so nothing else
// is needed to keep it loaded.
//
// "Enable DLL injection mods" in General (the "enabled" setting) gates the whole load; the
// features marked "dll" (shown in Graphics) only write their flags into the package's
// luk-mods.ini, which the DLL body (dll\src\CsHotfix.cs) reads: a feature's code runs only
// when its line says true.
function prepare() {
  // the core's fingerprint already covers the settings; this marks the mod's logic version
  return { fingerprint: 'dll:v1' };
}

function edits({ settings }) {
  if (settings.enabled !== true) return {};
  return {
    // the event lives on the world camera: it fires on each world entry, which is the retry
    'dll-loader-config': (editor) => editor.patch('pre_worldVirtualCamera.prefab'),
  };
}

// The package's feature flags, { <ini line>: boolean } — core/game-files/dll-package.js
// writes them as luk-mods.ini next to the DLL. Keep in sync with what dll\src\CsHotfix.cs
// reads. Called with a ctx object like every other mod hook: features({ settings }).
const features = ({ settings }) => ({
  'hide-uid': settings.hideUid === true,
  'hide-ping': settings.hidePing === true,
});

// No brief(): the Mods popup writes the DLL parts of a collapsed section's brief itself (in
// yellow, first), since this mod's settings are split across General and Graphics.
const summary = ({ settings }) =>
  settings.enabled === true ? 'The mods\u2019 C# code is loaded in the game.' : 'The game runs its own code only.';

module.exports = { prepare, edits, summary, features };
