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

// opensPrompt tells whether a Claude hook event means a dialog now waits for keys. Claude also
// notifies about an idle session or a finished login; those leave the message box open.
// shortcut: an MCP server's form is known only from its notification, about 6 s after it opens.
function opensPrompt({ event, notice, message }) {
  if (event === 'PermissionRequest') return true; // at once; permission_prompt comes 6 s later
  if (event !== 'Notification') return false;
  return notice ? /^(permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input)$/.test(notice)
    : /permission/i.test(message); // a Claude too old to name the type
}

// answersPrompt tells whether keystrokes close Claude's dialog: Enter, Escape or an option's number.
// shortcut: a dialog with several questions stays open after the first answer, and nothing says so.
const answersPrompt = data => data.includes('\r') || /^[\x1b1-9]$/.test(data);

// inTurn runs the jobs that type into a pane one after another, so two agents' messages never mix.
function inTurn(p, job) {
  return p.typing = Promise.resolve(p.typing).catch(() => {}).then(job);
}

// submitMessage types text into the agent in pane p and presses Enter a moment later: Claude and
// some others take text and Enter arriving together for a paste and leave it unsent. In a dialog
// that Enter would mean yes, so it is not pressed once one is open.
// shortcut: a dialog that opens less than a hook's trip (tens of ms) before the Enter is missed.
async function submitMessage(p, text, press) {
  if (p.prompting) throw new Error('Claude is showing a prompt in that pane and Enter would answer it. Answer with one character or keys, or close it with keys ["escape"], then send the message');
  // In Claude a raw LF is a newline in the prompt; elsewhere a newline could submit early.
  const claude = !!p.inClaude;
  press(p, claude ? text.replace(/\r\n?/g, '\n') : text.replace(/\s*[\r\n]+\s*/g, ' '));
  await sleep(300);
  if (p.prompting) throw new Error('a prompt opened in that pane while the message was typed; the message is not sent, it may be in the input box');
  if (!!p.inClaude !== claude) throw new Error('the agent in that pane started or ended while the message was typed; it is not sent');
  press(p, '\r');
}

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

// noteLinks lists the targets of a note's [[wikilinks]], without #heading or |alias.
function noteLinks(text) {
  return [...String(text).matchAll(/\[\[([^\]\n]+?)\]\]/g)]
    .map(m => m[1].split('|')[0].split('#')[0].trim()).filter(Boolean);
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

// backlinks lists the notes that link to path.
function backlinks(path, notes) {
  const paths = [...notes.keys()];
  return paths.filter(p => p !== path && noteLinks(notes.get(p)).some(t => resolveNote(t, paths) === path)).sort();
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

// mdInline renders a line's inline markdown. The text is escaped before any rule runs, so
// a note can never inject markup; code spans are cut out first and left as they are.
function mdInline(s) {
  return escHtml(s).split(/(`[^`]+`)/).map((part, i) => (i % 2 ? `<code>${part.slice(1, -1)}</code>` : part
    .replace(/\[\[([^\]]+?)\]\]/g, (_, t) => {
      const [target, alias] = t.split('|');
      return `<a data-note="${target.split('#')[0].trim()}">${(alias || target).trim()}</a>`;
    })
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a data-url="$2">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(.+?)~~/g, '<del>$1</del>'))).join('');
}

// mdToHtml renders the markdown a vault holds: headings, lists and tasks, quotes, rules,
// fenced code and paragraphs, where a line break stays a line break (as in Obsidian).
// Tables and HTML are shown as text.
function mdToHtml(md) {
  const out = [], lines = String(md).replace(/\r\n?/g, '\n').split('\n');
  let list = '', para = [];
  const flush = () => { if (para.length) out.push(`<p>${para.map(mdInline).join('<br>')}</p>`); para = []; };
  const endList = () => { if (list) out.push(`</${list}>`); list = ''; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m = /^\s*(```|~~~)/.exec(line);
    if (m) {
      flush(); endList();
      const code = [];
      while (++i < lines.length && !lines[i].trim().startsWith(m[1])) code.push(lines[i]);
      out.push(`<pre><code>${escHtml(code.join('\n'))}</code></pre>`);
    } else if (!line.trim()) {
      flush(); endList();
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      flush(); endList();
      out.push(`<h${m[1].length}>${mdInline(m[2])}</h${m[1].length}>`);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush(); endList();
      out.push('<hr>');
    } else if ((m = /^\s*>\s?(.*)$/.exec(line))) {
      flush(); endList();
      out.push(`<blockquote>${mdInline(m[1])}</blockquote>`);
    } else if ((m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line))) {
      flush();
      const tag = /\d/.test(m[2]) ? 'ol' : 'ul';
      if (list !== tag) { endList(); out.push(`<${tag}>`); list = tag; }
      const task = /^\[([ xX])\]\s+(.*)$/.exec(m[3]);
      const body = task ? (task[1] === ' ' ? '☐ ' : '☑ ') + mdInline(task[2]) : mdInline(m[3]);
      out.push(`<li${m[1].replace(/\t/g, '  ').length >= 2 ? ' class="sub"' : ''}>${body}</li>`);
    } else {
      endList();
      para.push(line);
    }
  }
  flush(); endList();
  return out.join('\n');
}

// noteGraph turns the vault into a graph: every note a node, every [[wikilink]] between two
// notes an edge (once per pair, either direction). Links to missing notes draw nothing.
function noteGraph(notes) {
  const nodes = [...notes.keys()].sort(), at = new Map(nodes.map((p, i) => [p, i])), seen = new Set(), edges = [];
  for (const p of nodes) {
    for (const t of noteLinks(notes.get(p))) {
      const q = resolveNote(t, nodes);
      if (!q || q === p) continue;
      const [a, b] = [at.get(p), at.get(q)].sort((x, y) => x - y);
      if (!seen.has(a + ',' + b)) { seen.add(a + ',' + b); edges.push([a, b]); }
    }
  }
  return { nodes, edges };
}

// layoutGraph places a graph's nodes with a force simulation: they repel, edges pull, and
// a weak pull to the middle keeps lone notes near. prev (path -> {x, y}) keeps nodes that
// were already placed where they were, so a changed vault does not reshuffle the picture.
// Deterministic: new nodes start on a circle, not at random.
// shortcut: O(n²) per step, so big vaults get fewer steps (rougher) instead of freezing the
// window; a quadtree (Barnes-Hut) would be the upgrade if thousands of notes become common.
function layoutGraph({ nodes, edges }, prev = new Map(), steps = Math.max(20, Math.min(300, Math.floor(3e7 / (nodes.length ** 2 + 1))))) {
  const n = nodes.length, pos = nodes.map((p, i) => prev.get(p) ? { ...prev.get(p) }
    : { x: 200 * Math.cos(2.4 * i) * Math.sqrt(i + 1) / Math.sqrt(n), y: 200 * Math.sin(2.4 * i) * Math.sqrt(i + 1) / Math.sqrt(n) });
  for (let s = 0; s < steps; s++) {
    const heat = 1 - s / steps, f = pos.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = pos[i].x - pos[j].x, dy = pos[i].y - pos[j].y, d2 = Math.max(dx * dx + dy * dy, 1), k = 900 / d2;
        f[i].x += dx * k; f[i].y += dy * k; f[j].x -= dx * k; f[j].y -= dy * k;
      }
      f[i].x -= pos[i].x * 0.05; f[i].y -= pos[i].y * 0.05;
    }
    for (const [a, b] of edges) {
      const dx = pos[b].x - pos[a].x, dy = pos[b].y - pos[a].y, k = 0.05;
      f[a].x += dx * k; f[a].y += dy * k; f[b].x -= dx * k; f[b].y -= dy * k;
    }
    for (let i = 0; i < n; i++) {
      const len = Math.hypot(f[i].x, f[i].y), max = 20 * heat + 0.5; // cooling: big moves first, then settle
      if (len > max) { f[i].x *= max / len; f[i].y *= max / len; }
      pos[i].x += f[i].x; pos[i].y += f[i].y;
    }
  }
  return pos;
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
