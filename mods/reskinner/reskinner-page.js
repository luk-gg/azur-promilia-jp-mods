// Reskinner in the Mods popup (runs in the launcher page; launcher-hooks.js injects it before
// mods-window.js). It registers the "reskins" setting type:
//
//   Outfit                 Replace with
//   [▣ Abby           v] → [▣ Tushan Xiaoyu    v] [×]
//     Default outfit           Pajamas
//   [ + Add outfit     ]
//
// Both lists are sorted by name and show each character's icon. Hovering an outfit in "Replace
// with" opens a 3D preview beside the list (drag to turn, scroll to zoom) with Edit in Blender
// (ready once the models are unpacked): it makes a custom copy of the outfit and opens it in
// Blender, where saving updates the copy. Custom versions are listed under their original as
// "Custom 1" and have a Delete custom outfit button. Names follow the game text language (Game
// text language), read again when it changes. The lists, icons (face close-ups) and models come
// from the installed game through the mod's calls (reskinner.js); the preview is a small WebGL
// renderer for the .glb files models.js writes.
(() => {
  if (window.__lukReskinner) return;
  window.__lukReskinner = true;

  const CSS = `
.rsk { --rsk-control:#2b2d34; --rsk-hover:#34363e; --rsk-line:rgba(255,255,255,.07); --rsk-dim:#8d909b; --rsk-text:#e7e8ec;
  display:grid; gap:6px; min-width:440px; }
.rsk-head, .rsk-row, .rsk-add-row { display:grid; grid-template-columns:minmax(0,1fr) 16px minmax(0,1.15fr) 38px; align-items:center; gap:6px; }
.rsk-head span { color:var(--rsk-dim); font-size:11px; }
.rsk-arrow { color:var(--rsk-dim); text-align:center; }
.rsk-remove { display:flex; align-items:center; justify-content:center; width:38px; height:50px; padding:0; color:var(--rsk-dim);
  background:none; border:none; cursor:pointer; }
.rsk-remove svg { width:16px; height:16px; }
.rsk-remove:hover:not([disabled]) { color:#fecaca; }
.rsk-remove[disabled] { opacity:.5; cursor:default; }
.rsk-pick { display:flex; align-items:center; gap:7px; width:100%; min-width:0; height:50px; padding:0 8px 0 0; box-sizing:border-box; overflow:hidden; border-radius:6px;
  color:var(--rsk-text); background:var(--rsk-control); border:1px solid rgba(255,255,255,.06); cursor:pointer; text-align:left; }
.rsk-pick:hover:not([disabled]) { background:var(--rsk-hover); }
.rsk-pick[disabled] { opacity:.6; cursor:default; }
.rsk-pick.rsk-empty .rsk-name { color:var(--rsk-dim); font-weight:500; }
.rsk-pick.rsk-missing { border-color:rgba(252,211,77,.35); }
.rsk-text { display:grid; min-width:0; flex:1; line-height:1.2; }
.rsk-name, .rsk-sub { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.rsk-sub { color:var(--rsk-dim); font-size:10.5px; font-weight:500; }
.rsk-caret { width:14px; height:14px; color:var(--rsk-dim); flex:none; }
.rsk-icon { width:48px; height:48px; flex:none; overflow:hidden; display:flex; align-items:center;
  justify-content:center; color:var(--rsk-dim); font-size:12px; }
.rsk-icon canvas { width:100%; height:100%; display:block; }
.rsk-add { width:100%; height:50px; padding:0 10px; border-radius:6px; border:1px dashed rgba(255,255,255,.16); background:none; color:var(--rsk-dim);
  text-align:left; cursor:pointer; }
.rsk-add:hover:not([disabled]) { color:var(--rsk-text); border-color:rgba(255,255,255,.25); background:var(--rsk-line); }
.rsk-add[disabled] { opacity:.5; cursor:default; }
.rsk-note { color:var(--rsk-dim); font-weight:450; white-space:normal; max-width:440px; }
.rsk-note button { margin-left:6px; padding:2px 8px; border-radius:5px; border:1px solid rgba(255,255,255,.1); background:var(--rsk-control);
  color:var(--rsk-text); cursor:pointer; font:inherit; }
.rsk-error { color:#fca5a5; }

.rsk-list, .rsk-viewer { --rsk-dim:#8d909b; --rsk-text:#e7e8ec; position:absolute; z-index:2147483000; box-sizing:border-box; border-radius:8px;
  background:#1c1d22; border:1px solid #2f3138; color:var(--rsk-text); box-shadow:0 10px 28px rgba(0,0,0,.55);
  font-family:Inter,sans-serif; font-weight:600; font-size:12px; line-height:1.35; color-scheme:dark; }
.rsk-list *, .rsk-viewer * { box-sizing:border-box; }
.rsk-list { display:flex; flex-direction:column; overflow:hidden; }
.rsk-search { margin:6px; padding:6px 8px; border-radius:6px; border:1px solid rgba(255,255,255,.08); background:#2b2d34; color:var(--rsk-text);
  font:inherit; font-weight:500; outline:none; }
.rsk-search:focus { border-color:#7cc4ff; }
.rsk-options { overflow-y:auto; padding:0 4px 4px; }
.rsk-options::-webkit-scrollbar { width:6px; } .rsk-options::-webkit-scrollbar-thumb { background:#2f3138; border-radius:3px; }
.rsk-option { display:flex; align-items:center; gap:8px; padding:0 6px 0 0; border-radius:6px; overflow:hidden; cursor:pointer; }
.rsk-option.rsk-active { background:#34363e; }
.rsk-option.rsk-chosen .rsk-name { color:#7cc4ff; }
.rsk-option.rsk-off { opacity:.45; cursor:default; }
.rsk-option.rsk-custom { padding-left:20px; }
.rsk-nothing { padding:10px; color:var(--rsk-dim); font-weight:450; }

.rsk-viewer { width:280px; display:grid; grid-template-rows:1fr auto; }
.rsk-viewer[hidden] { display:none; }
/* the pointer to the hovered row (--rsk-at: its height in the pane) */
.rsk-viewer::before { content:''; position:absolute; top:calc(var(--rsk-at, 40px) - 7px); width:12px; height:12px; background:#1c1d22;
  border:1px solid #2f3138; transform:rotate(45deg); }
.rsk-viewer.rsk-right::before { left:-7px; border-top:0; border-right:0; }
.rsk-viewer.rsk-left::before { right:-7px; border-bottom:0; border-left:0; }
.rsk-viewer.rsk-free::before { display:none; }
.rsk-stage { position:relative; min-height:0; overflow:hidden; border-radius:8px 8px 0 0; background:radial-gradient(ellipse at 50% 35%,#2a2d36,#15161a 75%); cursor:grab; }
.rsk-stage.rsk-grabbing { cursor:grabbing; }
.rsk-stage canvas { position:absolute; inset:0; width:100%; height:100%; display:block; }
.rsk-status { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:6px; padding:18px;
  color:var(--rsk-text); font-weight:500; font-size:12px; text-align:center; pointer-events:none; text-shadow:0 1px 2px #000; }
.rsk-status:empty { display:none; }
.rsk-status small { color:var(--rsk-dim); font-size:11px; font-weight:450; }
.rsk-status .rsk-bar { width:70%; height:3px; border-radius:2px; background:rgba(255,255,255,.1); overflow:hidden; }
.rsk-status .rsk-bar span { display:block; height:100%; background:#7cc4ff; transition:width .3s; }
.rsk-hint { position:absolute; left:0; right:0; bottom:6px; color:var(--rsk-dim); font-size:10.5px; font-weight:450; text-align:center; pointer-events:none; }
.rsk-viewer-foot { padding:8px; display:flex; gap:6px; }
.rsk-delete { flex:none; padding:8px 10px; border-radius:6px; border:1px solid rgba(248,113,113,.45); background:rgba(220,38,38,.22); color:#fecaca;
  cursor:pointer; font:inherit; white-space:nowrap; }
.rsk-delete:hover:not([disabled]) { background:rgba(220,38,38,.38); color:#fff; }
.rsk-delete[disabled] { opacity:.5; cursor:default; }
.rsk-delete[hidden], .rsk-blender[hidden] { display:none; }
.rsk-option.rsk-custom.rsk-off { opacity:.8; }
.rsk-blender { flex:1; min-width:0; padding:8px 10px; border-radius:6px; border:1px solid rgba(255,255,255,.08); background:#2b2d34; color:var(--rsk-text); cursor:pointer;
  font:inherit; white-space:nowrap; }
.rsk-blender:hover:not([disabled]) { background:#34363e; }
.rsk-blender[disabled] { opacity:.5; cursor:default; }
`;
  const CARET = '<svg class="rsk-caret" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m7 10l5 5l5-5"/></svg>';
  const WARDROBE = 'The Starborn is dressed from the in-game wardrobe, so a reskin cannot change their outfit (it is skipped). Change it in the wardrobe instead.';
  const CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2" d="m7 7l10 10M17 7L7 17"/></svg>';

  // The launcher's own area (.app-container, which clips what leaves it): the lists and the
  // preview are placed inside it, in its own (unscaled) pixels.
  function frame() {
    const host = document.querySelector('.app-container') || document.body;
    const r = host.getBoundingClientRect();
    const w = host.offsetWidth || r.width || window.innerWidth;
    const h = host.offsetHeight || r.height || window.innerHeight;
    const sx = r.width / w || 1;
    const sy = r.height / h || 1;
    const vw = Math.min(w, (window.innerWidth - r.left) / sx);
    const vh = Math.min(h, (window.innerHeight - r.top) / sy);
    const local = (b) => ({ left: (b.left - r.left) / sx, top: (b.top - r.top) / sy, right: (b.right - r.left) / sx, bottom: (b.bottom - r.top) / sy, width: b.width / sx, height: b.height / sy });
    return { host, w: vw, h: vh, local };
  }
  const MARGIN = 8;

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const style = el('style');
  style.textContent = CSS;
  (document.head || document.documentElement).appendChild(style);

  // ------------------------------------------------------------------ data from the game (reskinner.js)

  const S = {
    call: null, // the mod's calls (the latest field's)
    studio: null, // { found, version } | { found: false }
    rows: null, // the catalog's appearances
    byVariant: new Map(),
    language: null, // the game text language of the names in `rows`
    shownLanguage: undefined, // the language the launcher's settings name (its status)
    reload: false, // load again once the current load is done
    unpacked: false, // every outfit's model is unpacked (Edit in Blender copies one)
    needBlender: false, // no Blender was found: Locate Blender… is offered
    loading: false,
    refreshed: false,
    error: '',
    icons: new Map(), // character id -> ImageBitmap | null
    iconsAsked: false,
    drafts: [], // rows being made: { character?, outfit? }
    fields: new Set(), // draw functions of the fields on screen
    reopen: null, // the key of a list to open again once the lists are redrawn (after a delete)
    select: null, // { key, outfit }: choose this custom outfit in that row once its edit is saved
  };

  // A field is handed to the popup before the popup puts it on the page; one that was on the page
  // and left it (the popup redrew its sections) is forgotten.
  const redraw = () => {
    for (const f of [...S.fields]) {
      if (f.root.isConnected) f.seen = true;
      else if (f.seen || Date.now() - f.made > 10000) {
        S.fields.delete(f);
        continue;
      }
      f.draw();
    }
  };

  async function load(refresh) {
    if (S.loading) {
      S.reload = true;
      return;
    }
    S.loading = true;
    S.reload = false;
    S.error = '';
    redraw();
    try {
      const c = await S.call('catalog', { refresh: Boolean(refresh) });
      S.studio = { found: true };
      S.rows = c.appearances || [];
      S.language = c.language || null;
      S.byVariant = new Map(S.rows.map((r) => [r.variant, r]));
    } catch (e) {
      S.error = cleanError(e);
    }
    S.loading = false;
    redraw();
    if (S.rows && !S.iconsAsked) loadIcons();
    if (S.reload) load(true);
  }

  // The names follow the game text language: when Apply changes (or the launcher) changes it,
  // or a build that downloaded its translation ends, the lists are read again.
  let wasBusy = false;
  if (window.lukMods && typeof window.lukMods.onStatus === 'function') {
    window.lukMods.onStatus((s) => {
      const loc = s && Array.isArray(s.mods) ? s.mods.find((m) => m.id === 'localization') : null;
      const setting = loc && (loc.settings || []).find((x) => x.key === 'language');
      const language = (setting && setting.value) || 'ja';
      const changed = language !== S.shownLanguage;
      const built = wasBusy && !(s && s.busy);
      S.shownLanguage = language;
      wasBusy = Boolean(s && s.busy);
      if (S.rows && (changed || built) && language !== S.language) load(true);
    });
  }

  const cleanError = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  async function loadIcons() {
    S.iconsAsked = true;
    const ids = [...new Set(S.rows.map((r) => r.id))];
    try {
      const got = await S.call('icons', ids);
      for (const [id, bytes] of Object.entries(got || {})) {
        S.icons.set(id, bytes ? await createImageBitmap(new Blob([bytes], { type: 'image/png' })).catch(() => null) : null);
      }
      redraw();
    } catch {}
  }

  /** A character icon (letter until the picture is there). */
  function icon(row, size = 48) {
    const box = el('span', 'rsk-icon');
    const bitmap = row && S.icons.get(row.id);
    if (bitmap) {
      const c = el('canvas');
      const px = Math.round(size * (window.devicePixelRatio || 1));
      c.width = px;
      c.height = px;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      const k = Math.min(px / bitmap.width, px / bitmap.height);
      g.drawImage(bitmap, (px - bitmap.width * k) / 2, (px - bitmap.height * k) / 2, bitmap.width * k, bitmap.height * k);
      box.appendChild(c);
    } else {
      box.textContent = row ? (row.name || '?').trim().charAt(0).toUpperCase() : '';
    }
    return box;
  }

  // A list entry: the character's name, and the outfit on a second line. By name, the default
  // outfit first, so a character's outfits stay together.
  const cmp = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true });
  const byName = (a, b) => cmp(a.name, b.name) || (b.kind === 'default') - (a.kind === 'default') || cmp(a.sub || '', b.sub || '');
  const subOf = (r) => r.sub || (r.kind === 'default' ? 'Default outfit' : '');

  /** Outfits that can be replaced (those with a compatible replacement). */
  // the Starborn is listed but greyed out: the in-game wardrobe dresses them (catalog.js)
  const outfitSources = () => (S.rows || []).filter((r) => (r.targets && r.targets.length) || (r.wardrobe && r.kind === 'default')).sort(byName)
    .map((r) => ({ value: r.variant, row: r, name: r.name, sub: r.wardrobe ? `${subOf(r)} · change it in the in-game wardrobe` : subOf(r), label: r.label, off: !!r.wardrobe, title: r.wardrobe ? WARDROBE : '' }));

  /** Replace with: the outfit itself (no change), every compatible outfit, and their custom
   *  versions right below them ("Custom 1"). A custom version can be previewed, edited and
   *  deleted, and chosen once its edit is saved: its edits are then built into the game. */
  function outfitChoices(character) {
    const source = S.byVariant.get(character);
    if (!source) return [];
    const rows = [source, ...source.targets.map((v) => S.byVariant.get(v)).filter(Boolean)];
    const out = [];
    for (const r of rows.sort(byName)) {
      out.push({ value: `v:${r.variant}`, row: r, name: r.name, label: r.label, sub: r.variant === source.variant ? `${subOf(r)} · no change` : subOf(r) });
      // shown by position (Custom 1, 2, …), so deleting one renumbers the rest; the value keeps the
      // custom version's own number (its files, the saved reskins and builds stay valid)
      for (const [i, c] of [...(r.customs || [])].sort((a, b) => a.n - b.n).entries()) {
        const k = i + 1;
        // a custom version can be chosen once its edit is saved (Save edit): it is then built into the game
        const note = c.kept ? ' · unsaved work kept' : c.saved ? '' : ' · not saved yet';
        out.push({ value: `e:${r.variant}#${c.n}`, row: r, name: r.name, label: `${r.label} · Custom ${k}`, sub: `${subOf(r)} · Custom ${k}${note}`, custom: true, off: !c.saved, editStamp: c.stamp });
      }
    }
    return out;
  }

  const outfitLabel = (choice) => choice.label;

  // ------------------------------------------------------------------ the field

  window.lukModsFields = window.lukModsFields || {};
  window.lukModsFields.reskins = (ctx) => {
    S.call = ctx.call;
    const root = el('div', 'rsk');
    const f = { root, made: Date.now(), seen: false, draw: () => drawField(f, ctx) };
    S.fields.add(f);
    f.draw();
    if (!S.rows && !S.loading && !S.error) load(false);
    return root;
  };

  function drawField(f, ctx) {
    const { root } = f;
    const value = Array.isArray(ctx.value) ? ctx.value : [];
    const busy = ctx.busy;
    root.innerHTML = '';
    const ready = Boolean(S.studio && S.studio.found && S.rows);

    const head = el('div', 'rsk-head');
    head.append(el('span', '', 'Outfit'), el('span'), el('span', '', 'Replace with'), el('span'));
    root.appendChild(head);

    const usedBy = (except) => new Set([...value.map((r) => r.character), ...S.drafts.map((d) => d.character)].filter((c) => c && c !== except));
    const stageList = (list) => ctx.stage(list.map((r) => ({ character: r.character, outfit: r.outfit, from: r.from, to: r.to })));

    // saved (or staged) reskins, then rows being made
    const rows = [...value.map((r, i) => ({ ...r, index: i })), ...S.drafts.map((d, i) => ({ ...d, draft: i }))];
    for (const item of rows) {
      const line = el('div', 'rsk-row');
      const source = S.byVariant.get(item.character);
      const choices = item.character ? outfitChoices(item.character) : [];
      const chosen = choices.find((c) => c.value === item.outfit);

      const key = item.draft !== undefined ? `d${item.draft}` : `r${item.index}`;
      const characterPick = picker({
        key: `${key}:character`,
        disabled: busy || !ready,
        row: source,
        label: source ? source.name : item.from || (item.character ? item.character : 'Choose an outfit'),
        sub: source ? subOf(source) : '',
        empty: !item.character,
        missing: ready && item.character && (!source || source.wardrobe),
        why: source && source.wardrobe ? WARDROBE : '',
        choices: () => {
          const used = usedBy(item.character);
          return outfitSources().map((c) => (c.off ? c : { ...c, off: used.has(c.value), sub: used.has(c.value) ? `${c.sub} · already replaced` : c.sub }));
        },
        current: item.character,
        onPick: (c) => {
          const next = { character: c.value, from: c.label };
          const keep = item.outfit && outfitChoices(c.value).find((o) => o.value === item.outfit);
          if (item.draft !== undefined) {
            S.drafts[item.draft] = keep ? { ...next, outfit: item.outfit, to: item.to } : next;
            finishDraft(item.draft);
          } else if (keep) {
            stageList(value.map((r, i) => (i === item.index ? { ...r, ...next } : r)));
          } else {
            S.drafts.push(next);
            stageList(value.filter((_, i) => i !== item.index));
          }
          redraw();
        },
      });

      const outfitPick = picker({
        key: `${key}:outfit`,
        disabled: busy || !ready || !item.character,
        row: chosen ? chosen.row : null,
        label: chosen ? chosen.name : item.outfit ? item.to || item.outfit : 'Choose an outfit',
        sub: chosen ? chosen.sub : '',
        empty: !item.outfit,
        missing: ready && item.outfit && !chosen,
        choices: () => choices,
        current: item.outfit,
        preview: true,
        onPick: (c) => {
          const next = { outfit: c.value, to: outfitLabel(c) };
          if (item.draft !== undefined) {
            S.drafts[item.draft] = { ...S.drafts[item.draft], ...next };
            finishDraft(item.draft);
          } else {
            stageList(value.map((r, i) => (i === item.index ? { ...r, ...next } : r)));
          }
          redraw();
        },
      });

      const remove = el('button', 'rsk-remove');
      remove.innerHTML = CROSS;
      remove.title = 'Remove this reskin';
      remove.disabled = busy;
      remove.addEventListener('click', () => {
        if (item.draft !== undefined) {
          S.drafts.splice(item.draft, 1);
          redraw();
        } else {
          stageList(value.filter((_, i) => i !== item.index));
        }
      });
      line.append(characterPick, el('span', 'rsk-arrow', '→'), outfitPick, remove);
      root.appendChild(line);
    }

    // a finished draft becomes a staged reskin (built with Apply changes)
    function finishDraft(i) {
      const d = S.drafts[i];
      if (!d || !d.character || !d.outfit) return;
      S.drafts.splice(i, 1);
      stageList([...value, d]);
    }

    const addRow = el('div', 'rsk-add-row');
    const add = el('button', 'rsk-add', '+ Add outfit');
    add.disabled = busy || !ready;
    add.addEventListener('click', () => {
      S.drafts.push({});
      redraw();
    });
    addRow.appendChild(add);
    root.appendChild(addRow);

    // state of the lists
    const note = el('div', 'rsk-note');
    if (S.error) {
      note.appendChild(el('span', 'rsk-error', S.error));
      const again = el('button', '', 'Try again');
      again.addEventListener('click', () => load(!!S.rows));
      note.appendChild(again);
    } else if (S.loading && !S.rows) {
      note.textContent = 'Reading the characters from the game…';
    } else if (ready && value.some((r) => (S.byVariant.get(r.character) || {}).wardrobe)) {
      note.textContent = `${WARDROBE} Remove that reskin.`;
    } else if (ready && value.some((r) => !S.byVariant.get(r.character))) {
      note.textContent = 'A reskin names an outfit the game no longer has (it may have updated). Choose it again or remove it.';
    } else if (ready && !value.length && !S.drafts.length) {
      note.textContent = 'Skills, stats, voice and story stay with the original character. Hover an outfit to preview it.';
    }
    if (note.childNodes.length) root.appendChild(note);
  }

  // ------------------------------------------------------------------ the pickers

  let openList = null; // { box, close }

  function picker(o) {
    const btn = el('button', 'rsk-pick');
    if (o.empty) btn.classList.add('rsk-empty');
    if (o.missing) btn.classList.add('rsk-missing');
    btn.disabled = o.disabled;
    const text = el('span', 'rsk-text');
    text.appendChild(el('span', 'rsk-name', o.label));
    if (o.sub) text.appendChild(el('span', 'rsk-sub', o.sub));
    btn.append(icon(o.row), text);
    btn.insertAdjacentHTML('beforeend', CARET);
    btn.title = o.missing ? o.why || 'The game no longer has this outfit' : [o.label, o.sub].filter(Boolean).join(' · ');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (openList && openList.button === btn) return closeList();
      showList(btn, o);
    });
    // after the lists were read again: open this list again, or choose the custom outfit just saved
    if (o.key && (S.reopen === o.key || (S.select && S.select.key === o.key))) {
      setTimeout(() => {
        if (!btn.isConnected || S.loading) return; // the redraw after the lists are read acts on it
        if (S.select && S.select.key === o.key) {
          const c = o.choices().find((x) => x.value === S.select.outfit);
          if (c && !c.off) {
            S.select = null;
            if (c.value !== o.current) o.onPick(c);
          }
        }
        if (S.reopen === o.key && !btn.disabled) {
          S.reopen = null;
          showList(btn, o);
        }
      }, 0);
    }
    if (o.preview) {
      // the chosen outfit is previewed after a moment over the closed list
      let timer = 0;
      btn.addEventListener('mouseenter', () => {
        if (openList || !o.current) return;
        timer = setTimeout(() => {
          const c = o.choices().find((x) => x.value === o.current);
          if (c && !openList) Viewer.show(c, { button: btn, key: o.key });
        }, 450);
      });
      btn.addEventListener('mouseleave', () => {
        clearTimeout(timer);
        Viewer.leave();
      });
    }
    return btn;
  }

  function closeList() {
    if (!openList) return;
    const l = openList;
    openList = null;
    l.box.remove();
    document.removeEventListener('mousedown', l.outside, true);
    document.removeEventListener('keydown', l.keys, true);
    document.removeEventListener('scroll', l.scrolled, true);
    window.removeEventListener('resize', l.close);
    Viewer.leave();
  }

  function showList(btn, o) {
    closeList();
    const choices = o.choices();
    const box = el('div', 'rsk-list');
    const search = el('input', 'rsk-search');
    search.placeholder = 'Search';
    search.spellcheck = false;
    const list = el('div', 'rsk-options');
    box.append(search, list);
    box.addEventListener('click', (e) => e.stopPropagation()); // a click outside the popup closes it
    const f = frame();
    f.host.appendChild(box);

    // below the button when it fits, else above; always inside the launcher
    const r = f.local(btn.getBoundingClientRect());
    const width = Math.min(Math.max(r.width, 270), f.w - 2 * MARGIN);
    const below = f.h - r.bottom - 4 - MARGIN;
    const above = r.top - 4 - MARGIN;
    const down = below >= 220 || below >= above;
    const height = Math.max(120, Math.min(380, down ? below : above));
    box.style.width = `${width}px`;
    box.style.maxHeight = `${height}px`;
    box.style.left = `${Math.max(MARGIN, Math.min(r.left, f.w - width - MARGIN))}px`;
    // above: placed once its rows are in (see place() below)
    const place = () => {
      box.style.top = `${down ? r.bottom + 4 : Math.max(MARGIN, r.top - 4 - box.offsetHeight)}px`;
    };
    place();

    let shown = [];
    let active = -1;
    const items = [];
    const setActive = (i, scroll) => {
      if (items[active]) items[active].classList.remove('rsk-active');
      active = i;
      const node = items[i];
      if (!node) return;
      node.classList.add('rsk-active');
      if (scroll) node.scrollIntoView({ block: 'nearest' });
      if (o.preview) Viewer.show(shown[i], { list: box, row: node, key: o.key });
    };
    const pick = (c) => {
      if (!c || c.off) return;
      closeList();
      o.onPick(c);
    };
    const fill = () => {
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      shown = choices.filter((c) => words.every((w) => `${c.label} ${c.sub || ''}`.toLowerCase().includes(w)));
      list.innerHTML = '';
      items.length = 0;
      active = -1;
      shown.forEach((c, i) => {
        const row = el('div', 'rsk-option');
        if (c.off) row.classList.add('rsk-off');
        if (c.title) row.title = c.title;
        if (c.custom) row.classList.add('rsk-custom');
        if (c.value === o.current) row.classList.add('rsk-chosen');
        const text = el('span', 'rsk-text');
        text.appendChild(el('span', 'rsk-name', c.name || c.label));
        if (c.sub) text.appendChild(el('span', 'rsk-sub', c.sub));
        row.append(icon(c.row), text);
        row.addEventListener('mouseenter', () => setActive(i));
        row.addEventListener('mousedown', (e) => e.preventDefault()); // keep the search focused
        row.addEventListener('click', () => pick(c));
        items.push(row);
        list.appendChild(row);
      });
      if (!shown.length) list.appendChild(el('div', 'rsk-nothing', choices.length ? 'Nothing matches.' : 'No compatible outfits.'));
    };
    fill();
    place();
    const current = shown.findIndex((c) => c.value === o.current);
    if (current >= 0) items[current].scrollIntoView({ block: 'center' });
    search.addEventListener('input', () => {
      fill();
      if (!down) place();
    });
    box.addEventListener('mouseleave', () => Viewer.leave());

    const keys = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeList();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = shown.length;
        if (n) setActive(e.key === 'ArrowDown' ? (active + 1) % n : active <= 0 ? n - 1 : active - 1, true);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        pick(shown[active] || shown.find((c) => !c.off) || null);
      }
    };
    const outside = (e) => {
      if (box.contains(e.target) || btn.contains(e.target) || Viewer.contains(e.target)) return;
      closeList();
    };
    // the popup scrolled under the list: it no longer lines up with its button
    const scrolled = (e) => {
      if (e.target instanceof Node && (box.contains(e.target) || Viewer.contains(e.target))) return;
      closeList();
    };
    openList = { box, button: btn, key: o.key, close: closeList, keys, outside, scrolled };
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', keys, true);
    document.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', closeList);
    search.focus();
  }

  // ------------------------------------------------------------------ the 3D preview

  const Viewer = (() => {
    let panel = null;
    let parts = null; // the panel's elements
    let gl = null;
    let prog = null;
    let shown = null; // the choice on screen
    let shownKey = null; // the list (picker key) it was shown from
    let hideTimer = 0;
    let loadTimer = 0;
    let token = 0;
    let model = null; // the GPU model on screen
    const gpu = new Map(); // key -> GPU model (a few kept)
    const files = new Map(); // key -> Promise<parsed model>
    // facing the camera, still; drag turns it, middle-drag moves it (pan: share of the model's
    // height, up to PAN_LIMIT), double-click faces it front again
    const FRONT = { yaw: 0, pitch: 0.06, zoom: 1, panX: 0, panY: 0 };
    const PAN_LIMIT = 0.6;
    const view = { ...FRONT, spin: false, last: 0, perPixel: 0 };
    let raf = 0; // the requested animation frame

    function build() {
      panel = el('div', 'rsk-viewer');
      panel.hidden = true;
      const stage = el('div', 'rsk-stage');
      const canvas = el('canvas');
      const status = el('div', 'rsk-status');
      const hint = el('div', 'rsk-hint', 'Drag to turn · middle-drag to move · scroll to zoom · double-click to reset');
      stage.append(canvas, hint, status);
      const foot = el('div', 'rsk-viewer-foot');
      const blender = el('button', 'rsk-blender', 'Edit in Blender');
      const remove = el('button', 'rsk-delete', 'Delete custom outfit');
      remove.hidden = true;
      remove.title = 'Delete this custom outfit and its Blender file.';
      // in Edit in Blender's place while no Blender is found
      const locate = el('button', 'rsk-blender', 'Locate Blender…');
      locate.hidden = true;
      locate.title = 'Choose blender.exe (an installed, portable or unpacked Blender). It is remembered.';
      foot.append(blender, locate, remove);
      panel.append(stage, foot);
      parts = { stage, canvas, status, hint, blender, remove, locate };

      panel.addEventListener('click', (e) => e.stopPropagation()); // a click outside the popup closes it
      panel.addEventListener('mouseenter', () => clearTimeout(hideTimer));
      panel.addEventListener('mouseleave', () => leave());
      blender.addEventListener('click', () => editInBlender());
      remove.addEventListener('click', () => deleteCustom());
      locate.addEventListener('click', () => locateBlender());

      // drag to turn, middle-drag to move, wheel to zoom
      let drag = null;
      stage.addEventListener('mousedown', (e) => {
        if (e.button === 1) e.preventDefault(); // no auto-scroll
      });
      stage.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.button !== 1) return;
        drag = { x: e.clientX, y: e.clientY, yaw: view.yaw, pitch: view.pitch, pan: e.button === 1, panX: view.panX, panY: view.panY };
        view.spin = false;
        stage.setPointerCapture(e.pointerId);
        stage.classList.add('rsk-grabbing');
      });
      stage.addEventListener('pointermove', (e) => {
        if (!drag) return;
        if (drag.pan) {
          // the model follows the pointer
          const limit = (v) => Math.max(-PAN_LIMIT, Math.min(PAN_LIMIT, v));
          view.panX = limit(drag.panX - (e.clientX - drag.x) * view.perPixel);
          view.panY = limit(drag.panY + (e.clientY - drag.y) * view.perPixel);
        } else {
          view.yaw = drag.yaw - (e.clientX - drag.x) * 0.01; // the camera orbits: the model turns with the drag
          view.pitch = Math.max(-1.2, Math.min(1.2, drag.pitch + (e.clientY - drag.y) * 0.008));
        }
        kick();
      });
      const up = () => {
        drag = null;
        stage.classList.remove('rsk-grabbing');
      };
      stage.addEventListener('pointerup', up);
      stage.addEventListener('pointercancel', up);
      stage.addEventListener('dblclick', () => {
        Object.assign(view, FRONT);
        kick();
      });
      stage.addEventListener('wheel', (e) => {
        e.preventDefault();
        view.zoom = Math.max(0.25, Math.min(2.5, view.zoom * Math.exp(e.deltaY * 0.0012)));
        kick();
      }, { passive: false });

      gl = canvas.getContext('webgl2', { antialias: true, premultipliedAlpha: false });
      try {
        if (gl) prog = program(gl);
      } catch {
        gl = null;
      }
    }

    /**
     * Beside the open list (as tall as it, pointing at the hovered row), or beside the closed
     * button; right when it fits, else left; always inside the launcher.
     */
    function place(anchor) {
      const f = frame();
      if (panel.parentNode !== f.host) f.host.appendChild(panel);
      const W = Math.min(280, f.w - 2 * MARGIN);
      const a = f.local((anchor.list || anchor.button).getBoundingClientRect());
      const H = Math.max(240, Math.min(f.h - 2 * MARGIN, anchor.list ? Math.max(a.height, 300) : 380));
      const gap = 10;
      let side = 'rsk-right';
      let left = a.right + gap;
      if (left + W > f.w - MARGIN) {
        left = a.left - gap - W;
        side = 'rsk-left';
        if (left < MARGIN) {
          left = f.w - MARGIN - W; // no room on either side: over the list's edge
          side = 'rsk-free';
        }
      }
      const top = Math.max(MARGIN, Math.min(a.top, f.h - MARGIN - H));
      panel.className = `rsk-viewer ${side}`;
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      panel.style.width = `${W}px`;
      panel.style.height = `${H}px`;
      const row = anchor.row ? f.local(anchor.row.getBoundingClientRect()) : a;
      const at = Math.max(16, Math.min(H - 60, row.top + row.height / 2 - top));
      panel.style.setProperty('--rsk-at', `${at}px`);
    }

    /** The centered message over the stage: [main line, smaller line, progress 0..1]. */
    function status(text, small, progress) {
      const s = parts.status;
      s.innerHTML = '';
      parts.hint.hidden = Boolean(text);
      if (!text) return;
      s.appendChild(el('div', '', text));
      if (small) s.appendChild(el('small', '', small));
      if (progress !== undefined) {
        const bar = el('div', 'rsk-bar');
        const fill = el('span');
        fill.style.width = `${Math.round(progress * 100)}%`;
        bar.appendChild(fill);
        s.appendChild(bar);
      }
    }

    // While a model is not there yet: what the launcher is doing (indexing the game's files the
    // first time per game version; otherwise exporting this one outfit).
    let polling = 0;
    function watchUnpacking(t) {
      clearInterval(polling);
      const tick = async () => {
        if (t !== token) return clearInterval(polling);
        let u = null;
        try {
          u = await S.call('unpacking');
        } catch {}
        if (t !== token || model) return; // the model came while this tick waited
        if (u && u.phase === 'index') status('Getting the game’s files ready for previews…', 'This only happens the first time. Later previews open quickly.');
        else status('Loading…');
      };
      tick();
      polling = setInterval(tick, 700);
    }

    /** Show a choice: its model loads after a short hover (each new outfit is read from the game once). */
    function show(choice, anchor) {
      if (!choice) return;
      if (!panel) build();
      clearTimeout(hideTimer);
      panel.hidden = false;
      place(anchor);
      shownKey = (anchor && anchor.key) || shownKey;
      if (shown && shown.value === choice.value && shown.editStamp === choice.editStamp) return;
      shown = choice;
      working = false;
      const t = ++token;
      model = null;
      buttons();
      watchReady();
      clearTimeout(loadTimer);
      clearInterval(polling);
      if (!gl) {
        status('3D preview is not available on this computer (no WebGL 2).');
        return;
      }
      const key = `${choice.value}|${choice.editStamp || ''}`;
      if (gpu.has(key)) {
        use(gpu.get(key), key);
        return;
      }
      status('');
      kick();
      loadTimer = setTimeout(() => {
        if (t !== token) return;
        status('Loading…');
        // not back at once: the launcher is unpacking (the first time), say so
        const slow = setTimeout(() => t === token && watchUnpacking(t), 400);
        if (!files.has(key)) {
          const p = S.call('model', choice.value, choice.editStamp || '').then((bytes) => parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
          p.catch(() => files.delete(key));
          files.set(key, p);
        }
        files
          .get(key)
          .then(async (parsed) => {
            const m = gpu.get(key) || (await upload(gl, parsed));
            remember(key, m);
            if (t === token) use(m, key);
          })
          .catch((e) => {
            if (t === token) status('No preview', cleanError(e));
          })
          .finally(() => {
            clearTimeout(slow);
            if (t === token) clearInterval(polling);
          });
      }, 220);
    }

    function use(m, key) {
      model = m;
      Object.assign(view, FRONT);
      status('');
      remember(key, m);
      buttons(); // the outfit is unpacked: Edit in Blender can export it
      kick();
    }

    function remember(key, m) {
      gpu.delete(key);
      gpu.set(key, m);
      while (gpu.size > 4) {
        const [oldKey, old] = gpu.entries().next().value;
        gpu.delete(oldKey);
        if (old !== model) release(gl, old);
      }
    }

    function leave() {
      clearTimeout(hideTimer);
      if (!panel || panel.hidden) return;
      hideTimer = setTimeout(() => {
        if (panel.matches(':hover') || (openList && openList.box.matches(':hover'))) return;
        hide();
      }, 300);
    }

    function hide() {
      if (!panel) return;
      panel.hidden = true;
      shown = null;
      model = null;
      token++;
      clearTimeout(loadTimer);
      clearTimeout(readyTimer);
      clearInterval(polling);
    }

    // Edit in Blender exports the shown outfit from the game: it waits until the game's files are
    // indexed and the outfit's preview has been unpacked (shown).
    let working = false; // a Blender or delete call is running
    let readyTimer = 0;
    function buttons() {
      if (!parts) return;
      const custom = Boolean(shown && shown.custom);
      const unpacked = S.unpacked && Boolean(model);
      parts.blender.disabled = working || !unpacked;
      parts.blender.title = !unpacked
        ? 'Available once this outfit is unpacked from the game (its preview is shown).'
        : custom
          ? 'Open this custom outfit in Blender. Saving in Blender (Ctrl+S) updates it.'
          : 'Make a custom copy of this outfit and open it in Blender. Saving in Blender (Ctrl+S) updates the copy.';
      parts.remove.hidden = !custom;
      parts.remove.disabled = working;
      parts.blender.hidden = Boolean(S.needBlender);
      parts.locate.hidden = !S.needBlender;
      parts.locate.disabled = working;
    }
    function watchReady() {
      clearTimeout(readyTimer);
      if (S.unpacked || !panel || panel.hidden) return;
      S.call('unpacking')
        .then((u) => {
          S.unpacked = Boolean(u && u.ready);
          buttons();
        })
        .catch(() => {})
        .finally(() => {
          if (!S.unpacked && panel && !panel.hidden) readyTimer = setTimeout(watchReady, 1000);
        });
    }

    // a save in Blender updates the custom version: read the lists again when the launcher is back in front
    let watchingFocus = false;
    function reloadOnFocus() {
      if (watchingFocus) return;
      watchingFocus = true;
      const again = () => {
        window.removeEventListener('focus', again);
        watchingFocus = false;
        load(true);
      };
      window.addEventListener('focus', again);
    }

    async function editInBlender() {
      if (!shown || working || !S.unpacked) return;
      const choice = shown;
      working = true;
      buttons();
      status(choice.custom ? 'Opening Blender…' : 'Making a custom copy and opening Blender…');
      try {
        const r = await S.call('edit', choice.value);
        S.needBlender = Boolean(r && r.needBlender);
        if (shown === choice) {
          status((r && r.message) || 'Blender opened.');
          if (!S.needBlender) setTimeout(() => shown === choice && model && status(''), 5000);
        }
        if (!S.needBlender) {
          // once the edit is saved, the row the outfit was opened from takes the custom version
          if (r && r.outfit && shownKey && /:outfit$/.test(shownKey)) S.select = { key: shownKey, outfit: r.outfit };
          if (!choice.custom) load(true); // the new custom version is listed under its outfit
          reloadOnFocus();
        }
      } catch (e) {
        if (shown === choice) status(cleanError(e));
      }
      working = false;
      if (shown === choice) buttons();
    }

    // Blender was not found: choose blender.exe (kept for later), then edit as asked
    async function locateBlender() {
      if (!shown || working) return;
      const choice = shown;
      working = true;
      buttons();
      try {
        const r = await S.call('locateBlender');
        working = false;
        if (r && !r.canceled) {
          S.needBlender = false;
          if (shown === choice) {
            status(r.message);
            buttons();
            editInBlender();
          }
          return;
        }
      } catch (e) {
        if (shown === choice) status(cleanError(e));
      }
      working = false;
      if (shown === choice) buttons();
    }

    async function deleteCustom() {
      if (!shown || !shown.custom || working) return;
      const choice = shown;
      if (!window.confirm(`Delete ${choice.label}? Its model and Blender file are removed. This cannot be undone.`)) return;
      working = true;
      buttons();
      try {
        await S.call('deleteCustom', choice.value);
        for (const k of [...files.keys()]) if (k.startsWith(`${choice.value}|`)) files.delete(k);
        // the list it was deleted from opens again with the outfit gone
        S.reopen = openList ? openList.key : null;
        if (S.select && S.select.outfit === choice.value) S.select = null;
        closeList();
        hide();
        load(true);
      } catch (e) {
        if (shown === choice) status(cleanError(e));
      }
      working = false;
      if (shown === choice) buttons();
    }

    // ---- drawing

    function kick() {
      if (!raf) raf = requestAnimationFrame(render);
    }

    function render(now) {
      raf = 0;
      if (!panel || panel.hidden || !gl) return;
      const canvas = parts.canvas;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(canvas.clientWidth * dpr);
      const h = Math.round(canvas.clientHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (!model) return;
      const dt = view.last ? Math.min(0.05, (now - view.last) / 1000) : 0;
      view.last = now;
      if (view.spin) view.yaw += dt * 0.5;
      drawModel(gl, prog, model, view, w / h);
      if (view.spin) kick();
      else view.last = 0;
    }

    return {
      show,
      leave,
      hide,
      contains: (node) => Boolean(panel && panel.contains(node)),
    };
  })();

  // ------------------------------------------------------------------ .glb reading

  const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
  const BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
  const NORMALIZED = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };

  /** A .glb as drawable parts, posed as exported (the bind pose), in world space:
   *  { parts: [{ positions, normals, uvs, indices, material }], images: [Blob], min, max } */
  function parseGlb(buffer) {
    const dv = new DataView(buffer);
    if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a .glb file');
    let json = null;
    let bin = null;
    for (let at = 12; at + 8 <= buffer.byteLength; ) {
      const len = dv.getUint32(at, true);
      const type = dv.getUint32(at + 4, true);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, at + 8, len)));
      else if (type === 0x004e4942) bin = { offset: at + 8, length: len };
      at += 8 + len;
    }
    if (!json || !bin) throw new Error('the model file is incomplete');

    const read = (index) => {
      const a = json.accessors[index];
      const n = SIZES[a.type];
      const out = new Float32Array(a.count * n);
      if (a.bufferView === undefined) return out;
      const bv = json.bufferViews[a.bufferView];
      const size = BYTES[a.componentType];
      const stride = bv.byteStride || size * n;
      const base = bin.offset + (bv.byteOffset || 0) + (a.byteOffset || 0);
      const norm = a.normalized ? NORMALIZED[a.componentType] : 0;
      const get = {
        5126: (o) => dv.getFloat32(o, true),
        5125: (o) => dv.getUint32(o, true),
        5123: (o) => dv.getUint16(o, true),
        5122: (o) => dv.getInt16(o, true),
        5121: (o) => dv.getUint8(o),
        5120: (o) => dv.getInt8(o),
      }[a.componentType];
      if (a.componentType === 5126 && stride === 4 * n && base % 4 === 0) {
        out.set(new Float32Array(buffer, base, a.count * n));
        return out;
      }
      for (let i = 0; i < a.count; i++) {
        for (let k = 0; k < n; k++) {
          const v = get(base + i * stride + k * size);
          out[i * n + k] = norm ? Math.max(v / norm, -1) : v;
        }
      }
      return out;
    };

    // node world matrices
    const nodes = json.nodes || [];
    const world = new Array(nodes.length);
    const local = (node) => (node.matrix ? Float32Array.from(node.matrix) : trs(node.translation || [0, 0, 0], node.rotation || [0, 0, 0, 1], node.scale || [1, 1, 1]));
    const visit = (i, parent) => {
      world[i] = parent ? mul(parent, local(nodes[i])) : local(nodes[i]);
      for (const c of nodes[i].children || []) visit(c, world[i]);
    };
    const children = new Set(nodes.flatMap((n) => n.children || []));
    const roots = json.scenes && json.scenes.length ? json.scenes[json.scene || 0].nodes : nodes.map((_, i) => i).filter((i) => !children.has(i));
    for (const i of roots) visit(i, null);
    for (let i = 0; i < nodes.length; i++) if (!world[i]) visit(i, null);

    const images = (json.images || []).map((img) => {
      if (img.bufferView === undefined) return null;
      const bv = json.bufferViews[img.bufferView];
      return new Blob([new Uint8Array(buffer, bin.offset + (bv.byteOffset || 0), bv.byteLength)], { type: img.mimeType || 'image/png' });
    });
    const materialOf = (index) => {
      const m = (json.materials || [])[index] || {};
      const pbr = m.pbrMetallicRoughness || {};
      const tex = pbr.baseColorTexture && (json.textures || [])[pbr.baseColorTexture.index];
      return {
        color: pbr.baseColorFactor || [1, 1, 1, 1],
        image: tex && tex.source !== undefined ? tex.source : -1,
        cutoff: m.alphaMode === 'MASK' ? (m.alphaCutoff === undefined ? 0.5 : m.alphaCutoff) : m.alphaMode === 'BLEND' ? 0.02 : -1,
        blend: m.alphaMode === 'BLEND',
        shade: (m.extras && m.extras.shade) || SHADE, // the toon shadow tone
      };
    };

    const parts = [];
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const cache = new Map(); // accessor -> array (meshes share attributes between primitives)
    const once = (i) => (cache.has(i) ? cache.get(i) : cache.set(i, read(i)).get(i));
    nodes.forEach((node, ni) => {
      if (node.mesh === undefined) return;
      const mesh = json.meshes[node.mesh];
      let joints = null;
      if (node.skin !== undefined) {
        const skin = json.skins[node.skin];
        const ibm = skin.inverseBindMatrices !== undefined ? read(skin.inverseBindMatrices) : null;
        joints = skin.joints.map((j, k) => mul(world[j], ibm ? ibm.subarray(k * 16, k * 16 + 16) : identity()));
      }
      const posed = new Map(); // positions accessor -> [positions, normals] after skinning
      for (const prim of mesh.primitives) {
        if (prim.mode !== undefined && prim.mode !== 4) continue;
        const at = prim.attributes;
        if (at.POSITION === undefined) continue;
        const key = `${at.POSITION}/${at.NORMAL}/${at.JOINTS_0}/${at.WEIGHTS_0}`;
        if (!posed.has(key)) {
          const src = once(at.POSITION);
          const nrm = at.NORMAL !== undefined ? once(at.NORMAL) : null;
          const sets = joints && at.JOINTS_0 !== undefined && at.WEIGHTS_0 !== undefined
            ? [[once(at.JOINTS_0), once(at.WEIGHTS_0)], ...(at.JOINTS_1 !== undefined && at.WEIGHTS_1 !== undefined ? [[once(at.JOINTS_1), once(at.WEIGHTS_1)]] : [])]
            : null;
          posed.set(key, pose(src, nrm, world[ni], joints, sets));
        }
        const [positions, normals] = posed.get(key);
        for (let i = 0; i < positions.length; i += 3) {
          for (let k = 0; k < 3; k++) {
            const v = positions[i + k];
            if (v < min[k]) min[k] = v;
            if (v > max[k]) max[k] = v;
          }
        }
        const count = positions.length / 3;
        let indices;
        if (prim.indices !== undefined) indices = Uint32Array.from(once(prim.indices));
        else indices = Uint32Array.from({ length: count }, (_, i) => i);
        parts.push({ positions, normals, uvs: at.TEXCOORD_0 !== undefined ? once(at.TEXCOORD_0) : null, indices, material: materialOf(prim.material) });
      }
    });
    if (!parts.length) throw new Error('the model has no meshes');
    return { parts, images, min, max };
  }

  /** Positions and normals in world space: skinned with the joints' matrices (bind pose), else the node's. */
  function pose(src, nrm, nodeMatrix, joints, sets) {
    const count = src.length / 3;
    const p = new Float32Array(src.length);
    const n = new Float32Array(src.length);
    const m = new Float32Array(16);
    for (let i = 0; i < count; i++) {
      let mat = nodeMatrix;
      if (sets) {
        m.fill(0);
        let total = 0;
        for (const [J, W] of sets) {
          for (let k = 0; k < 4; k++) {
            const w = W[i * 4 + k];
            const jm = w > 0 && joints[J[i * 4 + k]];
            if (!jm) continue;
            total += w;
            for (let e = 0; e < 16; e++) m[e] += jm[e] * w;
          }
        }
        if (total > 0) {
          if (Math.abs(total - 1) > 1e-3) for (let e = 0; e < 16; e++) m[e] /= total;
          mat = m;
        }
      }
      const x = src[i * 3];
      const y = src[i * 3 + 1];
      const z = src[i * 3 + 2];
      p[i * 3] = mat[0] * x + mat[4] * y + mat[8] * z + mat[12];
      p[i * 3 + 1] = mat[1] * x + mat[5] * y + mat[9] * z + mat[13];
      p[i * 3 + 2] = mat[2] * x + mat[6] * y + mat[10] * z + mat[14];
      if (nrm) {
        const a = nrm[i * 3];
        const b = nrm[i * 3 + 1];
        const c = nrm[i * 3 + 2];
        const nx = mat[0] * a + mat[4] * b + mat[8] * c;
        const ny = mat[1] * a + mat[5] * b + mat[9] * c;
        const nz = mat[2] * a + mat[6] * b + mat[10] * c;
        const l = Math.hypot(nx, ny, nz) || 1;
        n[i * 3] = nx / l;
        n[i * 3 + 1] = ny / l;
        n[i * 3 + 2] = nz / l;
      } else {
        n[i * 3 + 1] = 1;
      }
    }
    return [p, n];
  }

  // ------------------------------------------------------------------ matrices (column-major)

  const identity = () => Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  function mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }

  function trs([tx, ty, tz], [x, y, z, w], [sx, sy, sz]) {
    return Float32Array.from([
      (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
      2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
      2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
      tx, ty, tz, 1,
    ]);
  }

  function perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    const nf = 1 / (near - far);
    return Float32Array.from([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  }

  function lookAt(eye, target) {
    const z = norm3([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
    const x = norm3(cross([0, 1, 0], z));
    const y = cross(z, x);
    return Float32Array.from([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
  }
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm3 = (v) => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };

  // ------------------------------------------------------------------ WebGL 2

  const SHADE = [0.78, 0.74, 0.78]; // the shadow tone of a material with no shading ramp
  const VERTEX = `#version 300 es
in vec3 aPos; in vec3 aNormal; in vec2 aUv;
uniform mat4 uMvp;
out vec3 vNormal; out vec2 vUv;
void main() { vNormal = aNormal; vUv = aUv; gl_Position = uMvp * vec4(aPos, 1.0); }`;
  const FRAGMENT = `#version 300 es
precision mediump float;
in vec3 vNormal; in vec2 vUv;
uniform sampler2D uTex; uniform vec4 uColor; uniform float uUseTex; uniform float uCutoff; uniform float uBlend; uniform vec3 uLight; uniform vec3 uShade;
out vec4 outColor;
void main() {
  vec4 c = uColor;
  if (uUseTex > 0.5) c *= texture(uTex, vUv);
  if (uCutoff >= 0.0 && c.a < uCutoff) discard;
  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  // toon shading as in the game: lit parts keep their colour, the rest take the ramp's shadow tone
  float lit = smoothstep(-0.05, 0.2, dot(n, uLight));
  vec3 light = mix(uShade, vec3(1.0), lit) * (0.94 + 0.06 * lit);
  // an opaque material's alpha is often a mask (not transparency): only BLEND keeps it
  outColor = vec4(c.rgb * light, uBlend > 0.5 ? c.a : 1.0);
}`;

  function program(gl) {
    const shader = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(p, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.bindAttribLocation(p, 1, 'aNormal');
    gl.bindAttribLocation(p, 2, 'aUv');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = (name) => gl.getUniformLocation(p, name);
    return { p, mvp: u('uMvp'), tex: u('uTex'), color: u('uColor'), useTex: u('uUseTex'), cutoff: u('uCutoff'), blend: u('uBlend'), light: u('uLight'), shade: u('uShade') };
  }

  /** Buffers and textures of a parsed model. */
  async function upload(gl, m) {
    const textures = await Promise.all(
      m.images.map(async (blob) => {
        if (!blob) return null;
        try {
          // not premultiplied: the game's colour maps keep masks in alpha, often 0
          const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
          const t = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, t);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          bitmap.close();
          return t;
        } catch {
          return null;
        }
      }),
    );
    const draws = m.parts.map((part) => {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const buffers = [];
      const attr = (loc, data, size) => {
        const b = gl.createBuffer();
        buffers.push(b);
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      };
      attr(0, part.positions, 3);
      attr(1, part.normals, 3);
      if (part.uvs) attr(2, part.uvs, 2);
      else gl.vertexAttrib2f(2, 0, 0);
      const ib = gl.createBuffer();
      buffers.push(ib);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, part.indices, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      const mat = part.material;
      return { vao, buffers, count: part.indices.length, color: mat.color, texture: textures[mat.image] || null, cutoff: mat.cutoff, blend: mat.blend, shade: mat.shade };
    });
    draws.sort((a, b) => a.blend - b.blend); // see-through parts last
    const center = [0, 1, 2].map((k) => (m.min[k] + m.max[k]) / 2);
    const size = [0, 1, 2].map((k) => m.max[k] - m.min[k]);
    return { draws, textures: textures.filter(Boolean), center, size, height: size[1], radius: Math.hypot(...size) / 2 };
  }

  function release(gl, model) {
    if (!model) return;
    for (const d of model.draws) {
      gl.deleteVertexArray(d.vao);
      for (const b of d.buffers) gl.deleteBuffer(b);
    }
    for (const t of model.textures) gl.deleteTexture(t);
  }

  function drawModel(gl, prog, model, view, aspect) {
    const fov = 0.6;
    // framed from the front: its height or its width fills most of the view, whichever is tighter
    const [sx, sy, sz] = model.size;
    const fit = Math.max(sy / 2 / Math.tan(fov / 2), sx / 2 / (Math.tan(fov / 2) * aspect)) + sz / 2;
    const dist = fit * 1.08 * view.zoom;
    // the point looked at, moved in the view's plane by the pan (a share of the model's height)
    const c = model.center;
    const t = [c[0] + Math.cos(view.yaw) * view.panX * sy, c[1] + view.panY * sy, c[2] - Math.sin(view.yaw) * view.panX * sy];
    view.perPixel = (2 * dist * Math.tan(fov / 2)) / (gl.canvas.getBoundingClientRect().height || 1) / (sy || 1); // pointer px -> pan
    const eye = [t[0] + dist * Math.cos(view.pitch) * Math.sin(view.yaw), t[1] + dist * Math.sin(view.pitch), t[2] + dist * Math.cos(view.pitch) * Math.cos(view.yaw)];
    const mvp = mul(perspective(fov, aspect, dist / 100, dist * 10), lookAt(eye, t));
    const light = norm3([eye[0] - t[0] + model.radius * 0.6, eye[1] - t[1] + model.radius * 1.2, eye[2] - t[2]]);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE); // the game's cloth and hair are single-sided cards
    gl.useProgram(prog.p);
    gl.uniformMatrix4fv(prog.mvp, false, mvp);
    gl.uniform3fv(prog.light, light);
    gl.uniform1i(prog.tex, 0);
    gl.activeTexture(gl.TEXTURE0);
    for (const d of model.draws) {
      if (d.blend) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      } else {
        gl.disable(gl.BLEND);
      }
      gl.uniform4fv(prog.color, d.color);
      gl.uniform1f(prog.useTex, d.texture ? 1 : 0);
      gl.uniform1f(prog.cutoff, d.cutoff);
      gl.uniform1f(prog.blend, d.blend ? 1 : 0);
      gl.uniform3fv(prog.shade, d.shade);
      gl.bindTexture(gl.TEXTURE_2D, d.texture);
      gl.bindVertexArray(d.vao);
      gl.drawElements(gl.TRIANGLES, d.count, gl.UNSIGNED_INT, 0);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }
})();
