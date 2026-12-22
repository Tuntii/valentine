# Main pane, uzakta modu ve telefondan takip Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A fixed Main pane whose Claude answers other agents while Tuntii is away (from sentry rules), with hard guards in Valentine, a "Sana bırakılanlar" list, and a phone page at valentine.tuntii.com through the existing relay.

**Architecture:** Valentine's tools already run in the window's JS (`MCP_TOOLS` in `core.js`) and its state lives in `layout_config` as opaque UI config (`todos` pattern). Away state, left questions, grants and guards follow that pattern; their DOM-free logic goes in a new `src/ui/js/away.js` tested with node like `tree.js`. The V backend adds the Main pane's folder, settings and the deny-list hook, plus a second relay long-poll loop (`remote_app`) that maps four phone calls to UI tools. The relay gets `/app/` (phone page, pairing, device cookie) and a queue to the PC like its MCP bridge.

**Tech Stack:** V (backend, `v test src`), plain JS in the embedded UI (`node src/ui/js/test.js`), Python stdlib relay (`python relay/test_relay.py`), vendored `qrcode-generator` (MIT) for the pairing QR.

**Spec:** `docs/superpowers/specs/2026-12-11-main-uzakta-modu-design.md`

**Where the plan differs from the spec (builder calls, same behaviour):** left questions, away state and the away log live in UI config (`left`, `away`, `away_log`) like the todo board, not in a new SQLite table; the phone's state is fetched from the PC on each request through the relay queue instead of being pushed every 15 s, so the relay holds nothing between requests.

## Global Constraints

- Work on a feature branch from `beta` (the repo's working branch); the `beta` checkout has someone else's uncommitted changes (`README.md`, `src/claude.v`, `src/ui/app.css`, `src/ui/js/sidebar.js`, `src/valentine_test.v`): use a worktree, never stash or commit them.
- User's own Claude settings are never touched; everything goes through Valentine's `--settings` / `--mcp-config` files.
- Relay stays Python standard library only. Pane contents are never written to the relay's disk.
- Uses Tuntii's Claude Code subscription; no Anthropic API key.
- Phone page and any UI text: body text ≥ 14 px. UI copy in Turkish as in the spec ("Sana bırakılanlar", "Uzaktasın", "Geldim", "Emin misin?").
- Away deny list is compiled into the binary (`$embed_file`); Main cannot edit it.
- Grant: one-time, per pane, 30 min. Pairing code: one-time, 5 min. Device cookie: 256-bit, httpOnly, Secure, SameSite=Strict, 1 year. PC offline after 40 s without a poll (relay `ONLINE`).
- Debounce of agent events into Main: 10 s. Phone pane view: last 200 lines. Event to Main carries the last 60 lines.
- DNS for valentine.tuntii.com, its certificate and redeploying the relay are Tuntii's; the plan only adds the nginx conf file.

## Review Focus

- Main busy for a long time (long turn) while several agents stop: events must queue and arrive as one batched message when Main stops, none lost, none duplicated.
- Valentine restarted mid-away: away state, open left questions and undelivered answers survive (config), and an answer is not typed into Main twice.
- Phone tapped twice quickly on a reserved question's "Evet": only one answer stored, only one grant.
- An agent whose Claude exits (SessionEnd) while it has queued events or a grant: the queue entry is dropped and the grant does not move to whatever runs in that pane next.
- Relay down or token wrong while away: desktop keeps working; phone shows "PC çevrimdışı"; nothing on the PC blocks on the relay.

Each line has its test in the owning task (Tasks 3, 4, 5, 8).

---

### Task 0: Spike — do tools and hooks run with the window minimised or hidden?

Throwaway check, no commit. Everything else depends on it.

- [ ] **Step 1:** Build (`v -cc gcc -o valentine.exe src` on Windows), start Valentine, open a pane running `claude`. From a second Claude session (any pane) call `list_panes` every 30 s for 10 min via a Monitor, while the Valentine window is (a) minimised, (b) hidden to tray if the app has one, (c) behind other windows. Also send a prompt to the first Claude and check its `Stop` updates the badge after restoring the window.
- [ ] **Step 2:** If any case fails (timeouts, missing Stop), stop here and report to Tuntii: the design needs the tool/hook routing moved into V. If all pass, note the result in the PR description.

### Task 1: Deny list and Main's PreToolUse hook (V)

**Files:**
- Create: `src/deny.txt` (one regex per line, `#` comments)
- Create: `src/guard.v`
- Modify: `src/claude.v` (`run_hook`, `hook_events` stays; PreToolUse added only to Main's settings in Task 2)
- Test: `src/valentine_test.v`

**Interfaces:**
- Produces: `const deny_list = $embed_file('deny.txt')`; `fn deny_hit(text string) ?string` (returns the matching rule's line, none when clean; case-insensitive); `fn deny_rules() []string` (non-comment, non-empty lines, used by Task 2 to pass to the UI).
- Produces: `run_hook` behaviour: for `hook_event_name == 'PreToolUse'` and `tool_name == 'Bash'`, if `deny_hit(tool_input.command)` hits, write `Valentine: refused while you are Main: <rule>. Use leave_for_user.` to stderr (raw handle, like `valentine_std_write`; add `valentine_std_err_write` to `conpty.h` / `pty_unix.h`) and exit 2. Otherwise unchanged (post to Valentine, exit 0).

`deny.txt` starting rules (regex, case-insensitive): `\bgh\s+pr\s+merge\b`, `\bgit\s+push\b.*\b(main|master)\b`, `\bgit\s+push\b.*--force`, `\bgit\s+merge\b`, `\bgh\s+release\b`, `\bgit\s+tag\b`, `\bdeploy\b`, `\brelease\b`, `\bmerge\s+(et|edin|le)\b`, `\bbirleştir`, `\bdns\b`, `\brm\s+-rf\b`, `\bssh\b.*\brm\b`, `\bkubectl\b`, `\bdocker\s+compose\b.*\bup\b.*prod`.

- [ ] **Step 1: Failing tests** in `src/valentine_test.v`:

```v
fn test_deny_hit() {
	assert deny_hit('gh pr merge 298 --squash') != none
	assert deny_hit('git push origin main') != none
	assert deny_hit('PR\'ları main\'e birleştir') != none
	assert deny_hit('merge et, bayrağı bones için aç') != none
	assert deny_hit('git push -u origin feature/quote-race') == none
	assert deny_hit('gh pr view 298') == none
	assert deny_hit('git log --oneline -5') == none
	assert deny_rules().all(!it.starts_with('#') && it.trim_space() != '')
}

fn test_pretooluse_verdict() {
	assert pretooluse_verdict('{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"gh pr merge 1"}}') != none
	assert pretooluse_verdict('{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git status"}}') == none
	assert pretooluse_verdict('{"hook_event_name":"Stop"}') == none
}
```

Add `fn pretooluse_verdict(body string) ?string` (the decision `run_hook` uses, so it is testable without stdio).

- [ ] **Step 2:** `v -cc gcc test src` → FAIL (undefined `deny_hit`).
- [ ] **Step 3:** Implement `deny.txt`, `guard.v` (`regex` module, compile once), `pretooluse_verdict`, the stderr writer and the exit-2 branch in `run_hook`.
- [ ] **Step 4:** `v -cc gcc test src` → PASS.
- [ ] **Step 5:** Commit `feat(main): deny list and PreToolUse hook that refuses it`.

### Task 2: Main pane backend — folder, CLAUDE.md, own settings (V)

**Files:**
- Create: `src/main_claude.md` (template, `{{SENTRY}}` and `{{DATA_DIR}}` placeholders)
- Modify: `src/claude.v` (`write_claude_files` writes Main's files too), `src/server.v` (`ui_config` += `'main_pane'`, `'sentry'`, `'away'`, `'left'`, `'away_log'`; `StateMsg` += `main_dir string`, `deny []string`, `sentry_ok bool`; `spawn_pane` picks the settings file; `'config'` handler rewrites Main's CLAUDE.md when `name == 'sentry'`)
- Test: `src/valentine_test.v`

**Interfaces:**
- Produces: `fn write_main_files(data_dir string, exe string, sentry string) !bool` — creates `<data_dir>/main/`, writes `CLAUDE.md` from the template (always overwrites), writes `<data_dir>/main-settings.json`, returns whether `sentry` is an existing folder. Default sentry: `os.join_path(os.home_dir(), 'Documents', 'GitHub', 'sentry')` when config `ui_sentry` is empty.
- Produces: `main-settings.json` = the shared hooks plus `PreToolUse` (matcher `Bash`, same `valentine hook` command) plus:
  `"permissions": {"defaultMode": "dontAsk", "allow": ["mcp__valentine", "Read", "Glob", "Grep", "Edit(<sentry>/**)", "Write(<sentry>/**)", "Edit(<data_dir>/main/**)", "Write(<data_dir>/main/**)", "Bash(git status:*)", "Bash(git log:*)", "Bash(git diff:*)", "Bash(git branch:*)", "Bash(gh pr view:*)", "Bash(gh pr list:*)", "Bash(gh pr checks:*)", "Bash(gh run list:*)", "Bash(gh run view:*)"]}`.
  Step 3 verifies `dontAsk` (deny anything not allowed, never prompt) against the installed `claude` (`claude --help`, settings docs). If it does not exist: keep the `allow` list, add `"deny": ["Bash(gh pr merge:*)", "Bash(git push:*)", "Bash(git merge:*)", "Bash(gh release:*)"]`, leave `defaultMode` unset, and say in the PR that Main may then stall on a prompt for an unlisted tool.
- Produces: in `spawn_pane`, `os.setenv('VALENTINE_CLAUDE_SETTINGS', if id == app.store.get_config('ui_main_pane') { main_settings } else { shared_settings }, true)` next to `VALENTINE_PANE` (same `pty_mu` serialisation).
- `main_claude.md` content (Turkish), the rules from the spec "What Main may do": role; sentry path; read `decisions.md` then `autonomy.md` (and `principles.md`) before deciding; decide or `leave_for_user` (set `reserved: true` for anything on the deny list or reserved in `autonomy.md`); write own decisions to `<sentry>/decisions.md` as `- \`[ajan]\` YYYY-MM-DD …`; record Tuntii's answers as `[onaylı]`; `log` every intervention; never approve a permission dialog; give agents explicit instructions, never a bare "evet, devam et"; idle agents get independent work that does not collide with open PRs; never ask Tuntii while away; on `[Valentine] Tuntii geldi` give the summary (what happened, what is left). Event message formats from Task 5.

- [ ] **Step 1: Failing test**

```v
fn test_write_main_files() ! {
	dir := os.join_path(os.temp_dir(), 'valentine_main_${os.getpid()}')
	defer { os.rmdir_all(dir) or {} }
	sentry := os.join_path(dir, 'sentry')
	os.mkdir_all(sentry)!
	assert write_main_files(dir, 'valentine.exe', sentry)!
	md := os.read_file(os.join_path(dir, 'main', 'CLAUDE.md'))!
	assert md.contains(sentry) && !md.contains('{{')
	s := os.read_file(os.join_path(dir, 'main-settings.json'))!
	assert s.contains('"PreToolUse"') && s.contains('mcp__valentine') && s.contains('Edit(${sentry.replace('\\', '/')}/**)')
	assert !write_main_files(dir, 'valentine.exe', os.join_path(dir, 'missing'))!
}
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; paths in permission rules with forward slashes. Verify `dontAsk` as described.
- [ ] **Step 4:** Run → PASS; also `test_ui_assets_are_one_script` still passes.
- [ ] **Step 5:** Commit `feat(main): Main pane folder, instructions and its own Claude settings`.

### Task 3: Away logic, DOM-free (`away.js`)

**Files:**
- Create: `src/ui/js/away.js` (loaded before `core.js`; add to `app_js` in `server.v` after `tree.js`)
- Modify: `src/ui/js/test.js` (load `away.js` the same way as `tree.js`)

**Interfaces (all pure; `now` is ms):**
- `denyHit(text, rules) → string|null` (rules: array of regex source strings from `StateMsg.deny`, case-insensitive).
- `checkSend({ text, enter, pane, caller, away, now }, st) → { ok: true, consumedGrant?: grant } | { ok: false, error: string }` where `st = { typed: {[pane]: {caller, at}}, grants: {[pane]: {qid, expires}}, rules, askMsg: {[pane]: string} }`. Rules, in order:
  1. Empty `text` with `enter` to a pane: allowed only if `st.typed[pane]` has the same `caller` and `now - at ≤ 60000`; else error `input box holds text you did not type (a Claude Code suggestion?); type your own message`.
  2. While `away`, pane's `askMsg` matches `/permission/i`: error `that agent is asking for a tool permission; use leave_for_user`.
  3. While `away`, `denyHit(text)`: if `st.grants[pane]` and `now < expires` → ok with `consumedGrant` (caller deletes it); else error `refused while Tuntii is away (<rule>); use leave_for_user with reserved: true`.
- `noteTyped(st, pane, caller, now)`; `addGrant(st, pane, qid, now)` (expires `now + 30*60000`); `dropPane(st, q, pane)` (removes typed/grant/askMsg and that pane's queued events — used on SessionEnd).
- `queueEvent(q, { pane, title, cwd, event, message, lines, at })`; `cancelEvent(q, pane, at)` (UserPromptSubmit within 10 s of the queued event removes it); `readyEvents(q, now) → events older than 10000 ms` and `formatEvents(events) → string`: one block per pane, `[Valentine] <title> (<cwd>) <durdu|bekliyor>: <message>\n<last 60 lines>`, several panes joined with a blank line.
- `newLeft(list, { pane, pane_title, question, why, choices, reserved, now }) → q` (id = max+1); `answerLeft(list, id, answer, via, now) → q` throws `already answered` if `q.answer` set (double tap); `undelivered(list) → answered && !delivered_at`.

- [ ] **Step 1: Failing tests** in `test.js` (names and asserts):
  - `'checkSend refuses Enter on a suggestion'`: no `typed` → `ok false`; after `noteTyped(st,'p5','main',0)` → `checkSend({text:'',enter:true,pane:'p5',caller:'main',now:30000})` ok; at `now:61000` refused; other caller refused.
  - `'checkSend away deny and one-time grant'`: `text:'gh pr merge 298'`, away → refused; not away → ok; `addGrant(st,'p5',7,0)`, away, now 1000 → ok with `consumedGrant.qid === 7`; after deleting it, second send refused; grant on `p3` does not cover `p5`; grant at now `30*60000+1` refused.
  - `'checkSend refuses permission dialogs while away'`: `askMsg.p5 = 'Claude needs your permission to use Bash'`, `text:'1'` away → refused; not away → ok.
  - `'events debounce, cancel and batch'`: queue p5 at 0, cancel at 5000 → `readyEvents(q,20000)` empty; queue p5 and p3 at 0 → ready at 10001 both, `formatEvents` contains both titles and `durdu`/`bekliyor`; not ready at 9999.
  - `'left question answered once'`: `answerLeft` twice → second throws `already answered`; `undelivered` lists it until `delivered_at` set.
  - `'dropPane clears grant, typed and queued events'`: after `dropPane(st,q,'p5')`, `st.grants.p5` and `st.typed.p5` are undefined and `readyEvents(q, 1e9)` has no p5 event.
- [ ] **Step 2:** `node src/ui/js/test.js` → FAIL.
- [ ] **Step 3:** Implement `away.js`.
- [ ] **Step 4:** `node src/ui/js/test.js` → all ok; `v -cc gcc test src` (asset test) passes.
- [ ] **Step 5:** Commit `feat(away): guard, grant, event queue and left-question logic`.

### Task 4: MCP tools and guards wired in (`core.js`, `claude.v`)

**Files:**
- Modify: `src/ui/js/core.js` (`MCP_TOOLS.send_text`, `ask_agent`, new tools, state load), `src/claude.v` (`mcp_tools` JSON + `mcp_instructions` unchanged), `src/valentine_test.v` (`test_mcp_protocol` tool list)

**Interfaces:**
- Consumes: Task 3 functions; `StateMsg.deny`, `cfg.main_pane`, `cfg.away`, `cfg.left`, `cfg.away_log`.
- Produces (UI state, persisted with `send({type:'config', name, value})` like `saveTodos`): `away = {on: bool, since: ms}`, `left = []`, `awayLog = []` (keep last 500 lines), `guardSt` (not persisted: grants and typed reset on restart is acceptable — a grant lost on restart only makes Main ask again).
- New tools (descriptions in `mcp_tools`):
  - `leave_for_user({question, why, choices?, reserved?, pane?})` → `#<id>`; Main only (`from` must be `cfg.main_pane`, else error `only Main can do that`). `pane` defaults to none (a question of Main's own).
  - `set_away({on})` → `away on|off`; Main, the window and the phone path (`from === 'phone'`).
  - `log({text})` → `ok`; Main only; appends `HH:MM text`.
  - `answer_delivered({id})` → `ok`; Main only; sets `delivered_at`.
- `send_text` / `ask_agent`: before typing, `checkSend` with `caller = from || 'window'`; on ok with text, `noteTyped`; on `consumedGrant`, delete it and `log` `grant #qid used on <title>`.
- `onClaude`: store `p.askMsg = m.message` on Notification, clear on UserPromptSubmit; on SessionEnd call `dropPane`.

- [ ] **Step 1: Failing test:** extend `test_mcp_protocol` tool list with `leave_for_user`, `set_away`, `log`, `answer_delivered` → `v -cc gcc test src` FAIL.
- [ ] **Step 2:** Add the four tool schemas to `mcp_tools`; implement them and the guard wiring in `core.js`.
- [ ] **Step 3:** `v -cc gcc test src` and `node src/ui/js/test.js` → PASS.
- [ ] **Step 4: Manual check:** in a built Valentine, from the Main pane's Claude: `send_text` an empty Enter to another Claude pane with a suggestion → error text from Task 3; `set_away on`, `send_text` "gh pr merge 1" → refused; `leave_for_user` from a non-Main pane → `only Main can do that`.
- [ ] **Step 5:** Commit `feat(away): leave_for_user, set_away, log tools and guards on send_text/ask_agent`.

### Task 5: Main pane in the UI and away routing

**Files:**
- Modify: `src/ui/js/core.js` (startup, close/startup-command menu, `onClaude` routing), `src/ui/index.html` + `src/ui/app.css` (away bar), `src/ui/js/main.js` if startup lives there

**Interfaces:**
- On state load: if no pane has id `cfg.main_pane`, create one (title `Main`, cwd `StateMsg.main_dir`, cmd `claude`, autorun true), save `main_pane`. If `!StateMsg.sentry_ok`, Main label shows `sentry yok` and `set_away on` errors `sentry klasörü yok (Ayarlar → Sentry)`.
- Main: `closePane` and the context menu's Close / Startup command… do nothing for it (menu items disabled).
- Away routing in `onClaude(p, m)` for `p !== main` while `away.on`: Stop/Notification → `queueEvent` with `lines = screenText(p, 60)`; UserPromptSubmit → `cancelEvent`. A 1 s interval: if Main is idle (its last event was Stop, or SessionStart without a prompt) and `readyEvents` non-empty → `typeToAgent(main, formatEvents(...))`, remove them. Also deliver `undelivered(left)` answers as `[Valentine] Tuntii cevapladı (#id, <pane_title>): <answer>` (one message, only once per answer per run: mark `typed_at` in memory; `answer_delivered` from Main makes it permanent).
- `set_away(false)` from any source: types `[Valentine] Tuntii geldi` into Main.
- Away bar: top of the window, `Uzaktasın · <süre>` + `Geldim` button, amber like the mockup; hidden when not away. Desktop toggle also in the sidebar.

- [ ] **Step 1: Failing test** (`test.js`): `'Main idle detection'` for a small pure helper `mainIdle(events)` added to `away.js` (last of `SessionStart|UserPromptSubmit|Stop` is `Stop` or `SessionStart`) — FAIL, implement, PASS.
- [ ] **Step 2:** Implement the UI wiring above.
- [ ] **Step 3: Manual check:** away on; in another pane's Claude session ask something and let it stop → within ~11 s Main receives `[Valentine] … durdu` with that pane's last lines; two panes stopping while Main is mid-turn arrive in one message after Main stops; restart Valentine while away → still away, Main resumes, no duplicate answer typed.
- [ ] **Step 4:** Commit `feat(main): fixed Main pane, away bar and routing agents' stops to Main`.

### Task 6: "Sana bırakılanlar" in the sidebar and settings

**Files:**
- Modify: `src/ui/js/sidebar.js`, `src/ui/index.html`, `src/ui/app.css`

**Interfaces:**
- Sidebar tab `Sorular` with badge = open questions. Card: pane title, question, why, choice buttons (or a text field + Gönder). Reserved: first tap shows `Emin misin? <question>` with `Evet` / `Vazgeç`; only `Evet` calls `answerLeft`. On answer with `reserved` and a choice Main flagged approving (`choices: [{label, approves: true}]`, or free text starting with `evet`/`yes`/`onay`) → `addGrant(guardSt, q.pane, q.id, now)`; log `#id answered via desktop`.
- Settings section `Sentry`: folder path (config `sentry`), shows ok/missing.
- Last 20 answered questions shown collapsed under the open ones.

- [ ] **Step 1: Failing test** (`test.js`): `'answer approves'` for `answerApproves(q, answer)` in `away.js` (choice with `approves`, or text `/^(evet|yes|onay)/i`) — FAIL, implement, PASS.
- [ ] **Step 2:** Implement the sidebar tab, cards, double-tap, settings field.
- [ ] **Step 3: Manual check:** Main `leave_for_user({question:'#298 birleştirilsin mi?', reserved:true, pane:'Terminal 5', choices:[{label:'Birleştir',approves:true},{label:'Bekle'}]})` → card appears; Birleştir → Emin misin → Evet → Main receives the answer; Main's next `send_text` "gh pr merge 298" to Terminal 5 passes once, a second one is refused.
- [ ] **Step 4:** Commit `feat(away): Sana bırakılanlar tab with confirm step for reserved questions`.

### Task 7: Relay — phone API, pairing, devices

**Files:**
- Modify: `relay/relay.py`, `relay/Dockerfile` (copy `app.html`), `relay/docker-compose.yml` (comment: `APP_ORIGIN`)
- Create: `relay/valentine.tuntii.com.conf` (copy of `valentine.rustapi.cloud.conf` with `server_name valentine.tuntii.com`, certificate path `/etc/letsencrypt/live/valentine.tuntii.com/`, `proxy_read_timeout 40s`)
- Test: `relay/test_relay.py`

**Interfaces:**
- Storage: new table `devices (id INTEGER PRIMARY KEY, token_hash TEXT UNIQUE, name TEXT, created REAL, last_seen REAL)`; pairing codes in memory `{code: expires}`.
- PC side (Bearer `RELAY_TOKEN`):
  - `POST /api/app/pair` → `{code}` (`secrets.token_urlsafe(16)`, 5 min, replaces any older code).
  - `GET /api/app/devices` → `[{id, name, created, last_seen}]`; `DELETE /api/app/devices/<id>` → 204.
  - `GET /api/app/next` (long-poll `POLL_WAIT`, marks `seen`) → `{id, kind, body}` or `{}`; `kind ∈ {state, pane, answer, away}`.
  - `POST /api/app/reply?id=<n>` body = JSON answer.
- Phone side (cookie `vd=<token>`; sha256 compared with `hmac.compare_digest` against `token_hash`):
  - `GET /app/pair?c=<code>&name=<device>` → valid once and unexpired: create device, `Set-Cookie: vd=…; HttpOnly; Secure; SameSite=Strict; Path=/app; Max-Age=31536000`, 303 to `/app/`. Invalid: 403. More than 10 failures per IP in 10 min → 429.
  - `GET /app/` → `app.html` (no cookie needed; the page itself holds no data).
  - `GET /app/api/state`, `GET /app/api/pane?id=<pane>`, `POST /app/api/answer {id, answer}`, `POST /app/api/away {on}` → 401 without a valid cookie; 503 `{"error":"PC çevrimdışı"}` when `time() - seen > ONLINE`; else queued to the PC and the reply returned (timeout 30 s → 504).
  - Nothing else under `/app/`. Pane text is only in memory for the life of one request.

- [ ] **Step 1: Failing tests** appended to `test_relay.py` (script style, before `server.shutdown()`):
  - pairing: `POST /api/app/pair` without auth → 401; with auth → code; `GET /app/pair?c=<code>` → 303 + `Set-Cookie` containing `HttpOnly`, `Secure`, `SameSite=Strict`; same code again → 403; 11 bad codes from one IP → last is 429.
  - cookie: `/app/api/state` without cookie → 401; with revoked device (after `DELETE /api/app/devices/<id>`) → 401.
  - queue: with a fake PC thread answering `/api/app/next` jobs, `/app/api/state` returns its body; `kind` of a `/app/api/answer` job is `answer`; with no PC poll for > `ONLINE` (set `relay.ONLINE` small in the test) → 503.
  - `GET /app/api/other` → 404; `POST /app/api/state` → 405.
- [ ] **Step 2:** `python relay/test_relay.py` → FAIL.
- [ ] **Step 3:** Implement in `relay.py`; `Dockerfile` adds `COPY app.html /app/app.html`.
- [ ] **Step 4:** `python relay/test_relay.py` → `relay ok`.
- [ ] **Step 5:** Commit `feat(relay): phone API, one-time pairing and device cookies`.

### Task 8: Valentine side of the phone — `remote_app`, pairing UI

**Files:**
- Modify: `src/claude.v` (new `remote_app()` loop next to `remote_mcp`; `fn app_job_tool(kind string, body string) !(string, string)`), `src/main.v` (`spawn app.remote_app()`), `src/ui/js/core.js` (`MCP_TOOLS.phone_state`), `src/ui/js/sidebar.js` + `index.html` (Relay → Telefon: QR, devices, revoke)
- Create: `src/ui/vendor/qrcode.js` (qrcode-generator 1.4.4, MIT; add to `VERSIONS` and to the embedded scripts)
- Test: `src/valentine_test.v`

**Interfaces:**
- `struct AppCall { tool string; args string }`; `fn app_job_tool(kind string, body string) !AppCall`: `state` → `phone_state`, `{}`; `pane` → `read_pane`, `{"pane":<id>,"lines":200}` (id must pass `valid_id`); `answer` → `answer_left`, `{id, answer, confirmed, via:"phone"}`; `away` → `set_away`, `{on}`; anything else → error. Run with `from = 'phone'`.
- `remote_app()`: same shape as `remote_mcp` (relay config `ui_relay`), long-polls `/api/app/next`, runs the tool through `post_valentine('/call', …)` (same as `mcp_handle`'s tools/call path), replies to `/api/app/reply?id=`. Offline → sleep 10 s, never blocks the window.
- `phone_state` (JS, `from` must be `'phone'` or the window): `{away, left: open + last 20 answered, panes: [{id, name, cwd, status, line}] (line = last non-empty screen line), log: last 100}`.
- `answer_left` tool (JS): `answerLeft` + grant rule from Task 6; phone confirm step is done on the phone page, so the tool takes `confirmed: true` for reserved questions and refuses without it.
- Pairing UI: button `Telefon eşle` → `POST /api/app/pair` via the backend `fetch` message, shows QR of `<relay>/app/pair?c=<code>` and the link; devices list with `Kaldır`.

- [ ] **Step 1: Failing test**

```v
fn test_app_job_tool() ! {
	c := app_job_tool('pane', '{"id":"pabc123"}')!
	assert c.tool == 'read_pane' && c.args.contains('"lines":200')
	assert app_job_tool('away', '{"on":false}')!.tool == 'set_away'
	assert (app_job_tool('send_text', '{}') or { AppCall{} }).tool == ''
	assert (app_job_tool('pane', '{"id":"../x"}') or { AppCall{} }).tool == ''
}
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS, plus `node src/ui/js/test.js`.
- [ ] **Step 5: Manual check** against a local relay (`RELAY_TOKEN=… python relay/relay.py`, relay URL `http://127.0.0.1:8000` in Sidebar → Relay): pair a browser, state and pane load, answering works, `Kaldır` logs the browser out.
- [ ] **Step 6:** Commit `feat(phone): Valentine answers the relay's phone calls; pairing QR and devices`.

### Task 9: Phone page (layout B)

**Files:**
- Create: `relay/app.html` (single file, inline CSS/JS, no build)

**Interfaces:**
- Consumes: `/app/api/*` from Task 7 with `fetch(..., {credentials:'same-origin'})`.
- Layout B from `.superpowers/brainstorm/20214-1796983714/content/telefon-duzen.html`: away bar (`● Uzaktasın · <süre>` + `Geldim`), tabs `Sorular (n)` (default) · `Pane'ler` · `Günlük`; pane tap → read-only `<pre>` of `/app/api/pane`, `Yenile` button; question cards with choices or text; reserved → second tap `Emin misin?` then sends `{id, answer, confirmed:true}`. Refresh state every 15 s while visible (`visibilitychange`). 401 → "Bu cihaz eşli değil" with no data. 503 → banner `PC çevrimdışı`. Body text 16 px, controls ≥ 44 px tall, dark theme like the mockup.
- [ ] **Step 1:** Write the page.
- [ ] **Step 2: Manual check** on a phone-sized viewport (browser devtools 390×844) against the local relay from Task 8: all three tabs, a reserved answer with confirm, offline banner (stop Valentine), unpaired view.
- [ ] **Step 3:** Commit `feat(phone): valentine.tuntii.com page with Sorular, Pane'ler and Günlük`.

### Task 10: Docs and hand-off

**Files:**
- Modify: `README.md` (Agents section: Main, away mode, phone; the "anyone with that URL" warning stays for `/mcp/`), `relay/docker-compose.yml` comment.

- [ ] **Step 1:** Document: Main pane, `Ayarlar → Sentry`, away mode, Sorular, phone pairing, deploy steps for Tuntii (DNS A record valentine.tuntii.com → relay host, `certbot certonly -d valentine.tuntii.com`, copy `relay/valentine.tuntii.com.conf` to nginx, `docker compose up -d --build` in `relay/`).
- [ ] **Step 2:** Full checks: `v -cc gcc test src`, `node src/ui/js/test.js`, `python relay/test_relay.py`.
- [ ] **Step 3:** Commit `docs: Main pane, away mode and phone access`; push the feature branch, open a PR to `beta`. Do not merge or deploy.
- [ ] **Step 4:** Tell Tuntii: delete the hand-made `C:\Users\tunay\main` folder and pane once the Main pane is in use.
