module main

// Claude Code integration. Nothing here touches the user's own Claude settings: panes
// run `claude` through a wrapper (see conpty_windows.c.v) that adds
//   --settings claude-settings.json  hooks -> `valentine hook` -> POST /hook (status, resume)
//   --mcp-config claude-mcp.json     MCP server `valentine mcp` -> POST /call -> the window
// Both helper modes find the running Valentine through session.json (port + token).
import json
import net.http
import os
import sync
import time
import x.json2

const hook_events = ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'Stop', 'Notification']

const mcp_tools = r'[
{"name": "list_panes", "description": "List Valentine terminal panes: id, name, current directory, shell, whether a command or Claude Code is running, and which pane is focused. The Sentry pane (hidden: true) lives outside the grid; it is shown with Ctrl+` and is never split or closed.", "inputSchema": {"type": "object", "properties": {}}},
{"name": "read_pane", "description": "Read the last lines of a pane as plain text (screen and scrollback).", "inputSchema": {"type": "object", "properties": {"pane": {"type": "string", "description": "Pane id or name (case-insensitive). Defaults to the focused pane."}, "lines": {"type": "integer", "description": "Lines from the bottom; default 80, max 2000."}}}},
{"name": "run_command", "description": "Type a command into the shell of a pane, wait for it to finish and return its output and exit code. Refuses when the pane is busy or running Claude Code. On timeout the command keeps running; read it later with read_pane.", "inputSchema": {"type": "object", "properties": {"pane": {"type": "string", "description": "Pane id or name. Defaults to the focused pane."}, "command": {"type": "string"}, "timeout_seconds": {"type": "integer", "description": "Default 60, max 120."}}, "required": ["command"]}},
{"name": "send_text", "description": "Send keystrokes to a pane: an answer to a prompt, a message to an agent, or named keys such as ctrl+c. Presses Enter after text unless enter is false; keys without text are sent as they are. A message to Claude Code is submitted only once it shows in its message box, so it cannot approve an open prompt by accident; answer a prompt with one character or keys.", "inputSchema": {"type": "object", "properties": {"pane": {"type": "string", "description": "Pane id or name. Defaults to the focused pane."}, "text": {"type": "string"}, "keys": {"type": "array", "items": {"type": "string"}, "description": "Keys pressed before the text, in order: ctrl+a to ctrl+z, enter, escape, tab, shift+tab, backspace, up, down, left, right. [\"ctrl+u\"] clears a line left in an input box."}, "enter": {"type": "boolean"}}}},
{"name": "open_pane", "description": "Split a pane and start a new shell in it. Returns the new pane id. New panes always go to the grid: asked to split the hidden Sentry pane, it splits the grid pane used last.", "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}, "cwd": {"type": "string", "description": "Working directory (absolute path)."}, "shell": {"type": "string", "description": "powershell, cmd, gitbash or wsl on Windows; zsh, bash or fish elsewhere. Defaults to the default shell."}, "command": {"type": "string", "description": "Command to run once the shell is ready."}, "split_from": {"type": "string", "description": "Pane to split; defaults to the focused pane."}, "direction": {"type": "string", "enum": ["right", "down"]}}}},
{"name": "ask_agent", "description": "Talk to the AI agent (Claude Code, OpenCode, Grok, ...) running in another pane: types your message there as if the user wrote it, waits until that agent has answered, and returns its screen. Use list_panes to find agents and read_pane to look at their output without interrupting them. Never ask your own pane.", "inputSchema": {"type": "object", "properties": {"pane": {"type": "string", "description": "Pane id or name of the agent to ask."}, "message": {"type": "string"}, "timeout_seconds": {"type": "integer", "description": "Default 300, max 600. On timeout the current screen is returned."}}, "required": ["pane", "message"]}},
{"name": "read_agent", "description": "Read the last messages of the Claude Code session in a pane: what the user asked and what Claude answered, without tool calls. read_pane shows only the current screen of a Claude pane; use this to learn what it was doing. Works only on this PC.", "inputSchema": {"type": "object", "properties": {"pane": {"type": "string", "description": "Pane id or name. Defaults to the focused pane."}, "messages": {"type": "integer", "description": "Messages from the end; default 10, max 50."}}}},
{"name": "close_pane", "description": "Close a pane and terminate its shell. The Sentry pane is only hidden; its shell keeps running.", "inputSchema": {"type": "object", "properties": {"pane": {"type": "string", "description": "Pane id or name."}}, "required": ["pane"]}},
{"name": "todo_list", "description": "List the tasks of a project in the Valentine todo board (like a Jira board): id, title, status (todo, in_progress, done) and note. Use it to see where the work stands before starting and keep it current as you go.", "inputSchema": {"type": "object", "properties": {"project": {"type": "string", "description": "Project name. Defaults to the folder name of the directory of your pane; * lists every project."}}}},
{"name": "todo_add", "description": "Add a task to the todo board of a project. Returns the new task.", "inputSchema": {"type": "object", "properties": {"title": {"type": "string"}, "project": {"type": "string", "description": "Defaults to the folder name of the directory of your pane."}, "status": {"type": "string", "enum": ["todo", "in_progress", "done"]}, "note": {"type": "string"}}, "required": ["title"]}},
{"name": "todo_update", "description": "Change a task: move it to another status (todo, in_progress, done), rename it, edit its note or move it to another project.", "inputSchema": {"type": "object", "properties": {"id": {"type": "integer"}, "status": {"type": "string", "enum": ["todo", "in_progress", "done"]}, "title": {"type": "string"}, "note": {"type": "string"}, "project": {"type": "string"}}, "required": ["id"]}},
{"name": "todo_delete", "description": "Delete a task from the todo board.", "inputSchema": {"type": "object", "properties": {"id": {"type": "integer"}}, "required": ["id"]}},
{"name": "notify", "description": "Show a notification to the user on the Valentine island at the top of their screen, even while they are in another app. For what the user must see now: a long job finished or failed, something that needs their decision. Not for progress updates.", "inputSchema": {"type": "object", "properties": {"title": {"type": "string"}, "body": {"type": "string"}, "url": {"type": "string", "description": "http(s) link opened when the user clicks the notification."}}, "required": ["title"]}},
{"name": "inbox", "description": "What is waiting for the user: agents that need an answer or are at their turn (with the last lines of their screen), recent notifications (webhooks, GitHub, agents), and whether away mode is on. Answer an agent with send_text or ask_agent.", "inputSchema": {"type": "object", "properties": {}}}
]'

// mcp_instructions: the board is the project's memory across sessions, read on demand only.
const mcp_instructions = 'Valentine keeps a todo board per project (the folder name of your pane), shared by every session and shown to the user as cards in its sidebar. ' +
	'Do not bring it up on your own. When the user asks what they did last, where they left off or what is open in this project, call todo_list and answer from it. ' +
	'When you finish a task that is on the board, or the user hands you one, move it with todo_update and leave a one-line note of what was done. ' +
	'Add a card with todo_add only for what a later session must not miss: a breaking change, a step the user has to take, or important work left unfinished. Not for routine edits. ' +
	'When the user asks what is waiting for them or what happened while they were away, call inbox.'

struct Session {
	port  int
	token string
}

// ClaudeMsg tells the window what Claude Code is doing in a pane.
struct ClaudeMsg {
	kind       string @[json: 'type']
	pane_id    string
	event      string
	source     string // SessionStart: startup, resume, clear or compact
	session_id string
	transcript string // the session's JSONL file, for read_agent
	message    string
}

struct UiResult {
	text     string
	is_error bool
}

struct HookCommand {
	kind    string @[json: 'type']
	command string
	args    []string
	timeout int
}

struct HookGroup {
	hooks []HookCommand
}

// write_claude_files writes the files the pane wrappers and helper modes read, and
// exports their paths to every shell Valentine starts.
fn write_claude_files(data_dir string, port int, token string) ! {
	exe := os.executable()
	mut hooks := map[string][]HookGroup{}
	for event in hook_events {
		// Exec form: no shell in between, and Claude ignores a silent exit-0 hook.
		hooks[event] = [
			HookGroup{
				hooks: [HookCommand{
					kind:    'command'
					command: exe
					args:    ['hook']
					timeout: 5
				}]
			},
		]
	}
	settings := os.join_path(data_dir, 'claude-settings.json')
	mcp := os.join_path(data_dir, 'claude-mcp.json')
	os.write_file(settings, '{"hooks": ${json.encode(hooks)}}')!
	os.write_file(mcp, '{"mcpServers": {"valentine": {"type": "stdio", "command": ${json.encode(exe)}, "args": ["mcp"]}}}')!
	os.write_file(session_file(), json.encode(Session{ port: port, token: token }))!
	os.setenv('VALENTINE_CLAUDE_SETTINGS', settings, true)
	os.setenv('VALENTINE_MCP_CONFIG', mcp, true)
	os.setenv('VALENTINE_CLAUDE_ACCOUNT', os.join_path(data_dir, 'claude-account'), true)
	// Claude's classic renderer draws into the pane's scrollback, so the wheel scrolls the
	// pane instead of the conversation and the prompt slides off screen. Fullscreen keeps
	// the prompt pinned and scrolls inside Claude, as in Windows Terminal. A value the user
	// set (0 forces classic) wins.
	if os.getenv('CLAUDE_CODE_NO_FLICKER') == '' {
		os.setenv('CLAUDE_CODE_NO_FLICKER', '1', true)
	}
}

// bash_claude is the claude wrapper bash panes import from BASH_FUNC_claude%%. Like every
// shell's wrapper it reads the account file on each start (see write_claude_account).
const bash_claude = r'() { local d=$(cat "$VALENTINE_CLAUDE_ACCOUNT" 2>/dev/null); env ${d:+"CLAUDE_CONFIG_DIR=$d"} claude --settings "$VALENTINE_CLAUDE_SETTINGS" --mcp-config "$VALENTINE_MCP_CONFIG" "$@"; }'

// write_claude_account records the config folder of the Claude account picked in Settings.
// Every pane's claude wrapper reads the file on each start, so a switch reaches open panes
// too. '' is Default: the wrappers leave the shell's own CLAUDE_CONFIG_DIR alone. cmd keeps
// what its wrapper set, so going back to Default empties the file, and cmd then clears it.
fn write_claude_account(data_dir string, dir string) ! {
	file := os.join_path(data_dir, 'claude-account')
	mut d := ''
	if dir == '' {
		if !os.exists(file) {
			return
		}
	} else {
		d = if dir.starts_with('~') { os.home_dir() + dir[1..] } else { dir }
		// The shells pass the file's one line on as is.
		if !os.is_abs_path(d) || d.bytes().any(it < 32) {
			return error('Claude account folder must be an absolute path: ${dir}')
		}
		os.mkdir_all(d)!
	}
	os.write_file(file, d)!
}

fn session_file() string {
	return os.join_path(app_dir(), 'session.json')
}

fn post_valentine(path string, body string, pane string, wait time.Duration) !string {
	s := json.decode(Session, os.read_file(session_file()) or {
		return error('Valentine is not running')
	})!
	mut header := http.new_header(key: .content_type, value: 'application/json')
	header.add_custom('X-Valentine-Token', s.token)!
	if pane != '' {
		header.add_custom('X-Valentine-Pane', pane)!
	}
	resp := http.fetch(
		url:          'http://127.0.0.1:${s.port}${path}'
		method:       .post
		data:         body
		header:       header
		read_timeout: wait
	) or { return error('Valentine did not answer; is it running? (${err})') }
	if resp.status_code != 200 {
		return error(resp.body)
	}
	return resp.body
}

// run_hook is `valentine hook`: forwards the event on stdin to the pane's Valentine. It exits 0
// and prints nothing: the todo board stays out of Claude's context until it asks. The one
// exception is a PreToolUse refusal (stderr, exit 2).
fn run_hook() {
	pane := os.getenv('VALENTINE_PANE')
	if pane == '' {
		return // Claude started outside a Valentine pane
	}
	mut body := []u8{}
	mut buf := []u8{len: 8192}
	for {
		n := C.valentine_std_read(buf.data, buf.len)
		if n <= 0 {
			break
		}
		body << buf[..n]
	}
	if msg := pretooluse_verdict(body.bytestr()) {
		C.valentine_std_err_write(msg.str, msg.len)
		exit(2)
	}
	// Never print() here: V's GUI startup points stdout at the pane's console, so anything
	// printed paints over Claude's screen instead of reaching Claude.
	post_valentine('/hook', body.bytestr(), pane, 2 * time.second) or {}
}

// on_hook records the session for resume-after-restart and tells the window.
fn (mut app App) on_hook(pane string, body string) !string {
	if !valid_id(pane) {
		return error('bad pane')
	}
	ev := json2.decode[json2.Any](body)!.as_map()
	event := json_str(ev, 'hook_event_name')
	session := json_str(ev, 'session_id')
	match event {
		'SessionStart' { app.store.save_claude(pane, session)! }
		'SessionEnd' { app.store.save_claude(pane, '')! }
		else {}
	}
	app.send(json.encode(ClaudeMsg{
		kind:       'claude'
		pane_id:    pane
		event:      event
		source:     json_str(ev, 'source')
		session_id: session
		transcript: json_str(ev, 'transcript_path')
		message:    json_str(ev, 'message')
	}).bytes(), .text_frame)
	return ''
}

fn json_str(m map[string]json2.Any, key string) string {
	v := m[key] or { return '' }
	return if v is string { v } else { '' }
}

fn json_true(m map[string]json2.Any, key string) bool {
	v := m[key] or { return false }
	return v.bool()
}

// run_mcp is `valentine mcp`: a stdio MCP server (newline-delimited JSON-RPC). Tool calls
// run on their own threads so a long run_command does not hold up other requests.
fn run_mcp() {
	out_mu := sync.new_mutex()
	mut pending := []u8{}
	mut buf := []u8{len: 65536}
	for {
		n := C.valentine_std_read(buf.data, buf.len)
		if n <= 0 {
			break // stdin closed: Claude is done with us
		}
		pending << buf[..n]
		for {
			i := pending.index(`\n`)
			if i < 0 {
				break
			}
			line := pending[..i].bytestr().trim_space()
			pending = pending[i + 1..].clone()
			if line == '' {
				continue
			}
			if line.contains('"tools/call"') {
				spawn mcp_reply(line, out_mu)
			} else {
				mcp_reply(line, out_mu)
			}
		}
	}
}

fn mcp_reply(line string, out_mu &sync.Mutex) {
	resp := mcp_handle(line, os.getenv('VALENTINE_PANE'))
	if resp == '' {
		return
	}
	out := resp + '\n'
	out_mu.@lock()
	C.valentine_std_write(out.str, out.len)
	out_mu.unlock()
}

// from: the pane the agent runs in, '' when it is not in one (a service), '@relay' for a
// remote client.
fn mcp_handle(line string, from string) string {
	req := (json2.decode[json2.Any](line) or { return rpc_error('null', -32700, 'parse error') }).as_map()
	id_any := req['id'] or { return '' } // a notification: no reply
	id := id_any.json_str()
	params := if p := req['params'] { p.as_map() } else { map[string]json2.Any{} }
	match json_str(req, 'method') {
		'initialize' {
			mut version := json_str(params, 'protocolVersion')
			if version == '' {
				version = '2025-06-18'
			}
			return '{"jsonrpc":"2.0","id":${id},"result":{"protocolVersion":${json.encode(version)},' +
				'"capabilities":{"tools":{}},"serverInfo":{"name":"valentine","version":"${app_version}"},' +
				'"instructions":${json.encode(mcp_instructions)}}}'
		}
		'tools/list' {
			// One message per line: the readable const must lose its newlines.
			return '{"jsonrpc":"2.0","id":${id},"result":{"tools":${mcp_tools.replace('\n', '')}}}'
		}
		'tools/call' {
			args := if a := params['arguments'] { a.json_str() } else { '{}' }
			body := '{"tool":${json.encode(json_str(params, 'name'))},"args":${args},"from":${json.encode(from)}}'
			res := post_valentine('/call', body, '', 630 * time.second) or {
				json.encode(UiResult{ text: err.msg(), is_error: true })
			}
			mut r := json.decode(UiResult, res) or { UiResult{ text: res, is_error: true } }
			if !r.is_error && json_str(params, 'name') == 'read_agent' {
				a := (params['arguments'] or { json2.Any(0) }).as_map()
				n := (a['messages'] or { json2.Any(10) }).int()
				r = if text := transcript_text(r.text, n) {
					UiResult{ text: text }
				} else {
					UiResult{ text: 'cannot read the session: ${err}', is_error: true }
				}
			}
			return '{"jsonrpc":"2.0","id":${id},"result":{"content":[{"type":"text","text":${json.encode(r.text)}}],"isError":${r.is_error}}}'
		}
		'ping' {
			return '{"jsonrpc":"2.0","id":${id},"result":{}}'
		}
		else {
			return rpc_error(id, -32601, 'method not found')
		}
	}
}

const transcript_tail = u64(4 * 1024 * 1024)

// transcript_text returns the last n messages of a Claude Code transcript (JSONL), oldest
// first. Only the end of the file is read: long sessions grow past 50 MB.
fn transcript_text(path string, n int) !string {
	size := os.file_size(path)
	start := if size > transcript_tail { size - transcript_tail } else { u64(0) }
	mut f := os.open(path)!
	defer {
		f.close()
	}
	lines := f.read_bytes_at(int(size - start), start).bytestr().split_into_lines()
	first := if start > 0 { 1 } else { 0 } // the first line is cut
	want := if n < 1 { 1 } else if n > 50 { 50 } else { n }
	mut out := []string{}
	for i := lines.len - 1; i >= first && out.len < want; i-- {
		ev := (json2.decode[json2.Any](lines[i]) or { continue }).as_map()
		kind := json_str(ev, 'type')
		// isMeta: text Claude Code added itself; isSidechain: a subagent's conversation.
		if kind !in ['user', 'assistant'] || json_true(ev, 'isMeta') || json_true(ev, 'isSidechain') {
			continue
		}
		text := message_text((ev['message'] or { continue }).as_map())
		if text != '' {
			out << '[${kind} ${json_str(ev, 'timestamp')}] ${text}'
		}
	}
	return if out.len == 0 { '(no messages)' } else { out.reverse().join('\n\n') }
}

// message_text joins the text parts of a message; tool calls and results have none.
fn message_text(m map[string]json2.Any) string {
	c := m['content'] or { return '' }
	if c is string {
		return c.trim_space()
	}
	mut parts := []string{}
	for p in c.as_array() {
		t := json_str(p.as_map(), 'text')
		if t != '' {
			parts << t
		}
	}
	return parts.join('\n').trim_space()
}

struct RelayConfig {
	url   string
	token string
}

struct RelayJob {
	id   int
	body string
}

// remote_mcp serves remote MCP clients (a claude.ai connector on mcp.rustapi.cloud): it
// long-polls the relay set under Sidebar → Relay and answers each request like `valentine mcp`.
// The relay only queues requests when it has MCP_SECRET set (relay/relay.py).
fn (mut app App) remote_mcp() {
	for {
		cfg := json.decode(RelayConfig, app.store.get_config('ui_relay')) or { RelayConfig{} }
		if cfg.url == '' || cfg.token == '' {
			time.sleep(5 * time.second)
			continue
		}
		base := cfg.url.trim_right('/')
		r := relay_fetch(.get, '${base}/api/mcp/next', cfg.token, '', 30 * time.second) or {
			time.sleep(10 * time.second) // offline, bad token or an older relay
			continue
		}
		job := json.decode(RelayJob, r) or { RelayJob{} }
		if job.id > 0 {
			spawn relay_answer(base, cfg.token, job)
		}
	}
}

fn relay_answer(base string, token string, job RelayJob) {
	resp := mcp_handle(job.body, '@relay') // the UI marks what remote clients type (away mode)
	relay_fetch(.post, '${base}/api/mcp/reply?id=${job.id}', token, resp, 15 * time.second) or {
		note('remote MCP: cannot answer the relay: ${err}')
	}
}

fn relay_fetch(method http.Method, url string, token string, body string, wait time.Duration) !string {
	mut header := http.new_header(key: .content_type, value: 'application/json')
	header.add_custom('Authorization', 'Bearer ${token}')!
	r := http.fetch(
		url:                url
		method:             method
		data:               body
		header:             header
		validate:           true // the token must not go to an impostor
		read_timeout:       wait
		stop_copying_limit: 4 * 1024 * 1024
	)!
	if r.status_code != 200 {
		return error('HTTP ${r.status_code}')
	}
	return r.body
}

fn rpc_error(id string, code int, msg string) string {
	return '{"jsonrpc":"2.0","id":${id},"error":{"code":${code},"message":${json.encode(msg)}}}'
}
