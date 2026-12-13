// Tests for the DOM-free code in tree.js: `node src/ui/js/test.js` (CI runs it).
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const code = fs.readFileSync(path.join(__dirname, 'tree.js'), 'utf8');
const { leaves, removeLeaf, sanitize, PRESETS, localServers, parseHeaders, islandSummary, islandWire, githubLink, GITHUB_IMPORTANT, parseLrc } =
  new Function(`${code}\nreturn { leaves, removeLeaf, sanitize, PRESETS, localServers, parseHeaders, islandSummary, islandWire, githubLink, GITHUB_IMPORTANT, parseLrc };`)();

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
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try {
    fn();
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n${e.message}`);
  }
}
process.exit(failed ? 1 : 0);
