# Valentine Island: design

A small "dynamic island" at the top of the screen that shows what Valentine's agents are
doing while you work in other apps. Windows only for now.

## Why

Valentine runs several Claude Code agents in panes, often hidden in the tray or behind
other windows. Today you only learn an agent finished or needs you by switching back to
Valentine. The island keeps that in view at all times, in the style of WinFloat
(https://www.winfloat.com/), a Windows Dynamic Island: a black pill at the top of the
screen that grows smoothly when something happens.

## Goals

- While Valentine runs, a pill sits at the top of the primary monitor and shows a
  summary of the panes: how many agents are working, waiting for your turn, or need you.
- When a pane changes to "needs you" (or "your turn"), the pill briefly grows, shows the
  pane name and the state, and takes the accent color, so you notice it from another app.
- Hovering the pill expands it into a list of the panes and their states. Clicking a row
  brings Valentine to the front with that pane focused. Clicking the collapsed pill
  brings Valentine to the front.
- The look is customizable from Valentine: background color, accent color, size, position
  (top left, center, right), opacity, on/off, and "hide when no agent is running".

## Non-goals

- macOS and Linux (the pieces stay behind a Windows-only file; other platforms get a no-op).
- WinFloat's other widgets: music, lyrics, timers, clipboard, files.
- Choosing a monitor: primary monitor only.

## Anti-goals (a failure even if it works)

- Noticeable memory: the island must not add a second WebView2. Target: under 10 MB extra.
- CPU while nothing changes: no timers or repaints when the island is static.
- Stealing focus or keyboard input from the app you are in.
- Breaking the main window, its tray behavior, or the terminals if the island fails.

## Approaches considered

- **A. Separate process with its own WebView2 window.** Easiest styling (HTML/CSS) and
  isolated, but a second WebView2 costs 50–80 MB. Rejected: memory.
- **B. Second webview window in the same process.** Same memory cost as A, plus risk from
  running two windows on the webview library's single loop. Rejected.
- **C. Native Win32 window drawn in C. Picked** by Tuntii, because it uses the least memory.
  It costs more code: shape, anti-aliasing and animation are drawn by hand.

## Design

### Window (C, `src/island.h`, next to `window.h`)

- A `WS_POPUP` window with `WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW |
  WS_EX_NOACTIVATE`: always on top, not in the taskbar or Alt+Tab, never takes focus.
- Runs on its own thread with its own message loop, started from V after the main window
  exists, so it never touches the webview library's loop. If creating it fails, Valentine
  logs a note and carries on without an island.
- Drawn with the GDI+ flat API (`gdiplus.h`, ships with Windows and MinGW) into a 32-bit
  premultiplied DIB, shown with `UpdateLayeredWindow`: per-pixel alpha gives anti-aliased
  rounded edges and truly transparent corners. Text with GDI+ in Segoe UI Variable
  (falling back to Segoe UI). Per-monitor DPI aware.
- The window is resized to the current shape each frame (collapsed, alert, expanded), so
  no transparent area sits over other apps and catches clicks.
- Animation: a `SetTimer` at ~60 fps runs only while a transition is in progress (spring-like
  easing of width, height and corner radius, ~250 ms), then is killed.
- Hover: `TrackMouseEvent` for enter and leave; it expands on enter and collapses ~300 ms
  after leave.

### States

- **Collapsed:** a small pill with a dot per state color and a summary, e.g.
  `2 working · 1 needs you`. With no Claude panes: `Valentine`.
- **Alert:** on a change to "needs you" or "your turn", the pill widens for ~4 s to show
  `◆ <pane name>  needs you` in the accent color, then returns to collapsed. If several
  arrive together, it shows the latest one.
- **Expanded:** a rounded panel listing the panes that run Claude or a command, each with
  name, folder and state, the ones needing you first.

The labels use the main window's own wording (`working`, `your turn`, `needs you`, `done`),
in English like the rest of the UI.

### Data (UI to backend to island)

- The pane states are already computed in the UI (`setStatus` in `src/ui/js/core.js`,
  driven by Claude hooks). Whenever a badge or a pane title changes, the UI sends one
  WebSocket message `{kind: 'island', ...}` with the full list of panes (`id`, title,
  folder, status) and the island settings.
- The backend (`handle` in `src/server.v`) passes it to C through a small V binding
  (`src/island_windows.c.v`; a no-op `src/island_nix.c.v` elsewhere). The format between V
  and C is the builder's call; a simple line format avoids parsing JSON in C.
- The UI keeps running while the main window is in the tray (background timer throttling is
  already off), so the island stays current.
- A click on a row: the island posts `VALENTINE_SHOW_MSG` to the main window, as a second
  launch does (`src/conpty.h`); it must not call `vw_show` itself, because WebView2 calls
  belong to the main window's thread. It also hands the pane id back to V, which sends the
  UI a message to focus that pane.

### Settings

- A new "Island" section in the sidebar, built like the Relay section, saved as the
  `island` UI config (add it to `ui_config` in `src/server.v`).
- Fields and defaults: on (yes), position (center), size (S / M / L, M default),
  background (#000000), accent (the theme accent), opacity (100%), hide when no agent is
  running (off). Changes apply immediately.

### Tests

- The summary text and the order of rows are pure logic: keep them in V (or JS) with a unit
  test, not in C.
- The C drawing is checked by eye on Windows 10 and 11.

## Decisions after review (Tuntii)

- **"your turn" also for the active pane** when Valentine is not in front: the `Stop` rule in
  `core.js` becomes `p === active && document.hasFocus()`. The main window's badge follows.
- **Hidden while Valentine is in front** (and while a fullscreen app is in front), via
  `SetWinEventHook(EVENT_SYSTEM_FOREGROUND)`: no timer.
- Build all four parts below, in order. Calls marked *(Claude)* were made by Claude after
  Tuntii said to go ahead without more questions.

## Part 2: notification sources

The island shows a list of notifications next to the panes, each with a source, title,
detail and an optional link. The list lives in the UI (`src/ui/js/island.js`), newest
first, the last 30 kept, not saved across restarts *(Claude)*.

- **Webhooks:** each new webhook the UI pulls from the relay (not the backlog shown at start)
  becomes a notification `POST stripe`; clicking it opens Sidebar → Webhooks.
- **`notify` MCP tool:** agents (local or remote) can post `title`, optional `body` and an
  optional `url` (http/https only). Clicking opens the url, or else focuses the agent's pane.
- **GitHub:** with a token set in the island settings (a classic token with the
  `notifications` scope, or a fine-grained one with Notifications read; stored unencrypted like
  the relay token), the UI polls `GET https://api.github.com/notifications` every 60 s through
  the backend. Only "important" reasons alert *(Claude)*: `review_requested`, `mention`,
  `team_mention`, `assign`, `security_alert`, `ci_activity`. Clicking opens the page on
  github.com and marks the thread read.

## Part 3: answering from the island

*(Claude)* "Answer from the island" means you answer, not Valentine on its own.

- A pane that **needs permission** (Claude's Notification message mentions permission) gets
  **Allow** and **Deny** buttons: Allow sends Enter (Claude's default first option), Deny
  sends Esc.
- A pane at **your turn** or **waiting for input** gets **Reply**: the island takes keyboard
  focus and shows a one-line text field drawn by the island itself (a layered window cannot
  host a Windows edit control). Enter sends the text to the agent as `ask_agent` does, Esc
  cancels, Ctrl+V pastes. shortcut: no cursor movement or selection inside the field.

## Part 4: away mode

For answering from your phone through the relay (a claude.ai connector) while away.

- An **Away** switch in the island settings; the island shows `away` while it is on.
- A new MCP tool **`inbox`**: what is waiting for you, i.e. the panes that need you or are
  at your turn (with the last lines of their screen) and the recent notifications, plus
  whether away mode is on. The MCP instructions tell remote clients to call it when the
  user asks what is waiting.
- Text that reaches an agent through the relay (`send_text`, `ask_agent` from a remote
  client) while away is on is prefixed with `[Valentine: the user is away and answering through the
  relay]`, so the agent knows you cannot see its screen or run anything on the PC
  *(Claude: the exact wording)*.
- Not included: push notifications to the phone. claude.ai cannot receive pushes; you ask
  it what is waiting.

## Part 5: WinFloat's features (music with lyrics, clipboard, files, timer)

Asked for after parts 1-4: "add all of WinFloat's features, music with lyrics", no further
questions. Every call below is *(Claude)*.

- **Tabs.** The expanded island has a tab bar (Segoe Fluent Icons, Segoe MDL2 Assets on
  Windows 10): Agents, Music, Clipboard, Files, Timer. Hovering opens it after 300 ms (passing
  over the pill on the way to a browser tab does not), on the Agents tab when an agent needs you,
  else the last tab picked, else whatever is active.
- **Pill priority.** Alert > an agent needs you or is at its turn > a running timer > the
  playing song's current lyric line (or title · artist) > the agents summary.
- **Music** lives in C: a second thread reads Windows' current media session
  (Windows.Media.Control through WinRT, declared by hand since MinGW has no headers for it) once
  a second; the position is extrapolated between reads. Controls send media keys. A song change
  goes to the UI as `track\ttitle\tartist\tseconds`; the UI searches lrclib.net (one request,
  the hit whose duration matches), parses the LRC (`parseLrc`, tested) and sends the lines back
  (`island_lyrics`). The island repaints exactly at the next line. A setting turns lyrics off,
  since song names leave the PC. *shortcut:* polling instead of WinRT change events.
- **Clipboard** history in C (`AddClipboardFormatListener`): last 8 texts, memory only, never
  saved. Skipped: what Valentine's vault copies (`island_noclip` just before), and content marked
  `ExcludeClipboardContentFromMonitorProcessing`, `Clipboard Viewer Ignore` or
  `CanIncludeInClipboardHistory = 0` (what password managers set).
- **Files** shelf in C: drop files on the island (`WM_DROPFILES`), up to 8, memory only; open,
  show in Explorer, remove, or drag out (the shell's data object, `DoDragDrop`); a file dragged
  out and dropped leaves the shelf.
- **Timer** in C: presets 1/5/10/25/60 min or a typed time; one timer; the pill counts down;
  at zero it beeps and flashes "Timer done". Repaints once a second only while it runs.
- Still no WebView: RAM stays that of one GDI+ window plus a thread.

## Left to the builder

- Exact sizes, paddings, radii, easing curve and timings, within the WinFloat look.
- The V↔C data format and the click callback mechanism.
- Whether to hide the island while a fullscreen app (game, video) is in front; recommended.
- Behavior across DPI changes and display changes (`WM_DISPLAYCHANGE`, `WM_DPICHANGED`):
  reposition to the new primary work area.
