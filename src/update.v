module main

// Self-update (Windows): the newest GitHub release's zip is unpacked next to the running
// exe and Valentine restarts into it. Files in use (the exe, conpty.dll, OpenConsole.exe)
// cannot be overwritten but can be renamed, so each is moved aside to <name>.old first;
// the next start deletes those.

import compress.szip
import json
import net.http
import os
import time

const update_repo = 'Tuntii/valentine'
const update_asset = 'valentine-windows-x64.zip'
const update_setup = 'valentine-windows-x64-setup.exe'

struct GhAsset {
	name                 string
	browser_download_url string
}

struct GhRelease {
	tag_name string
	html_url string
	assets   []GhAsset
}

struct UpdateInfo {
	current string
	latest  string
	newer   bool
	url     string // the release page
}

// version_less reports whether version a is older than b. A dev build is older than any
// release, and 1.2.0-beta.3 is older than 1.2.0.
fn version_less(a string, b string) bool {
	if a == b || b == 'dev' {
		return false
	}
	if a == 'dev' {
		return true
	}
	ac, ap := a.trim_left('v').split_once('-') or { a.trim_left('v'), '' }
	bc, bp := b.trim_left('v').split_once('-') or { b.trim_left('v'), '' }
	an, bn := ac.split('.'), bc.split('.')
	for i in 0 .. 3 {
		x, y := an[i] or { '0' }.int(), bn[i] or { '0' }.int()
		if x != y {
			return x < y
		}
	}
	if ap == '' || bp == '' {
		return ap != '' && bp == ''
	}
	ax, bx := ap.split('.'), bp.split('.')
	for i in 0 .. ax.len {
		y := bx[i] or { return false }
		x := ax[i]
		if x != y {
			return if x.is_int() && y.is_int() { x.int() < y.int() } else { x < y }
		}
	}
	return ax.len < bx.len
}

fn gh_get(url string, timeout time.Duration) !http.Response {
	r := http.fetch(
		url:          url
		user_agent:   'valentine'
		validate:     true
		read_timeout: timeout
		max_retries:  1
	)!
	if r.status_code != 200 {
		return error('${url}: HTTP ${r.status_code}')
	}
	return r
}

fn latest_release() !GhRelease {
	r := gh_get('https://api.github.com/repos/${update_repo}/releases/latest', 15 * time.second)!
	return json.decode(GhRelease, r.body)!
}

fn (mut app App) update_reply(req_id string, body string, err string) {
	app.send(json.encode(FetchMsg{
		kind:   'fetched'
		req_id: req_id
		body:   body
		error:  err
	}).bytes(), .text_frame)
}

fn (mut app App) update_check(req_id string) {
	rel := latest_release() or {
		app.update_reply(req_id, '', err.msg())
		return
	}
	app.update_reply(req_id, json.encode(UpdateInfo{
		current: app_version
		latest:  rel.tag_name.trim_left('v')
		newer:   version_less(app_version, rel.tag_name.trim_left('v'))
		url:     rel.html_url
	}), '')
}

// update_apply installs the latest release and, once it is in place, restarts into it.
// Where the exe's folder is not writable (Program Files), the release's installer does
// it instead: it asks for admin rights, closes Valentine and starts the new one.
fn (mut app App) update_apply(req_id string) {
	version := app.install_update() or {
		app.update_reply(req_id, '', err.msg())
		return
	}
	if version.starts_with('installer ') {
		app.update_reply(req_id, version, '')
		return
	}
	note('updated to ${version}, restarting')
	app.update_reply(req_id, version, '')
	time.sleep(300 * time.millisecond) // let the answer reach the page
	relaunch()
	quit_app()
}

// release_file downloads one asset of rel, only from this repository's releases.
fn release_file(rel GhRelease, name string) !string {
	a := rel.assets.filter(it.name == name)[0] or {
		return error('release ${rel.tag_name} has no ${name}')
	}
	if !a.browser_download_url.starts_with('https://github.com/${update_repo}/releases/download/') {
		return error('unexpected download URL ${a.browser_download_url}')
	}
	return gh_get(a.browser_download_url, 60 * time.second)!.body
}

fn (mut app App) install_update() !string {
	$if !windows {
		return error('self-update is Windows only: download the release from github.com/${update_repo}/releases')
	}
	rel := latest_release()!
	version := rel.tag_name.trim_left('v')
	if !version_less(app_version, version) {
		return error('already up to date (${app_version})')
	}
	exe_dir := os.dir(os.executable())
	probe := os.join_path(exe_dir, '.valentine-update-probe')
	writable := if _ := os.write_file(probe, '') { true } else { false }
	os.rm(probe) or {}
	dir := os.join_path(app.data_dir, 'update')
	os.rmdir_all(dir) or {}
	unpacked := os.join_path(dir, 'new')
	os.mkdir_all(unpacked)!
	if !writable {
		setup := os.join_path(dir, update_setup)
		os.write_file(setup, release_file(rel, update_setup)!)!
		rc := spawn_cmd('"${setup}" /SILENT /SUPPRESSMSGBOXES /NORESTART /ALLUSERS')
		if rc != 0 {
			return error('cannot start the installer: error ${rc}')
		}
		return 'installer ${version}'
	}
	zip := os.join_path(dir, update_asset)
	os.write_file(zip, release_file(rel, update_asset)!)!
	szip.extract_zip_to_dir(zip, unpacked)!
	if !os.exists(os.join_path(unpacked, 'valentine.exe')) {
		return error('${update_asset} has no valentine.exe')
	}
	olds := install_files(unpacked, os.dir(os.executable()))!
	os.write_file(os.join_path(app.data_dir, 'update_olds.txt'), olds.join('\n')) or {}
	return version
}

// install_files copies every file under src to the same place under dst, renaming what
// it replaces to <name>.old. On a failure it puts the old files back. Returns the .old paths.
fn install_files(src string, dst string) ![]string {
	mut done := [][]string{} // [target, old or '']
	for f in os.walk_ext(src, '') {
		target := os.join_path(dst, f[src.len + 1..])
		mut old := ''
		if os.exists(target) {
			old = target + '.old'
			if os.exists(old) {
				os.rm(old) or { old = '${target}.${time.now().unix_milli()}.old' } // a previous one still in use
			}
			os.rename(target, old) or {
				undo_install(done)
				return error('cannot move ${target} aside: ${err}')
			}
		}
		done << [target, old]
		os.mkdir_all(os.dir(target)) or {}
		os.cp(f, target) or {
			undo_install(done)
			return error('cannot write ${target}: ${err}')
		}
	}
	return done.map(it[1]).filter(it != '')
}

fn undo_install(done [][]string) {
	for d in done.reverse() {
		os.rm(d[0]) or {}
		if d[1] != '' {
			os.rename(d[1], d[0]) or { note('update rollback: ${d[1]} -> ${d[0]}: ${err}') }
		}
	}
}

// clean_update removes the files the last update moved aside; they were in use then.
fn clean_update(data_dir string) {
	list := os.join_path(data_dir, 'update_olds.txt')
	for old in (os.read_file(list) or { return }).split_into_lines() {
		os.rm(old) or {}
	}
	os.rm(list) or {}
	os.rmdir_all(os.join_path(data_dir, 'update')) or {}
}
