// Tests for the DOM-free code in tree.js: `node src/ui/js/test.js` (CI runs it).
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const code = fs.readFileSync(path.join(__dirname, 'tree.js'), 'utf8');
const { leaves, removeLeaf, sanitize, PRESETS, localServers, parseHeaders, islandSummary, islandWire, githubLink, GITHUB_IMPORTANT, parseLrc, noteLinks, resolveNote, newNotePath, backlinks, searchNotes, noteBlocks, blockMark, rewriteLines, paragraphPads, dropLine, sourceOffset, linkPath, noteGraph, layoutGraph, placeLabels, osc52Text, keyBytes, draftMarks, inTurn, submitMessage } =
  new Function(`${code}\nreturn { leaves, removeLeaf, sanitize, PRESETS, localServers, parseHeaders, islandSummary, islandWire, githubLink, GITHUB_IMPORTANT, parseLrc, noteLinks, resolveNote, newNotePath, backlinks, searchNotes, noteBlocks, blockMark, rewriteLines, paragraphPads, dropLine, sourceOffset, linkPath, noteGraph, layoutGraph, placeLabels, osc52Text, keyBytes, draftMarks, inTurn, submitMessage };`)();

const html = text => noteBlocks(text).map(b => b.html).join('\n');

const tests = {
  'sanitize keeps a valid tree': () => {
    const t = { split: 'row', ratio: 0.3, a: { pane: 'a' }, b: { split: 'col', ratio: 0.5, a: { pane: 'b' }, b: { pane: 'c' } } };
    assert.deepEqual(sanitize(t, ['a', 'b', 'c']), t);
  },
  'sanitize drops unknown and duplicate panes, adds missing ones, clamps ratios': () => {
    const t = { split: 'row', ratio: 7, a: { pane: 'a' }, b: { split: 'col', ratio: 0.5, a: { pane: 'gone' }, b: { pane: 'a' } } };
    const s = sanitize(t, ['a', 'b']);
    assert.deepEqual(leaves(s), ['a', 'b']);
    assert.equal(s.ratio, 0.5); // the added pane splits the last leaf in half
    assert.equal(sanitize({ split: 'row', ratio: 7, a: { pane: 'a' }, b: { pane: 'b' } }, ['a', 'b']).ratio, 0.9);
  },
  'sanitize builds a grid from garbage': () => {
    assert.deepEqual(leaves(sanitize('nope', ['a', 'b', 'c', 'd'])), ['a', 'b', 'c', 'd']);
    assert.equal(sanitize(null, []), null);
  },
  'removeLeaf collapses the parent split': () => {
    const t = { split: 'row', ratio: 0.5, a: { pane: 'a' }, b: { pane: 'b' } };
    assert.deepEqual(removeLeaf(t, 'a'), { pane: 'b' });
    assert.equal(removeLeaf({ pane: 'a' }, 'a'), null);
  },
  'presets place every pane once': () => {
    for (const [name, p] of Object.entries(PRESETS)) {
      const ids = Array.from({ length: p.n + 1 }, (_, i) => 'p' + i);
      assert.deepEqual(leaves(p.build(ids)), ids, name);
    }
  },
  'localServers finds dev server URLs and opens wildcard binds locally': () => {
    const text = '  ➜  Local:   http://localhost:5173/\n  Network: http://192.168.1.4:5173/\n' +
      'listening on http://0.0.0.0:8000 and http://[::]:3000, also http://127.0.0.1:9229/json\nhttp://localhost:5173';
    assert.deepEqual(localServers(text), ['http://localhost:5173', 'http://localhost:8000', 'http://localhost:3000', 'http://127.0.0.1:9229']);
    assert.deepEqual(localServers('no urls'), []);
  },
  'parseHeaders reads name: value lines': () => {
    assert.deepEqual(parseHeaders('Authorization: Bearer a:b\n\nbad line\n Accept : json \n:x'), { Authorization: 'Bearer a:b', Accept: 'json' });
  },
  'islandSummary counts agents by urgency, then unread notifications': () => {
    assert.equal(islandSummary(['claude-busy', 'claude-ask', 'claude-busy', 'claude', undefined], 0, false), '1 needs you · 2 working');
    assert.equal(islandSummary(['claude-wait'], 3, true), '1 your turn · 3 new · away');
    assert.equal(islandSummary([], 0, false), 'Valentine');
  },
  'islandWire writes one item per line with tab-free fields': () => {
    const wire = islandWire({
      cfg: { on: true, pos: 'center', size: 'M', bg: '#000000', accent: '#4cc2ff', opacity: 90, hideIdle: false },
      sum: '1 needs you', urgent: true, alert: { seq: 2, color: '#ff9f0a', title: 'api', detail: 'needs\tyour\npermission' },
      rows: [{ key: 'pane:p1', color: '#ff9f0a', title: 'api', detail: 'Claude needs your permission', buttons: ['allow', 'deny'] }],
    });
    assert.deepEqual(wire.split('\n').map(l => l.split('\t')), [
      ['cfg', '1', 'center', 'M', '#000000', '#4cc2ff', '90', '0'],
      ['sum', '1 needs you', '1'],
      ['alert', '2', '#ff9f0a', 'api', 'needs your permission'],
      ['row', 'pane:p1', '#ff9f0a', 'api', 'Claude needs your permission', 'allow,deny'],
    ]);
    const many = islandWire({ cfg: {}, sum: '', alert: { seq: 0 }, rows: Array.from({ length: 9 }, (_, i) => ({ key: 'k' + i })) });
    assert.equal(many.split('\n').length, 3 + 7); // the island shows 7 rows
  },
  'parseLrc reads synced lyrics in time order': () => {
    assert.deepEqual(parseLrc('[ar: x]\n[00:30.64] Like the legend\n[01:02.5][00:10.00]Chorus\r\n\n[00:40.00]\nplain'), [
      [10000, 'Chorus'], [30640, 'Like the legend'], [40000, ''], [62500, 'Chorus'],
    ]);
    assert.deepEqual(parseLrc(null), []);
  },
  'githubLink opens the page behind a notification': () => {
    const repo = { html_url: 'https://github.com/o/r' }, api = 'https://api.github.com/repos/o/r';
    assert.equal(githubLink({ repository: repo, subject: { url: api + '/pulls/12' } }), 'https://github.com/o/r/pull/12');
    assert.equal(githubLink({ repository: repo, subject: { url: api + '/issues/3' } }), 'https://github.com/o/r/issues/3');
    assert.equal(githubLink({ repository: repo, subject: { url: api + '/commits/abc' } }), 'https://github.com/o/r/commit/abc');
    assert.equal(githubLink({ repository: repo, subject: { url: api + '/releases/9' } }), 'https://github.com/o/r/releases');
    assert.equal(githubLink({ repository: repo, reason: 'ci_activity', subject: { url: null } }), 'https://github.com/o/r/actions');
    assert.ok(GITHUB_IMPORTANT.has('review_requested') && !GITHUB_IMPORTANT.has('subscribed'));
  },
  'noteLinks reads wikilink targets without heading or alias': () => {
    assert.deepEqual(noteLinks('see [[decisions]], [[projects/valentine#Kararlar|Valentine]] and [[ ]]\n[[a]]'), ['decisions', 'projects/valentine', 'a']);
  },
  'resolveNote prefers the exact path, then the shortest path with that name': () => {
    const paths = ['decisions.md', 'projects/valentine.md', 'old/projects/valentine.md', 'ikinci-beyin/Fikirler.md'];
    assert.equal(resolveNote('decisions', paths), 'decisions.md');
    assert.equal(resolveNote('valentine', paths), 'projects/valentine.md');
    assert.equal(resolveNote('old/projects/valentine', paths), 'old/projects/valentine.md');
    assert.equal(resolveNote('fikirler', paths), 'ikinci-beyin/Fikirler.md');
    assert.equal(resolveNote('missing', paths), null);
    assert.equal(newNotePath('ikinci-beyin/Yeni'), 'ikinci-beyin/Yeni.md');
    assert.equal(newNotePath('/x.md'), 'x.md');
  },
  'backlinks lists the notes that link to a note': () => {
    const notes = new Map([['decisions.md', 'see [[autonomy]]'], ['autonomy.md', 'self [[autonomy]]'],
      ['projects/v.md', '[[Autonomy|rules]] and [[decisions]]'], ['x.md', 'autonomy without a link']]);
    assert.deepEqual(backlinks('autonomy.md', notes), ['decisions.md', 'projects/v.md']);
    assert.deepEqual(backlinks('x.md', notes), []);
  },
  'searchNotes finds paths and lines in any case': () => {
    const notes = new Map([['b.md', 'one\nTwo sentry\nthree'], ['sentry.md', 'x']]);
    assert.deepEqual(searchNotes('SENTRY', notes), [{ path: 'b.md', line: 2, text: 'Two sentry' }, { path: 'sentry.md', line: 0, text: '' }]);
    assert.deepEqual(searchNotes('  ', notes), []);
    assert.equal(searchNotes('o', new Map([['a.md', 'o\n'.repeat(500)]])).length, 200);
  },
  'noteBlocks never lets a note inject markup': () => {
    const h = html('# T\n<img src=x onerror=alert(1)>\n**b** `[[no]]` [[Note|alias]] [l](https://x.y/"q)\n- [x] done\n```\n<b>\n```\n| <i> |\n|---|\n| "<u>" |');
    assert.ok(!/<img|<b>|<i>|<u>|"q/.test(h), h);
    assert.ok(h.includes('<h1>T</h1>') && h.includes('<strong>b</strong>') && h.includes('<code>[[no]]</code>'));
    assert.ok(/<a data-note="Note"[^>]*>alias<\/a>/.test(h) && /<a data-url="https:\/\/x\.y\/&quot;q"[^>]*>l<\/a>/.test(h), h);
    assert.ok(/<input type="checkbox" checked[^>]*>/.test(h) && h.includes('<pre><code>&lt;b&gt;</code></pre>'), h);
    assert.ok(!html('[x](javascript:alert(1))').includes('<a') && !html('[x](javascript:a.md)').includes('<a'));
    assert.ok(!html('[a.md" onclick="x](b.md) [[c" onclick="x]] \0' + '0\0').includes('" onclick="x'));
  },
  'noteBlocks joined are the note, byte for byte': () => {
    const note = '\uFEFF# T\r\n\r\n\r\npara\nline two\r\n- a\r\n  more\n\n1) x\r> q\r\n```js\r\n# no\r\n\r\n```\r\n| a | b |\r\n|---|---|\r\n| 1 | 2 |\r\n---\r\nend  ';
    for (const text of [note, note + '\r\n', '', '\n', '\r\n\r\n', '```\nopen\n\n', 'x\n```\n']) {
      const blocks = noteBlocks(text);
      assert.equal(blocks.map(b => b.raw).join(''), text);
      blocks.forEach(b => assert.equal(text.slice(b.start, b.start + b.raw.length), b.raw));
    }
    assert.deepEqual(noteBlocks(note.slice(1)).map(b => b.kind), ['h', 'gap', 'p', 'li', 'gap', 'li', 'q', 'code', 'table', 'hr', 'p']);
  },
  'numbered lists count on over nested items and blank lines': () => {
    const numbers = text => noteBlocks(text).filter(b => b.kind === 'li').map(b => `${b.depth}:${b.n ?? '-'}`);
    assert.deepEqual(numbers('1. a\n   - x\n   - y\n2. b\n\n1. c'), ['0:1', '1:-', '1:-', '0:2', '0:3']);
    assert.deepEqual(numbers('3. a\n3. b\ntext\n7. c'), ['0:3', '0:4', '0:7']); // a paragraph ends the list
    assert.deepEqual(numbers('1. a\n   ```\n   code\n   ```\n1. b\n- c\n    - d\n  - e'), ['0:1', '0:2', '0:-', '1:-', '1:-']);
    assert.ok(html('1. a\n- x\n2. b').includes('<li value="2">'));
  },
  'bold, links and code nest': () => {
    assert.ok(html('**a `b*c` d** e').includes('<p><strong>a <code>b*c</code> d</strong> e</p>'));
    assert.ok(html('**[`x`](y.md)**').match(/<strong><a data-file="y\.md"[^>]*><code>x<\/code><\/a><\/strong>/));
    assert.ok(html('**wrapped\nbold**').includes('<strong>wrapped<br>bold</strong>'));
    assert.ok(html('2 ** 3 ** 4').includes('2 ** 3 ** 4'));
    const url = t => [...html(t).matchAll(/data-url="([^"]*)"/g)].map(m => m[1]);
    assert.deepEqual(url('see https://a.b/c_d*e*f, (https://x.y) <https://z.z> [https://q.q](https://w.w)'), ['https://a.b/c_d*e*f', 'https://x.y', 'https://z.z', 'https://w.w']);
    assert.equal(url('https://a.b/c. https://d.e/f_(g) `https://no.no`').join(' '), 'https://a.b/c https://d.e/f_(g)');
    assert.equal(url('[https://q.q](https://q.q/**r**)').join(' '), 'https://q.q/**r**');
  },
  'tables render with their alignment': () => {
    const h = html('| a | `x\\|y` |\n|:--|--:|\n| **1** | 2 |\n| 3 |\nafter');
    assert.ok(h.includes('<th style="text-align:left">a</th><th style="text-align:right"><code>x|y</code></th>'), h);
    assert.ok(h.includes('<td style="text-align:left"><strong>1</strong></td><td style="text-align:right">2</td>'), h);
    assert.ok(h.includes('<td style="text-align:left">3</td><td style="text-align:right"></td>') && h.endsWith('<p>after</p>'), h);
    assert.ok(!html('a | b\n---\nc').includes('<table')); // a rule under text is no table
  },
  'blockMark is what the editor draws instead of showing': () => {
    for (const [line, mark] of [['## T', '## '], ['#T', ''], ['- a', '- '], ['  12) a', '  12) '], ['- [ ] a', '- [ ] '], ['* [x](y.md)', '* '],
      ['> q', '> '], ['- - -', ''], ['**b**', ''], ['-', ''], ['- [ ]', '- [ ]']]) assert.equal(blockMark(line), mark, line);
  },
  'rewriteLines changes only the lines that changed': () => {
    assert.equal(rewriteLines('a\r\nb\nc', 'a\nB\nc', '\r\n'), 'a\r\nB\nc');
    assert.equal(rewriteLines('a\nb\r\nc', 'a\nnew\nb\nc', '\r\n'), 'a\nnew\r\nb\r\nc');
    assert.equal(rewriteLines('a\nb\r\nc', 'a\nc', '\r\n'), 'a\nc');
    assert.equal(rewriteLines('a', 'a\n\nb', '\r\n'), 'a\r\n\r\nb');
    assert.equal(rewriteLines('a\r\n', 'a\n', '\n'), 'a\r\n');
    assert.equal(rewriteLines('', 'x', '\n'), 'x');
    assert.equal(rewriteLines('a\r\nb', '', '\n'), '');
  },
  'a new paragraph gets the blank lines it needs, an emptied one leaves none': () => {
    const add = (text, at, eol = '\n') => { const [a, b] = paragraphPads(text, at, eol); return text.slice(0, at) + a + 'X' + b + text.slice(at); };
    assert.equal(add('a\n\nb\n', 2), 'a\n\nX\n\nb\n');
    assert.equal(add('- a\n- b\n', 4), '- a\n\nX\n\n- b\n');
    assert.equal(add('a\r\n', 3, '\r\n'), 'a\r\n\r\nX\r\n');
    assert.equal(add('a', 1), 'a\n\nX');
    assert.equal(add('', 0), 'X\n');
    assert.equal(add('# a', 0), 'X\n\n# a');
    assert.equal(dropLine('a\n\n\n\nb\n', 3), 'a\n\nb\n');
    assert.equal(dropLine('a\r\n\r\n\r\n', 5), 'a\r\n');
    assert.equal(dropLine('- a\n\n- b', 4), '- a\n- b');
    assert.equal(dropLine('\n\nb', 0), 'b');
  },
  'sourceOffset finds a click in the markdown': () => {
    assert.equal(sourceOffset('a **bold** b', 'a bo'), 6);
    assert.equal(sourceOffset('see [name](x.md) end', 'see name e'), 18);
    assert.equal(sourceOffset('abc', ''), 0);
    assert.equal(sourceOffset('😀 x', '😀 '), 3);
  },
  'linkPath follows a relative link and stays in the vault': () => {
    assert.equal(linkPath('projects/a.md', 'b.md'), 'projects/b.md');
    assert.equal(linkPath('projects/a.md', '../x/./b%20c.md'), 'x/b c.md');
    assert.equal(linkPath('projects/a.md', '/b.md'), 'b.md');
    assert.equal(linkPath('a.md', '../b.md'), null);
    assert.equal(linkPath('a.md', '100%.md'), '100%.md');
  },
  'noteGraph has a node per note and one edge per linked pair': () => {
    const notes = new Map([['a.md', '[[b]] [[b|again]] [[a]] [[missing]]'], ['b.md', '[[a]]'], ['dir/c.md', '[[b]]'], ['lone.md', '']]);
    const { nodes, edges } = noteGraph(notes);
    assert.deepEqual(nodes, ['a.md', 'b.md', 'dir/c.md', 'lone.md']);
    assert.deepEqual(edges, [[0, 1], [1, 2]]); // a↔b once, no self-link, no missing note
  },
  'relative .md links are links too, in the graph and in backlinks': () => {
    const notes = new Map([['README.md', '[p](projects/v.md#x) [web](https://x.y/autonomy.md) `[no](autonomy.md)`\n```\n[[autonomy]]\n```'],
      ['autonomy.md', ''], ['projects/v.md', '[up](../README.md) [w](W.md) [out](../../autonomy.md)'], ['projects/w.md', '[[v]] [gone](gone.md)']]);
    assert.deepEqual(noteGraph(notes).edges, [[0, 2], [2, 3]]);
    assert.deepEqual(backlinks('projects/v.md', notes), ['README.md', 'projects/w.md']);
    assert.deepEqual(backlinks('autonomy.md', notes), []);
    notes.set('x.md', 'a ` b\r\n~~~\r\n[[README]]\r\n~~~\r\n[[autonomy]] c ` d\n```\n[[README]]');
    assert.deepEqual(backlinks('autonomy.md', notes), ['x.md']); // the fences are skipped, a lone ` hides nothing
    assert.deepEqual(backlinks('README.md', notes), ['projects/v.md']);
  },
  'placeLabels never overlaps labels and keeps the first ones': () => {
    const at = placeLabels([{ x: 0, y: 0, r: 5, w: 40 }, { x: 10, y: 0, r: 5, w: 40 }, { x: 12, y: 2, r: 5, w: 40 }, { x: 14, y: 4, r: 5, w: 40 }, { x: 200, y: 0, r: 5, w: 40 }], 14);
    assert.ok(at[0] && at[4]);
    const shown = at.map((p, i) => p && { ...p, i }).filter(Boolean);
    for (const p of shown) for (const q of shown) assert.ok(p === q || Math.abs(p.x - q.x) >= 40 || Math.abs(p.y - q.y) >= 14);
  },
  'layoutGraph is deterministic, pulls linked notes together and keeps placed ones': () => {
    const G = noteGraph(new Map([['a.md', '[[b]]'], ['b.md', ''], ['c.md', ''], ['d.md', '']]));
    const p1 = layoutGraph(G), p2 = layoutGraph(G);
    assert.deepEqual(p1, p2);
    assert.ok(p1.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
    const d = (i, j) => Math.hypot(p1[i].x - p1[j].x, p1[i].y - p1[j].y);
    assert.ok(d(0, 1) < d(2, 3), 'linked a-b closer than unlinked c-d');
    const kept = layoutGraph(G, new Map(G.nodes.map((n, i) => [n, p1[i]])), 0);
    assert.deepEqual(kept, p1);
    assert.deepEqual(layoutGraph({ nodes: [], edges: [] }), []);
    const star = noteGraph(new Map([['hub.md', ''], ...Array.from({ length: 60 }, (_, i) => [`n${i}.md`, '[[hub]]'])])), s = layoutGraph(star);
    s.forEach((p, i) => s.slice(i + 1).forEach(q => assert.ok(Math.hypot(p.x - q.x, p.y - q.y) > (p.r + q.r) * 0.9, 'nodes do not overlap')));
  },
  'osc52Text decodes clipboard writes and ignores reads': () => {
    assert.equal(osc52Text('c;' + Buffer.from('merhaba dünya').toString('base64')), 'merhaba dünya');
    assert.equal(osc52Text(';' + Buffer.from('x').toString('base64')), 'x');
    assert.equal(osc52Text('c;?'), null);
    assert.equal(osc52Text('c;'), null);
    assert.equal(osc52Text('c;%%%'), null);
    assert.equal(osc52Text('nodata'), null);
  },
  'draftMarks sees a message in the box, not in a dialog': () => { // screens copied from Claude Code 2.1.354
    const box = t => `● evet\n─────\n> ${t}\n─────\n  ⏵⏵ auto mode on`, dialog = '  Select model\n  > 2.  Opus 5.6 √   For complex\n                     work';
    const shows = (screen, text) => draftMarks(screen, text).some((n, i) => n > draftMarks(box(''), text)[i]);
    assert.ok(shows(box('evet'), 'evet') && shows(box('evet').replace('>', '❯'), 'evet'));
    assert.ok(shows(box('[Pasted text #1]'), 'uzun metin '.repeat(90)));
    assert.ok(shows(box('yüzden devam ediyorum ve bi\n  tiriyorum\n  ikinci satır'), 'birinci, bu yüzden devam ediyorum ve bitiriyorum\nikinci satır'));
    assert.ok(!shows(dialog, 'evet') && !shows(dialog, 'bu metin bir sorunun üstüne yazılıyor') && !shows(box(''), 'evet'));
  },
  'a message never presses Enter in a dialog, and two messages never mix': async () => {
    let sent = [], draft = '', dialog = false;
    const p = { inClaude: true }, screen = () => (dialog ? '  Allow?\n  > 1. Yes' : `> ${draft}`);
    const press = (p, d) => { sent.push(d); if (!dialog) draft = d === '\r' ? '' : draft + d; };
    const say = text => inTurn(p, () => submitMessage(p, text, press, screen));
    await Promise.all([say('a\r\nb'), say('c')]);
    assert.deepEqual(sent, ['a\nb', '\r', 'c', '\r']);
    sent = [];
    dialog = true;
    const refused = say('yes please'), next = say('after');
    refused.catch(() => { dialog = false; }); // someone answers the dialog
    await assert.rejects(refused, /Enter was not pressed/);
    await next; // a refused message does not hold up the next one
    assert.deepEqual(sent, ['yes please', 'after', '\r']);
    sent = [];
    const late = say('rm -rf x');
    setTimeout(() => { p.inClaude = false; }, 50); // Claude exits; its shell shows the text at a prompt
    await assert.rejects(late, /Claude ended/);
    assert.deepEqual(sent, ['rm -rf x']);
    draft = '';
    p.inClaude = false; // other agents: nothing is known about their screen
    sent = [];
    await say('x\ny');
    assert.deepEqual(sent, ['x y', '\r']);
  },
  'keyBytes names the keys an agent cannot type': () => {
    assert.equal(keyBytes('ctrl+u'), '\x15');
    assert.equal(keyBytes('Ctrl+C'), '\x03');
    assert.equal(keyBytes('escape'), '\x1b');
    assert.equal(keyBytes('up'), '\x1b[A');
    assert.equal(keyBytes('up', true), '\x1bOA');
    assert.equal(keyBytes('shift+tab', true), '\x1b[Z'); // only the arrows change
    assert.throws(() => keyBytes('ctrl+1'), /unknown key/);
    assert.throws(() => keyBytes('constructor'), /unknown key/);
  },
};

(async () => {
  let failed = 0;
  for (const [name, fn] of Object.entries(tests)) {
    try {
      await fn();
      console.log(`ok    ${name}`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${name}\n${e.message}`);
    }
  }
  process.exit(failed ? 1 : 0);
})();
