'use strict';
// The first of the files served together as /app.js (see server.v); this one has no
// DOM access, so js/test.js runs it in node.

// ---- layout tree: { pane: id } | { split: 'row' | 'col', ratio, a, b } ----------
// 'row' puts a left of b, 'col' puts a above b; ratio is a's share.

const clampRatio = r => Math.min(0.9, Math.max(0.1, r));
const leaf = id => ({ pane: id });
const chain = (ids, split) => (ids.length === 1 ? leaf(ids[0])
  : { split, ratio: 1 / ids.length, a: leaf(ids[0]), b: chain(ids.slice(1), split) });
// Presets take every pane id in order; panes beyond the preset's count join its last strip.
const PRESETS = {
  '2×2': { n: 4, build: ids => ({ split: 'col', ratio: 0.5, a: chain(ids.slice(0, 2), 'row'), b: chain(ids.slice(2), 'row') }) },
  '3+2': { n: 5, build: ids => ({ split: 'col', ratio: 0.5, a: chain(ids.slice(0, 3), 'row'), b: chain(ids.slice(3), 'row') }) },
  '1+3': { n: 4, build: ids => ({ split: 'row', ratio: 0.55, a: leaf(ids[0]), b: chain(ids.slice(1), 'col') }) },
};

function leaves(n, out = []) {
  if (n.pane) out.push(n.pane); else { leaves(n.a, out); leaves(n.b, out); }
  return out;
}
function replaceLeaf(n, id, fn) {
  if (n.pane) return n.pane === id ? fn(n) : n;
  return { ...n, a: replaceLeaf(n.a, id, fn), b: replaceLeaf(n.b, id, fn) };
}
function removeLeaf(n, id) {
  if (n.pane) return n.pane === id ? null : n;
  const a = removeLeaf(n.a, id), b = removeLeaf(n.b, id);
  return a && b ? { ...n, a, b } : a || b;
}
function pathTo(n, id, path = []) {
  if (n.pane) return n.pane === id ? path : null;
  return pathTo(n.a, id, [...path, n]) || pathTo(n.b, id, [...path, n]);
}
function defaultTree(ids) {
  if (ids.length <= 3) return chain(ids, 'row');
  const half = Math.ceil(ids.length / 2);
  return { split: 'col', ratio: 0.5, a: chain(ids.slice(0, half), 'row'), b: chain(ids.slice(half), 'row') };
}
// sanitize turns a saved tree into one that holds exactly `ids`, each once.
function sanitize(t, ids) {
  const seen = new Set();
  const clean = n => {
    if (!n || typeof n !== 'object') return null;
    if (typeof n.pane === 'string') {
      if (!ids.includes(n.pane) || seen.has(n.pane)) return null;
      seen.add(n.pane);
      return leaf(n.pane);
    }
    if (n.split !== 'row' && n.split !== 'col') return null;
    const a = clean(n.a), b = clean(n.b);
    return a && b ? { split: n.split, ratio: clampRatio(+n.ratio || 0.5), a, b } : a || b;
  };
  let tree = clean(t);
  if (!tree) return ids.length ? defaultTree(ids) : null;
  for (const id of ids.filter(id => !seen.has(id))) {
    const last = leaves(tree).at(-1);
    tree = replaceLeaf(tree, last, n => ({ split: 'row', ratio: 0.5, a: n, b: leaf(id) }));
  }
  return tree;
}

// ---- text helpers -------------------------------------------------------------

// localServers finds the local URLs a dev server printed, ready to open here.
function localServers(text) {
  const found = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d{2,5}/g) || [];
  return [...new Set(found.map(u => u.replace(/0\.0\.0\.0|\[::\]/, 'localhost')))]; // listening on all: open locally
}

// parseHeaders reads "Name: value" lines; lines without a name are skipped.
function parseHeaders(text) {
  const headers = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return headers;
}

// ---- typing into an agent -------------------------------------------------------

const sleep = ms => new Promise(r => setTimeout(r, ms));

// inTurn runs the jobs that type into a pane one after another, so two agents' messages never mix.
function inTurn(p, job) {
  return p.typing = Promise.resolve(p.typing).catch(() => {}).then(job);
}

// draftMarks counts on Claude's screen what a text typed into its message box leaves there: the
// text's end (all of a short one, behind the box's >), or the [Pasted text #1] a long one becomes.
function draftMarks(screen, text) {
  const bare = s => s.replace(/[\s│]+/g, '').replace(/❯/g, '>');
  const t = bare(text), shown = bare(screen);
  return [t.length > 24 || t[0] === '!' ? t.slice(-24) : '>' + t, '[Pastedtext#'].map(mark => shown.split(mark).length - 1);
}

// submitMessage types text into the agent in pane p and presses Enter a moment later: Claude and
// some others take text and Enter arriving together for a paste and leave it unsent. In a dialog
// that Enter would mean yes, and Claude's hooks do not tell when one is open. But a dialog hides
// the message box, so Enter is pressed only once the text shows there.
async function submitMessage(p, text, press, screen) {
  // In Claude a raw LF is a newline in the prompt; elsewhere a newline could submit early.
  const claude = p.inClaude, before = draftMarks(screen(p), text), until = Date.now() + DRAFT_WAIT_MS;
  press(p, claude ? text.replace(/\r\n?/g, '\n') : text.replace(/\s*[\r\n]+\s*/g, ' '));
  await sleep(300);
  while (claude && !draftMarks(screen(p), text).some((n, i) => n > before[i])) {
    if (Date.now() > until) throw new Error('Enter was not pressed: the message did not show up in Claude\'s message box, so a prompt may be open. Look with read_pane; answer a prompt with one character or keys and send the message again, or press keys ["enter"] if the text is there');
    await sleep(100);
  }
  if (claude && !p.inClaude) throw new Error('Claude ended while the message was typed, so it was not sent; the text may be at the shell prompt');
  press(p, '\r');
}
const DRAFT_WAIT_MS = 4000; // a busy PC draws late

// ---- island (the pill at the top of the screen, island.h) ------------------------

// islandSummary is the collapsed pill's text: agents by how much they need you, then
// unread notifications.
function islandSummary(statuses, unread, away) {
  const count = s => statuses.filter(x => x === s).length;
  const parts = [[count('claude-ask'), 'needs you'], [count('claude-wait'), 'your turn'], [count('claude-busy'), 'working'], [unread, 'new']]
    .filter(([n]) => n).map(([n, text]) => `${n} ${text}`);
  return (parts.join(' · ') || 'Valentine') + (away ? ' · away' : '');
}

// islandWire encodes the island's model the way island.h reads it: one item per line,
// fields split by tabs. Text loses its tabs and line breaks and is cut to what fits.
function islandWire({ cfg, sum, urgent, alert, rows }) {
  const clean = (v, max) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim().slice(0, max);
  return [
    ['cfg', cfg.on ? 1 : 0, cfg.pos, cfg.size, cfg.bg, cfg.accent, cfg.opacity, cfg.hideIdle ? 1 : 0],
    ['sum', clean(sum, 150), urgent ? 1 : 0],
    ['alert', alert.seq, alert.color, clean(alert.title, 150), clean(alert.detail, 300)],
    ...rows.slice(0, 7).map(r => ['row', clean(r.key, 60), r.color, clean(r.title, 150), clean(r.detail, 300), (r.buttons || []).join(',')]),
  ].map(f => f.map(v => clean(v, 300)).join('\t')).join('\n');
}

// parseLrc reads synced lyrics ("[01:02.50] line", several stamps per line allowed) into
// [milliseconds, text] pairs in time order.
function parseLrc(lrc) {
  const out = [];
  for (const line of String(lrc || '').split(/\r?\n/)) {
    const stamps = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!stamps.length) continue;
    const text = line.slice(stamps.at(-1).index + stamps.at(-1)[0].length).replace(/\t/g, ' ').trim();
    for (const m of stamps) out.push([Math.round((Number(m[1]) * 60 + Number(m[2])) * 1000), text]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

// GitHub notification reasons worth interrupting you for.
const GITHUB_IMPORTANT = new Set(['review_requested', 'mention', 'team_mention', 'assign', 'security_alert', 'ci_activity']);

// githubLink turns a notification's API subject URL into its page on github.com.
function githubLink(n) {
  const repo = n.repository?.html_url || 'https://github.com/notifications';
  const m = /\/repos\/[^/]+\/[^/]+\/(pulls|issues|commits|releases)\/([^/]+)$/.exec(n.subject?.url || '');
  if (!m) return n.reason === 'ci_activity' ? repo + '/actions' : repo;
  if (m[1] === 'releases') return repo + '/releases';
  return `${repo}/${{ pulls: 'pull', issues: 'issues', commits: 'commit' }[m[1]]}/${m[2]}`;
}

// ---- Sentry notes vault (sentry.js) ----------------------------------------------
// Notes are paths relative to the vault root with '/' separators; `notes` maps a path to
// its text.

// The two ways a note links to a note; both regexes also run on escaped text (mdInline).
const WIKI_LINK = /\[\[([^\]\n\0]+?)\]\]/g;
const FILE_LINK = /\[([^[\]]+)\]\((?![a-z][a-z\d+.-]*:|\/\/)([^\s()\0]+?\.md)(?:#[^\s()\0]*)?\)/gi;
const wikiTarget = link => link.split('|')[0].split('#')[0].trim();

// noteLinks lists the targets of a note's [[wikilinks]], without #heading or |alias.
function noteLinks(text) {
  return [...String(text).matchAll(WIKI_LINK)].map(m => wikiTarget(m[1])).filter(Boolean);
}

// resolveNote finds the note a link means: its exact path, else the shortest path with
// that file name, as Obsidian does (any case); null when there is none.
function resolveNote(target, paths) {
  const want = (/\.md$/i.test(target) ? target : target + '.md').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const exact = paths.find(p => p.toLowerCase() === want);
  if (exact) return exact;
  const name = want.split('/').pop();
  return paths.filter(p => p.toLowerCase().split('/').pop() === name).sort((a, b) => a.length - b.length)[0] || null;
}

// newNotePath is where a link to a missing note creates it.
const newNotePath = target => target.replace(/\\/g, '/').replace(/^\/+/, '') + (/\.md$/i.test(target) ? '' : '.md');

// linkPath is the vault path a relative link in the note `from` means; null when it leaves the vault.
function linkPath(from, href) {
  try { href = decodeURIComponent(href); } catch { /* a bare %: taken as it is */ }
  const out = href.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const part of href.replace(/\\/g, '/').split('/')) {
    if (part === '..') { if (!out.length) return null; out.pop(); } else if (part && part !== '.') out.push(part);
  }
  return out.join('/');
}

// linkedNotes lists the notes a note links to, by [[name]] or by [text](file.md). Links shown as
// code and links to missing notes are left out.
function linkedNotes(path, text, paths) {
  const prose = String(text).replace(/^[ \t]*(`{3,}(?!.*`)|~{3,})[^]*?(?:\n[ \t]*\1[`~]*[ \t]*\r?$|$(?![^]))/gm, '').replace(/`[^`\n]+`/g, '');
  const files = [...prose.matchAll(FILE_LINK)].map(m => linkPath(path, m[2])?.toLowerCase());
  return [...noteLinks(prose).map(t => resolveNote(t, paths)), ...files.map(f => paths.find(p => p.toLowerCase() === f))].filter(Boolean);
}

// backlinks lists the notes that link to path.
function backlinks(path, notes) {
  const paths = [...notes.keys()];
  return paths.filter(p => p !== path && linkedNotes(p, notes.get(p), paths).includes(path)).sort();
}

// searchNotes finds q (any case) in note paths and lines, at most max hits; line 0 is a
// match in the path.
function searchNotes(q, notes, max = 200) {
  const want = q.trim().toLowerCase(), hits = [];
  if (!want) return hits;
  for (const path of [...notes.keys()].sort()) {
    if (path.toLowerCase().includes(want)) hits.push({ path, line: 0, text: '' });
    String(notes.get(path)).split('\n').forEach((l, i) => {
      if (l.toLowerCase().includes(want)) hits.push({ path, line: i + 1, text: l.trim().slice(0, 200) });
    });
    if (hits.length >= max) break;
  }
  return hits.slice(0, max);
}

const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// mdInline renders inline markdown. The text is escaped before any rule runs, so a note can never
// inject markup. Finished pieces (code, links) wait in `kept` behind a \0number\0 mark, so later
// rules see around them but not into them. A line break stays a line break, as in Obsidian.
function mdInline(s) {
  const kept = [], keep = html => `\0${kept.push(html) - 1}\0`;
  const put = t => t.replace(/\0(\d+)\0/g, (_, i) => put(kept[i]));
  const style = t => t
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/gs, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(.+?)~~/gs, '<del>$1</del>');
  const link = (kind, target, label) => keep(`<a data-${kind}="${target}" tabindex="0" role="link">${style(label)}</a>`);
  return put(style(escHtml(s.replace(/\0/g, ''))
    .replace(/`([^`]+)`/g, (_, code) => keep(`<code>${code}</code>`))
    .replace(WIKI_LINK, (_, t) => link('note', wikiTarget(t), (t.split('|')[1] || t.split('|')[0]).trim()))
    .replace(/\[([^[\]]+)\]\((https?:\/\/[^\s)\0]+)\)/g, (_, label, url) => link('url', url, label))
    .replace(FILE_LINK, (_, label, file) => link('file', file, label))
    .replace(/https?:\/\/(?:(?!&(?:lt|gt|quot|#39);)[^\s\0])+/g, found => { // a bare address, without the sentence's punctuation
      const url = found.replace(found.includes('(') ? /[.,:!?*~]+$/ : /[.,:!?*~)]+$/, '');
      return link('url', url, url) + found.slice(url.length);
    }))).replace(/\n/g, '<br>');
}

// splitLines cuts text into lines that keep their line breaks; lineText is a line without its own.
const splitLines = text => text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) || [];
const lineText = line => line.replace(/(?:\r\n|\r|\n)$/, '');

const FENCE = /^\s*(`{3,}(?!.*`)|~{3,})/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const tableCells = row => row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));

// blockMark is the marker a heading, quote line, list item or task starts with, indent included
// ("  - [ ] "): the editor draws it instead of showing it. '' for any other line.
const blockMark = line => (RULE.test(line) ? ''
  : (/^(?:#{1,6}[ \t]+|\s*>[ \t]?|\s*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\](?:[ \t]+|$))?)/.exec(line) || [''])[0]);

// noteBlocks cuts a note into the blocks the window shows and edits: { kind, raw, start, mark,
// depth, html }. The raws joined are the note, byte for byte. Kinds: h, p, li (n is the number of
// an ordered item), q (one quote line), code, table, hr, gap (blank lines).
function noteBlocks(note) {
  const text = String(note), lines = splitLines(text), blocks = [], at = i => lineText(lines[i] ?? '');
  const kindAt = i => {
    const line = at(i), mark = blockMark(line);
    if (!line.trim()) return 'gap';
    if (FENCE.test(line)) return 'code';
    if (RULE.test(line)) return 'hr';
    if (mark) return mark[0] === '#' ? 'h' : /^\s*>/.test(mark) ? 'q' : 'li';
    const table = line.includes('|') && at(i + 1).includes('|') && TABLE_RULE.test(at(i + 1));
    return table && tableCells(line).length === tableCells(at(i + 1)).length ? 'table' : 'p';
  };
  let levels = [], start = 0; // levels: the open lists around this line, outermost first
  for (let i = 0; i < lines.length;) {
    const from = i, line = at(i), kind = kindAt(i++), b = { kind, start, mark: kind === 'code' ? '' : blockMark(line), depth: 0 };
    const indent = /^\s*/.exec(line)[0].replace(/\t/g, '    ').length;
    let body = line.slice(b.mark.length);
    if (kind === 'gap') while (i < lines.length && !at(i).trim()) i++;
    else if (kind === 'li') {
      while (levels.length && indent < levels.at(-1).indent) levels.pop();
      const ol = /\d+/.exec(b.mark)?.[0], top = levels.at(-1);
      if (!top || indent >= top.indent + 2) levels.push({ indent, n: ol && +ol });
      else top.n = ol && (top.n === undefined ? +ol : top.n + 1);
      b.n = levels.at(-1).n;
      b.depth = levels.length - 1;
      while (i < lines.length && /^(\s{2}|\t)/.test(at(i)) && kindAt(i) === 'p') body += '\n' + at(i++); // the item's text goes on
    } else if (levels.length && indent >= 2 && kind !== 'h') b.depth = levels.length; // belongs to the item above
    else levels = [];
    if (kind === 'code') {
      const end = new RegExp(`^\\s*${FENCE.exec(line)[1]}+\\s*$`);
      while (i < lines.length && !end.test(at(i))) i++;
      body = lines.slice(from + 1, i++).map(lineText).join('\n');
    } else if (kind === 'table') {
      while (i < lines.length && at(i).trim() && at(i).includes('|')) i++;
      const side = tableCells(at(from + 1)).map(c => (/^:-+:$/.test(c) ? 'center' : /:$/.test(c) ? 'right' : 'left'));
      const row = (n, tag) => { const c = tableCells(at(n)); return `<tr>${side.map((s, j) => `<${tag} style="text-align:${s}">${mdInline(c[j] ?? '')}</${tag}>`).join('')}</tr>`; };
      body = `<table><thead>${row(from, 'th')}</thead><tbody>${lines.slice(from + 2, i).map((_, j) => row(from + 2 + j, 'td')).join('')}</tbody></table>`;
    } else if (kind === 'p') while (i < lines.length && kindAt(i) === 'p') body += '\n' + at(i++);
    b.raw = lines.slice(from, i).join('');
    start += b.raw.length;
    b.html = blockHtml(b, { code: () => `<code>${escHtml(body)}</code>`, table: () => body, hr: () => '<hr>' }[kind]?.() ?? mdInline(body));
    blocks.push(b);
  }
  return blocks;
}

// blockHtml is a block's element around its content; while the block is edited, that content is
// the text field, so the text stays where it was and keeps its size.
function blockHtml(b, inner) {
  const depth = b.depth ? ` style="--depth:${b.depth}"` : '';
  if (b.kind === 'h') return `<h${b.mark.trim().length}>${inner}</h${b.mark.trim().length}>`;
  if (b.kind === 'q') return `<blockquote${depth}>${inner}</blockquote>`;
  if (b.kind === 'code') return `<pre${depth}>${inner}</pre>`;
  if (b.kind === 'p') return `<p${depth}>${inner}</p>`;
  if (b.kind !== 'li') return `<div class="${b.kind}"${depth}>${b.kind === 'gap' ? '' : inner}</div>`;
  const task = /\[(.)\]/.exec(b.mark), tag = b.n === undefined ? 'ul' : 'ol';
  const box = task ? `<input type="checkbox"${task[1] === ' ' ? '' : ' checked'} aria-label="Done">` : '';
  return `<${tag}${depth}><li${b.n === undefined ? '' : ` value="${b.n}"`}${task ? ' class="task"' : ''}>${box}<div>${inner}</div></li></${tag}>`;
}

// rewriteLines gives `old` the text of a text field (line breaks as \n), line by line: lines that
// did not change keep their bytes, new ones end in eol.
function rewriteLines(old, text, eol) {
  const was = splitLines(old), now = text.split('\n');
  if (lineText(old) !== old || !old) was.push('');
  let a = 0, z = 0;
  while (a < was.length && a < now.length && lineText(was[a]) === now[a]) a++;
  while (z < was.length - a && z < now.length - a && lineText(was.at(-1 - z)) === now.at(-1 - z)) z++;
  return now.map((line, i) => {
    const same = i < a ? was[i] : i >= now.length - z ? was[i + was.length - now.length] : i < was.length - z ? was[i] : '';
    return line + (i === now.length - 1 ? '' : same.slice(lineText(same).length) || eol);
  }).join('');
}

// paragraphPads are the line breaks around a new paragraph at `at` (the start of a line, or the
// end of the note) that keep it apart from its neighbours.
function paragraphPads(text, at, eol) {
  const above = splitLines(text.slice(0, at)).at(-1), below = splitLines(text.slice(at))[0];
  const open = above !== undefined && lineText(above) === above; // the last line has no line break yet
  return [(open ? eol : '') + (above === undefined || !above.trim() ? '' : eol),
    below === undefined ? (open ? '' : eol) : eol + (below.trim() ? eol : '')];
}

// dropLine removes the emptied line at `at`, and one of the two blank lines that then meet.
function dropLine(text, at) {
  const above = splitLines(text.slice(0, at)), below = splitLines(text.slice(at)).slice(1);
  if (!above.at(-1)?.trim() && !below[0]?.trim()) (below.length ? below.shift() : above.pop());
  return above.join('') + below.join('');
}

// sourceOffset finds a place in a block's markdown from `shown`, the rendered text before it: the
// markdown holds the same characters in the same order, with markers in between.
function sourceOffset(source, shown) {
  let at = 0;
  for (const c of shown) {
    const i = source.indexOf(c, at);
    if (i >= 0) at = i + c.length;
  }
  return at;
}

// noteGraph turns the vault into a graph: every note a node, every link between two
// notes an edge (once per pair, either direction). Links to missing notes draw nothing.
function noteGraph(notes) {
  const nodes = [...notes.keys()].sort(), at = new Map(nodes.map((p, i) => [p, i])), seen = new Set(), edges = [];
  for (const p of nodes) {
    for (const q of linkedNotes(p, notes.get(p), nodes)) {
      if (q === p) continue;
      const [a, b] = [at.get(p), at.get(q)].sort((x, y) => x - y);
      if (!seen.has(a + ',' + b)) { seen.add(a + ',' + b); edges.push([a, b]); }
    }
  }
  return { nodes, edges };
}

// graphSteps is how many steps a layout of n notes gets.
// shortcut: O(n²) per step, so big vaults get fewer steps (rougher) instead of freezing the
// window; a quadtree (Barnes-Hut) would be the upgrade if thousands of notes become common.
const graphSteps = n => Math.max(20, Math.min(150, Math.floor(3e7 / (n * n + 1))));
// graphHeat is how far nodes may still move after `s` of `steps`: 1 at first, 0 at the end.
const graphHeat = (s, steps) => (s >= steps ? 0 : 0.004 ** (s / steps));

// layoutGraph places a graph's nodes as { x, y, vx, vy, r }, r growing with the number of links.
// prev (path -> placed node) keeps nodes that were already placed where they were, so a changed
// vault does not reshuffle the picture. Deterministic: new nodes start on a spiral, not at random.
function layoutGraph({ nodes, edges }, prev = new Map(), steps = graphSteps(nodes.length)) {
  const links = nodes.map(() => 0);
  for (const [a, b] of edges) { links[a]++; links[b]++; }
  const pos = nodes.map((p, i) => ({
    x: 14 * Math.sqrt(i + 1) * Math.cos(2.4 * i), y: 14 * Math.sqrt(i + 1) * Math.sin(2.4 * i), vx: 0, vy: 0,
    ...prev.get(p), r: 4 + 2.2 * Math.sqrt(links[i]), links: links[i],
  }));
  for (let s = 0; s < steps; s++) stepGraph(pos, edges, graphHeat(s, steps));
  return pos;
}

// stepGraph moves the nodes one step: they repel and never overlap, links pull, and a weak pull to
// the middle keeps lone notes near. held (an index) stays where the pointer has it.
function stepGraph(pos, edges, heat, held = -1) {
  for (let i = 0; i < pos.length; i++) {
    const p = pos[i];
    for (let j = i + 1; j < pos.length; j++) {
      const q = pos[j], dx = p.x - q.x, dy = p.y - q.y, d = Math.max(Math.sqrt(dx * dx + dy * dy), 1), room = p.r + q.r + 8;
      const k = heat * 420 / (d * d) + (d < room ? (room - d) / d * 0.35 : 0);
      p.vx += dx * k; p.vy += dy * k; q.vx -= dx * k; q.vy -= dy * k;
    }
    p.vx -= p.x * 0.06 * heat; p.vy -= p.y * 0.06 * heat;
  }
  for (const [a, b] of edges) { // the note with fewer links moves more, so hubs stay calm
    const p = pos[a], q = pos[b], dx = q.x - p.x, dy = q.y - p.y, d = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
    const k = heat * (d - 55) / d / Math.min(p.links, q.links), share = q.links / (p.links + q.links);
    p.vx += dx * k * share; p.vy += dy * k * share; q.vx -= dx * k * (1 - share); q.vy -= dy * k * (1 - share);
  }
  pos.forEach((p, i) => {
    if (i === held) { p.vx = p.vy = 0; return; }
    p.vx *= 0.6; p.vy *= 0.6;
    p.x += p.vx; p.y += p.vy;
  });
}

// placeLabels finds room for the labels of `items` ({ x, y, r, w }: a node and its label's width),
// first ones first: under, over or beside the node. null where a label would cover another label or
// node.
function placeLabels(items, h) {
  const taken = items.map(n => [n.x - n.r, n.y - n.r, n.x + n.r, n.y + n.r]);
  return items.map((n, i) => {
    for (const [x, y] of [[n.x - n.w / 2, n.y + n.r + 3], [n.x - n.w / 2, n.y - n.r - 3 - h], [n.x + n.r + 5, n.y - h / 2], [n.x - n.r - 5 - n.w, n.y - h / 2]]) {
      if (taken.some((t, j) => j !== i && x < t[2] && x + n.w > t[0] && y < t[3] && y + h > t[1])) continue;
      taken.push([x, y, x + n.w, y + h]);
      return { x, y };
    }
    return null;
  });
}

const KEYS = {
  enter: '\r', escape: '\x1b', tab: '\t', 'shift+tab': '\x1b[Z', backspace: '\x7f',
  up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D',
};

// keyBytes is what a terminal sends for a named key (send_text's keys). appCursor: the program
// asked for application cursor keys, so the arrows are ESC O A instead of ESC [ A.
function keyBytes(name, appCursor) {
  const k = String(name).toLowerCase(), ctrl = /^ctrl\+([a-z])$/.exec(k);
  if (ctrl) return String.fromCharCode(ctrl[1].charCodeAt(0) - 96);
  if (!Object.hasOwn(KEYS, k)) throw new Error(`unknown key "${name}"; use ctrl+a to ctrl+z, ${Object.keys(KEYS).join(', ')}`);
  return appCursor ? KEYS[k].replace(/\[(?=[A-D]$)/, 'O') : KEYS[k];
}

// osc52Text decodes an OSC 52 clipboard write ("c;<base64>"): what Claude Code's fullscreen
// view and tmux or vim over ssh copy with. null for a read request ("?") or bad data.
function osc52Text(data) {
  const b64 = data.slice(data.indexOf(';') + 1);
  if (!data.includes(';') || !b64 || b64 === '?') return null;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
  } catch {
    return null;
  }
}
