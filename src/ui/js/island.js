// ---- island: the pill at the top of the screen (island.h, Windows) ----------------
// The UI owns its model: the Claude panes' states and a short list of notifications
// (webhooks, agents' notify calls, GitHub). Clicks, replies and song changes on the island
// come back here as {type: 'island'} messages. Music, clipboard, files and the timer live in
// island.h; the UI only looks up the lyrics.

const ISLAND_DEFAULTS = { on: true, pos: 'center', size: 'M', bg: '#000000', accent: '', opacity: 100, hideIdle: false, lyrics: true, away: false, github: '' };
const ISLAND_COLOR = { 'claude-ask': '#ff9f0a', 'claude-wait': '#30d158', claude: '#8e8e93', hook: '#bf5af2', agent: '#64d2ff', github: '#f5f5f7' };
const ISLAND_ORDER = ['claude-ask', 'claude-wait', 'claude', 'claude-busy'];
const INBOX_KEPT = 30, GITHUB_POLL_MS = 60000;
// Put before what a remote client types to an agent while you are away (send_text, ask_agent).
const AWAY_PREFIX = '[Valentine: the user is away and answering through the relay; they cannot see your screen or run anything on this PC] ';

let island = { ...ISLAND_DEFAULTS }, islandSeq = 0, islandAlert = { color: '#ffffff', title: '', detail: '' }, islandTimer = 0;
const inbox = []; // newest first: { id, source: hook|agent|github, title, detail, url?, pane?, hook?, thread?, at }
let inboxSeq = 0;

function islandAccent() {
  return island.accent || getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
}

const islandStatus = p => p.badge.classList[1] || 'claude';

function islandRows() {
  const agents = allPanes().filter(p => p.inClaude)
    .sort((a, b) => ISLAND_ORDER.indexOf(islandStatus(a)) - ISLAND_ORDER.indexOf(islandStatus(b)));
  return [
    ...agents.map(p => {
      const st = islandStatus(p), ask = st === 'claude-ask';
      return {
        key: 'pane:' + p.id, title: tabName(p),
        color: st === 'claude-busy' ? islandAccent() : ISLAND_COLOR[st] || ISLAND_COLOR.claude,
        detail: ask ? p.badge.title || 'needs you' : p.badge.textContent.replace('✳ ', ''),
        buttons: ask && /permission/i.test(p.badge.title) ? ['allow', 'deny'] : st === 'claude-busy' ? [] : ['reply'],
      };
    }),
    ...inbox.map(n => ({ key: 'note:' + n.id, color: ISLAND_COLOR[n.source], title: n.title, detail: n.detail })),
  ];
}

// islandSync sends the island its model; calls within 50 ms go out as one.
function islandSync() {
  if (islandTimer) return;
  islandTimer = setTimeout(() => {
    islandTimer = 0;
    const sum = islandSummary(allPanes().filter(p => p.inClaude).map(islandStatus), inbox.length, island.away);
    const urgent = allPanes().some(p => p.inClaude && ['claude-ask', 'claude-wait'].includes(islandStatus(p)));
    send({ type: 'island', data: islandWire({ cfg: { ...island, accent: islandAccent() }, sum, urgent, alert: { seq: islandSeq, ...islandAlert }, rows: islandRows() }) });
  }, 50);
}

// islandFlash makes the island grow for a few seconds with one line of news.
function islandFlash(color, title, detail) {
  islandSeq++;
  islandAlert = { color, title, detail };
  islandSync();
}

// Called by setStatus when a pane's state changes.
function islandPaneChanged(p, was, status) {
  if (status !== was && (status === 'claude-ask' || status === 'claude-wait')) {
    islandFlash(ISLAND_COLOR[status], tabName(p), status === 'claude-ask' ? p.badge.title || 'needs you' : 'your turn');
  }
}

// islandNotify adds a notification; quiet ones (a backlog) do not make the island grow.
function islandNotify(n, quiet = false) {
  Object.assign(n, { id: ++inboxSeq, at: Date.now() });
  inbox.unshift(n);
  inbox.splice(INBOX_KEPT);
  if (quiet) islandSync();
  else islandFlash(ISLAND_COLOR[n.source], n.title, n.detail);
}

const showWindow = () => nativeWindow?.(8);

function onIsland(data) {
  const [ev, key = '', arg = ''] = String(data).split('\t');
  if (ev === 'pill') return showWindow();
  if (ev === 'track') return islandLyrics(key, ...arg.split('\t'));
  const i = key.indexOf(':'), kind = key.slice(0, i), id = key.slice(i + 1);
  if (kind === 'pane') {
    const p = byId(id);
    if (!p) return;
    if (ev === 'click') {
      showWindow();
      pickPane(p);
    } else if (ev === 'btn') { // Claude's permission prompt: Enter takes its first option (yes), Esc says no
      send({ type: 'input', pane_id: p.id, data: arg === 'allow' ? '\r' : '\x1b' });
      setStatus(p, arg === 'allow' ? 'claude-busy' : 'claude-wait');
    } else if (ev === 'reply' && arg && p.running) {
      typeToAgent(p, arg).then(() => setStatus(p, 'claude-busy'), e => islandFlash(ISLAND_COLOR['claude-ask'], tabName(p), e.message));
    }
    return;
  }
  const n = inbox.find(n => String(n.id) === id);
  if (!n || ev !== 'click') return;
  inbox.splice(inbox.indexOf(n), 1);
  islandSync();
  if (n.thread) githubRead(n.thread);
  if (n.url) return openUrl(n.url);
  showWindow();
  if (n.hook) {
    openHooks.add(n.hook);
    toggleSide(true, 'hooks');
    renderHooks();
  } else if (byId(n.pane)) pickPane(byId(n.pane));
}

// A pane that finished while you were elsewhere is "your turn" until you come back to it.
addEventListener('focus', () => {
  if (active?.badge.classList.contains('claude-wait')) setStatus(active, 'claude');
});

// ---- lyrics of the song the island shows (lrclib.net, synced LRC) ----

const lyricsCache = new Map(); // "title\tartist" -> [[ms, text]] ([] when none were found)

async function islandLyrics(title, artist = '', dur = '0') {
  const key = `${title}\t${artist}`;
  if (!island.lyrics || !title) return;
  if (!lyricsCache.has(key)) {
    // Without an artist (a browser tab) the title is usually "Artist - Song (Official Video)".
    const q = artist ? `track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist)}`
      : `q=${encodeURIComponent(title.replace(/\(.*?\)|\[.*?\]|official|video|lyrics?|\|.*$/gi, ' ').trim())}`;
    let lines = [];
    try {
      const r = await backendFetch('https://lrclib.net/api/search?' + q, { headers: { 'User-Agent': 'Valentine' } });
      const hits = r.status === 200 ? JSON.parse(r.body).filter(h => h.syncedLyrics) : [];
      const d = Number(dur), slack = artist ? 5 : 20; // a video runs longer than its song
      const hit = hits.find(h => !d || Math.abs(h.duration - d) <= slack);
      lines = parseLrc(hit?.syncedLyrics);
    } catch { return; } // offline: try again at the next song change
    lyricsCache.set(key, lines);
  }
  send({ type: 'island_lyrics', data: [key, ...lyricsCache.get(key).map(([ms, t]) => `${ms}\t${t}`)].join('\n') });
}

// ---- GitHub notifications (a token with the notifications scope) ----

let githubTimer = 0, githubFirst = true, githubError = '';
const githubSeen = new Set(); // thread@updated_at already shown

const githubHeaders = () => ({
  Authorization: 'Bearer ' + island.github, Accept: 'application/vnd.github+json',
  'User-Agent': 'Valentine', 'X-GitHub-Api-Version': '2022-11-28',
});

async function pollGithub() {
  clearTimeout(githubTimer);
  githubError = '';
  if (!island.github) return renderIslandMsg();
  try {
    const r = await backendFetch('https://api.github.com/notifications', { headers: githubHeaders() });
    if (r.status === 401) throw new Error('GitHub rejected the token');
    if (r.status !== 200) throw new Error(`HTTP ${r.status} from GitHub`);
    for (const n of JSON.parse(r.body).reverse()) { // oldest first, so the newest ends up on top
      const seen = `${n.id}@${n.updated_at}`;
      if (githubSeen.has(seen) || !GITHUB_IMPORTANT.has(n.reason)) continue;
      githubSeen.add(seen);
      const old = inbox.findIndex(x => x.thread === n.id);
      if (old >= 0) inbox.splice(old, 1);
      islandNotify({
        source: 'github', title: n.subject.title, thread: n.id, url: githubLink(n),
        detail: `${n.repository.full_name} · ${n.reason.replace(/_/g, ' ')}`,
      }, githubFirst); // what was unread before this start is listed, not announced
    }
    githubFirst = false;
  } catch (e) {
    githubError = e.message;
  }
  renderIslandMsg();
  githubTimer = setTimeout(pollGithub, GITHUB_POLL_MS);
}

function githubRead(thread) {
  backendFetch(`https://api.github.com/notifications/threads/${thread}`, { method: 'PATCH', headers: githubHeaders() }).catch(() => {});
}

// ---- settings (Sidebar → Island) ----

function loadIsland(json) {
  island = { ...ISLAND_DEFAULTS, ...parseList(json, {}) };
  const f = $('#islandForm').elements;
  for (const [k, v] of Object.entries(island)) {
    const input = f.namedItem(k);
    if (!input) continue;
    if (input.type === 'checkbox') input.checked = v;
    else input.value = k === 'accent' ? v || islandAccent() : v;
  }
  pollGithub();
  islandSync();
}

function renderIslandMsg() {
  $('#islandMsg').textContent = githubError;
  $('#islandMsg').hidden = !githubError;
}

function readIslandForm(e) {
  const f = $('#islandForm').elements;
  for (const k of Object.keys(ISLAND_DEFAULTS)) {
    const input = f.namedItem(k);
    island[k] = input.type === 'checkbox' ? input.checked : input.type === 'range' ? Number(input.value) : input.value.trim();
  }
  if (e.target.name !== 'accent' && island.accent === islandAccent()) island.accent = ''; // keep following the theme
  islandSync();
}

$('#islandForm').onsubmit = e => e.preventDefault();
// Sliders and color pickers show on the island as they move; the setting is saved once they stop.
$('#islandForm').oninput = e => { if (e.target.type === 'range' || e.target.type === 'color') readIslandForm(e); };
$('#islandForm').onchange = e => {
  const token = island.github;
  readIslandForm(e);
  send({ type: 'config', name: 'island', value: JSON.stringify(island) });
  if (island.github !== token) {
    githubFirst = true;
    pollGithub();
  }
};

// ---- MCP tools ----

Object.assign(MCP_TOOLS, {
  notify: ({ title, body = '', url = '' }, from) => {
    if (!String(title ?? '').trim()) throw new Error('title is required');
    if (url && !/^https?:\/\//.test(url)) throw new Error('url must start with http:// or https://');
    islandNotify({ source: 'agent', title: String(title), detail: String(body) || (from ? tabName(from) : ''), url: String(url), pane: from?.id });
    return 'shown on the island';
  },
  inbox: () => JSON.stringify({
    away: island.away,
    waiting: allPanes().filter(p => p.inClaude && islandStatus(p) !== 'claude-busy').map(p => ({
      pane: p.id, name: tabName(p), status: p.badge.textContent.replace('✳ ', ''),
      question: p.badge.title || undefined, screen: screenText(p, 30),
    })),
    notifications: inbox.map(n => ({ source: n.source, title: n.title, detail: n.detail, url: n.url || undefined, at: new Date(n.at).toISOString() })),
  }, null, 1),
});
