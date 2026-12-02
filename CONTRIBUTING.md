# Contributing

Short rules so a pull request can be merged as it is. If you use an AI assistant, give it this
file first.

## Keep it small

- **One feature or fix per pull request.** Small diffs get merged; large ones get rewritten.
- **Edit existing files before adding new ones.** A new file is only right for a new mod
  (`mods/<id>/`) or a new game file format (`core/formats/<format>.js`).
- **No new top-level folders**, no `tests/`, `scripts/`, `docs/`, `examples/` or notes.
- **No dependencies.** No `package.json`, no `node_modules`. Plain CommonJS JavaScript.

## Where things go

```
windows-/linux-install-azuprojp-mods   set up the mods (download -> %LOCALAPPDATA%\luk-mods\azur-promilia-jp)
windows-/linux-remove-azuprojp-mods    remove them
core/launcher/     inside the launcher: entry point, Mods button and popup, game start, updates
core/game-files/   build: originals -> every mod's edits -> each game file written once; backups
core/formats/      the game's file formats (string pool, tables, bundles, manifests, labels, camera)
core/install/      what the install / remove scripts run
core/system/       finding the launcher and game, updates, the mod folder
mods/<id>/         one folder per mod: mod.json + one .js
maintainer-tools/  update-translations, set-repository
```

| Change | File |
|---|---|
| A new mod | `mods/<id>/mod.json` + one entry `.js` (see *Writing a mod*) |
| Reading/writing a game file format | `core/formats/` |
| Building, originals, backups | `core/game-files/` |
| The Mods button and popup | `core/launcher/mods-window.js` (+ `page-bridge.js` for a new call) |
| Inside the launcher (game start, updates) | `core/launcher/launcher-hooks.js` |
| English text | `mods/localization/translations/en.csv` (see *Translations*) |

## Writing a mod

`mods/<id>/mod.json` (the folder name is the id):

```json
{
 "id": "camera",
 "name": "Camera",
 "section": "Graphics",
 "order": 20,
 "version": "0.4.0",
 "entry": "camera.js",
 "edits": ["camera-config"],
 "settings": [
  { "key": "cells", "type": "matrix", "label": "Camera", "simpleOnly": true,
    "simple": [{ "label": "Disable fading for players, mounts, and NPCs",
                 "cols": ["noPlayerPitchFade", "noPlayerDistanceFade", "noMountFade", "noNpcFade"] }],
    "rows": [{ "value": "pre_worldVirtualCamera.prefab", "label": "World" }],
    "cols": [{ "value": "noPitchClamp", "label": "No Pitch Clamp",
               "hint": "m_VerticalAxis.m_MinValue / m_MaxValue…" }],
    "default": {} }
 ]
}
```

Settings are `toggle` (checkbox), `choice` (radios for two options, a list for more), `range`
(a slider: `min`, `max`, `step`, optional `prefix`, `suffix`, `offLabel`) or `matrix` (a table
of checkboxes: `rows` x `cols`, a cell off when unset; the value is
`{ <row>: { <col>: true } }`). A matrix with a `simple` list gets a Simple / Advanced switch
in its section heading: the Simple form is one checkbox per group, each covering every row of
the group's `cols` — the same value as the table. Set `"simpleOnly": true` to always show
the grouped checkboxes and hide the switch. The Mods popup draws the settings in the
collapsible `section` (sections sorted by `order`), so a mod has no UI code. A setting alone
in its section shows no label (the section title says it) unless it has `"labelled": true`.
A setting's `"hint"` is the tooltip over its row (`\n` starts a new line).
Changes are staged and built together when the player clicks Apply changes. The entry file exports:

| Export | Does |
|---|---|
| `edits({ settings, inputs, game, log })` | returns `{ '<game file>': (editor) => stats }`; nothing to change: `{}` |
| `prepare({ settings, dir, fetch, log })` | optional, runs before a build: download what it needs (`fetch('translations/en.csv')` gets `mods/<id>/translations/en.csv`, checked against the repository); returns `{ inputs, fingerprint }` |
| `options(key, { dir })` | optional: the choices of a `choice` setting, `[{ value, label }]` |
| `active({ settings, dir })` | optional: whether the mod is on; without it, while its `enabled` setting is |
| `brief(...)`, `badge(...)` | optional: a few words for its collapsed section ("No-fade"; empty when off) and for the line above the game version |
| `window({ electron, modDir, dataDir, dir, settings, log })` | only with `"window": true` in mod.json: runs in a window process of its own (`core/launcher/mod-window.js`) while the mod is on; returns `{ reload() }`, called when settings change |

A mod with `"edits": []` changes no game files, so its settings never start a build (e.g.
`mods/wiki/`, a search window that reads the game's tables).

**Downloads.** An install starts as a shell: core, and for each mod its `mod.json`, its entry file
and the files listed in mod.json `"always"` (e.g. `"always": ["translations/languages.json"]`, what
`options()` reads). The rest of a mod downloads when the player turns it on and clicks Apply
changes; its CSV files when `prepare()` fetches them. So the entry file must not `require` the
mod's other files when it loads, only inside the functions that run once the mod is on (as
`mods/wiki/wiki.js` does). Update checks cover the shell and the files already downloaded.

**Local mods.** A mod does not have to be in this repository. Put its folder (`mod.json` + entry
file, folder name = its `id`) into `%LOCALAPPDATA%\luk-mods\azur-promilia-jp\mods\` and restart
the launcher: it shows up in the Mods popup like the others, works offline, and updates never
change or remove it. Use an `id` no repository mod uses (a folder with a repository mod's name
gets that mod's updates). A local mod runs with the same access as the launcher, so only add
mods from people you trust. **Remove all mods** deletes the whole mod folder, local mods
included: keep your own copy.

Game files and their editors (add a new one in `core/game-files/build-game-files.js`):

- `string-pool`: all game text. `count`, `bytes(id)`, `text(id)`, `set(id, text)`.
- `static-text-config`: the fixed menu labels. `entries`, `get(key)`, `set(key, text)`.
- `camera-config`: the game's camera prefabs, keyed by asset file name (confirmed in-game: `pre_worldVirtualCamera.prefab` for normal gameplay, `pre_photoCamera.prefab` for photo mode; more join after they are identified in-game). Each `cameras.<name>` has `get(path)` / `set(path, value)`, where path is a fade field (`void_start_angle`, `void_distance` …) or the pitch clamp (`m_VerticalAxis.m_MinValue` / `m_VerticalAxis.m_MaxValue`).
- `game.tables()` gives the decoded table file (read only); `core/formats/table-data.js`
  `table()` reads any table in it, `texts()` its Japanese text keys.

`mods/camera/` is a small complete example.

## Never commit

- `core/config.json`'s `version`: the publisher changes it.
- `mods/localization/translations/master.csv` (generated) and `translations/todo/`.
- Game files, extracted assets, backups, `data/`, `log.txt`, keys, `.env`, editor settings.

## Rules for the code

- **It runs in the launcher's Electron 22 (Node.js 16).** No newer Node APIs (no global `fetch`,
  no `structuredClone`), no ES modules, no TypeScript.
- **Mods never write game files.** A mod's `edits()` returns functions that change the editor it
  is given; the core writes each file once and can always put the original back.
- **Never hard-code byte offsets** into game files. Find data through the game's manifests and the
  file's own structure, and fail with a clear message when it doesn't match.
- **Await the async core functions** (`originalOf`, `build`, `readOriginalText` …).
- Don't touch login, accounts or the launcher's own network traffic.
- Match the surrounding style: `'use strict'`, 2-space indent, short comments that say *why*.

## Translations

`mods/localization/translations/`: `en.csv` has two columns, `jp,translation`, one row per
Japanese text, used wherever the game shows it. Keep `{placeholders}` and `<tags>` exactly. UTF-8.
`master.csv` lists every Japanese text in the game (generated, don't edit); `languages.json` the
languages offered in the launcher.

Edit `en.csv` directly, or let the script find what's missing:

```
node maintainer-tools/update-translations.js
```

1. merges finished lines from `translations/todo/en.csv` into `en.csv` (and flags lines whose
   placeholders or tags differ from the Japanese),
2. rebuilds `master.csv` from the installed game (`--no-game` skips this),
3. writes a new `translations/todo/en.csv` with what is still untranslated and shows the progress.

Fill in the todo file, run it again. To add a language: `translations/<code>.csv` and an entry in
`languages.json`.

## Before opening a pull request

1. `node --check` every `.js` file you changed.
2. Try it: run `windows-install-azuprojp-mods.bat` from your checkout (it installs from that
   folder and keeps updating from it), use the feature in the launcher, then **Remove all mods**
   and check the game is back to normal.
3. Describe in the pull request, in a few lines: what it does, why, which files it touches, and
   how you tested it.

`main` is protected: everything reaches it through a pull request. A pull request that only
changes translation CSV files (`mods/localization/translations/*.csv`) can be merged by any
collaborator; anything else needs the publisher's review (`.github/CODEOWNERS`).

## Publishing translations

```
node maintainer-tools/update-translations.js    # merge your todo lines, rebuild master.csv
```

Commit `mods/localization/translations/<code>.csv` on a branch and open a pull request; any
collaborator can merge it. Installs pick it up with their next update check.

## For maintainers

Players get exactly what is on `main`: each update check asks GitHub for the branch's commit and
file list and checks every download against git's hash of the file (`core/system/updates.js`).
Bump `version` in `core/config.json` for a new release; an installed copy never accepts an older
version. First time: `set-repository.js <user>/<repo>`.

Development switches: `LUKMODS_SOURCE=<folder>` (install/update from a checkout),
`LUKMODS_HOME=<folder>` (another mod folder), `LUKMODS_LAUNCHER=<exe>` (another launcher copy),
`LUKMODS_TEST_USERDATA=<folder>`, `LUKMODS_DEV_SKIP_PROCESS_CHECK`, `LUKMODS_DEV_NO_START`.
