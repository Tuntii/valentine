module main

import json

#flag windows -lgdiplus -lgdi32 -luser32 -lole32 -lshell32
#include "@VMODROOT/src/island.h"

fn C.valentine_island_start() int
fn C.valentine_island_update(data &char, len int)
fn C.valentine_island_wait(buf &char, cap int) int
fn C.valentine_island_lyrics(data &char, len int)
fn C.valentine_island_noclip()

struct IslandMsg {
	kind string @[json: 'type']
	data string
}

// start_island opens the island at the top of the screen (island.h); it stays hidden until
// the UI sends it a model. Clicks on it and song changes go to the UI as {type: 'island', data}.
fn (mut app App) start_island() {
	if C.valentine_island_start() == 0 {
		note('island: could not start')
		return
	}
	spawn app.island_events()
}

fn (mut app App) island_events() {
	mut buf := []u8{len: 4096}
	for {
		n := C.valentine_island_wait(buf.data, buf.len)
		if n > 0 {
			app.send(json.encode(IslandMsg{ kind: 'island', data: buf[..n].bytestr() }).bytes(),
				.text_frame)
		}
	}
}

fn island_update(data string) {
	C.valentine_island_update(&char(data.str), data.len)
}

// island_lyrics gives the island the synced lyrics of the playing song (see islandLyricsWire).
fn island_lyrics(data string) {
	C.valentine_island_lyrics(&char(data.str), data.len)
}

// island_noclip keeps what Valentine copies next (a password) out of the clipboard history.
fn island_noclip() {
	C.valentine_island_noclip()
}
