module main

import db.sqlite
import encoding.base64
import net.http
import os

fn test_storage_roundtrip() ! {
	mut s := new_storage(':memory:')!
	assert s.begin_session()! // no clean-exit marker yet
	s.end_session()!
	assert !s.begin_session()!

	s.save_meta('p1', 'Server', 'v watch run .', true, 'gitbash', 1)!
	s.save_meta('p0', 'DB', '', false, '', 0)!
	s.save_cwd('p1', 'C:\\work\\Masaüstü')!
	s.save_buffer('p1', 'hello\r\n\x1b[32mworld\x1b[0m')!
	s.save_meta('p1', 'API', 'v watch run .', true, 'gitbash', 1)! // meta update keeps cwd/buffer
	s.save_cwd('ghost', 'C:\\nope')! // UPDATE-only: must not create a row

	panes := s.load_panes()!
	assert panes.len == 2
	assert panes[0].id == 'p0'
	assert panes[1].title == 'API'
	assert panes[1].autorun
	assert panes[1].shell == 'gitbash'
	assert panes[1].startup_cmd == 'v watch run .'
	assert panes[1].cwd == 'C:\\work\\Masaüstü'
	assert panes[1].buffer == 'hello\r\n\x1b[32mworld\x1b[0m'
	cwd, shell := s.pane_launch('p1')
	assert cwd == 'C:\\work\\Masaüstü' && shell == 'gitbash'
	gcwd, gshell := s.pane_launch('ghost')
	assert gcwd == '' && gshell == ''

	s.set_config('layout', '{"split":"row"}')!
	s.set_config('layout', '{"split":"col"}')!
	assert s.get_config('layout') == '{"split":"col"}'

	s.delete_pane('p1')!
	s.save_buffer('p1', 'late')! // a late save after close must not resurrect it
	assert s.load_panes()!.len == 1
}

fn test_old_database_gets_shell_column() ! {
	path := os.join_path(os.temp_dir(), 'valentine_migration_test.db')
	os.rm(path) or {}
	defer {
		os.rm(path) or {}
	}
	mut old := sqlite.connect(path)!
	old.exec("CREATE TABLE panes (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', cwd TEXT NOT NULL DEFAULT '',
		startup_cmd TEXT NOT NULL DEFAULT '', autorun INTEGER NOT NULL DEFAULT 0, slot INTEGER NOT NULL DEFAULT 0,
		buffer TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL DEFAULT 0)")!
	old.exec("INSERT INTO panes (id, title) VALUES ('p1', 'Old')")!
	old.close()!

	mut s := new_storage(path)!
	panes := s.load_panes()!
	assert panes.len == 1 && panes[0].title == 'Old' && panes[0].shell == ''
	s.db.close()!
	mut again := new_storage(path)! // second open: ALTER fails quietly
	again.db.close()!
}

fn test_valid_id() {
	assert valid_id('p1a2b3c4d')
	assert valid_id('pane_1-x')
	assert !valid_id('')
	assert !valid_id("p'; rm")
	assert !valid_id('..\\evil')
	assert !valid_id('x'.repeat(33))
}

fn test_shell_cmdline() {
	$if windows {
		assert encode_ps('a') == 'YQA=' // UTF-16LE 61 00
		assert encode_ps('ü') == '/AA=' // UTF-16LE FC 00
		assert encode_ps('😀') == 'PdgA3g==' // surrogate pair D83D DE00
		assert shell_cmdline('', 'C:\\Users\\O\'Brien\\h.txt').contains('-EncodedCommand ')
		assert shell_cmdline('cmd', '').starts_with('cmd.exe /k doskey claude=')
		assert shell_cmdline('cmd', '').contains(' & prompt ')
	} $else {
		assert sh_quote("/Users/O'Brien/h.txt") == "'/Users/O'\\''Brien/h.txt'"
		shells := available_shells()
		// An unknown or uninstalled shell falls back to the default one.
		assert shell_cmdline('powershell', '/h') == shell_cmdline(shells[0], '/h')
		if 'bash' in shells {
			assert shell_cmdline('bash', '/tmp/a b').starts_with("HISTFILE='/tmp/a b' exec ")
		}
		if 'zsh' in shells {
			assert shell_cmdline('zsh', '/h').contains('ZDOTDIR="\$VALENTINE_SHELL_DIR"')
		}
	}
}

// A real shell in a real pty: output arrives, input is typed, the exit code comes back.
fn test_pty_roundtrip() ! {
	$if !windows {
		mut p := open_pty('read x; echo "got:\$x"; exit 3', os.temp_dir(), 80, 24)!
		waiter := spawn p.close_on_exit()
		p.write('hello\n')
		mut out := []u8{}
		mut buf := []u8{len: 4096}
		for {
			n := p.read(buf.data, buf.len)
			if n < 0 {
				break
			}
			out << buf[..n]
		}
		waiter.wait()
		assert out.bytestr().contains('got:hello')
		assert p.release() == 3
	}
}

fn test_claude_session_column() ! {
	mut s := new_storage(':memory:')!
	s.save_meta('p1', 'AI', '', false, '', 0)!
	s.save_claude('p1', '9174fd59-2b6b-42c0-8fe6-f9ef41fc6ba0')!
	assert s.load_panes()![0].claude == '9174fd59-2b6b-42c0-8fe6-f9ef41fc6ba0'
	s.save_claude('p1', '')!
	assert s.load_panes()![0].claude == ''
}

fn test_mcp_protocol() {
	init := mcp_handle('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}', '')
	assert init.contains('"id":1,') && init.contains('"protocolVersion":"2025-06-18"')
	assert init.contains('"instructions":') && !init.contains('\n')
	assert mcp_handle('{"jsonrpc":"2.0","method":"notifications/initialized"}', '') == ''
	list := mcp_handle('{"jsonrpc":"2.0","id":"a","method":"tools/list"}', '')
	assert !list.contains('\n') // one JSON-RPC message per line
	for tool in ['list_panes', 'read_pane', 'run_command', 'send_text', 'open_pane', 'ask_agent', 'read_agent', 'close_pane', 'todo_list', 'todo_add', 'todo_update', 'todo_delete'] {
		assert list.contains('"name": "${tool}"')
	}
	assert mcp_handle('{"jsonrpc":"2.0","id":2,"method":"x"}', '').contains('-32601')
	assert mcp_handle('not json', '').contains('-32700')
}


fn test_transcript_text() ! {
	path := os.join_path(os.temp_dir(), 'valentine_transcript_test.jsonl')
	defer {
		os.rm(path) or {}
	}
	os.write_file(path, [
		'{"type":"user","timestamp":"t1","message":{"content":"ilk istek"}}',
		'{"type":"user","isMeta":true,"message":{"content":"added by Claude Code"}}',
		'{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"subagent"}]}}',
		'{"type":"assistant","timestamp":"t2","message":{"content":[{"type":"text","text":"cevap"},{"type":"tool_use","name":"Bash"}]}}',
		'{"type":"user","message":{"content":[{"type":"tool_result","content":"output"}]}}',
		'{"type":"assistant","timest', // being written
	].join('\n'))!
	assert transcript_text(path, 10)! == '[user t1] ilk istek\n\n[assistant t2] cevap'
	assert transcript_text(path, 1)! == '[assistant t2] cevap'
	// Longer than the part that is read: the cut first line is dropped, the end is there.
	os.write_file(path, '{"type":"user","message":{"content":"' + 'ş'.repeat(int(transcript_tail)) +
		'"}}\n{"type":"user","timestamp":"t3","message":{"content":"son"}}\n')!
	assert transcript_text(path, 10)! == '[user t3] son'
	if _ := transcript_text(path + '.gone', 1) {
		assert false
	}
}

fn test_panes_are_not_claude_child_sessions() {
	os.setenv('CLAUDE_CODE_CHILD_SESSION', '1', true)
	os.setenv('CLAUDECODE', '1', true)
	prepare_shell_env()
	assert os.getenv('CLAUDE_CODE_CHILD_SESSION') == ''
	assert os.getenv('CLAUDECODE') == ''
	assert os.getenv('BASH_FUNC_claude%%').contains('--mcp-config')
}

fn test_claude_account_file() ! {
	dir := os.join_path(os.temp_dir(), 'valentine_account_test')
	os.rmdir_all(dir) or {}
	os.mkdir_all(dir)!
	defer {
		os.rmdir_all(dir) or {}
	}
	file := os.join_path(dir, 'claude-account')
	work := os.join_path(dir, 'work')
	write_claude_account(dir, '')!
	assert !os.exists(file) // nobody picked an account: the wrappers change nothing
	write_claude_account(dir, work)!
	assert os.read_file(file)! == work
	assert os.is_dir(work) // created, so Claude finds a folder to sign in to
	home := os.join_path(os.home_dir(), 'valentine_account_test')
	defer {
		os.rmdir(home) or {}
	}
	write_claude_account(dir, '~/valentine_account_test')!
	assert os.read_file(file)! == os.home_dir() + '/valentine_account_test'
	write_claude_account(dir, '')!
	assert os.read_file(file)! == '' // back to Default
	// A relative folder or a newline would reach the shells as is.
	write_claude_account(dir, 'rel') or { assert err.msg().contains('absolute') }
	write_claude_account(dir, work + '\nx') or { assert err.msg().contains('absolute') }
	assert os.read_file(file)! == ''
}

fn test_migrate_from_cockpit() ! {
	root := os.join_path(os.temp_dir(), 'valentine_migrate_test')
	os.rmdir_all(root) or {}
	defer {
		os.rmdir_all(root) or {}
	}
	old := os.join_path(root, 'Cockpit')
	new := os.join_path(root, 'Valentine')
	os.mkdir_all(os.join_path(old, 'history'))!
	os.write_file(os.join_path(old, 'cockpit_state.db'), 'db')!
	os.write_file(os.join_path(old, 'cockpit_state.db-wal'), 'wal')!
	migrate_from_cockpit(old, new)
	assert !os.exists(old)
	assert os.read_file(os.join_path(new, 'valentine_state.db'))! == 'db'
	assert os.read_file(os.join_path(new, 'valentine_state.db-wal'))! == 'wal'
	assert os.is_dir(os.join_path(new, 'history'))
	// Never twice: an existing Valentine dir is left alone.
	os.mkdir_all(old)!
	migrate_from_cockpit(old, new)
	assert os.is_dir(old)
}

struct EchoHandler {}

fn (mut h EchoHandler) handle(req http.Request) http.Response {
	sig := req.header.get_custom('Stripe-Signature') or { '' }
	return http.new_response(body: '${req.method} ${sig} ${req.data}')
}

// Forwarding a caught webhook must keep its method, signature header and body.
fn test_fetch_forwards_method_headers_and_body() ! {
	mut server := &http.Server{
		addr:    '127.0.0.1:47199'
		handler: EchoHandler{}
	}
	spawn server.listen_and_serve()
	server.wait_till_running()!
	defer {
		server.close()
	}
	mut res := FetchMsg{}
	do_fetch(mut res, 'http://127.0.0.1:47199/hook?a=1', 'PUT', '{"Stripe-Signature":"t=1,v1=abc"}',
		base64.encode_str('{"id":"evt_1"}'))!
	assert res.status == 200
	assert res.body == 'PUT t=1,v1=abc {"id":"evt_1"}'
	if _ := do_fetch(mut res, 'file:///C:/Windows/win.ini', '', '', '') {
		assert false, 'non-http URL fetched'
	}
}

fn test_git_branch() ! {
	root := os.join_path(os.temp_dir(), 'valentine_git_test')
	os.rmdir_all(root) or {}
	defer {
		os.rmdir_all(root) or {}
	}
	os.mkdir_all(os.join_path(root, 'repo', '.git'))!
	os.mkdir_all(os.join_path(root, 'repo', 'src', 'deep'))!
	os.mkdir_all(os.join_path(root, 'plain'))!
	os.mkdir_all(os.join_path(root, 'wt'))!
	os.write_file(os.join_path(root, 'repo', '.git', 'HEAD'), 'ref: refs/heads/feat/x
')!
	os.write_file(os.join_path(root, 'wt', '.git'), 'gitdir: ../repo/.git
')! // worktree: .git is a file
	assert git_branch(os.join_path(root, 'repo')) == 'feat/x'
	assert git_branch(os.join_path(root, 'repo', 'src', 'deep')) == 'feat/x'
	assert git_branch(os.join_path(root, 'wt')) == 'feat/x'
	assert git_branch(os.join_path(root, 'plain')) == ''
	assert git_branch('') == ''
	assert git_branch(os.join_path(root, 'missing')) == ''
	os.write_file(os.join_path(root, 'repo', '.git', 'HEAD'), '71c76e4a0b1c2d3e4f
')! // detached
	assert git_branch(os.join_path(root, 'repo')) == '71c76e4'
}

fn test_parse_ports() {
	ns := 'Active Connections

  Proto  Local Address          Foreign Address        State           PID
' +
		'  TCP    0.0.0.0:135            0.0.0.0:0              DİNLEME         1100
' +
		'  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       4
' +
		'  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       8812
' +
		'  TCP    127.0.0.1:5173         127.0.0.1:50000        ESTABLISHED     8812
' +
		'  TCP    [::]:3000              [::]:0                 LISTENING       9000
' +
		'  TCP    [::1]:5173             [::]:0                 LISTENING       8812
' +
		'  UDP    0.0.0.0:5353           *:*                                    2200
'
	rows := parse_netstat(ns)
	assert rows.map('${it.port}/${it.pid}') == ['135/1100', '3000/9000', '5173/8812']
	names := parse_tasklist('"System Idle Process","0","Services","0","8 K"
"node.exe","8812","Console","1","90.000 K"
')
	assert names[8812] == 'node.exe'
	lsof := 'p501
cnode
n*:3000
n[::1]:3000
p777
cpython3
n127.0.0.1:8000
'
	assert parse_lsof(lsof).map('${it.port}/${it.pid}/${it.name}') == ['3000/501/node', '8000/777/python3']
}

fn test_ui_assets_are_one_script() {
	js, ctype := asset('/app.js') or { panic('no /app.js') }
	assert ctype.starts_with('text/javascript')
	assert js.starts_with("'use strict'") // strict mode must cover every file
	for name in ['function sanitize(', 'function connect(', 'function loadPorts(', 'function keys(', 'function showSentry('] {
		assert js.contains(name), name
	}
	css, _ := asset('/app.css') or { panic('no /app.css') }
	assert css.contains('#root')
	page, _ := asset('/') or { panic('no page') }
	assert page.contains('src="app.js"') && !page.contains('<style>')
}

fn test_vault_paths_stay_inside_the_vault() ! {
	root := os.join_path(os.temp_dir(), 'valentine_vault_test')
	outside := os.join_path(os.temp_dir(), 'valentine_vault_outside')
	link := os.join_path(root, 'escape')
	unlink := fn [link] () {
		$if windows {
			os.execute('cmd /c rmdir "${link}"') // rmdir_all cannot remove a junction
		}
	}
	unlink()
	for d in [root, outside] {
		os.rmdir_all(d) or {}
	}
	os.mkdir_all(os.join_path(root, 'projects'))!
	os.mkdir_all(outside)!
	defer {
		unlink()
		os.rmdir_all(root) or {}
		os.rmdir_all(outside) or {}
	}
	for bad in ['../x.md', '..\\x.md', 'projects/../../x.md', './x.md', '/etc/x.md', '\\\\host\\share\\x.md',
		'C:\\x.md', 'C:x.md', 'x.md:alt.md', 'a//b.md', 'x\n.md', 'notes.txt', 'projects', '', '..', '.md/..'] {
		if p := vault_path(root, bad) {
			assert false, '${bad} was let through as ${p}'
		}
	}
	real := os.real_path(root)
	assert vault_path(root, 'decisions.md')! == os.join_path(real, 'decisions.md')
	assert vault_path(root, 'projects\\valentine.md')! == os.join_path(real, 'projects', 'valentine.md')
	assert vault_path(root, 'new/deeper/Note.MD')! == os.join_path(real, 'new', 'deeper', 'Note.MD')

	// A link or junction inside the vault that leads out of it is neither listed nor followed.
	$if windows {
		os.execute('cmd /c mklink /J "${link}" "${outside}"') // a junction needs no admin rights
	} $else {
		os.symlink(outside, link)!
	}
	os.write_file(os.join_path(outside, 'secret.md'), 'outside')!
	// Some processes may not traverse junctions at all (Windows' mount point mitigation);
	// the checks below hold either way.
	assert os.exists(link), 'the test could not make a link'
	if _ := vault_path(root, 'escape/secret.md') {
		assert false, 'a link out of the vault was followed'
	}
	vault_write(root, 'escape/new.md', 'x', '', true) or { assert err.msg().contains('outside the vault') }
	assert !os.exists(os.join_path(outside, 'new.md'))
	assert vault_list(root).all(!it.path.starts_with('escape'))
}

fn test_vault_read_write_and_conflicts() ! {
	root := os.join_path(os.temp_dir(), 'valentine_vault_rw_test')
	os.rmdir_all(root) or {}
	os.mkdir_all(os.join_path(root, '.git'))!
	defer {
		os.rmdir_all(root) or {}
	}
	os.write_file(os.join_path(root, '.git', 'HEAD.md'), 'hidden')!
	os.write_file(os.join_path(root, 'readme.txt'), 'not a note')!

	vault_write(root, 'projects/valentine.md', '# Valentine\r\n', '', false)! // creates the folder
	assert vault_read(root, 'projects/valentine.md')! == '# Valentine\r\n'
	vault_write(root, 'decisions.md', 'one', '', false)!
	assert vault_list(root).map(it.path) == ['decisions.md', 'projects/valentine.md'] // no .git, no .txt, no .tmp

	// Someone else changed it since the window loaded 'one': refused, unless forced.
	os.write_file(os.join_path(root, 'decisions.md'), 'one\nfrom claude')!
	vault_write(root, 'decisions.md', 'mine', 'one', false) or { assert err.msg() == vault_conflict }
	assert vault_read(root, 'decisions.md')! == 'one\nfrom claude'
	vault_write(root, 'decisions.md', 'mine', 'one', true)!
	assert vault_read(root, 'decisions.md')! == 'mine'
	// A new note that appeared meanwhile is not overwritten either.
	os.write_file(os.join_path(root, 'late.md'), 'made by git')!
	vault_write(root, 'late.md', 'mine', '', false) or { assert err.msg() == vault_conflict }
	assert vault_read(root, 'late.md')! == 'made by git'
	if _ := vault_read(root, 'readme.txt') {
		assert false, 'a .txt file was read'
	}
}

fn test_version_less() {
	assert version_less('dev', '0.5.0')
	assert !version_less('0.5.0', 'dev')
	assert version_less('0.4.0', '0.5.0')
	assert version_less('0.5.0', '0.10.0') // numbers, not strings
	assert version_less('v0.9.9', '1.0.0')
	assert version_less('0.5.0-beta.2', '0.5.0')
	assert !version_less('0.5.0', '0.5.0-beta.2')
	assert version_less('0.5.0-beta.2', '0.5.0-beta.10')
	assert version_less('0.5.0-beta', '0.5.0-beta.1')
	assert !version_less('0.5.0', '0.5.0')
	assert !version_less('0.5.1', '0.5.0')
}

fn test_install_files_moves_old_aside_and_rolls_back() ! {
	root := os.join_path(os.temp_dir(), 'valentine_update_test')
	os.rmdir_all(root) or {}
	src, dst := os.join_path(root, 'new'), os.join_path(root, 'app')
	os.mkdir_all(os.join_path(src, 'sub'))!
	os.mkdir_all(dst)!
	defer {
		os.rmdir_all(root) or {}
	}
	os.write_file(os.join_path(src, 'valentine.exe'), 'new exe')!
	os.write_file(os.join_path(src, 'sub', 'extra.txt'), 'new file')!
	os.write_file(os.join_path(dst, 'valentine.exe'), 'old exe')!
	os.write_file(os.join_path(dst, 'mine.txt'), 'untouched')!

	olds := install_files(src, dst)!
	assert olds == [os.join_path(dst, 'valentine.exe.old')]
	assert os.read_file(os.join_path(dst, 'valentine.exe'))! == 'new exe'
	assert os.read_file(os.join_path(dst, 'valentine.exe.old'))! == 'old exe'
	assert os.read_file(os.join_path(dst, 'sub', 'extra.txt'))! == 'new file'
	assert os.read_file(os.join_path(dst, 'mine.txt'))! == 'untouched'

	// A file that cannot be written (a file stands where its folder should be) undoes the
	// whole install.
	os.write_file(os.join_path(src, 'valentine.exe'), 'newer exe')!
	os.mkdir_all(os.join_path(src, 'zz'))!
	os.write_file(os.join_path(src, 'zz', 'f.txt'), 'x')!
	os.write_file(os.join_path(dst, 'zz'), 'a file')!
	mut failed := false
	install_files(src, dst) or { failed = true }
	assert failed
	assert os.read_file(os.join_path(dst, 'valentine.exe'))! == 'new exe'
	assert os.read_file(os.join_path(dst, 'sub', 'extra.txt'))! == 'new file'
	assert os.read_file(os.join_path(dst, 'zz'))! == 'a file'
}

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
	assert pretooluse_verdict('{"hook_event_name":"PreToolUse","tool_name":"PowerShell","tool_input":{"command":"gh pr merge 1"}}') != none
	assert pretooluse_verdict('{"hook_event_name":"PreToolUse","tool_name":"Read","tool_input":{"command":"gh pr merge 1"}}') == none
	assert pretooluse_verdict('{"hook_event_name":"Stop"}') == none
}

// One hit and one miss per rule in deny.txt, boundary negatives included.
fn test_deny_each_rule() {
	hits := ['gh pr merge 5', 'git push origin main', 'git push master', 'git push origin x --force', 'git push -f origin x',
		'git merge dev', 'gh release create v1', 'git tag v1', 'make deploy', 'cut a release', 'merge et', 'merge edin',
		'merge le', 'birleştir', 'update dns', 'rm -rf /tmp/x', 'ssh host rm file', 'kubectl get pods',
		'docker compose -f x.yml up -d prod', 'GIT PUSH ORIGIN MAIN']
	misses := ['gh pr merged', 'git push origin maintenance', 'git push origin feature', 'git push origin x --set-upstream',
		'git push --follow-tags origin x', 'git status', 'gh pr list', 'git tagline', 'redeploy', 'redeployed', 'prerelease',
		'merge etc', 'merge lexicon', 'dnsmasq', 'rm -rfx', 'ssh host ls', 'sshd -t', 'kubectlx', 'docker compose up -d dev',
		'docker compose ps']
	for h in hits {
		assert deny_hit(h) != none, h
	}
	for m in misses {
		assert deny_hit(m) == none, m
	}
}

fn test_deny_rules_compile() {
	assert compiled_rules.len == deny_rules().len
	for r in compiled_rules {
		assert r.res.len > 0
	}
}
