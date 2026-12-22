// ---- Sentry: a pane outside the split tree, beside a vault of markdown notes ------
// The pane is a normal pane object kept out of `panes` and the tree: closing the layer
// only hides it, its shell keeps running and it is restored after a restart like any
// other pane. The vault is a folder (sentry_dir in Settings); vault.v guards its paths.

const SENTRY_ID = 'sentry';
const VAULT_POLL_MS = 2000; // Claude or git may change a note while it is on screen
let sentry = null, lastGrid = null, sentryCfg = { dir: '', cmd: 'claude' }, sentryDefault = '';
const vaultNotes = new Map(), vaultStamps = new Map(); // path -> text, path -> "mtime:size"
// The open note: text is what the window shows, base what the disk held. They differ while there
// is something to save; every keystroke lands in text, so no text lives only in a field.
const openNote = { path: '', base: '', text: '', conflict: false };
const noteDirty = () => openNote.text !== openNote.base;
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
  unstashNote();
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
      if (now === openNote.text) { openNote.base = now; noteHead(); } // saved after all, e.g. the answer got lost
      else if (noteDirty()) flash(`${openNote.path} changed on disk; Save overwrites it with yours`);
      else {
        const at = noteEd && placeAt(), was = openNote.text; // someone else wrote; the caret stays by its text
        showNoteText(now);
        if (at !== null) openAt(now.startsWith(was.slice(0, at)) ? at : Math.max(0, now.length - was.length + at));
      }
    }
    renderBacklinks();
  } finally {
    vaultBusy = false;
  }
}

function resetVault() {
  vaultNotes.clear();
  vaultStamps.clear();
  openNote.path = '';
  showNoteText('');
  if (sentryOpen()) loadVault();
}

// openLink follows a link: to the note it means, or to a new one by that name.
function openLink(a) {
  if (a.dataset.url) return send({ type: 'open', url: a.dataset.url });
  const paths = [...vaultNotes.keys()], file = a.dataset.file && linkPath(openNote.path, a.dataset.file);
  if (a.dataset.file && !file) return flash(`${a.dataset.file} is outside the notes folder`);
  pickNote(file ? paths.find(p => p.toLowerCase() === file.toLowerCase()) || file
    : resolveNote(a.dataset.note, paths) || newNotePath(a.dataset.note));
}

async function pickNote(path) {
  if (path === openNote.path) return;
  if (noteEd) closeBlock(); // it belongs to the note that goes
  while (noteDirty()) if (!(await saveNote(false))) return; // unsaved text is never dropped, nor what was typed while saving
  openNote.path = path;
  showNoteText(vaultNotes.get(path) ?? '');
  renderNoteList();
  if (!vaultNotes.has(path)) openDraft(0); // a new note opens for writing
}

function showNoteText(text) {
  if (noteEd) closeBlock();
  openNote.base = openNote.text = text;
  openNote.conflict = false;
  noteUndo = [];
  noteRedo = [];
  noteUndoAt = 0;
  renderNote();
}

// saveNote writes the note. The backend refuses when the file no longer holds what was loaded; a
// second Save (force) after that overwrites it. One write at a time: each needs the last one's base.
const saveNote = force => inTurn(openNote, async () => {
  const n = openNote, { path, text } = n;
  if (!path || !noteDirty()) return true;
  const r = await ask({ type: 'vault_write', path, data: text, base: n.base, enabled: force && n.conflict }, 5000);
  if (!r || r.error) {
    if (r?.error === 'changed on disk') {
      n.conflict = true;
      flash(`${path} changed on disk since you opened it. Save again to overwrite it.`, 8000);
    } else flash(`Could not save ${path}: ${r ? r.error : 'no answer'}`, 8000);
    return false;
  }
  vaultNotes.set(path, text);
  vaultStamps.delete(path); // read again on the next look, with its new stamp
  if (n.path === path) {
    n.base = text; // what was typed meanwhile is still unsaved
    n.conflict = false;
  }
  noteHead();
  renderNoteList();
  renderBacklinks();
  return true;
});

// Unsaved text is also kept in localStorage: closing the window or a crash does not lose it.
let stashTimer = 0, stashed = false; // stashed: the draft in localStorage is this note's
function stashNote() {
  clearTimeout(stashTimer);
  const { path, base, text } = openNote;
  if (!noteDirty()) {
    if (stashed) localStorage.removeItem('noteDraft');
    stashed = false;
    return;
  }
  try {
    localStorage.noteDraft = JSON.stringify({ dir: sentryDir(), path, base, text });
    stashed = true;
  } catch (e) { // over the browser's quota: a note of some 2 MB
    logLine(`no draft kept of ${path}: ${e.message}`);
  }
}
function unstashNote() {
  const d = parseList(localStorage.noteDraft, {});
  if (!d.path || d.dir !== sentryDir()) return;
  stashed = true;
  Object.assign(openNote, { path: d.path, base: d.base, text: d.text });
  flash(`${d.path} has text that was not saved; it is open in Sentry`, 8000);
}

// ---- rendering ----------------------------------------------------------------

function renderNote() {
  if (noteEd) closeBlock(); // e.g. left open when the Sentry layer was hidden
  noteHead();
  $('#noteGraphBtn').classList.toggle('on', graph.on);
  $('#noteGraph').hidden = !graph.on;
  $('#noteView').hidden = $('#noteBack').hidden = graph.on;
  if (graph.on) wakeGraph(); else renderBlocks();
  renderBacklinks();
}

function noteHead() {
  const n = openNote;
  $('#notePath').textContent = n.path ? n.path + (noteDirty() ? ' •' : '') : 'Pick a note';
  $('#noteSave').disabled = !noteDirty();
  clearTimeout(stashTimer);
  stashTimer = setTimeout(stashNote, 300);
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

// ---- writing in the note ----------------------------------------------------------
// #noteView has one element per block of the note (noteBlocks). Clicking one puts a text field
// with its markdown in its place; leaving renders it again. noteEd is the open block: `raw`, and
// the note's text before and after it. A draft is a paragraph that is not in the note yet: it gets
// there, between its pads (line breaks), once it has text.

let noteEd = null, notePress = null, noteLast = 0, noteUndo = [], noteRedo = [], noteUndoAt = 0;
const noteEol = () => (/\r\n|\r|\n/.exec(openNote.text) || /\r\n|\r|\n/.exec(openNote.base) || '\n')[0]; // the file's own line break
const fieldText = s => s.replace(/\r\n?/g, '\n'); // as a text field holds it
const noteFragment = html => el('template', '', { innerHTML: html }).content; // from noteBlocks: escaped by mdInline
const blockEnd = b => b.start + lineText(b.raw).length;
const noteBoxes = () => [...$('#noteView').children];

// renderBlocks redraws only the blocks that changed, so the scroll position and a selection stay.
function renderBlocks() {
  const view = $('#noteView'), was = noteBoxes(), next = openNote.path ? noteBlocks(openNote.text) : [];
  let a = 0, z = 0;
  while (a < was.length && a < next.length && was[a].block.html === next[a].html) a++;
  while (z < was.length - a && z < next.length - a && was.at(-1 - z).block.html === next.at(-1 - z).html) z++;
  was.slice(a, was.length - z).forEach(e => e.remove());
  view.insertBefore(noteFragment(next.slice(a, next.length - z).map(b => b.html).join('')), view.children[a] || null);
  noteBoxes().forEach((box, i) => { box.block = next[i]; });
  view.classList.toggle('blank', !!openNote.path && !next.length);
}

// editBlock puts the text field on screen: in the place of `old`, or before it for a new draft.
function editBlock(ed, block, old, caret) {
  const box = noteFragment(blockHtml(block, '<textarea rows="1" spellcheck="false" aria-label="Edit this block"></textarea>')).firstChild;
  const area = box.querySelector('textarea'), fresh = ed.draft && !ed.box;
  noteEd = Object.assign(ed, { box, area, kind: block.kind, mark: block.mark });
  box.classList.add('editing');
  if (fresh) $('#noteView').insertBefore(box, old); else old.replaceWith(box);
  area.value = fieldText(ed.raw.slice(ed.mark.length));
  if (ed.draft) area.placeholder = 'Write, or start with # for a heading, - for a list';
  area.onbeforeinput = () => rememberNote();
  area.oninput = noteInput;
  area.onblur = () => { // still the active element: only the window lost focus
    if (noteEd?.area === area && !notePress && document.activeElement !== area) closeBlock();
  };
  fitField(area);
  area.focus({ preventScroll: true });
  area.selectionStart = area.selectionEnd = Math.min(caret, area.value.length);
  box.scrollIntoView({ block: 'nearest' });
}

function openBlock(box, caret) {
  const b = box.block, t = openNote.text;
  editBlock({ before: t.slice(0, b.start), raw: lineText(b.raw), after: t.slice(blockEnd(b)), pads: ['', ''], size: t.length }, b, box, caret);
}

function openDraft(at, value = '') {
  const t = openNote.text, eol = noteEol(), next = noteBoxes().find(c => c.block.start >= at && c.block.kind !== 'gap');
  editBlock({ before: t.slice(0, at), raw: rewriteLines('', value, eol), after: t.slice(at), pads: paragraphPads(t, at, eol), size: t.length, draft: true },
    { kind: 'p', mark: '' }, next || null, 0);
  if (value) writeBlock();
}

const boxAt = at => noteBoxes().find(({ block: b }) => b.kind !== 'gap' && b.start <= at && at <= blockEnd(b));

// openAt opens the block at a place in the note, or a draft where there is none.
function openAt(at) {
  const box = boxAt(at);
  if (box) openBlock(box, fieldText(openNote.text.slice(box.block.start + box.block.mark.length, at)).length);
  else openDraft(Math.min(at, openNote.text.length));
}

// placeAt is where the n-th character of the open block (its marker counts) is in the note.
function placeAt(n = noteEd.mark.length + noteEd.area.selectionStart) {
  const { before, pads, raw, draft } = noteEd;
  let at = 0;
  while (n-- > 0) at += raw.startsWith('\r\n', at) ? 2 : 1;
  return before.length + (draft && !raw ? 0 : pads[0].length) + at;
}

// writeBlock puts the open block's text into the note.
function writeBlock(text = noteEd.mark + noteEd.area.value) {
  const e = noteEd;
  e.raw = rewriteLines(e.raw, text, noteEol());
  openNote.text = e.before + (e.draft && !e.raw ? '' : e.pads[0] + e.raw + e.pads[1]) + e.after;
  noteHead();
}

// closeBlock renders the open block again and, given a place in the note, writes on there.
function closeBlock(at) {
  const e = noteEd;
  noteLast = e.before.length;
  replaceNote(e.draft || e.raw ? openNote.text : dropLine(openNote.text, e.before.length), at);
}

function replaceNote(text, at) {
  const box = noteEd?.box;
  noteEd = null; // first: removing a focused field fires its blur
  noteUndoAt = 0; // typing in another block is another step
  box?.remove();
  openNote.text = text;
  renderBlocks();
  noteHead();
  if (at !== undefined) openAt(at);
}

function noteInput() {
  const e = noteEd, caret = e.area.selectionStart + e.mark.length;
  writeBlock();
  let now = noteBlocks(e.mark + e.area.value)[0];
  if (!now || now.kind === 'gap') now = { kind: 'p', mark: '' }; // nothing there yet, or only spaces
  if (now.kind === e.kind && now.mark === e.mark) fitField(e.area);
  else editBlock(e, now, e.box, Math.max(0, caret - now.mark.length)); // a marker was typed: it is drawn from here on
}

// fitField makes the field as tall as its text where the browser does not (field-sizing in app.css).
function fitField(area) {
  if (CSS.supports('field-sizing', 'content')) return;
  area.style.height = 'auto';
  area.style.height = area.scrollHeight + 'px';
}

// Undo keeps whole texts, since a step may cross blocks. Typing without a pause is one step.
function rememberNote(typing = true) {
  const now = Date.now(), same = typing && now - noteUndoAt < 700;
  noteUndoAt = typing ? now : 0;
  noteRedo = [];
  if (!same) noteUndo.push({ text: openNote.text, at: noteEd ? placeAt() : undefined });
  if (noteUndo.length > 200) noteUndo.shift();
}
function stepUndo(from, to) {
  const step = from.pop();
  if (!step) return;
  to.push({ text: openNote.text, at: noteEd ? placeAt() : undefined });
  replaceNote(step.text, step.at);
}

// caretLine tells where the caret is drawn, from a copy of the field's text: the field does not say.
function caretLine(area) {
  const at = area.selectionStart, copy = el('div', 'copy', { textContent: area.value.slice(0, at) }), caret = el('span');
  copy.style.width = area.clientWidth + 'px';
  copy.append(caret, area.value.slice(at) + '\u200b');
  area.after(copy);
  const c = copy.getBoundingClientRect(), m = caret.getBoundingClientRect(), line = parseFloat(getComputedStyle(area).lineHeight) * 0.9;
  copy.remove();
  return { x: m.left - area.scrollLeft, first: m.top - c.top < line, last: c.bottom - m.bottom < line };
}

// placeIn is the place in a rendered block's markdown (without its marker) at a point of the
// window; the end when there is no text at that point.
function placeIn(box, x, y) {
  const p = document.caretPositionFromPoint?.(x, y), r = p ? null : document.caretRangeFromPoint?.(x, y);
  const node = p?.offsetNode || r?.startContainer, source = fieldText(lineText(box.block.raw).slice(box.block.mark.length));
  if (!node || !box.contains(node)) return source.length;
  const shown = document.createRange();
  shown.setStart(box, 0);
  shown.setEnd(node, p ? p.offset : r.startOffset);
  return sourceOffset(source, shown.toString());
}

// besideBlock is the nearest block above (-1) or below (1) the open one.
function besideBlock(dir) {
  let box = noteEd.box;
  do box = dir < 0 ? box.previousElementSibling : box.nextElementSibling; while (box?.block.kind === 'gap');
  return box;
}

// leaveBlock moves the caret to the block above or below: to x on its near line, else to its near end.
function leaveBlock(dir, x) {
  const to = besideBlock(dir)?.block, { size } = noteEd;
  if (!to) return false;
  closeBlock();
  const at = dir < 0 ? blockEnd(to) : openNote.text.length - (size - to.start), box = boxAt(at);
  if (x === undefined || !box) return openAt(at), true;
  box.scrollIntoView({ block: 'nearest' });
  const texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), range = document.createRange();
  let node = texts.nextNode();
  if (dir < 0) for (let n = node; n; n = texts.nextNode()) node = n;
  if (node) range.selectNode(node);
  const line = [...range.getClientRects()].at(dir < 0 ? -1 : 0);
  openBlock(box, line ? placeIn(box, x, line.top + line.height / 2) : dir < 0 ? Infinity : 0);
  return true;
}

// ---- keys in the open block ----

// enterBlock: an item or quote line goes on in a next one, anything else in a new paragraph. In an
// empty item it ends the list.
function enterBlock() {
  const { area, mark, kind, before } = noteEd, head = area.value.slice(0, area.selectionStart), tail = area.value.slice(area.selectionEnd);
  if (!area.value.trim()) return mark && unmarkBlock();
  rememberNote(false);
  if (kind === 'li' || kind === 'q') {
    const start = mark + head + '\n' + mark.replace(/\[[xX]\]/, '[ ]').replace(/\d+/, n => +n + 1);
    writeBlock(start + tail);
    return closeBlock(placeAt(start.length));
  }
  if (!head) { closeBlock(); return openDraft(before.length); } // room above
  writeBlock(mark + head);
  const end = placeAt((mark + head).length), eol = /^(\r\n|\r|\n)?/.exec(openNote.text.slice(end, end + 2))[0];
  closeBlock();
  openDraft(end + eol.length, tail);
}

// unmarkBlock turns a heading, item or quote line into a paragraph of its own.
function unmarkBlock() {
  const e = noteEd;
  rememberNote(false);
  if (!e.draft) {
    e.after = e.after.replace(/^(\r\n|\r|\n)/, '');
    e.pads = paragraphPads(e.before + e.after, e.before.length, noteEol());
    e.draft = true;
  }
  e.raw = e.raw.slice(e.mark.length);
  writeBlock(e.area.value);
  editBlock(e, { kind: 'p', mark: '' }, e.box, 0);
}

// joinBlock puts the open block's text at the end of the one above.
function joinBlock() {
  const e = noteEd, to = besideBlock(-1)?.block, source = k => ['code', 'table', 'hr'].includes(k);
  if (!to) return;
  if (!e.raw || source(e.kind) || source(to.kind)) return leaveBlock(-1);
  rememberNote(false);
  replaceNote(openNote.text.slice(0, blockEnd(to)) + e.raw.slice(e.mark.length) + (e.draft ? e.pads[1] : '') + e.after, blockEnd(to));
}

// indentItem moves an item under the one above it, or out to the level of the item it is under.
function indentItem(out) {
  const { mark, area, box } = noteEd, lead = m => /^\s*/.exec(m)[0], own = lead(mark).length, caret = area.selectionStart;
  let p = box.previousElementSibling;
  while (p && (p.block.kind === 'gap' || p.block.depth || p.block.kind === 'li') && !(p.block.kind === 'li' && lead(p.block.mark).length < own + !out)) p = p.previousElementSibling;
  const above = p?.block.kind === 'li' ? p.block.mark : '';
  if (out ? !own : !above) return;
  const now = lead(above) + (out ? '' : ' '.repeat(above.trim().split(/\s/)[0].length + 1)) + (out ? mark.trimStart() : mark.trimStart().replace(/^\d+/, '1'));
  rememberNote(false);
  writeBlock(now + area.value);
  closeBlock(placeAt(now.length + caret));
}

// blockKey handles a key in the open block; false leaves it to the text field.
function blockKey(e) {
  const { area, mark, kind } = noteEd, v = area.value, at = area.selectionStart, none = at === area.selectionEnd;
  if (e.ctrlKey || e.altKey || e.metaKey) return false;
  switch (e.key) {
    case 'Escape':
      closeBlock();
      $('#noteView').focus({ preventScroll: true });
      return true;
    case 'Enter':
      if (kind === 'table' || (kind === 'code' && v.includes('\n')) || (kind === 'p' && e.shiftKey)) return false;
      if (kind === 'code' || (kind === 'li' && e.shiftKey)) { // a new fence gets its end, an item a second line
        rememberNote(false);
        area.setRangeText(kind === 'code' ? `\n\n${v.trim().match(/^[`~]+/)[0]}` : '\n' + ' '.repeat(mark.length), at, area.selectionEnd, 'end');
        if (kind === 'code') area.selectionStart = area.selectionEnd = at + 1;
        noteInput();
      } else enterBlock();
      return true;
    case 'Tab': return kind === 'li' && (indentItem(e.shiftKey), true);
    case 'Backspace': return none && !at && ((mark ? unmarkBlock() : joinBlock()), true);
    case 'Delete': return none && at === v.length && leaveBlock(1) && (v && joinBlock(), true);
    case 'ArrowLeft': return none && !at && !e.shiftKey && leaveBlock(-1);
    case 'ArrowRight': return none && at === v.length && !e.shiftKey && leaveBlock(1);
    case 'ArrowUp': case 'ArrowDown': {
      if (!none || e.shiftKey) return false;
      const c = caretLine(area), up = e.key === 'ArrowUp';
      return (up ? c.first : c.last) && leaveBlock(up ? -1 : 1, c.x);
    }
  }
  return false;
}

$('#noteView').onkeydown = e => {
  const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey, key = e.key.toLowerCase();
  if (e.isComposing || e.keyCode === 229) return; // an input method is still at work
  if (ctrl && e.code === 'KeyS') saveNote(true);
  else if (ctrl && (key === 'y' || (key === 'z' && e.shiftKey))) stepUndo(noteRedo, noteUndo);
  else if (ctrl && key === 'z') stepUndo(noteUndo, noteRedo);
  else if (noteEd) { if (!blockKey(e)) return; } else if (key !== 'enter' || !openNote.path) return;
  else if (e.target.dataset.note || e.target.dataset.file || e.target.dataset.url) e.target.click();
  else if (e.target === e.currentTarget) openAt(noteLast);
  else return;
  e.preventDefault();
};

// ---- clicks in the note ----
// Pressing the mouse takes the focus from the open block, and rendering it at once would move the
// text under the pointer. So the click closes it, not the blur.

$('#noteView').onpointerdown = e => { // not on the scrollbar
  notePress = !e.button && e.offsetX < e.currentTarget.clientWidth ? { x: e.clientX, y: e.clientY } : null;
};
for (const end of ['pointerup', 'pointercancel']) {
  addEventListener(end, e => {
    if (!notePress || (end === 'pointerup' && $('#noteView').contains(e.target))) return; // a click follows
    notePress = null;
    if (noteEd && document.activeElement !== noteEd.area) closeBlock();
  });
}
$('#noteView').onclick = e => {
  const t = e.target, a = t.closest('a'), from = notePress || { x: e.clientX, y: e.clientY };
  const dragged = e.shiftKey || Math.hypot(e.clientX - from.x, e.clientY - from.y) > 4;
  notePress = null;
  if (!openNote.path || t === noteEd?.area) return;
  if (t.type === 'checkbox') return tickTask(t);
  if (noteEd?.box.contains(t)) return noteEd.area.focus();
  if (a || (dragged && !getSelection().isCollapsed)) { // a link, or text selected to copy
    if (noteEd) closeBlock();
    return a && openLink(a);
  }
  clickNote(e.clientX, e.clientY);
};

// clickNote writes at a point of the note: in the block nearest to it, in a new paragraph under the
// last one, or between two blocks that Enter does not leave (code, tables).
function clickNote(x, y) {
  const boxes = noteBoxes(), rect = c => c.getBoundingClientRect(), far = c => Math.max(rect(c).top - y, y - rect(c).bottom, 0);
  const solid = c => !c || ['code', 'table', 'hr'].includes(c.block?.kind);
  const gap = boxes.find(c => c.block?.kind === 'gap' && !far(c) && solid(c.previousElementSibling) && solid(c.nextElementSibling));
  const hit = boxes.filter(c => c !== noteEd?.box && c.block.kind !== 'gap').sort((p, q) => far(p) - far(q))[0];
  const under = !hit || y > rect(boxes.at(-1)).bottom + 4, caret = hit && placeIn(hit, x, y);
  if (noteEd) closeBlock();
  if (under) openDraft(openNote.text.length);
  else if (gap?.isConnected) openDraft(gap.block.start);
  else if (hit.isConnected) openBlock(hit, caret);
}

function tickTask(input) {
  const box = noteBoxes().find(c => c.contains(input)), flip = s => s.replace(/\[(.)\]/, (_, x) => (x === ' ' ? '[x]' : '[ ]'));
  if (noteEd && noteEd.box !== box) closeBlock();
  rememberNote(false);
  if (noteEd) {
    writeBlock(flip(noteEd.mark) + noteEd.area.value);
    return closeBlock();
  }
  const { start, raw } = box.block, t = openNote.text;
  replaceNote(t.slice(0, start) + flip(raw) + t.slice(start + raw.length));
  boxAt(start)?.querySelector('input')?.focus();
}

// ---- graph: notes as nodes, their links as edges --------------------------------
// Drawn on a canvas in vault coordinates; view (cx, cy, k) maps them to the screen. Drag pans or
// moves a node, the wheel zooms, a click on a node opens that note. graphFrame runs only while
// something moves or fades: wakeGraph starts it, and it stops by itself.

const graph = { on: false, data: { nodes: [], edges: [] }, near: [], pos: [], cx: 0, cy: 0, k: 1, drag: null, hover: -1, step: 0, steps: 0, frame: 0, last: 0 };
const FOLDER_COLORS = ['brightCyan', 'brightYellow', 'brightGreen', 'brightBlue', 'brightRed', 'brightMagenta'];
const stillGraph = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const wakeGraph = () => { graph.frame ||= requestAnimationFrame(graphFrame); };

function setGraph(on) {
  Object.assign(graph, { on, hover: -1, drag: null });
  renderNote();
  if (on) layoutNotes(true);
}

// layoutNotes takes the links from the notes. Opening the graph lets every node settle from the
// middle; later changes start from where the nodes are.
function layoutNotes(opening) {
  const data = noteGraph(vaultNotes), still = stillGraph();
  if (!opening && JSON.stringify(data) === JSON.stringify(graph.data)) return;
  const prev = opening ? new Map() : new Map(graph.data.nodes.map((p, i) => [p, graph.pos[i]]));
  const settled = opening || still ? layoutGraph(data, prev) : null; // the same steps the frames will take: its size fits the view
  graph.data = data;
  graph.near = data.nodes.map(() => new Set());
  for (const [a, b] of data.edges) { graph.near[a].add(b); graph.near[b].add(a); }
  graph.pos = (still ? settled : layoutGraph(data, prev, 0)).map(p => ({ lit: still ? 1 : 0, ...p }));
  graph.steps = graphSteps(data.nodes.length);
  graph.step = still ? graph.steps : opening ? 0 : graph.steps * 0.2 | 0;
  graph.hover = -1;
  graph.drag = null;
  if (opening) fitGraph(settled);
  wakeGraph();
}

function fitGraph(ps) {
  const c = $('#noteGraph');
  if (!ps.length) return;
  const xs = ps.map(p => p.x), ys = ps.map(p => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  graph.cx = (x0 + x1) / 2;
  graph.cy = (y0 + y1) / 2;
  graph.k = Math.min(((c.clientWidth || 600) - 140) / (x1 - x0 + 1), ((c.clientHeight || 400) - 110) / (y1 - y0 + 1), 1.8);
}

function graphFrame(now) {
  graph.frame = 0;
  if (!graph.on || !sentryOpen()) return;
  if (now - graph.last < 12) return wakeGraph(); // the same pace on a fast screen
  graph.last = now;
  const still = stillGraph(), moving = !still && graph.step < graph.steps, h = graph.hover;
  if (moving) stepGraph(graph.pos, graph.data.edges, graphHeat(graph.step++, graph.steps), graph.drag?.moved ? graph.drag.node : -1);
  let fading = false;
  graph.pos.forEach((p, i) => {
    const to = h < 0 || i === h || graph.near[h].has(i) ? 1 : 0.18;
    p.lit = still || Math.abs(to - p.lit) < 0.02 ? to : p.lit + (to - p.lit) * 0.18;
    fading ||= p.lit !== to;
  });
  paintGraph();
  if (moving || fading) wakeGraph();
}

const toScreen = (p, w, h) => [w / 2 + (p.x - graph.cx) * graph.k, h / 2 + (p.y - graph.cy) * graph.k];
const nodeRadius = p => p.r * Math.min(1.6, Math.max(0.6, Math.sqrt(graph.k)));
const folderOf = path => (path.includes('/') ? path.split('/')[0] : '');

function paintGraph() {
  const c = $('#noteGraph'), w = c.clientWidth, h = c.clientHeight, dpr = devicePixelRatio || 1, { nodes, edges } = graph.data;
  if (!w) return;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const g = c.getContext('2d'), css = getComputedStyle(document.documentElement), color = v => css.getPropertyValue(v).trim();
  const [bg, fg, dim, accent] = ['--bg', '--fg', '--dim', '--accent'].map(color), open = nodes.indexOf(openNote.path), hover = graph.hover;
  const folders = [...new Set(nodes.map(folderOf))].sort(), named = folders.filter(Boolean);
  const paint = f => (f ? termTheme[FOLDER_COLORS[named.indexOf(f) % FOLDER_COLORS.length]] : fg);
  const at = graph.pos.map(p => toScreen(p, w, h));
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  for (const [a, b] of edges) {
    const hot = a === hover || b === hover;
    g.globalAlpha = graph.pos[a].lit * graph.pos[b].lit * (hot ? 0.9 : 0.4);
    g.strokeStyle = hot ? paint(folderOf(nodes[hover])) : dim;
    g.lineWidth = hot ? 1.5 : 1;
    g.beginPath(); g.moveTo(...at[a]); g.lineTo(...at[b]); g.stroke();
  }
  nodes.forEach((path, i) => {
    const p = graph.pos[i], r = nodeRadius(p);
    g.globalAlpha = p.lit;
    g.fillStyle = paint(folderOf(path));
    g.beginPath(); g.arc(...at[i], r, 0, 2 * Math.PI); g.fill();
    if (i !== open) return;
    g.strokeStyle = accent;
    g.lineWidth = 2;
    g.beginPath(); g.arc(...at[i], r + 4, 0, 2 * Math.PI); g.stroke();
  });
  // Labels come in as the nodes calm down. First the hovered note and its neighbours, then the open
  // one, then by links.
  // shortcut: at most 300 at once, so a label may cover a small node in a bigger vault.
  const calm = Math.min(1, Math.max(0, (0.45 - graphHeat(graph.step, graph.steps)) / 0.3));
  g.font = "12px 'Segoe UI Variable Text', 'Segoe UI', sans-serif";
  g.textBaseline = 'top';
  g.lineJoin = 'round';
  const rank = i => (i === hover ? 1e6 : hover >= 0 && graph.near[hover].has(i) ? 1e5 : i === open ? 1e4 : 0) + graph.pos[i].links;
  const items = nodes.map((path, i) => ({ i, x: at[i][0], y: at[i][1], r: nodeRadius(graph.pos[i]) + (i === open ? 5 : 0), name: path.split('/').pop().replace(/\.md$/i, '') }))
    .filter(n => n.x > 0 && n.x < w && n.y > 0 && n.y < h).sort((a, b) => rank(b.i) - rank(a.i)).slice(0, 300);
  for (const n of items) n.w = graph.pos[n.i].w ||= g.measureText(n.name).width;
  if (calm) placeLabels(items, 15).forEach((spot, j) => {
    if (!spot) return;
    const { i, name } = items[j];
    g.globalAlpha = calm * graph.pos[i].lit;
    g.strokeStyle = bg; // keeps lines out of the letters
    g.lineWidth = 3;
    g.strokeText(name, spot.x, spot.y);
    g.fillStyle = i === open || i === hover || graph.near[hover]?.has(i) ? fg : dim;
    g.fillText(name, spot.x, spot.y);
  });
  g.globalAlpha = 1;
  if (named.length) folders.forEach((f, i) => { // which colour is which folder
    const y = h - 14 - (folders.length - i) * 18;
    g.fillStyle = paint(f);
    g.beginPath(); g.arc(18, y + 7, 4, 0, 2 * Math.PI); g.fill();
    g.fillStyle = dim;
    g.fillText(f || 'top level', 30, y);
  });
}

// graphHit is the node under the pointer, or -1.
function graphHit(e) {
  const r = $('#noteGraph').getBoundingClientRect();
  let best = -1, bestD = Infinity;
  graph.pos.forEach((p, i) => {
    const [x, y] = toScreen(p, r.width, r.height), d = Math.hypot(x - (e.clientX - r.left), y - (e.clientY - r.top));
    if (d < nodeRadius(p) + 6 && d < bestD) { best = i; bestD = d; }
  });
  return best;
}

function hoverGraph(i) {
  $('#noteGraph').style.cursor = i < 0 ? '' : 'pointer';
  if (i === graph.hover) return;
  graph.hover = i;
  wakeGraph();
}

$('#noteGraphBtn').onclick = () => setGraph(!graph.on);
$('#noteGraph').onpointerdown = e => {
  $('#noteGraph').setPointerCapture(e.pointerId);
  graph.drag = { node: graphHit(e), x: e.clientX, y: e.clientY, moved: false };
};
$('#noteGraph').onpointermove = e => {
  const d = graph.drag;
  if (!d) return hoverGraph(graphHit(e));
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 3) d.moved = true;
  if (!d.moved) return;
  const p = graph.pos[d.node], dx = (e.clientX - d.x) / graph.k, dy = (e.clientY - d.y) / graph.k;
  if (p) { p.x += dx; p.y += dy; graph.step = Math.min(graph.step, graph.steps * 0.2 | 0); } // the others follow
  else { graph.cx -= dx; graph.cy -= dy; }
  d.x = e.clientX;
  d.y = e.clientY;
  wakeGraph();
};
$('#noteGraph').onpointerup = e => {
  const d = graph.drag, path = d && !d.moved && graph.data.nodes[d.node];
  graph.drag = null;
  if (path) { setGraph(false); pickNote(path); } else hoverGraph(graphHit(e));
};
$('#noteGraph').onpointercancel = () => { graph.drag = null; };
$('#noteGraph').onpointerleave = () => hoverGraph(-1);
$('#noteGraph').onwheel = e => { // zoom around the pointer
  e.preventDefault();
  const r = $('#noteGraph').getBoundingClientRect(), k = Math.min(8, Math.max(0.1, graph.k * Math.exp(-e.deltaY / 500)));
  const mx = e.clientX - r.left - r.width / 2, my = e.clientY - r.top - r.height / 2;
  graph.cx += mx / graph.k - mx / k;
  graph.cy += my / graph.k - my / k;
  graph.k = k;
  wakeGraph();
};
new ResizeObserver(wakeGraph).observe($('#noteGraph'));

// ---- settings and events ---------------------------------------------------------

async function saveSentryCfg() {
  const dir = $('#sentryDir').value.trim(), cmd = $('#sentryCmd').value.trim();
  const moved = dir !== sentryCfg.dir;
  while (moved && noteDirty()) { // the note belongs to the folder that is still set
    if (!(await saveNote(false))) { $('#sentryDir').value = sentryCfg.dir; return; }
  }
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
$('#noteSave').onclick = () => saveNote(true);
addEventListener('beforeunload', stashNote);
