// The Mods button and popup inside the launcher window (runs in the page; injected by
// launcher-hooks.js).
//
// It adds:
//   - a button in the bottom-left corner, built from the launcher's own 公式サイトへ button
//     images (its baked-in text is covered and our label drawn on top). It says "Mods",
//     "Updates available" or "Restart to finish";
//   - a compact popup above it:
//       LUK.GG Mods — v0.5.0  (Up to date)                    (Discord) (GitHub) ×
//       ▸ General                                    Auto-update, auto-close
//       ▸ Game text language                                          English
//       ▸ Graphics                                                    No fade
//       (a status line, only for progress or problems)
//       [Discard changes] [Apply changes]
//     The pill in the header shows the update state and is the update button (check, install,
//     restart). Sections come from each mod's mod.json ("section", "order"); a collapsed section
//     shows its mods' brief state. Game-file settings are staged and built together with Apply
//     changes; the launcher preferences in General apply at once;
//   - a setting may be a matrix instead: a table of checkboxes (rows x cols; a cell is off
//     when unset), staged like everything else. Its `simple` list adds a Simple / Advanced
//     switch to the section heading: one checkbox per group, each covering every row of the
//     group's cols — the same value as the table;
//   - a mod's own setting type, drawn by the page script it lists in mod.json "page" (e.g. the
//     Reskinner's character / outfit lists); see customField();
//   - a line above the game version with each mod's short status (e.g. "Text: English").
// All actions go through window.lukMods (page-bridge.js).
(() => {
  if (window.__lukModsWindow) return;
  window.__lukModsWindow = true;
  const api = window.lukMods;
  if (!api) return;

  const CSS = `
.lukmods-launch { position:absolute; left:20px; bottom:48px; width:264px; height:72px; z-index:30; cursor:pointer; user-select:none; }
.lukmods-launch img { position:absolute; inset:0; width:264px; height:72px; pointer-events:none; }
.lukmods-launch .lukmods-frame-hover { display:none; }
.lukmods-launch:hover .lukmods-frame { display:none; }
.lukmods-launch:hover .lukmods-frame-hover { display:block; }
.lukmods-launch .lukmods-cover { position:absolute; left:46px; top:24px; width:174px; height:25px; background:#000;
  -webkit-mask-image:linear-gradient(90deg,transparent,#000 10px,#000 calc(100% - 10px),transparent); }
.lukmods-launch:hover .lukmods-cover { background:radial-gradient(ellipse 52% 80% at 50% 50%,rgb(32,98,214),rgb(8,30,86) 55%,#000 100%); }
.lukmods-launch .lukmods-sparkles { position:absolute; inset:0; width:264px; height:72px; pointer-events:none; mix-blend-mode:screen;
  -webkit-mask-image:radial-gradient(circle at 191px 17px,#000 11px,transparent 14px),radial-gradient(circle at 74px 56px,#000 11px,transparent 14px); }
.lukmods-launch .lukmods-label { position:absolute; left:46px; top:24px; width:174px; height:25px; display:flex; align-items:baseline; justify-content:center;
  font-family:Inter,sans-serif; line-height:25px; color:#fff; white-space:nowrap; text-shadow:0 0 6px rgba(120,190,255,.55); }
.lukmods-launch .lukmods-label-main { font-weight:600; font-size:16px; letter-spacing:.3px; }
.lukmods-launch.lukmods-notify .lukmods-label-main { font-size:14px; color:#c8f2ff; animation:lukmods-glow 1.8s ease-in-out infinite; }
@keyframes lukmods-glow { 0%,100% { text-shadow:0 0 6px rgba(120,190,255,.55) } 50% { text-shadow:0 0 12px rgba(127,240,253,1),0 0 3px #fff } }

.lukmods-popup { --surface:#1c1d22; --section:#22242a; --border:#2f3138; --line:rgba(255,255,255,.07); --text:#e7e8ec; --dim:#8d909b;
  --control:#2b2d34; --control-hover:#34363e; --accent:#7cc4ff; --raised:inset 0 1px 0 rgba(255,255,255,.05),0 1px 2px rgba(0,0,0,.35);
  position:absolute; left:28px; bottom:128px; width:max-content; min-width:380px; max-width:calc(100% - 56px); max-height:calc(100% - 170px);
  overflow:auto; z-index:40; box-sizing:border-box; border-radius:8px; background:var(--surface); border:1px solid var(--border); color:var(--text);
  box-shadow:0 8px 24px rgba(0,0,0,.45),0 1px 3px rgba(0,0,0,.4); font-family:Inter,sans-serif; font-weight:600; font-size:12px; line-height:1.35;
  color-scheme:dark; accent-color:var(--accent); }
.lukmods-popup[hidden] { display:none; }
.lukmods-popup *, .lukmods-popup *::before, .lukmods-popup *::after { box-sizing:border-box; }
.lukmods-popup::-webkit-scrollbar { width:6px; } .lukmods-popup::-webkit-scrollbar-thumb { background:var(--border); border-radius:3px; }
.lukmods-popup button, .lukmods-popup input, .lukmods-popup select { font:inherit; }

/* a warning dialog for toggles that need an explicit opt-in (a setting's "confirm" in mod.json) */
.lukmods-overlay { position:fixed; inset:0; display:flex; align-items:center; justify-content:center; background:rgba(0,0,0,.55); z-index:60; }
.lukmods-dialog { width:min(320px, calc(100vw - 32px)); padding:14px; border-radius:8px; background:var(--section); border:1px solid var(--border); box-shadow:0 8px 24px rgba(0,0,0,.45); }
.lukmods-dialog-head { display:flex; align-items:center; gap:8px; color:#fbbf24; font-size:13px; }
.lukmods-warning { width:20px; height:20px; flex:none; }
.lukmods-dialog-text { margin:10px 0 0; color:var(--text); font-weight:500; line-height:1.5; white-space:pre-line; }
.lukmods-dialog-actions { display:flex; justify-content:flex-end; gap:8px; margin-top:14px; }

.lukmods-head { display:flex; align-items:center; gap:4px; padding:8px; color:var(--dim); }
.lukmods-head h1 { margin:0; padding:0 4px; font:inherit; color:inherit; white-space:nowrap; }
.lukmods-head h1 a { color:inherit; text-decoration:none; cursor:pointer; }
.lukmods-head h1 a:hover { color:var(--text); }
.lukmods-version { font-size:11px; }
.lukmods-pill { display:flex; align-items:center; margin:-4px 0; padding:3px 7px; border:0; border-radius:999px; background:none; color:var(--dim);
  font-size:11px !important; white-space:nowrap; cursor:pointer; }
.lukmods-pill:hover:not([disabled]) { color:var(--text); }
.lukmods-pill[disabled] { cursor:default; }
.lukmods-pill.lukmods-blue { background:rgba(59,130,246,.2); color:#93c5fd; }
.lukmods-pill.lukmods-blue:hover:not([disabled]) { background:rgba(59,130,246,.3); color:#bfdbfe; }
.lukmods-pill.lukmods-warn { color:#fcd34d; }
.lukmods-icon { display:flex; align-items:center; justify-content:center; width:24px; height:24px; margin:-4px 0; border-radius:6px; color:var(--dim); cursor:pointer; }
.lukmods-icon:hover { color:var(--text); background:var(--line); }
.lukmods-icon svg { width:20px; height:20px; }
.lukmods-icon.lukmods-first { margin-left:auto; }
.lukmods-icon.lukmods-unset { opacity:.4; cursor:default; }
.lukmods-icon.lukmods-unset:hover { color:var(--dim); background:none; }

.lukmods-body { display:grid; gap:8px; padding:0 8px; }
/* the status line and Apply/Discard stay in view at the bottom while the sections scroll */
.lukmods-bottom { position:sticky; bottom:0; display:grid; gap:8px; padding:8px 0; background:var(--surface); z-index:1; }
.lukmods-sections { display:grid; gap:8px; }
.lukmods-section { padding:10px; border-radius:8px; background:var(--section); border:1px solid var(--border); box-shadow:var(--raised); }
.lukmods-section > summary { display:flex; align-items:center; gap:4px; list-style:none; cursor:pointer; user-select:none; }
.lukmods-section > summary::-webkit-details-marker { display:none; }
.lukmods-section[open] > summary { margin-bottom:12px; }
.lukmods-chevron { width:16px; height:16px; color:var(--dim); }
.lukmods-section[open] .lukmods-chevron { transform:rotate(180deg); }
.lukmods-brief { margin-left:auto; padding-left:16px; color:var(--dim); font-size:11px; white-space:nowrap; }
.lukmods-section[data-section="Graphics"] .lukmods-brief { text-transform:capitalize; }
.lukmods-section[open] .lukmods-brief { display:none; }
.lukmods-mode { margin-left:auto; padding:2px 8px; border:0; border-radius:999px; background:none; color:var(--dim);
  font-size:11px !important; white-space:nowrap; cursor:pointer; }
.lukmods-mode:hover { color:var(--text); background:var(--line); }
.lukmods-section:not([open]) .lukmods-mode { display:none; }
.lukmods-fields { display:grid; gap:8px; }
/* a "dll" setting: tagged DLL, and greyed out while DLL injection (General) is off */
.lukmods-tag { padding:1px 6px; border-radius:999px; background:rgba(252,211,77,.14); color:#fcd34d; font-size:10px; line-height:14px; }
.lukmods-popup label.lukmods-locked { opacity:.45; cursor:default; }
.lukmods-field { display:flex; align-items:center; gap:12px; min-height:20px; }
.lukmods-field > .lukmods-field-label { flex:1; white-space:nowrap; }
.lukmods-options { display:flex; flex-wrap:wrap; gap:16px; }
.lukmods-popup label { display:flex; align-items:center; gap:6px; width:fit-content; cursor:pointer; white-space:nowrap; } /* only the text is clickable, not the empty row */
.lukmods-popup input { margin:0; cursor:pointer; }
.lukmods-popup input[disabled], .lukmods-popup select[disabled] { cursor:default; }
.lukmods-busy label { cursor:default; opacity:.6; }
.lukmods-select { min-width:120px; padding:4px 8px; border-radius:6px; color:var(--text); background:var(--control); border:1px solid rgba(255,255,255,.06); cursor:pointer; }
.lukmods-select:hover:not([disabled]) { background:var(--control-hover); }
.lukmods-range { display:flex; align-items:center; gap:10px; }
.lukmods-range input { width:150px; }
.lukmods-range output { min-width:52px; text-align:right; color:var(--dim); font-variant-numeric:tabular-nums; }
.lukmods-busy .lukmods-range, .lukmods-busy .lukmods-select { opacity:.6; }

.lukmods-matrix-block { display:grid; gap:6px; overflow-x:auto; }
.lukmods-matrix { width:100%; border-collapse:collapse; }
.lukmods-matrix th, .lukmods-matrix td { padding:3px 6px; text-align:center; font-weight:600; }
.lukmods-matrix thead th { font-weight:600; font-size:11px; line-height:1.25; color:var(--text); max-width:110px; }
.lukmods-matrix tbody th { text-align:left; white-space:nowrap; padding-right:8px; }
.lukmods-busy .lukmods-matrix-block { opacity:.6; }
.lukmods-actions { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:8px; }

.lukmods-btn { white-space:nowrap; padding:8px; border-radius:6px; cursor:pointer; color:var(--text); background:var(--control);
  border:1px solid rgba(255,255,255,.06); box-shadow:var(--raised); transition:background .12s,opacity .12s; }
.lukmods-section .lukmods-btn { padding:6px 8px; }
.lukmods-btn:hover:not([disabled]) { background:var(--control-hover); }
.lukmods-btn[disabled] { opacity:.4; cursor:default; }
.lukmods-btn.lukmods-danger { background:rgba(248,113,113,.1); color:#fecaca; border-color:rgba(248,113,113,.1); }
.lukmods-btn.lukmods-danger:hover:not([disabled]) { background:rgba(248,113,113,.18); }
.lukmods-btn.lukmods-primary { background:#fafafa; color:#000; border-color:#fafafa; }
.lukmods-btn.lukmods-primary:hover:not([disabled]) { background:#fff; }
.lukmods-footer { display:grid; grid-template-columns:1fr 1fr; gap:8px; }

.lukmods-note { display:grid; gap:4px; padding:0 2px; color:var(--dim); font-weight:450; }
.lukmods-note:empty { display:none; }
.lukmods-progress { height:3px; margin-top:5px; border-radius:2px; background:var(--line); overflow:hidden; }
.lukmods-progress span { display:block; height:100%; width:0; background:var(--accent); transition:width .2s; }
.lukmods-progress-text { margin-top:4px; font-size:12px; color:var(--dim); }
.lukmods-error-text { color:#fca5a5; }
.lukmods-warn-text { color:#fcd34d; }
.lukmods-badge.lukmods-working { animation:lukmods-breathe 1.4s ease-in-out infinite; }
.lukmods-badge.lukmods-failed { color:#ff9c9c !important; }
@keyframes lukmods-breathe { 0%,100% { opacity:1 } 50% { opacity:.45 } }
`;

  // Discord and GitHub marks, a close cross and a chevron (24x24, drawn in the current text colour).
  const ICONS = {
    discord:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.957 5.669a.06.06 0 0 0-.026-.023a16.5 16.5 0 0 0-4.069-1.262a.06.06 0 0 0-.065.031a11 11 0 0 0-.507 1.041a15.2 15.2 0 0 0-4.572 0a11 11 0 0 0-.515-1.041a.07.07 0 0 0-.066-.031a16.5 16.5 0 0 0-4.069 1.262a.1.1 0 0 0-.027.022a16.86 16.86 0 0 0-2.953 11.377a.07.07 0 0 0 .026.046a16.6 16.6 0 0 0 4.99 2.523a.06.06 0 0 0 .07-.023a12 12 0 0 0 1.029-1.661a.064.064 0 0 0-.028-.085h-.007a11 11 0 0 1-1.564-.747a.064.064 0 0 1-.023-.087l.016-.019q.159-.117.31-.242a.06.06 0 0 1 .065-.009a11.83 11.83 0 0 0 10.048 0a.06.06 0 0 1 .065.008q.152.126.311.243a.065.065 0 0 1 .013.09l-.018.016a10.3 10.3 0 0 1-1.561.742a.064.064 0 0 0-.037.083v.006a13 13 0 0 0 1.021 1.66a.06.06 0 0 0 .07.024a16.6 16.6 0 0 0 4.999-2.522a.07.07 0 0 0 .026-.046a16.76 16.76 0 0 0-2.952-11.376M8.686 14.774a1.92 1.92 0 0 1-1.799-2.014a1.91 1.91 0 0 1 1.799-2.015a1.9 1.9 0 0 1 1.8 2.015a1.91 1.91 0 0 1-1.8 2.014m6.644 0a1.92 1.92 0 0 1-1.799-2.014a1.91 1.91 0 0 1 1.799-2.015a1.9 1.9 0 0 1 1.8 2.015a1.906 1.906 0 0 1-1.8 2.014"/></svg>',
    github:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M12.026 2c-5.509 0-9.974 4.465-9.974 9.974c0 4.406 2.857 8.145 6.821 9.465c.499.09.679-.217.679-.481c0-.237-.008-.865-.011-1.696c-2.775.602-3.361-1.338-3.361-1.338c-.452-1.152-1.107-1.459-1.107-1.459c-.905-.619.069-.605.069-.605c1.002.07 1.527 1.028 1.527 1.028c.89 1.524 2.336 1.084 2.902.829c.091-.645.351-1.085.635-1.334c-2.214-.251-4.542-1.107-4.542-4.93c0-1.087.389-1.979 1.024-2.675c-.101-.253-.446-1.268.099-2.64c0 0 .837-.269 2.742 1.021a9.6 9.6 0 0 1 2.496-.336a9.6 9.6 0 0 1 2.496.336c1.906-1.291 2.742-1.021 2.742-1.021c.545 1.372.203 2.387.099 2.64c.64.696 1.024 1.587 1.024 2.675c0 3.833-2.33 4.675-4.552 4.922c.355.308.675.916.675 1.846c0 1.334-.012 2.41-.012 2.737c0 .267.178.577.687.479C19.146 20.115 22 16.379 22 11.974C22 6.465 17.535 2 12.026 2"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2" d="m8 8l4 4m0 0l4 4m-4-4l4-4m-4 4l-4 4"/></svg>',
    chevron: '<svg class="lukmods-chevron" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m7 10l5 5l5-5"/></svg>',
    warning:
      '<svg class="lukmods-warning" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M12 3.5 2.7 19.5h18.6z"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 9.5v5"/><circle cx="12" cy="17.2" r="1.1" fill="currentColor"/></svg>',
  };

  let status = null;

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  // ------------------------------------------------------------ the button

  function addButton() {
    if (document.querySelector('.lukmods-launch')) return;
    const app = document.querySelector('.app-container');
    const site = document.querySelector('.game-control-container .button-order-wrapper .control-btn');
    const siteHover = document.querySelector('.game-control-container .button-order-wrapper .control-btn-hover');
    if (!app || !site || !siteHover) return;
    if (!document.getElementById('lukmods-style')) {
      const style = el('style');
      style.id = 'lukmods-style';
      style.textContent = CSS;
      document.head.appendChild(style);
    }
    const b = el('div', 'lukmods-launch');
    b.setAttribute('role', 'button');
    const frame = el('img', 'lukmods-frame');
    frame.src = site.src;
    const frameHover = el('img', 'lukmods-frame-hover');
    frameHover.src = siteHover.src;
    frame.draggable = frameHover.draggable = false;
    // the sparkles of the frame stay on top of the cover
    const sparkles = el('div', 'lukmods-sparkles');
    const sp = el('img', 'lukmods-frame');
    sp.src = site.src;
    const spHover = el('img', 'lukmods-frame-hover');
    spHover.src = siteHover.src;
    sparkles.append(sp, spHover);
    const label = el('div', 'lukmods-label');
    label.append(el('span', 'lukmods-label-main', 'Mods'));
    b.append(frame, frameHover, el('div', 'lukmods-cover'), sparkles, label);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      toggle();
    });
    app.appendChild(b);
    renderButton();
  }

  /** The button only says Mods, Updates available or Restart to finish (progress is in the popup). */
  function renderButton() {
    const b = document.querySelector('.lukmods-launch');
    if (!b || !status) return;
    const text = status.needsRestart ? 'Restart to finish' : status.updates.count ? 'Updates available' : 'Mods';
    b.classList.toggle('lukmods-notify', text !== 'Mods');
    b.querySelector('.lukmods-label-main').textContent = text;
    b.title = text === 'Mods' ? 'LUK.GG Mods' : text;
  }

  // ------------------------------------------------------------ the popup

  let popup = null;

  function toggle(open) {
    if (!popup) buildPopup();
    const show = open === undefined ? popup.hidden : open;
    popup.hidden = !show;
    renderBadge();
    if (show) {
      renderPopup();
      // a fresh look for updates whenever the popup opens (it is cheap: nothing is downloaded)
      if (!status.busy) api.checkUpdates().then(setStatus, () => {});
    }
  }

  /** A header link: LUK.GG in the title, or the Discord / GitHub icon. */
  function siteLink(name, cls, content) {
    const a = el('a', `${cls} lukmods-site-link`);
    a.dataset.link = name;
    if (content.startsWith('<')) a.innerHTML = content;
    else a.textContent = content;
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (!a.classList.contains('lukmods-unset')) api.openLink(name);
    });
    return a;
  }

  function buildPopup() {
    popup = el('div', 'lukmods-popup');
    popup.hidden = true;
    popup.addEventListener('click', (e) => e.stopPropagation());

    // LUK.GG Mods — v0.5.0  (pill)                          (Discord) (GitHub) ×
    const head = el('header', 'lukmods-head');
    const title = el('h1');
    title.append(siteLink('website', '', 'LUK.GG'), ' Mods ', el('span', 'lukmods-version'));
    const pill = el('button', 'lukmods-pill');
    pill.addEventListener('click', () => pillAction && pillAction());
    const close = el('a', 'lukmods-icon');
    close.innerHTML = ICONS.close;
    close.title = 'Close';
    close.addEventListener('click', () => toggle(false));
    head.append(title, pill, siteLink('discord', 'lukmods-icon lukmods-first', ICONS.discord), siteLink('github', 'lukmods-icon', ICONS.github), close);

    const body = el('div', 'lukmods-body');
    const footer = el('div', 'lukmods-footer');
    const discard = el('button', 'lukmods-btn lukmods-discard', 'Discard changes');
    discard.addEventListener('click', () => {
      pending.clear();
      renderPopup(true);
    });
    const apply = el('button', 'lukmods-btn lukmods-primary lukmods-apply', 'Apply changes');
    apply.addEventListener('click', () => applyChanges());
    footer.append(discard, apply);
    const bottom = el('div', 'lukmods-bottom');
    bottom.append(el('div', 'lukmods-note'), footer);
    body.append(el('div', 'lukmods-sections'), bottom);
    popup.append(head, body);
    document.querySelector('.app-container').appendChild(popup);
    document.addEventListener('click', () => toggle(false));
    document.addEventListener('keydown', (e) => e.key === 'Escape' && toggle(false));
  }

  // ------------------------------------------------------------ update pill

  // Feedback for a check the user started: "Checking…" for at least a moment.
  let checking = false;
  let pillAction = null;

  async function checkNow() {
    if (checking) return;
    checking = true;
    renderPopup();
    const started = Date.now();
    let s = null;
    try {
      s = await api.checkUpdates();
    } catch {}
    await new Promise((r) => setTimeout(r, Math.max(0, 600 - (Date.now() - started))));
    checking = false;
    setStatus(s || (await api.getStatus()));
  }

  const ago = (iso) => {
    const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (!iso || !Number.isFinite(min)) return '';
    return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : `${Math.round(min / 60)} h ago`;
  };

  /** { text, cls, action, title } of the header pill. */
  function pillState(s) {
    const u = s.updates;
    if (s.needsRestart) return { text: 'Restart to finish', cls: 'lukmods-blue', action: () => api.restart(), title: 'Restart the launcher to load the updated mods.' };
    if (s.busy && s.activity === 'update') return { text: `Installing… ${Math.round((s.frac || 0) * 100)}%`, cls: 'lukmods-blue', action: null, title: '' };
    if (u.count) return { text: 'Update available', cls: 'lukmods-blue', action: s.busy ? null : () => run(() => api.applyUpdates()), title: 'Install the update.' };
    if (checking || u.checking) return { text: 'Checking…', cls: '', action: null, title: '' };
    if (u.error) return { text: "Couldn't check", cls: 'lukmods-warn', action: checkNow, title: `${u.error}\nClick to try again.` };
    const when = u.checked ? `Checked ${ago(u.checked)}. ` : '';
    return { text: 'Up to date', cls: '', action: checkNow, title: `${u.held ? `${u.held}\n` : ''}${when}Click to check again.` };
  }

  function renderPill(s) {
    const pill = popup.querySelector('.lukmods-pill');
    const p = pillState(s);
    pill.textContent = p.text;
    pill.className = `lukmods-pill ${p.cls}`;
    pill.title = p.title;
    pill.disabled = !p.action;
    pillAction = p.action;
  }

  // ------------------------------------------------------------ sections

  // Game-file settings the user changed but has not applied yet: "<mod>\0<key>" -> value.
  const pending = new Map();
  const pendingKey = (mod, setting) => `${mod.id}\0${setting.key}`;
  const shownValue = (mod, setting) => (pending.has(pendingKey(mod, setting)) ? pending.get(pendingKey(mod, setting)) : setting.value);
  let dragging = false; // a slider is held: redrawing now would drop it

  // Which sections are open; kept in the launcher's page storage when it allows it.
  // Before the user opens or closes a section, only these start open (first boot); the rest collapsed.
  const OPEN_KEY = 'lukmods-open-sections';
  const OPEN_FIRST = ['General'];
  let open = {};
  try {
    open = JSON.parse(localStorage.getItem(OPEN_KEY) || '{}') || {};
  } catch {}
  const saveOpen = () => {
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify(open));
    } catch {}
  };

  // Sections shown in their Advanced form (a mod's `simple` list folds the table behind it).
  const MODE_KEY = 'lukmods-advanced-sections';
  let advanced = new Set();
  try {
    advanced = new Set(JSON.parse(localStorage.getItem(MODE_KEY) || '[]') || []);
  } catch {}
  const saveAdvanced = () => {
    try {
      localStorage.setItem(MODE_KEY, JSON.stringify([...advanced]));
    } catch {}
  };

  // Values are compared as JSON: a custom setting's value may be a list or an object.
  const sameValue = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

  function stage(mod, setting, value) {
    const k = pendingKey(mod, setting);
    if (sameValue(value, setting.value)) pending.delete(k);
    else pending.set(k, value);
    renderPopup(true);
  }

  /**
   * A setting type a mod's page script registered (mod.json "page"):
   *   window.lukModsFields[type] = ({ mod, setting, value, busy, labelled, stage, call }) => element
   * `stage(value)` stages a new value (built with Apply changes like any other), `call(name, ...args)`
   * runs the mod's calls.<name> in the launcher.
   */
  const customField = (type) => {
    const f = window.lukModsFields && window.lukModsFields[type];
    return typeof f === 'function' ? f : null;
  };

  /** A warning dialog before a toggle that asks for an explicit opt-in. Not remembered. */
  function askConfirm(message, confirmLabel, onConfirm) {
    if (!popup) return;
    const overlay = el('div', 'lukmods-overlay');
    const dialog = el('div', 'lukmods-dialog');
    const head = el('div', 'lukmods-dialog-head');
    head.insertAdjacentHTML('beforeend', ICONS.warning);
    head.appendChild(el('span', '', 'Warning'));
    const text = el('p', 'lukmods-dialog-text', message);
    const actions = el('div', 'lukmods-dialog-actions');
    const cancel = el('button', 'lukmods-btn', 'Cancel');
    const confirm = el('button', 'lukmods-btn lukmods-primary', confirmLabel || 'Confirm');
    actions.append(cancel, confirm);
    dialog.append(head, text, actions);
    overlay.appendChild(dialog);
    // clicks stay inside the popup (which stops them), so the launcher's click-away does not fire
    const close = () => overlay.remove();
    cancel.addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    confirm.addEventListener('click', () => {
      close();
      onConfirm();
    });
    popup.appendChild(overlay);
    confirm.focus();
  }

  // DLL injection: mods/dll's "enabled" toggle (shown in General). Settings with "dll": true
  // run inside that DLL, so they are always listed but only usable while it is on.
  const DLL_REQUIRED = 'Requires DLL injection to be enabled in General settings';
  const dllSwitch = (s) => {
    const mod = s && s.mods.find((m) => m.id === 'dll');
    const setting = mod && mod.settings.find((x) => x.key === 'enabled');
    return setting ? { mod, setting } : null;
  };
  /** `shown`: the staged value (what the checkboxes show); otherwise the applied one (what the briefs describe). */
  const dllOn = (s, shown) => {
    const d = dllSwitch(s);
    return Boolean(d && (shown ? shownValue(d.mod, d.setting) : d.setting.value));
  };

  /** The control(s) of one setting. `labelled`: show its label (off when it is alone in its section,
   *  unless the setting has "labelled": true). */
  function fieldOf(mod, setting, labelled, busy) {
    const shown = shownValue(mod, setting);
    const label = setting.label || mod.name;
    const custom = customField(setting.type);
    if (custom) {
      try {
        return custom({ mod, setting, value: shown, busy, labelled, stage: (v) => stage(mod, setting, v), call: (name, ...a) => api.modCall(mod.id, name, ...a) });
      } catch (e) {
        return el('div', 'lukmods-error-text', `${mod.name}: ${e.message}`);
      }
    }
    if (setting.type === 'toggle') {
      const row = el('label', 'lukmods-field');
      const input = el('input');
      input.type = 'checkbox';
      input.checked = Boolean(shown);
      input.disabled = busy;
      input.addEventListener('change', () => {
        // a "confirm" toggle warns before it turns on; the acknowledgement is not kept, so
        // every off -> on change asks again (Cancel leaves it off)
        if (setting.confirm && input.checked) {
          input.checked = false;
          askConfirm(setting.confirm, setting.confirmLabel, () => stage(mod, setting, true));
          return;
        }
        stage(mod, setting, input.checked);
      });
      row.append(input, label);
      if (setting.hint) row.title = setting.hint;
      if (setting.dll) {
        row.appendChild(el('span', 'lukmods-tag', 'DLL'));
        if (!dllOn(status, true)) {
          input.disabled = true;
          row.classList.add('lukmods-locked');
          row.title = DLL_REQUIRED;
        }
      }
      return row;
    }
    const row = el('div', 'lukmods-field');
    if (setting.hint) row.title = setting.hint; // a setting's "hint": the tooltip over its row
    if (labelled) row.appendChild(el('span', 'lukmods-field-label', label));
    if (setting.type === 'choice' && setting.options.length > 2) {
      // three or more choices: a list
      const select = el('select', 'lukmods-select');
      for (const opt of setting.options) {
        const option = el('option', '', opt.label);
        option.value = opt.value;
        select.appendChild(option);
      }
      select.value = shown;
      select.disabled = busy;
      select.addEventListener('change', () => stage(mod, setting, setting.options.find((o) => o.value === select.value).value));
      row.appendChild(select);
    } else if (setting.type === 'choice') {
      const group = el('div', 'lukmods-options');
      for (const opt of setting.options) {
        const l = el('label');
        const input = el('input');
        input.type = 'radio';
        input.name = `lukmods-${mod.id}-${setting.key}`;
        input.checked = opt.value === shown;
        input.disabled = busy;
        input.addEventListener('change', () => stage(mod, setting, opt.value));
        l.append(input, opt.label.replace(/\s*\(Original\)$/, ''));
        l.title = opt.label;
        group.appendChild(l);
      }
      row.appendChild(group);
    } else if (setting.type === 'range') {
      // a slider: { min, max, step, prefix, suffix, offLabel }
      const box = el('div', 'lukmods-range');
      const input = el('input');
      input.type = 'range';
      input.min = setting.min;
      input.max = setting.max;
      input.step = setting.step || 1;
      input.value = Number(shown) || 0;
      input.disabled = busy;
      const out = el('output');
      const show = () => {
        const v = Number(input.value);
        out.textContent = v === Number(setting.min) && setting.offLabel ? setting.offLabel : `${setting.prefix || ''}${v}${setting.suffix || ''}`;
      };
      show();
      input.addEventListener('input', show);
      input.addEventListener('pointerdown', () => (dragging = true));
      input.addEventListener('pointerup', () => setTimeout(() => (dragging = false), 0));
      input.addEventListener('change', () => {
        dragging = false;
        stage(mod, setting, Number(input.value));
      });
      box.append(out, input); // the value left of the slider
      row.appendChild(box);
    } else if (setting.type === 'matrix') {
      return matrixField(mod, setting, shown, labelled, busy);
    } else {
      return null;
    }
    return row;
  }

  /**
   * A matrix setting: rows x cols of checkboxes, staged like every other setting (the global
   * Apply changes button builds them). A checked cell is `true`; an unchecked one is unset.
   * A `simple` list gives the section its Simple form (a switch in the heading): one
   * checkbox per group, each covering every row of the group's cols.
   */
  function matrixField(mod, setting, shown, labelled, busy) {
    const cells = shown || {};
    if (setting.simple && (setting.simpleOnly || !advanced.has(mod.section))) return simpleField(mod, setting, cells, busy);
    const root = el('div', 'lukmods-matrix-block');
    if (labelled) root.appendChild(el('span', 'lukmods-field-label', setting.label || mod.name));
    const table = el('table', 'lukmods-matrix');
    const headRow = el('tr');
    headRow.appendChild(el('th'));
    for (const col of setting.cols || []) {
      const th = el('th', '', col.label || col.value);
      th.title = col.hint || '';
      headRow.appendChild(th);
    }
    const thead = el('thead');
    thead.appendChild(headRow);
    const tbody = el('tbody');
    for (const row of setting.rows || []) {
      const tr = el('tr');
      const rowHead = el('th', '', row.label || row.value);
      rowHead.title = row.hint || '';
      tr.appendChild(rowHead);
      for (const col of setting.cols || []) tr.appendChild(matrixCell(mod, setting, row, col, cells, busy));
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    root.appendChild(table);
    return root;
  }

  /** Deep-equal matrix values: { row: { col: true } }, key order ignored. */
  function sameCells(a, b) {
    a = a || {};
    b = b || {};
    const ra = Object.keys(a);
    if (ra.length !== Object.keys(b).length) return false;
    return ra.every((r) => {
      const ca = a[r] || {};
      const cb = b[r] || {};
      const cols = Object.keys(ca);
      if (cols.length !== Object.keys(cb).length) return false;
      return cols.every((c) => ca[c] === cb[c]);
    });
  }

  /** Stage a matrix's whole cells value (back at the saved value means nothing staged). */
  function stageCells(mod, setting, cells) {
    const k = pendingKey(mod, setting);
    if (sameCells(cells, setting.value)) pending.delete(k);
    else pending.set(k, cells);
    renderPopup(true);
  }

  /** One checkbox cell of a matrix. */
  function matrixCell(mod, setting, row, col, cells, busy) {
    const td = el('td');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = (cells[row.value] || {})[col.value] === true;
    input.disabled = busy;
    input.addEventListener('change', () => {
      const next = { ...cells };
      const cols = { ...(next[row.value] || {}) };
      if (input.checked) cols[col.value] = true;
      else delete cols[col.value];
      if (Object.keys(cols).length) next[row.value] = cols;
      else delete next[row.value];
      stageCells(mod, setting, next);
    });
    td.appendChild(input);
    return td;
  }

  /**
   * The Simple form of a matrix with a `simple` list: one checkbox per group, each covering
   * every row of the group's cols — the same cells value, viewed as a whole.
   */
  function simpleField(mod, setting, cells, busy) {
    const rows = setting.rows || [];
    const root = el('div', 'lukmods-fields');
    for (const group of setting.simple || []) {
      const cols = group.cols || [];
      const row = el('label', 'lukmods-field');
      const input = el('input');
      input.type = 'checkbox';
      input.checked = rows.every((r) => cols.every((c) => (cells[r.value] || {})[c] === true));
      input.disabled = busy;
      input.addEventListener('change', () => {
        const next = { ...cells };
        for (const r of rows) {
          const was = { ...(next[r.value] || {}) };
          for (const c of cols) {
            if (input.checked) was[c] = true;
            else delete was[c];
          }
          if (Object.keys(was).length) next[r.value] = was;
          else delete next[r.value];
        }
        stageCells(mod, setting, next);
      });
      row.append(input, group.label);
      root.appendChild(row);
    }
    return root;
  }

  /**
   * A collapsed section's brief: DLL parts first, in yellow, then the rest. `dll`: the labels of
   * the DLL settings that are on, `rest`: the other parts; `empty` when there are none.
   */
  function briefOf(dll, rest, empty) {
    const span = el('span', 'lukmods-brief');
    const parts = [...dll.map((t) => ({ t, warn: true })), ...rest.map((t) => ({ t, warn: false }))];
    if (!parts.length) parts.push({ t: empty, warn: false });
    parts.forEach((p, i) => {
      if (i) span.append(', ');
      span.append(p.warn ? el('span', 'lukmods-warn-text', p.t) : p.t);
    });
    return span;
  }

  function section(name, brief, fill, modes) {
    const d = el('details', 'lukmods-section');
    d.dataset.section = name;
    d.open = name in open ? Boolean(open[name]) : OPEN_FIRST.includes(name);
    const summary = el('summary');
    summary.append(el('span', '', name));
    summary.insertAdjacentHTML('beforeend', ICONS.chevron);
    if (modes) {
      // a section whose mod has a `simple` list: the heading's Simple / Advanced switch
      const btn = el('button', 'lukmods-mode', advanced.has(name) ? 'Simple' : 'Advanced');
      btn.title = advanced.has(name) ? 'Back to the all-cameras checkboxes' : 'The per-camera table';
      btn.addEventListener('click', (e) => {
        e.preventDefault(); // a click in the heading must not also collapse the section
        e.stopPropagation();
        if (advanced.has(name)) advanced.delete(name);
        else advanced.add(name);
        saveAdvanced();
        renderPopup(true);
      });
      summary.appendChild(btn);
    }
    summary.appendChild(brief);
    d.addEventListener('toggle', () => {
      open[name] = d.open;
      saveOpen();
    });
    const body = el('div', 'lukmods-fields');
    fill(body);
    d.append(summary, body);
    return d;
  }

  /** General: the launcher preferences (applied at once), the mod settings with "section":
   *  "General" (staged, like every mod setting) and the install's buttons. */
  function generalSection(s) {
    const prefs = [s.autoUpdate && 'auto-update', s.closeLauncherAfterStart && 'auto-close'].filter(Boolean);
    const dll = dllOn(s) ? ['DLL'] : [];
    const rest = prefs.length ? prefs : ['manual updates'];
    if (!dll.length) rest[0] = rest[0].charAt(0).toUpperCase() + rest[0].slice(1);
    return section('General', briefOf(dll, rest), (body) => {
      const pref = (text, title, checked, set) => {
        const row = el('label', 'lukmods-field');
        const input = el('input');
        input.type = 'checkbox';
        input.checked = checked;
        input.addEventListener('change', () => run(() => set(input.checked)));
        row.append(input, text);
        row.title = title;
        return row;
      };
      body.append(
        pref('Auto-update mods when the launcher starts', 'Install mod updates by themselves. Updates to the mods\' core then ask for a launcher restart.', Boolean(s.autoUpdate), api.setAutoUpdate),
        pref('Close launcher after starting the game', 'Close after the game starts successfully. The game keeps running on its own.', Boolean(s.closeLauncherAfterStart), api.setCloseLauncherAfterStart),
      );
      for (const { mod, setting } of settingsIn(s, 'General')) {
        const f = fieldOf(mod, setting, true, s.busy);
        if (f) body.appendChild(f);
      }
      const actions = el('div', 'lukmods-actions');
      const folder = el('button', 'lukmods-btn', 'Open mods folder');
      folder.addEventListener('click', () => api.openFolder());
      const remove = el('button', 'lukmods-btn lukmods-danger', 'Remove all mods');
      remove.title = 'Put back the original game files and remove the Mods button from the launcher.';
      remove.disabled = s.busy;
      remove.addEventListener('click', () => {
        const ok = window.confirm(
          'Remove all mods?\n\nThe launcher closes, the original game files are put back, the Mods button is removed from the launcher and the mod folder (with its settings and backups) is deleted. Your custom outfits are kept (moved to the folder azur-promilia-jp-kept next to it) and come back when you install the mods again. A window shows each step. To use the mods again, run windows-install-azuprojp-mods.bat.',
        );
        if (ok) api.revertAll();
      });
      actions.append(folder, remove);
      body.appendChild(actions);
    });
  }

  const DRAWN = ['toggle', 'choice', 'range', 'matrix'];
  const drawn = (type) => DRAWN.includes(type) || Boolean(customField(type));
  /** The section a setting is drawn in: its own "section", else its mod's. */
  const sectionOf = (mod, setting) => setting.section || mod.section;
  /** The { mod, setting } pairs drawn in one section, in mod.json "order". */
  const settingsIn = (s, name) =>
    [...s.mods].sort((a, b) => a.order - b.order).flatMap((mod) => mod.settings.filter((x) => drawn(x.type) && sectionOf(mod, x) === name).map((setting) => ({ mod, setting })));

  /** The mods' sections, in their mod.json order; a collapsed one shows its mods' brief state. */
  function modSections(s) {
    const groups = new Map();
    for (const mod of s.mods) {
      for (const setting of mod.settings) {
        const name = sectionOf(mod, setting);
        if (!drawn(setting.type) || name === 'General') continue; // General draws its own
        if (!groups.has(name)) groups.set(name, { order: mod.order, mods: [] });
        const g = groups.get(name);
        g.order = Math.min(g.order, mod.order);
        if (!g.mods.includes(mod)) g.mods.push(mod);
      }
    }
    return [...groups.entries()]
      .sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]))
      .map(([name, g]) => {
        const items = settingsIn(s, name);
        // DLL settings that are on (and take effect: DLL injection is on) lead the brief, in yellow
        const dll = dllOn(s) ? items.filter(({ setting }) => setting.dll && setting.value === true).map(({ setting }) => setting.brief || setting.label) : [];
        const rest = g.mods.filter((m) => m.section === name).map((m) => m.brief).filter(Boolean);
        const modes = items.some(({ setting: x }) => x.type === 'matrix' && x.simple && !x.simpleOnly);
        return section(name, briefOf(dll, rest, 'Off'), (body) => {
          for (const { mod, setting } of items) {
            const f = fieldOf(mod, setting, items.length > 1 || setting.labelled === true, s.busy);
            if (f) body.appendChild(f);
          }
          if (s.busy) body.classList.add('lukmods-busy');
        }, modes);
      });
  }

  // ------------------------------------------------------------ status line and footer

  const LABELS = { apply: 'Applying changes…', update: 'Installing updates…', background: 'Updating game files…' };
  // A background check that finds everything current is not shown (it takes a moment and changes nothing).
  const working = (s) => s.busy && !(s.activity === 'background' && s.phase === 'start');

  function renderNote(box, s) {
    box.innerHTML = '';
    const line = (cls, text) => box.appendChild(el('div', cls, text));
    if (s.busy) {
      if (working(s) && s.activity !== 'update') {
        const row = el('div', '', LABELS[s.activity] || 'Working…');
        const bar = el('div', 'lukmods-progress');
        const fill = el('span');
        fill.style.width = `${Math.round((s.frac || 0) * 100)}%`;
        bar.appendChild(fill);
        row.appendChild(bar);
        if (s.text) row.appendChild(el('div', 'lukmods-progress-text', s.text)); // what is being done
        box.appendChild(row);
      }
      return;
    }
    if (s.error) line('lukmods-error-text', s.error);
    if (s.gameLog) line('lukmods-warn-text', s.gameLog.text);
    for (const w of s.warnings || []) line('lukmods-warn-text', w);
  }

  async function applyChanges() {
    if (!pending.size || status.busy) return;
    const changes = [...pending].map(([k, value]) => {
      const [modId, key] = k.split('\0');
      return { modId, key, value };
    });
    try {
      await api.applySettings(changes);
      pending.clear();
    } catch {
      // the error is in the status; the changes stay staged so they can be applied again
    }
    setStatus(await api.getStatus());
  }

  // ------------------------------------------------------------ render

  let lastSections = '';

  /** Redraw the popup. The sections are only rebuilt when what they show changed (or `force`). */
  function renderPopup(force) {
    if (!popup || popup.hidden || !status || dragging) return;
    const s = status;
    // a staged value the settings now hold is no longer a change
    for (const mod of s.mods) for (const setting of mod.settings) if (pending.has(pendingKey(mod, setting)) && sameValue(pending.get(pendingKey(mod, setting)), setting.value)) pending.delete(pendingKey(mod, setting));

    popup.querySelector('.lukmods-version').textContent = s.version ? `— v${s.version}` : '';
    for (const a of popup.querySelectorAll('.lukmods-site-link')) {
      const url = s.links && s.links[a.dataset.link];
      a.classList.toggle('lukmods-unset', !url);
      a.title = url || 'Address not set yet';
    }
    renderPill(s);

    const key = JSON.stringify([s.mods, s.busy, s.autoUpdate, s.closeLauncherAfterStart, [...pending]]);
    if (force || key !== lastSections) {
      lastSections = key;
      const box = popup.querySelector('.lukmods-sections');
      box.innerHTML = '';
      box.append(generalSection(s), ...modSections(s));
    }
    renderNote(popup.querySelector('.lukmods-note'), s);

    const apply = popup.querySelector('.lukmods-apply');
    const applying = s.busy && s.activity === 'apply';
    apply.textContent = applying ? 'Applying…' : 'Apply changes';
    apply.disabled = !pending.size || s.busy;
    popup.querySelector('.lukmods-discard').disabled = !pending.size || s.busy;
  }

  // ------------------------------------------------------------ line above the game version

  function renderBadge() {
    const version = document.querySelector('.game-version:not(.lukmods-badge)');
    if (!version || !status) return;
    let line = document.querySelector('.lukmods-badge');
    if (!line) {
      line = version.cloneNode(false);
      line.classList.add('lukmods-badge');
      line.style.transform = 'translateY(-20px)';
      line.style.cursor = 'pointer';
      line.addEventListener('click', (e) => {
        e.stopPropagation();
        toggle(true);
      });
      version.parentNode.insertBefore(line, version);
    }
    const s = status;
    const popupOpen = popup && !popup.hidden;
    let text = s.mods.map((m) => m.badge).filter(Boolean).join(', ');
    let state = '';
    if (working(s) && (!popupOpen || s.activity === 'background')) [text, state] = [`${LABELS[s.activity] || 'Working…'}${s.frac ? ` ${Math.round(s.frac * 100)}%` : ''}`, 'lukmods-working'];
    else if (!s.busy && s.error && s.activity === 'background') [text, state] = ["Couldn't update game files (open Mods)", 'lukmods-failed'];
    else if (!s.busy && s.gameLog) [text, state] = ['The game could not load some mod files (open Mods)', 'lukmods-failed'];
    line.textContent = text;
    line.classList.toggle('lukmods-working', state === 'lukmods-working');
    line.classList.toggle('lukmods-failed', state === 'lukmods-failed');
  }

  // ------------------------------------------------------------ wiring

  function setStatus(s) {
    status = s;
    renderButton();
    renderPopup();
    renderBadge();
  }

  async function run(fn) {
    try {
      await fn();
    } catch (e) {
      // the error is also in the status (shown in the popup)
    }
    setStatus(await api.getStatus());
  }

  api.onStatus(setStatus);

  const refresh = () => {
    addButton();
    if (status && !document.querySelector('.lukmods-badge')) renderBadge();
    if (popup && !popup.isConnected) {
      const app = document.querySelector('.app-container');
      if (app) app.appendChild(popup);
    }
  };
  new MutationObserver(refresh).observe(document.body, { childList: true, subtree: true });

  // The launcher's own download / repair / install panel (white, across the bottom of the window)
  // covers the button's corner: hide the button, and close the popup, while it is on screen.
  const LAUNCHER_PANELS = '.download-process-container, .install-process-container';
  const panelShown = () => [...document.querySelectorAll(LAUNCHER_PANELS)].some((p) => p.offsetParent !== null && p.getBoundingClientRect().height > 0);
  let hiddenForPanel = false;
  setInterval(() => {
    const b = document.querySelector('.lukmods-launch');
    if (!b) return;
    const hide = panelShown();
    if (hide === hiddenForPanel) return;
    hiddenForPanel = hide;
    b.style.display = hide ? 'none' : '';
    if (hide && popup && !popup.hidden) toggle(false);
  }, 300);

  api.getStatus().then((s) => {
    status = s;
    refresh();
    setStatus(s);
  });
})();
