module main

import json
import os

// The Sentry space: a pane outside the split tree and a vault of markdown notes beside it
// (see js/sentry.js). The vault is a folder on disk; the window lists, reads and writes
// its notes through these functions, and nothing outside that folder.

const vault_max_note = 2 * 1024 * 1024
const vault_max_notes = 5000
const vault_conflict = 'changed on disk'

struct SentryCfg {
	dir string // vault root and the Sentry pane's start folder; '' = sentry_default()
	cmd string
}

struct VaultEntry {
	path  string // relative to the vault root, '/' separated
	mtime i64
	size  i64
}

// sentry_default is the folder used until Settings name another one.
fn sentry_default() string {
	return os.join_path(os.home_dir(), 'Documents', 'GitHub', 'sentry')
}

fn (mut app App) vault_root() string {
	cfg := json.decode(SentryCfg, app.store.get_config('ui_sentry')) or { SentryCfg{} }
	return if cfg.dir != '' { cfg.dir } else { sentry_default() }
}

// vault_op answers the window's vault_list, vault_read and vault_write messages.
fn (mut app App) vault_op(m InMsg) !string {
	root := app.vault_root()
	if !os.is_dir(root) {
		return error('folder not found: ${root}')
	}
	match m.kind {
		'vault_list' { return json.encode(vault_list(root)) }
		'vault_read' { return vault_read(root, m.path)! }
		else { vault_write(root, m.path, m.data, m.base, m.enabled)! }
	}
	return ''
}

// vault_list returns every note under root. Hidden folders (.git, .obsidian), node_modules
// and links are skipped: a link could lead out of the vault.
fn vault_list(root string) []VaultEntry {
	mut out := []VaultEntry{}
	vault_walk(root, '', mut out)
	return out
}

fn vault_walk(dir string, rel string, mut out []VaultEntry) {
	mut names := os.ls(dir) or { return }
	names.sort()
	for name in names {
		full := os.join_path(dir, name)
		if out.len >= vault_max_notes || name.starts_with('.') || name == 'node_modules'
			|| os.is_link(full) {
			continue
		}
		path := if rel == '' { name } else { rel + '/' + name }
		if os.is_dir(full) {
			vault_walk(full, path, mut out)
		} else if name.to_lower().ends_with('.md') {
			out << VaultEntry{
				path:  path
				mtime: os.file_last_mod_unix(full)
				size:  i64(os.file_size(full))
			}
		}
	}
}

// vault_path turns a note path from the window into a file inside root: only .md files,
// no '.' or '..' parts, no drive, absolute or UNC paths, and no link or junction that
// leads out of the vault.
fn vault_path(root string, rel string) !string {
	parts := rel.replace('\\', '/').split('/')
	if !rel.to_lower().ends_with('.md') {
		return error('not a note: ${rel}')
	}
	for p in parts {
		if p in ['', '.', '..'] || p.contains(':') || p.bytes().any(it < 32) {
			return error('bad note path: ${rel}')
		}
	}
	real_root := os.real_path(root)
	path := os.join_path(real_root, ...parts)
	mut dir := os.dir(path)
	for !os.exists(dir) && os.dir(dir) != dir {
		dir = os.dir(dir)
	}
	real := os.real_path(dir)
	inside := if os.user_os() == 'windows' {
		real.to_lower() == real_root.to_lower()
			|| real.to_lower().starts_with(real_root.to_lower() + os.path_separator)
	} else {
		real == real_root || real.starts_with(real_root + os.path_separator)
	}
	if !inside || os.is_link(path) {
		return error('outside the vault: ${rel}')
	}
	// real_path cannot resolve a junction the process may not traverse: refuse any link on
	// the way down from the root as well.
	for d := dir; d.len > real_root.len; d = os.dir(d) {
		if os.is_link(d) {
			return error('outside the vault: ${rel}')
		}
	}
	return path
}

fn vault_read(root string, rel string) !string {
	path := vault_path(root, rel)!
	if os.file_size(path) > vault_max_note {
		return error('${rel} is too large to open here')
	}
	return os.read_file(path)!
}

// vault_write saves a note. base is the text the window loaded (empty for a new note):
// if the file no longer holds it, Claude or git changed it meanwhile and the write is
// refused unless forced. The new text goes to a temporary file first, so a crash
// mid-write never leaves half a note.
fn vault_write(root string, rel string, text string, base string, force bool) ! {
	path := vault_path(root, rel)!
	if text.len > vault_max_note {
		return error('note too large')
	}
	now := if os.exists(path) { os.read_file(path)! } else { '' }
	if !force && now != base {
		return error(vault_conflict)
	}
	os.mkdir_all(os.dir(path))!
	tmp := os.join_path(os.dir(path), '.${os.file_name(path)}.tmp') // hidden: vault_list skips it
	os.write_file(tmp, text)!
	os.mv(tmp, path, overwrite: true) or {
		os.rm(tmp) or {}
		return err
	}
}
