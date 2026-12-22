<p align="center"><img src="assets/valentine.png" width="96" alt="Valentine icon"></p>

<h1 align="center">Valentine</h1>

<p align="center">A multi-pane terminal for Windows, macOS and Linux that survives power cuts.</p>

<p align="center">
  <a href="https://github.com/Tuntii/valentine/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/Tuntii/valentine?sort=semver"></a>
  <a href="https://github.com/Tuntii/valentine/actions/workflows/release.yml"><img alt="Build" src="https://img.shields.io/github/actions/workflow/status/Tuntii/valentine/release.yml?branch=main"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-windows%20%7C%20macos%20%7C%20linux-blue">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/Tuntii/valentine"></a>
  <a href="https://www.conventionalcommits.org"><img alt="Conventional Commits" src="https://img.shields.io/badge/commits-conventional-fe5196"></a>
</p>

<p align="center"><img src="assets/demo.gif" width="860" alt="Four panes running a dev server, a load generator, git log and tests; the process is killed hard and on restart every pane comes back with its scrollback and re-runs its startup command"></p>

When the PC goes down hard, every open terminal goes with it: the panes, their folders, their
scrollback, the dev servers you had running. Valentine keeps all of that in a SQLite database as
you work, and on the next start puts it back: same layout, same folders, scrollback restored,
startup commands re-run and Claude Code conversations resumed.

## Features

- **Split anything.** Panes form a free split tree, like Windows Terminal; drag the 1px dividers.
  Presets for 2×2, 3+2 and 1+3.
- **Crash-proof state.** Layout, each pane's folder and its scrollback are written continuously
  (SQLite in WAL mode). After an unexpected shutdown every pane is marked
  `RESTORED AFTER UNEXPECTED SHUTDOWN` and its shell starts in the folder it was in.
- **Startup commands.** Give a pane a command such as `npm run dev`; after a restore it runs
  after a 3-second countdown you can cancel with Esc.
- **Per-pane history.** PowerShell, bash and zsh keep a separate command history per pane.
- **Any shell.** PowerShell (pwsh if installed), cmd, Git Bash or WSL on Windows; zsh, bash or
  fish on macOS and Linux.
- **Command status.** A pane's label shows when a background command is running, finished or
  failed, with its exit code.
- **Claude Code aware.** Claude in a pane gets a status badge (working / your turn / needs you)
  and is resumed after a crash. Shift+Enter inserts a newline.
- **Agents can drive Valentine.** A built-in MCP server lets Claude Code, OpenCode, Grok and
  other agents list panes, read their output, run commands and talk to each other
  (`ask_agent`).
- **Offline.** The UI (xterm.js) is compiled into the binary.

<p align="center"><img src="assets/screenshot.png" width="860" alt="Valentine with an API server log on the left and a load generator, git log and test results stacked on the right"></p>

## Install

Download the archive for your system from the
[latest release](https://github.com/Tuntii/valentine/releases/latest) and run `valentine`
from it.

| | |
|---|---|
| **Windows** | `valentine-windows-x64-setup.exe`: installs for your user without an admin prompt, adds a Start menu entry and an uninstaller; your panes and settings (`%APPDATA%\Valentine`) survive upgrades. Or the portable `valentine-windows-x64.zip`. Both ship with Microsoft's current ConPTY (`conpty.dll` + `OpenConsole.exe`), which Windows 10's built-in one is years behind; keep them next to the exe. Uses the WebView2 runtime, or an Edge app window without it. |
| **macOS** | `valentine-macos-arm64.tar.gz` (Apple silicon). The binary is not notarized yet: run `xattr -d com.apple.quarantine valentine` once. |
| **Linux** | `valentine-linux-x64.tar.gz`. Needs GTK 3 and WebKitGTK 4.1: `sudo apt install libgtk-3-0 libwebkit2gtk-4.1-0` (Debian/Ubuntu), `sudo dnf install webkit2gtk4.1` (Fedora). |

**Updates (Windows).** Valentine looks for a new release at start and every six hours; when
there is one, an *Update to …* button appears in the title bar (Settings has *Check for
updates*). Two clicks download it, put it next to the exe and restart Valentine; panes come
back as after any restart. An install in Program Files runs the release's installer instead,
which asks for admin rights. Builds of your own (`dev`) only check when you ask.

To build it yourself, see [CONTRIBUTING.md](CONTRIBUTING.md#building).

## Using it

| | |
|---|---|
| Split right / down | `Alt+Shift+=` (or `Alt+Shift+D`) / `Alt+Shift+-` |
| Move between panes | `Alt+Arrow`, or `Ctrl+1`…`Ctrl+9` for the Nth pane (left to right, top to bottom) |
| Resize | `Alt+Shift+Arrow`, or drag a divider |
| Maximize / restore | `Ctrl+Shift+Enter` |
| Close / reopen pane | `Ctrl+Shift+W` / `Ctrl+Shift+T` |
| Copy / paste | `Ctrl+C` with a selection / `Ctrl+V` (`Cmd` on macOS) |
| Open a link | `Ctrl+Click` (`Cmd+Click` on macOS) |
| Everything else | right-click a pane: rename, startup command, shell, layouts, start at login, `git pull` / `git merge` in a repo, open the local server its command started |
| Ports, HTTP requests | sidebar (`Ctrl+Shift+B`): who listens on which port (open / kill), a small request runner |
| Sentry notes and agent | `` Ctrl+` `` (the key left of 1), or Sidebar → Sentry |

Double-click a pane's label to rename it.

## Sentry

`` Ctrl+` `` opens a layer over the grid with a notes vault and one more pane, the Sentry pane,
meant for an orchestrating agent. The vault is a folder of markdown files (Settings → Sentry folder,
by default `~/Documents/GitHub/sentry`): a tree of its notes, `[[wikilinks]]` and `[links](to/a.md)`
(a link to a missing note creates it), the notes that link to the open one, full-text search, and
a graph of the notes and their links (Graph: drag to pan or to move a note, wheel to zoom, hover to
see a note's neighbours, click to open it).

Notes are always rendered and written in place: click a line and type. Enter goes on with a list or
starts a paragraph, Shift+Enter breaks the line, `# `, `- `, `1. `, `> ` and `- [ ] ` at the start of
a line become what they mean and Backspace takes them off, Tab moves an item in, Up and Down cross
lines, Esc leaves, Ctrl+Z undoes, Ctrl+S saves. The file stays markdown and lines you did not touch
keep their bytes. Text you did not save survives a restart.

A note changed on disk by an agent or git is reloaded; saving over such a change asks to be
repeated. The Sentry pane starts in that folder and runs the Sentry command (`claude` by
default). It is not part of the grid: closing the layer only hides it, its shell keeps running,
and it comes back after a restart like every pane. Agents see it in `list_panes` as `sentry`
(`hidden: true`); `open_pane` never splits it.

## Agents

Inside Valentine, `claude` automatically loads Valentine's hooks and MCP server for that session
only; your own Claude Code settings are not touched. To give other agents the same tools,
register the server once:

```
grok mcp add -s user valentine "/path/to/valentine" -- mcp
opencode mcp add --global valentine -- "/path/to/valentine" mcp
```

Tools: `list_panes`, `read_pane`, `run_command`, `send_text`, `read_agent`, `open_pane`, `close_pane` and
`ask_agent`, which types a message into another agent's pane and returns its answer.
`todo_list`, `todo_add`, `todo_update` and `todo_delete` keep a per-project task board
(to do → in progress → done) that you also see and edit under Sidebar → Todo; an agent's
project defaults to the folder name of its pane. The board stays out of the agent's way: it
reads it only when you ask where you left off, closes the cards it finishes with a note, and
files a card itself only for what must not be missed (a breaking change, a step left to you).
Drag the sidebar's right edge to widen it (double-click for a wide board): the board then shows
its three columns side by side, and a card dropped on a column moves there.
`notify` shows a notification on the island (below), and `inbox` lists what is waiting for
you: agents that need an answer or are at their turn, with their screen, and recent notifications.

Remote agents (a claude.ai connector) reach the same tools through the relay in `relay/`: set
`MCP_SECRET` on the server, set the relay token under Sidebar → Relay, and add
`https://<mcp host>/mcp/<MCP_SECRET>` as the connector URL. Valentine must be running. Anyone
with that URL can run commands on your PC.

## Island (Windows)

A pill at the top of the screen shows your Claude agents while you work in other apps:
how many are working, at their turn or need you. When one needs you it grows for a moment;
hover it for the list. **Allow** / **Deny** answer a permission prompt, **Reply** types a
message to the agent, and clicking a row brings Valentine to that pane. It also lists new
webhooks, `notify` calls from agents and, with a token, important GitHub notifications (review
requests, mentions, assignments, CI, security alerts). It hides while Valentine or a fullscreen
app is in front.

Its tabs also hold what the island is for when no agent needs you: **Music** shows the song any
player reports to Windows (Spotify, a browser tab...) with play/pause, previous and next, and its
synced lyrics from lrclib.net, line by line, also on the pill while it plays. **Clipboard** keeps
the last 8 texts you copied, in memory only (passwords copied from Valentine's vault or flagged
by a password manager are skipped); click one to copy it again. **Files** is a shelf: drop files
on the island, open them, show them in Explorer or drag them out into another app. **Timer**
counts down from a preset or a time you type (`25`, `1:30`, `90s`, `1.5h`) on the pill and
beeps when done.

Sidebar → Island sets its position, size, colors and opacity, hiding when nothing is waiting,
lyrics on or off (the song's title and artist go to lrclib.net), the GitHub token (notifications scope) and **Away**: while it is on, what a remote client
(through the relay) types to an agent is marked as coming from you away from the PC, and
remote agents call `inbox` to see what is waiting.

## Where things live

Valentine's state (the database and per-pane histories) is in

| | |
|---|---|
| Windows | `%APPDATA%\Valentine` |
| macOS | `~/Library/Application Support/Valentine` |
| Linux | `$XDG_CONFIG_HOME/Valentine` (`~/.config/Valentine`) |

Delete the folder to start from scratch. On Windows the window's WebView2 profile is in
`%APPDATA%\valentine.exe` (named after the exe by the webview library).

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Releases are cut
automatically from [Conventional Commits](https://www.conventionalcommits.org) on `main`.
Security problems: please follow [SECURITY.md](SECURITY.md).

## License

MIT, see [LICENSE](LICENSE). xterm.js is MIT licensed, see
[src/ui/vendor/LICENSE-xterm](src/ui/vendor/LICENSE-xterm).
