# Main pane, uzakta modu ve telefondan takip: design

Date: 2026-12-11. Status: approved by Tuntii 2026-12-11.

## Intent and why

Tuntii runs several Claude Code agents in Valentine panes. When he leaves (sleep, outside), they stall on questions
("Onaylarsan…") until he is back. On 2026-12-11 a separate Claude session kept watch by hand: read panes every 4
minutes, answered within the limits in sentry `autonomy.md`, logged to `gece-ozeti.md`, never submitted the Claude Code
suggestion sitting in an input box ("merge et, bayrağı bones için aç" twice that night). That worked; this makes it a
Valentine feature.

1. **Main**: one fixed pane where Tuntii talks to a Claude that orchestrates the other panes.
2. **Uzakta modu**: Tuntii says "gidiyorum"; from then on agents' questions go to Main, not to him. Main answers from
   sentry (decisions, autonomy, principles) and leaves what is not its call for him. "Geldim" ends it with a summary.
3. **Telefon**: at valentine.tuntii.com he follows the panes and answers what Main left for him.

## Goals

- Main exists in every Valentine window, starts `claude` on its own, survives restarts (resume), cannot be closed.
- While away, an agent that stops or waits wakes Main within seconds (hook events, no polling of screens).
- Main reads sentry before deciding, writes its own decisions to `decisions.md` as `[ajan]`, logs every intervention.
- Questions Main does not answer land in a list "Sana bırakılanlar": in the desktop sidebar and on the phone.
- Phone (layout B, picked by Tuntii): tabs **Sorular · Pane'ler · Günlük**, an away bar with **Geldim**. Opens on Sorular
  with a badge count. A pane opens read-only. An answer goes to Main, Main passes it to the agent and records it in
  `decisions.md` as `[onaylı]`.

## Non-goals (now)

- Typing into terminals from the phone, or running commands from it.
- Obsidian-like browsing/graph of sentry (separate project, next).
- Main answering while Tuntii is present (outside away mode Main only does what he asks).
- Non-Claude agents (OpenCode, Grok) raising questions to Main; their panes are shown, not routed.

## Anti-goals (a failure even if it works)

- A Claude Code suggestion in an agent's input box gets submitted.
- Main (or anything) merges/pushes to a default branch, deploys, releases, spends money, deletes on a server: these stay
  Tuntii's even if Main is convinced. Enforced in Valentine code, not only in Main's prompt.
- The phone page can make the PC run anything other than "answer this left question" and "away on/off". (An answer
  to a reserved question may unlock exactly the one action it asked about; see Left questions.)
- Pane contents stored on the public server.
- Main silently deciding something `autonomy.md` reserves for Tuntii.

## Constraints

- Valentine: V backend (`src/*.v`), JS UI (`src/ui/js`), SQLite store (`storage.v`), Claude hooks and MCP via
  `claude.v` (wrapper adds `--settings` and `--mcp-config`; user's Claude settings untouched).
- Relay: `relay/relay.py`, Python standard library only, already deployed (docker, nginx, `valentine.rustapi.cloud`).
  Valentine reaches it outbound (long-poll), so nothing on the PC is opened to the internet.
- Sentry: git repo `Tuntii/sentry` (local `Documents/GitHub/sentry`). Files: `autonomy.md`, `decisions.md`,
  `principles.md`, `projects/`. Rule: `[ajan]` → `[onaylı]` when Tuntii confirms.
- Uses Tuntii's existing Claude Code subscription; no Anthropic API key.

## Approaches considered

Main's engine:
- **A. A fixed Main pane with a live Claude Code session (picked).** Valentine types events into it. It is what
  Tuntii asked for (a pane he talks to), and it is what worked overnight. Cost: a long night fills its context; Claude
  Code compacts it.
- B. A short-lived `claude -p` per question. Predictable, no context growth, but no Main to talk to and no memory
  between questions except files.
- C. Valentine calls the Claude API itself. Dropped: separate key and spend.

Phone path:
- **Extend the existing relay (picked by Tuntii).** Phone page served by the relay; PC long-polls as it does for MCP.
- Cloudflare Tunnel to Valentine's own UI. Dropped: that UI can run commands, so a separate page is needed anyway, plus
  an outside dependency.
- Tailscale. Dropped: no public domain.

## Design

### Main pane

- A pane flag `role = 'main'` (store column). Exactly one per window; created on first start if missing, titled "Main".
  Close and "change startup command" are disabled for it.
- Folder: `<data_dir>/main`. Valentine writes `CLAUDE.md` there on start (overwritten every start, so it stays current)
  with: the role, the sentry path, the rules below, how events arrive. Sentry path is a setting (default
  `~/Documents/GitHub/sentry`); if the folder is missing, Main is told so and away mode refuses to start ("sentry yok").
- Startup command `claude`, auto-run; resume works as for any pane.
- Replaces the hand-made `C:\Users\tunay\main` from 2026-12-11 (to delete once this ships).

### Away mode

- State in the store: `away` (bool), `away_since`. Turned on by: Main calling MCP tool `set_away(true)` (when Tuntii
  says "gidiyorum"), a sidebar toggle, or the phone. Off by `set_away(false)`, sidebar, phone **Geldim**.
- Visible: a bar in the window title area "Uzaktasın · süre"; Main pane label shows it too.
- While away, for any pane with Claude running other than Main:
  - On `Stop` or `Notification` hook event, Valentine queues an event `{pane, title, cwd, event, message, last 60
    lines}`.
  - When Main is idle (its own Stop seen, not mid-turn), Valentine types one message into Main:
    `[Valentine] <pane title> (<cwd>) <durdu|bekliyor>: …` with the queued events for that pane merged. Several panes
    may be batched in one message.
  - Debounce: an agent that stops and restarts within 10 s is not reported.
- On away off: Valentine types `[Valentine] Tuntii geldi` into Main; Main answers with the summary (what happened, what
  is left), which is also what "Geldim" on the phone shows in Günlük.

### What Main may do (enforced in Valentine)

- MCP tools Main already has (`list_panes`, `read_pane`, `ask_agent`, `send_text`, `open_pane`, …) plus new:
  - `leave_for_user({pane, question, why, choices?})` → adds to "Sana bırakılanlar", returns its id.
  - `set_away(bool)`, `log(text)` (one line into the away log, shown as Günlük).
- Guards in the tool handlers (apply to every caller, not only Main):
  - `send_text` with empty text (just Enter) to a Claude pane is refused when the input box holds text that was not
    typed by the same caller within the last 60 s. That is the "never submit a suggestion" rule.
  - While away, text sent to an agent is checked against a deny list (merge/push to main or master, deploy, release,
    `gh pr merge`, `git push … main`, DNS, `rm -rf` on a server path). A hit is refused with an error telling Main to
    use `leave_for_user`. The list lives in a file next to the code, so it can grow.
- Permission dialogs (my call): Main never approves an agent's tool-permission dialog ("Claude needs your
  permission…"); it uses `leave_for_user`. Sending "1"/Enter to a pane whose last hook event is a permission
  `Notification` is refused while away.
- Main's own actions (my call): Main gets its own Claude settings file (not the shared `claude-settings.json`): allow
  Valentine MCP tools, Read anywhere, Edit/Write only in the sentry folder and `<data_dir>/main`, Bash only read-only
  `git`/`gh` (status, log, diff, `pr view`, `pr list`, `run list`). Plus a blocking `PreToolUse` hook on Main only
  (exit code 2 + stderr, since the hook may not print to stdout) that runs the deny list on Main's own Bash. Agents'
  own tool calls are not hooked: they stay under their own permission mode; Main is told to give agents explicit
  instructions ("feature dalına push, merge yok"), never a bare "evet, devam et".
- Deny list compiled into the binary (`$embed_file`) so Main cannot edit it.
- Main's `CLAUDE.md` tells it: read `decisions.md` for the same question, then `autonomy.md`; decide or leave; write
  its own decisions to sentry `decisions.md` as `[ajan]` with date; log each intervention with `log`; give an idle
  agent independent work that does not collide with open PRs; never ask Tuntii while away.
- Sentry writes: Main edits the files; Valentine does not commit or push sentry (Tuntii's repo; left as is today).

### Left questions

- Reserved questions (Tuntii picked: his answer unlocks that one action while away). Main marks a question
  `reserved: true` when it asks for something on the deny list (merge, deploy, …). When Tuntii answers it with a yes
  (a choice Main flagged as approving, or free text Main reads as approval), Valentine creates a one-time grant
  `{question_id, pane_id, expires: 30 min}`. The next deny-list hit in text sent to that pane consumes the grant and
  passes; the grant never covers another pane, a second hit, or Main's own Bash. Use and expiry go to the away log.
  On the phone and desktop, answering a reserved question takes a second tap: "Emin misin? <one line of what happens,
  e.g. #298 main'e birleşir ve prod'a deploy olur>".
- Store table `left_questions`: id, pane_id, pane_title, question, why, choices (JSON), created_at, answer, answered_at,
  answered_via (desktop|phone), delivered_at.
- Desktop: sidebar section "Sana bırakılanlar" with the same card as the phone (buttons for choices, a text field).
- Answer flow: answer stored → Valentine types into Main `[Valentine] Tuntii cevapladı (#id, <pane>): <answer>` → Main
  sends it to the agent and writes the decision to `decisions.md` as `[onaylı]`. Main marks it delivered via
  `todo`-like tool `answer_delivered(id)` so a restart does not resend.

### Phone (valentine.tuntii.com via the relay)

- Relay gets a small static page (HTML + JS, no build step) and endpoints under `/app/`:
  - `GET /app/state` → away state, left questions (open + last 20 answered), pane list (title, cwd, status, one-line
    summary), last 100 log lines. Pushed by Valentine to the relay every 15 s and on change; kept in relay memory only.
  - `GET /app/pane/<id>` → read-only screen. Not stored: queued to the PC like an MCP call, answered with `read_pane`
    (last 200 lines), returned to the phone.
  - `POST /app/answer {id, answer}`, `POST /app/away {on}`. Queued to the PC; Valentine applies them.
- No other action exists on this path; the PC side handles only these four kinds.
- Auth (my call, instead of passkeys: WebAuthn needs ECDSA, which Python's standard library lacks): **device pairing**.
  Sidebar → Telefon shows a QR code with a one-time pairing code (5 min). The phone opens it, the relay swaps it for a
  random 256-bit device token in an httpOnly, Secure, SameSite=Strict cookie (1 year). Valentine lists paired devices and
  can revoke each. Relay checks the cookie on every `/app/` call; rate-limits pairing attempts.
- Layout B as in the mockup `.superpowers/brainstorm/…/telefon-duzen.html`: Sorular (default, badge) · Pane'ler · Günlük;
  away bar with Geldim. Body text ≥ 14 px; works offline-tolerant (shows "PC çevrimdışı" when the relay has not heard
  from Valentine for 40 s).
- Domain: `valentine.tuntii.com` → the relay host, nginx vhost like `valentine.rustapi.cloud.conf` with its own
  certificate. **DNS record, certificate and relay redeploy are Tuntii's** (autonomy: DNS and deploy).

## Left to the builder

- Check first: tools and hook routes run in the window's JS (`core.js`). Verify they keep working with the window
  minimised or hidden to the tray overnight; if not, that blocks everything else and comes back as a design question.

- Exact store migrations and UI placement of the away bar and sidebar sections.
- Wording of Main's `CLAUDE.md` within the rules above.
- How "input box text not typed by this caller" is detected (track what `send_text` typed per pane vs. the screen's
  input line).
- Batching and wording of event messages into Main.
- Tests: guard refuses suggestion submit and deny-list text while away; away on/off from each source; left question
  answer delivered once across restart; relay `/app/` rejects missing/revoked cookies and anything but the four calls;
  pairing code expiry; a reserved-question grant passes once, only for its pane, and expires.
