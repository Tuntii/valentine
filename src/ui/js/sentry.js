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
    if (graph.on) layoutNotes();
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
  $('#noteMode').hidden = !n.path || graph.on;
  $('#noteMode').textContent = n.editing ? 'Read' : 'Edit';
  $('#noteGraphBtn').classList.toggle('on', graph.on);
  $('#noteGraph').hidden = !graph.on;
  $('#noteEdit').hidden = !n.editing || graph.on;
  $('#noteView').hidden = n.editing || graph.on;
  if (graph.on) drawGraph();
  else if (!n.editing) $('#noteView').innerHTML = mdToHtml($('#noteEdit').value); // escaped by mdInline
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

// ---- graph: notes as nodes, [[wikilinks]] as edges -----------------------------
// Drawn on a canvas in vault coordinates; view (cx, cy, k) maps them to the screen.
// Drag pans, the wheel zooms, a click on a node opens that note.

const graph = { on: false, data: null, pos: new Map(), cx: 0, cy: 0, k: 1, drag: null };

function setGraph(on) {
  graph.on = on;
  if (on) { layoutNotes(); fitGraph(); }
  renderNote();
}

// layoutNotes rebuilds the graph from the notes; nodes already placed stay where they are.
function layoutNotes() {
  graph.data = noteGraph(vaultNotes);
  const pos = layoutGraph(graph.data, graph.pos);
  graph.pos = new Map(graph.data.nodes.map((p, i) => [p, pos[i]]));
  drawGraph();
}

function fitGraph() {
  const c = $('#noteGraph'), ps = [...graph.pos.values()];
  if (!ps.length) return;
  const xs = ps.map(p => p.x), ys = ps.map(p => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  graph.cx = (x0 + x1) / 2;
  graph.cy = (y0 + y1) / 2;
  graph.k = Math.min((c.clientWidth || 600) / (x1 - x0 + 120), (c.clientHeight || 400) / (y1 - y0 + 120), 2);
  drawGraph();
}

const toScreen = (p, w, h) => [w / 2 + (p.x - graph.cx) * graph.k, h / 2 + (p.y - graph.cy) * graph.k];

function drawGraph() {
  const c = $('#noteGraph'), w = c.clientWidth, h = c.clientHeight, dpr = devicePixelRatio || 1;
  if (!graph.on || !graph.data || !w) return;
  c.width = w * dpr;
  c.height = h * dpr;
  const g = c.getContext('2d'), css = getComputedStyle(document.documentElement), color = v => css.getPropertyValue(v).trim();
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const { nodes, edges } = graph.data, sel = nodes.indexOf(openNote.path), deg = nodes.map(() => 0), near = new Set([sel]);
  for (const [a, b] of edges) {
    deg[a]++; deg[b]++;
    if (a === sel) near.add(b);
    if (b === sel) near.add(a);
  }
  const xy = nodes.map(p => toScreen(graph.pos.get(p), w, h));
  g.lineWidth = 1;
  for (const [a, b] of edges) {
    g.strokeStyle = a === sel || b === sel ? color('--accent') : color('--menu-line');
    g.beginPath(); g.moveTo(...xy[a]); g.lineTo(...xy[b]); g.stroke();
  }
  g.font = '11px Segoe UI, sans-serif';
  g.textAlign = 'center';
  nodes.forEach((p, i) => {
    const [x, y] = xy[i], r = 3 + Math.sqrt(deg[i]) * 1.5;
    g.fillStyle = i === sel ? color('--accent') : near.has(i) || sel < 0 ? color('--fg') : color('--dim');
    g.beginPath(); g.arc(x, y, r, 0, 2 * Math.PI); g.fill();
    if (nodes.length <= 60 || near.has(i) || graph.k > 1.5) g.fillText(p.split('/').pop().replace(/\.md$/i, ''), x, y + r + 12);
  });
}

// graphHit is the note under the pointer, or ''.
function graphHit(e) {
  const c = $('#noteGraph'), r = c.getBoundingClientRect();
  let best = '', bestD = 12;
  for (const [p, pos] of graph.pos) {
    const [x, y] = toScreen(pos, r.width, r.height), d = Math.hypot(x - (e.clientX - r.left), y - (e.clientY - r.top));
    if (d < bestD) { best = p; bestD = d; }
  }
  return best;
}

$('#noteGraphBtn').onclick = () => setGraph(!graph.on);
$('#noteGraph').onpointerdown = e => {
  $('#noteGraph').setPointerCapture(e.pointerId);
  graph.drag = { x: e.clientX, y: e.clientY, moved: false };
};
$('#noteGraph').onpointermove = e => {
  const d = graph.drag;
  $('#noteGraph').style.cursor = graphHit(e) ? 'pointer' : '';
  if (!d) return;
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 3) d.moved = true;
  if (!d.moved) return;
  graph.cx -= (e.clientX - d.x) / graph.k;
  graph.cy -= (e.clientY - d.y) / graph.k;
  d.x = e.clientX;
  d.y = e.clientY;
  drawGraph();
};
$('#noteGraph').onpointerup = e => {
  const click = graph.drag && !graph.drag.moved;
  graph.drag = null;
  const p = click && graphHit(e);
  if (p) { graph.on = false; openNote.path === p ? renderNote() : pickNote(p); }
};
$('#noteGraph').onwheel = e => { // zoom around the pointer
  e.preventDefault();
  const r = $('#noteGraph').getBoundingClientRect(), k = Math.min(8, Math.max(0.1, graph.k * Math.exp(-e.deltaY / 500)));
  const mx = e.clientX - r.left - r.width / 2, my = e.clientY - r.top - r.height / 2;
  graph.cx += mx / graph.k - mx / k;
  graph.cy += my / graph.k - my / k;
  graph.k = k;
  drawGraph();
};
new ResizeObserver(drawGraph).observe($('#noteGraph'));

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
