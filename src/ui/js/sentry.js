// ---- Sentry: a pane outside the split tree, beside a vault of markdown notes ------
// The pane is a normal pane object kept out of `panes` and the tree: closing the layer
// only hides it, its shell keeps running and it is restored after a restart like any
// other pane. The vault is a folder (sentry_dir in Settings); vault.v guards its paths.

const SENTRY_ID = 'sentry';
const VAULT_POLL_MS = 2000; // Claude or git may change a note while it is on screen
let sentry = null, lastGrid = null, sentryCfg = { dir: '', cmd: 'claude' }, sentryDefault = '';
const vaultNotes = new Map(), vaultStamps = new Map(); // path -> text, path -> "mtime:size"
const openNote = { path: '', base: '', dirty: false, conflict: false, editing: false };
const openFolders = new Set();
let vaultTimer = 0, vaultBusy = false, vaultError = '';

const allPanes = () => (sentry ? [...panes, sentry] : panes);
const sentryOpen = () => $('#sentry').classList.contains('open');
const sentryDir = () => sentryCfg.dir || sentryDefault;
// gridPane is where a split asked of the Sentry pane goes: the grid pane used last.
const gridPane = () => (panes.includes(lastGrid) ? lastGrid : panes[0]);

// startSentry creates the Sentry pane from its saved row, or new in the Sentry folder
// running the Sentry command, and starts its shell hidden.
function startSentry(row, cfgJson, dflt) {
  sentryDefault = dflt || '';
  sentryCfg = { ...sentryCfg, ...parseList(cfgJson, {}) };
  $('#sentryDir').value = sentryCfg.dir;
  $('#sentryDir').placeholder = sentryDefault;
  $('#sentryCmd').value = sentryCfg.cmd;
  sentry = createPane(row || { id: SENTRY_ID, title: 'sentry', cwd: sentryDir(), startup_cmd: sentryCfg.cmd, autorun: !!sentryCfg.cmd });
  $('#sentryTerm').append(sentry.el);
  meta(sentry); // creates the row the spawn reads its folder from
  if (!row) send({ type: 'cwd_update', pane_id: SENTRY_ID, cwd: sentry.cwd });
  start(sentry);
}

function showSentry(open = !sentryOpen(), refocus = true) {
  if (!sentry || open === sentryOpen()) return;
  $('#sentry').classList.toggle('open', open);
  $('#sentry').inert = !open;
  $('#sentryBtn').classList.toggle('on', open);
  clearInterval(vaultTimer);
  if (open) {
    renderNoteList();
    renderNote();
    loadVault();
    vaultTimer = setInterval(loadVault, VAULT_POLL_MS);
    if (refocus) focusPane(sentry);
  } else if (refocus) focusPane(gridPane());
}

// ---- vault ------------------------------------------------------------------

// loadVault reads the notes that are new or changed since the last look.
async function loadVault() {
  if (vaultBusy) return;
  vaultBusy = true;
  try {
    const r = await ask({ type: 'vault_list' }, 5000);
    if (!r) return;
    if ((r.error || '') !== vaultError) { vaultError = r.error || ''; renderNoteList(); }
    if (r.error) return;
    const seen = new Set();
    let changed = false;
    for (const f of JSON.parse(r.body || '[]')) {
      seen.add(f.path);
      const stamp = `${f.mtime}:${f.size}`;
      if (vaultStamps.get(f.path) === stamp) continue;
      const t = await ask({ type: 'vault_read', path: f.path }, 5000);
      if (!t || t.error) continue;
      vaultNotes.set(f.path, t.body);
      vaultStamps.set(f.path, stamp);
      changed = true;
    }
    for (const p of [...vaultNotes.keys()]) {
      if (!seen.has(p)) { vaultNotes.delete(p); vaultStamps.delete(p); changed = true; }
    }
    if (!changed) return;
    renderNoteList();
    const now = vaultNotes.get(openNote.path);
    if (openNote.path && now !== undefined && now !== openNote.base) {
      if (!openNote.dirty) showNoteText(now);
      else flash(`${openNote.path} changed on disk; Save overwrites it with yours`);
    }
    renderBacklinks();
  } finally {
    vaultBusy = false;
  }
}

function resetVault() {
  vaultNotes.clear();
  vaultStamps.clear();
  Object.assign(openNote, { path: '', base: '', dirty: false, conflict: false, editing: false });
  renderNote();
  if (sentryOpen()) loadVault();
}

// openLink follows a [[wikilink]]: to the note it means, or to a new one by that name.
function openLink(target) {
  pickNote(resolveNote(target, [...vaultNotes.keys()]) || newNotePath(target));
}

async function pickNote(path) {
  if (path === openNote.path) return;
  if (openNote.dirty && !(await saveNote())) return; // unsaved edits are never dropped
  const text = vaultNotes.get(path);
  Object.assign(openNote, { path, dirty: false, conflict: false, editing: text === undefined }); // a new note opens for writing
  showNoteText(text ?? '');
  renderNoteList();
}

function showNoteText(text) {
  openNote.base = text;
  openNote.dirty = openNote.conflict = false;
  $('#noteEdit').value = text;
  renderNote();
}

// saveNote writes the editor's text. The backend refuses when the file no longer holds
// what was loaded; a second Save after that overwrites it.
async function saveNote() {
  const n = openNote;
  if (!n.path) return true;
  let text = $('#noteEdit').value;
  if (n.base.includes('\r\n')) text = text.replace(/\r?\n/g, '\r\n'); // keep the file's line endings
  const r = await ask({ type: 'vault_write', path: n.path, data: text, base: n.base, enabled: n.conflict }, 5000);
  if (!r || r.error) {
    if (r?.error === 'changed on disk') {
      n.conflict = true;
      flash(`${n.path} changed on disk since you opened it. Save again to overwrite it.`, 8000);
    } else flash(`Could not save ${n.path}: ${r ? r.error : 'no answer'}`, 8000);
    return false;
  }
  vaultNotes.set(n.path, text);
  vaultStamps.delete(n.path); // read again on the next look, with its new stamp
  n.base = text;
  n.dirty = n.conflict = false;
  renderNote();
  renderNoteList();
  return true;
}

// ---- rendering ----------------------------------------------------------------

function renderNote() {
  const n = openNote;
  $('#notePath').textContent = n.path ? n.path + (n.dirty ? ' •' : '') : 'Pick a note';
  $('#noteSave').disabled = !n.dirty;
  $('#noteMode').hidden = !n.path;
  $('#noteMode').textContent = n.editing ? 'Read' : 'Edit';
  $('#noteEdit').hidden = !n.editing;
  $('#noteView').hidden = n.editing;
  if (!n.editing) $('#noteView').innerHTML = mdToHtml($('#noteEdit').value); // escaped by mdInline
  renderBacklinks();
}

function setEditing(on) {
  openNote.editing = on;
  renderNote();
  if (on) $('#noteEdit').focus();
}

function renderBacklinks() {
  const from = openNote.path ? backlinks(openNote.path, vaultNotes) : [];
  $('#noteBack').replaceChildren(
    el('h4', '', { textContent: from.length ? `Linked from ${from.length}` : openNote.path ? 'No notes link here' : '' }),
    ...from.map(p => el('button', 'link', { textContent: p.replace(/\.md$/i, ''), title: p, onclick: () => pickNote(p) })));
}

// renderNoteList shows the search results while there is a query, the folder tree otherwise.
function renderNoteList() {
  const box = $('#noteTree'), q = $('#noteFind').value;
  if (vaultError) return box.replaceChildren(el('div', 'empty', { textContent: vaultError }));
  if (q.trim()) {
    const hits = searchNotes(q, vaultNotes);
    return box.replaceChildren(...(hits.length ? hits.map(h => {
      const b = el('button', 'hit', { title: h.path, onclick: () => pickNote(h.path) });
      b.append(el('b', '', { textContent: h.path.replace(/\.md$/i, '') }), ...(h.line ? [el('small', '', { textContent: `${h.line}: ${h.text}` })] : []));
      return b;
    }) : [el('div', 'empty', { textContent: 'Nothing found' })]));
  }
  const root = { dirs: new Map(), files: [] };
  for (const p of [...vaultNotes.keys()].sort((a, b) => a.localeCompare(b))) {
    const parts = p.split('/');
    let node = root;
    for (const d of parts.slice(0, -1)) {
      if (!node.dirs.has(d)) node.dirs.set(d, { dirs: new Map(), files: [] });
      node = node.dirs.get(d);
    }
    node.files.push(p);
  }
  const build = (node, prefix) => [
    ...[...node.dirs].map(([name, sub]) => {
      const path = prefix + name + '/';
      const d = el('details', '', { open: openFolders.has(path) || openNote.path.startsWith(path) });
      d.ontoggle = () => (d.open ? openFolders.add(path) : openFolders.delete(path));
      d.append(el('summary', '', { textContent: name }), ...build(sub, path));
      return d;
    }),
    ...node.files.map(p => el('button', 'file' + (p === openNote.path ? ' on' : ''), {
      textContent: p.split('/').pop().replace(/\.md$/i, ''), title: p, onclick: () => pickNote(p),
    })),
  ];
  box.replaceChildren(...build(root, ''));
  if (!vaultNotes.size) box.append(el('div', 'empty', { textContent: `No notes in ${sentryDir()} yet` }));
}

// ---- settings and events ---------------------------------------------------------

function saveSentryCfg() {
  const dir = $('#sentryDir').value.trim(), cmd = $('#sentryCmd').value.trim();
  const moved = dir !== sentryCfg.dir;
  sentryCfg = { dir, cmd };
  send({ type: 'config', name: 'sentry', value: JSON.stringify(sentryCfg) });
  if (!sentry) return;
  sentry.cmd = cmd;
  sentry.autorun = !!cmd;
  meta(sentry);
  if (moved) {
    send({ type: 'cwd_update', pane_id: SENTRY_ID, cwd: sentryDir() }); // where its next shell starts
    resetVault();
    flash('The Sentry pane moves to the new folder the next time its shell starts');
  }
}

$('#sentryBtn').onclick = () => { toggleSide(false); showSentry(true); };
$('#sentryDir').onchange = $('#sentryCmd').onchange = saveSentryCfg;
$('#noteFind').oninput = renderNoteList;
$('#noteMode').onclick = () => setEditing(!openNote.editing);
$('#noteSave').onclick = () => saveNote();
$('#noteEdit').oninput = () => {
  if (!openNote.dirty) { openNote.dirty = true; renderNote(); }
};
$('#noteEdit').onkeydown = e => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyS') { e.preventDefault(); saveNote(); }
  else if (e.key === 'Escape') { e.preventDefault(); setEditing(false); }
};
$('#noteView').ondblclick = () => openNote.path && setEditing(true);
$('#noteView').onclick = e => {
  const a = e.target.closest('a');
  if (a?.dataset.note) openLink(a.dataset.note);
  else if (a?.dataset.url) send({ type: 'open', url: a.dataset.url });
};
