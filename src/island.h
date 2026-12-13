// Valentine Island: a pill at the top of the screen with the agents' states, notifications,
// the music that is playing (with synced lyrics), a timer, the clipboard history and a file
// shelf (docs/superpowers/specs/2026-12-13-island-design.md).
//
// A layered, topmost window that never takes focus (except while you type into it), on its
// own thread with its own message loop. It is drawn with GDI+ into a premultiplied 32-bit
// bitmap, so its edges are anti-aliased and its corners truly transparent, and shown with
// UpdateLayeredWindow. The UI sends the agents and notifications as text
// (valentine_island_update) and the lyrics of the current song (valentine_island_lyrics);
// clicks and track changes go back through a queue a V thread drains (valentine_island_wait).
// Music, clipboard, files and the timer live here. Timers run only while something moves or
// counts; a second thread reads the playing song once a second.
#ifndef VALENTINE_ISLAND_H
#define VALENTINE_ISLAND_H

#ifdef _WIN32
#include <windows.h>
#include <ole2.h>
#include <shlobj.h>
#include <shellapi.h>
#include <gdiplus.h>
#include <math.h>
#include <stdlib.h>
#include <wctype.h>

#define VI_ROWS 7
#define VI_TEXT 160
#define VI_ALLOW 1
#define VI_DENY 2
#define VI_REPLY 4
#define VI_MODEL_MSG (WM_APP + 20)
#define VI_MUSIC_MSG (WM_APP + 21)
#define VI_REPAINT_MSG (WM_APP + 22)
#define VI_T_ANIM 1
#define VI_T_COLLAPSE 2
#define VI_T_ALERT 3
#define VI_T_HOVER 4
#define VI_T_TICK 5
#define VI_QUEUE 16
#define VI_EVENT 4096
#define VI_CLIPS 8
#define VI_FILES 8
#define VI_LYRICS 600
#ifndef WM_DPICHANGED
#define WM_DPICHANGED 0x02E0 // the headers V builds with predate Windows 8.1
#endif
#ifndef WM_CLIPBOARDUPDATE
#define WM_CLIPBOARDUPDATE 0x031D
#endif

enum { VI_TAB_AGENTS, VI_TAB_MUSIC, VI_TAB_CLIPS, VI_TAB_FILES, VI_TAB_TIMER, VI_TABS };
// Segoe Fluent Icons / Segoe MDL2 Assets: Robot, Audio, Paste, FolderHorizontal, Stopwatch.
static const wchar_t *vi_tab_glyph[VI_TABS] = {L"\xE99A", L"\xE8D6", L"\xE77F", L"\xED25", L"\xE916"};
static const wchar_t *vi_tab_name[VI_TABS] = {L"Agents", L"Music", L"Clipboard", L"Files", L"Timer"};
static const int vi_presets[] = {1, 5, 10, 25, 60}; // timer minutes

// What a click can land on (vi_hit.kind).
enum {
	H_NONE, H_HEADER, H_TAB, H_OPEN, H_ROW, H_BTN, H_CLIP, H_CLIP_CLEAR, H_FILE, H_FILE_FOLDER, H_FILE_REMOVE,
	H_PREV, H_PLAY, H_NEXT, H_PRESET, H_CUSTOM, H_CANCEL
};

typedef struct {
	wchar_t key[64], title[VI_TEXT], detail[VI_TEXT * 2];
	ARGB color;
	int buttons;
} vi_row;

typedef struct {
	int enabled, pos, size, opacity, hide_idle; // pos: 0 left, 1 center, 2 right; size: 0 S, 1 M, 2 L
	ARGB bg, accent;
	wchar_t sum[VI_TEXT];
	int urgent; // an agent needs you or is at its turn
	int alert_seq;
	ARGB alert_color;
	wchar_t alert_title[VI_TEXT], alert_detail[VI_TEXT * 2];
	int nrows;
	vi_row rows[VI_ROWS];
} vi_model;

typedef struct {
	int has, playing;
	wchar_t title[VI_TEXT], artist[VI_TEXT];
	INT64 pos_ms, dur_ms; // position when read, at tick `at`
	ULONGLONG at;
} vi_music_t;

typedef struct {
	RectF r;
	int kind, index, btn;
} vi_hit;

// Shared with other threads, under vi_mu.
static CRITICAL_SECTION vi_mu;
static vi_model vi_next;
static vi_music_t vi_music_next;
static char vi_queue[VI_QUEUE][VI_EVENT];
static int vi_qhead, vi_qlen;
static HANDLE vi_ev; // set while vi_queue holds events
static HWND vi_hwnd;
static wchar_t *vi_lyr_buf; // the lyrics: vi_lyr_txt points into it
static int vi_lyr_n;
static INT64 vi_lyr_ms[VI_LYRICS];
static const wchar_t *vi_lyr_txt[VI_LYRICS];
static wchar_t vi_lyr_key[VI_TEXT * 2 + 2]; // "title\tartist" of the song they belong to
static volatile ULONGLONG vi_noclip_until; // Valentine is copying a password: keep it out of the history

// The island thread's own state.
static vi_model vi_m;
static vi_music_t vi_mus;
static float vi_w, vi_h, vi_tw, vi_th, vi_s = 1, vi_font_s;
static int vi_hidden = 1, vi_expanded, vi_tracking, vi_alerting, vi_last_seq = -1, vi_fg_hide, vi_hover = -1;
static int vi_tab = VI_TAB_AGENTS, vi_tab_set;
static ARGB vi_alert_color;
static wchar_t vi_alert_title[VI_TEXT], vi_alert_detail[VI_TEXT * 2];
static int vi_input, vi_input_len; // 1 reply to an agent, 2 timer minutes
static wchar_t vi_input_buf[2048], vi_reply_key[64], vi_reply_title[VI_TEXT];
static HWND vi_prev_fg; // where the keyboard goes back to after typing
static wchar_t *vi_clips[VI_CLIPS];
static int vi_nclips;
static wchar_t vi_files[VI_FILES][MAX_PATH];
static int vi_file_dir[VI_FILES]; // read once when added: painting must not touch the disk
static int vi_nfiles;
static ULONGLONG vi_timer_end, vi_timer_total;
static int vi_press_file = -1, vi_press_x, vi_press_y;
static vi_hit vi_hits[64];
static int vi_nhits;
static GpFontFamily *vi_family, *vi_semibold, *vi_icon_family;
static GpFont *vi_font, *vi_font_bold, *vi_font_small, *vi_font_big, *vi_font_lyric, *vi_icon, *vi_icon_big;
static GpStringFormat *vi_sf, *vi_sf_center, *vi_sf_far, *vi_sf_tail, *vi_sf_wrap;
static GpGraphics *vi_mg; // for measuring text
static GpBitmap *vi_mbmp;
static UINT vi_cf_exclude, vi_cf_history, vi_cf_ignore;

static void vi_layout(void);

// ---- model from the UI ---------------------------------------------------------------

static ARGB vi_color(const wchar_t *s, ARGB def) {
	if (!s || s[0] != L'#' || wcslen(s) != 7) return def;
	return 0xff000000u | (ARGB)wcstoul(s + 1, NULL, 16);
}

static int vi_split(wchar_t *line, wchar_t **f, int n) {
	int i = 0;
	f[i++] = line;
	for (wchar_t *p = line; *p && i < n; p++) {
		if (*p == L'\t') {
			*p = 0;
			f[i++] = p + 1;
		}
	}
	return i;
}

static void vi_copy(wchar_t *dst, int cap, const wchar_t *src) {
	lstrcpynW(dst, src ? src : L"", cap);
}

static wchar_t *vi_wide(const char *s, int len) {
	int n = MultiByteToWideChar(CP_UTF8, 0, s, len, NULL, 0);
	wchar_t *w = malloc((n + 1) * sizeof(wchar_t));
	if (!w) return NULL;
	MultiByteToWideChar(CP_UTF8, 0, s, len, w, n);
	w[n] = 0;
	return w;
}

// valentine_island_update takes the model from the UI, one item per line, fields split by
// tabs (see islandWire in tree.js):
//   cfg   on pos size bg accent opacity hide_idle
//   sum   text urgent
//   alert seq color title detail
//   row   key color title detail buttons
static void valentine_island_update(const char *s, int len) {
	if (!vi_hwnd || len <= 0) return;
	wchar_t *w = vi_wide(s, len);
	if (!w) return;
	static vi_model m; // big for a stack; vi_mu guards it like vi_next
	EnterCriticalSection(&vi_mu);
	ZeroMemory(&m, sizeof(m));
	m.opacity = 100;
	m.size = 1;
	m.pos = 1;
	m.bg = 0xff000000u;
	m.accent = 0xff4cc2ffu;
	for (wchar_t *line = w, *next; line; line = next) {
		next = wcschr(line, L'\n');
		if (next) *next++ = 0;
		wchar_t *f[8] = {0};
		int nf = vi_split(line, f, 8);
		if (!wcscmp(f[0], L"cfg") && nf >= 8) {
			m.enabled = f[1][0] == L'1';
			m.pos = !wcscmp(f[2], L"left") ? 0 : !wcscmp(f[2], L"right") ? 2 : 1;
			m.size = !wcscmp(f[3], L"S") ? 0 : !wcscmp(f[3], L"L") ? 2 : 1;
			m.bg = vi_color(f[4], m.bg);
			m.accent = vi_color(f[5], m.accent);
			m.opacity = _wtoi(f[6]);
			if (m.opacity < 20) m.opacity = 20;
			if (m.opacity > 100) m.opacity = 100;
			m.hide_idle = f[7][0] == L'1';
		} else if (!wcscmp(f[0], L"sum") && nf >= 2) {
			vi_copy(m.sum, VI_TEXT, f[1]);
			m.urgent = nf >= 3 && f[2][0] == L'1';
		} else if (!wcscmp(f[0], L"alert") && nf >= 5) {
			m.alert_seq = _wtoi(f[1]);
			m.alert_color = vi_color(f[2], 0xffffffffu);
			vi_copy(m.alert_title, VI_TEXT, f[3]);
			vi_copy(m.alert_detail, VI_TEXT * 2, f[4]);
		} else if (!wcscmp(f[0], L"row") && nf >= 6 && m.nrows < VI_ROWS) {
			vi_row *r = &m.rows[m.nrows++];
			vi_copy(r->key, 64, f[1]);
			r->color = vi_color(f[2], 0xff8e8e93u);
			vi_copy(r->title, VI_TEXT, f[3]);
			vi_copy(r->detail, VI_TEXT * 2, f[4]);
			r->buttons = (wcsstr(f[5], L"allow") ? VI_ALLOW : 0) | (wcsstr(f[5], L"deny") ? VI_DENY : 0) |
				(wcsstr(f[5], L"reply") ? VI_REPLY : 0);
		}
	}
	vi_next = m;
	LeaveCriticalSection(&vi_mu);
	free(w);
	PostMessageW(vi_hwnd, VI_MODEL_MSG, 0, 0);
}

// valentine_island_lyrics takes the synced lyrics of a song: first line "title\tartist",
// then one "milliseconds\ttext" line per lyric line, in order. No lines: none were found.
static void valentine_island_lyrics(const char *s, int len) {
	if (!vi_hwnd || len <= 0) return;
	wchar_t *w = vi_wide(s, len);
	if (!w) return;
	EnterCriticalSection(&vi_mu);
	free(vi_lyr_buf);
	vi_lyr_buf = w;
	vi_lyr_n = 0;
	wchar_t *line = w, *next = wcschr(line, L'\n');
	if (next) *next++ = 0;
	vi_copy(vi_lyr_key, VI_TEXT * 2 + 2, line);
	for (line = next; line && vi_lyr_n < VI_LYRICS; line = next) {
		next = wcschr(line, L'\n');
		if (next) *next++ = 0;
		wchar_t *tab = wcschr(line, L'\t');
		if (!tab) continue;
		*tab = 0;
		vi_lyr_ms[vi_lyr_n] = _wtoi64(line);
		vi_lyr_txt[vi_lyr_n++] = tab + 1;
	}
	LeaveCriticalSection(&vi_mu);
	PostMessageW(vi_hwnd, VI_REPAINT_MSG, 0, 0);
}

// valentine_island_noclip keeps the next few seconds of copying out of the clipboard
// history: Valentine is about to copy a password.
static void valentine_island_noclip(void) {
	vi_noclip_until = GetTickCount64() + 3000;
}

// ---- events back to V ------------------------------------------------------------------

// vi_push queues "a\tb\tc" for valentine_island_wait.
static void vi_push(const wchar_t *a, const wchar_t *b, const wchar_t *c) {
	wchar_t w[VI_EVENT / 2] = L"";
	wcsncat(w, a, VI_EVENT / 2 - 1);
	wcsncat(w, L"\t", VI_EVENT / 2 - 1 - wcslen(w));
	wcsncat(w, b, VI_EVENT / 2 - 1 - wcslen(w));
	wcsncat(w, L"\t", VI_EVENT / 2 - 1 - wcslen(w));
	wcsncat(w, c, VI_EVENT / 2 - 1 - wcslen(w));
	EnterCriticalSection(&vi_mu);
	if (vi_qlen < VI_QUEUE) { // a full queue means nobody reads it: drop
		char *slot = vi_queue[(vi_qhead + vi_qlen) % VI_QUEUE];
		if (WideCharToMultiByte(CP_UTF8, 0, w, -1, slot, VI_EVENT, NULL, NULL) > 0) {
			vi_qlen++;
			SetEvent(vi_ev);
		}
	}
	LeaveCriticalSection(&vi_mu);
}

// valentine_island_wait blocks until the island has an event, copies it into buf and
// returns its length.
static int valentine_island_wait(char *buf, int cap) {
	WaitForSingleObject(vi_ev, INFINITE);
	int n = 0;
	EnterCriticalSection(&vi_mu);
	if (vi_qlen) {
		lstrcpynA(buf, vi_queue[vi_qhead], cap);
		n = lstrlenA(buf);
		vi_qhead = (vi_qhead + 1) % VI_QUEUE;
		vi_qlen--;
	}
	if (vi_qlen) SetEvent(vi_ev);
	LeaveCriticalSection(&vi_mu);
	return n;
}

// ---- music: Windows' media sessions (Spotify, browsers...) through WinRT ------------------
// MinGW has no headers for Windows.Media.Control, so the few calls are made through the
// vtables. The slots are the methods' order in Windows.Media.winmd (IInspectable takes 0-5).

typedef void *vi_hstr;
#define VI_VT(o, i) (((void ***)(o))[0][i])
typedef HRESULT(STDMETHODCALLTYPE *vi_fn_obj)(void *, void **);
typedef HRESULT(STDMETHODCALLTYPE *vi_fn_hstr)(void *, vi_hstr *);
typedef HRESULT(STDMETHODCALLTYPE *vi_fn_i64)(void *, INT64 *);
typedef HRESULT(STDMETHODCALLTYPE *vi_fn_i32)(void *, INT32 *);
typedef HRESULT(STDMETHODCALLTYPE *vi_fn_qi)(void *, const GUID *, void **);
typedef ULONG(STDMETHODCALLTYPE *vi_fn_rel)(void *);
#define VI_RELEASE(o) ((o) ? ((vi_fn_rel)VI_VT(o, 2))(o) : 0)

static const GUID vi_iid_gsmtc_statics = {0x2050c4ee, 0x11a0, 0x57de, {0xae, 0xd7, 0xc9, 0x7c, 0x70, 0x33, 0x82, 0x45}};
static const GUID vi_iid_async_info = {0x00000036, 0, 0, {0xc0, 0, 0, 0, 0, 0, 0, 0x46}};
static const wchar_t *(WINAPI *vi_hraw)(vi_hstr, UINT32 *);
static HRESULT(WINAPI *vi_hdelete)(vi_hstr);

// vi_await waits for an IAsyncOperation (by polling its IAsyncInfo status) and takes its result.
static int vi_await(void *op, void **res) {
	void *info = NULL;
	*res = NULL;
	if (!op || FAILED(((vi_fn_qi)VI_VT(op, 0))(op, &vi_iid_async_info, &info))) return 0;
	INT32 st = 0; // AsyncStatus: 0 started, 1 completed
	for (int i = 0; i < 300 && st == 0; i++) {
		((vi_fn_i32)VI_VT(info, 7))(info, &st);
		if (!st) Sleep(10);
	}
	VI_RELEASE(info);
	return st == 1 && SUCCEEDED(((vi_fn_obj)VI_VT(op, 8))(op, res)) && *res;
}

static void vi_hcopy(wchar_t *dst, int cap, vi_hstr h) {
	dst[0] = 0;
	if (!h) return;
	vi_copy(dst, cap, vi_hraw(h, NULL));
	vi_hdelete(h);
}

// vi_read_music reads the current media session into m; 0 when there is none.
static int vi_read_music(void *mgr, vi_music_t *m) {
	void *s = NULL, *op = NULL, *props = NULL, *info = NULL, *tl = NULL;
	ZeroMemory(m, sizeof(*m));
	if (FAILED(((vi_fn_obj)VI_VT(mgr, 6))(mgr, &s)) || !s) return 0; // GetCurrentSession
	if (SUCCEEDED(((vi_fn_obj)VI_VT(s, 7))(s, &op)) && vi_await(op, &props)) { // TryGetMediaPropertiesAsync
		vi_hstr t = NULL, a = NULL;
		((vi_fn_hstr)VI_VT(props, 6))(props, &t); // Title
		((vi_fn_hstr)VI_VT(props, 9))(props, &a); // Artist
		vi_hcopy(m->title, VI_TEXT, t);
		vi_hcopy(m->artist, VI_TEXT, a);
	}
	VI_RELEASE(props);
	VI_RELEASE(op);
	if (SUCCEEDED(((vi_fn_obj)VI_VT(s, 9))(s, &info)) && info) { // GetPlaybackInfo
		INT32 st = 0;
		((vi_fn_i32)VI_VT(info, 7))(info, &st); // PlaybackStatus: 4 playing
		m->playing = st == 4;
	}
	VI_RELEASE(info);
	if (SUCCEEDED(((vi_fn_obj)VI_VT(s, 8))(s, &tl)) && tl) { // GetTimelineProperties
		INT64 start = 0, end = 0, pos = 0, upd = 0; // 100 ns units; upd is a FILETIME
		((vi_fn_i64)VI_VT(tl, 6))(tl, &start);
		((vi_fn_i64)VI_VT(tl, 7))(tl, &end);
		((vi_fn_i64)VI_VT(tl, 10))(tl, &pos);
		((vi_fn_i64)VI_VT(tl, 11))(tl, &upd);
		m->dur_ms = (end - start) / 10000;
		m->pos_ms = (pos - start) / 10000;
		if (m->playing && upd > 0) { // the position is from when the player last said it
			FILETIME ft;
			GetSystemTimeAsFileTime(&ft);
			INT64 now = ((INT64)ft.dwHighDateTime << 32) | ft.dwLowDateTime;
			if (now > upd) m->pos_ms += (now - upd) / 10000;
		}
		if (m->dur_ms > 0 && m->pos_ms > m->dur_ms) m->pos_ms = m->dur_ms;
	}
	VI_RELEASE(tl);
	VI_RELEASE(s);
	m->has = m->title[0] != 0;
	return m->has;
}

static INT64 vi_music_pos(const vi_music_t *m) {
	INT64 p = m->pos_ms + (m->playing ? (INT64)(GetTickCount64() - m->at) : 0);
	return m->dur_ms > 0 && p > m->dur_ms ? m->dur_ms : p;
}

static DWORD WINAPI vi_music_thread(LPVOID arg) {
	(void)arg;
	HMODULE cb = LoadLibraryW(L"combase.dll");
	if (!cb) return 1;
	HRESULT(WINAPI * roinit)(int) = (void *)GetProcAddress(cb, "RoInitialize");
	HRESULT(WINAPI * factory)(vi_hstr, const GUID *, void **) = (void *)GetProcAddress(cb, "RoGetActivationFactory");
	HRESULT(WINAPI * hcreate)(const wchar_t *, UINT32, vi_hstr *) = (void *)GetProcAddress(cb, "WindowsCreateString");
	vi_hraw = (void *)GetProcAddress(cb, "WindowsGetStringRawBuffer");
	vi_hdelete = (void *)GetProcAddress(cb, "WindowsDeleteString");
	if (!roinit || !factory || !hcreate || !vi_hraw || !vi_hdelete || FAILED(roinit(1))) return 1; // RO_INIT_MULTITHREADED
	const wchar_t *cls = L"Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager";
	vi_hstr name = NULL;
	void *statics = NULL, *op = NULL, *mgr = NULL;
	hcreate(cls, (UINT32)wcslen(cls), &name);
	HRESULT hr = factory(name, &vi_iid_gsmtc_statics, &statics);
	vi_hdelete(name);
	if (FAILED(hr) || !statics) return 1; // older Windows 10: no music on the island
	if (FAILED(((vi_fn_obj)VI_VT(statics, 6))(statics, &op)) || !vi_await(op, &mgr)) return 1; // RequestAsync
	VI_RELEASE(op);
	VI_RELEASE(statics);
	wchar_t last[VI_TEXT * 2 + 2] = L"";
	// shortcut: polled once a second instead of subscribing to the session's change events
	// (WinRT delegates in C); upgrade if the second of lag or the polling ever matters.
	for (;;) {
		vi_music_t m;
		vi_read_music(mgr, &m);
		m.at = GetTickCount64();
		EnterCriticalSection(&vi_mu);
		vi_music_t *o = &vi_music_next;
		INT64 drift = vi_music_pos(o) - m.pos_ms;
		int changed = o->has != m.has || o->playing != m.playing || wcscmp(o->title, m.title) || wcscmp(o->artist, m.artist) ||
			drift > 1500 || drift < -1500;
		if (changed) vi_music_next = m;
		LeaveCriticalSection(&vi_mu);
		if (changed) PostMessageW(vi_hwnd, VI_MUSIC_MSG, 0, 0);
		if (m.has) {
			wchar_t key[VI_TEXT * 2 + 2];
			vi_copy(key, VI_TEXT, m.title);
			wcscat(key, L"\t");
			wcsncat(key, m.artist, VI_TEXT);
			if (wcscmp(key, last)) { // a new song: the UI looks up its lyrics
				wcscpy(last, key);
				wchar_t rest[VI_TEXT + 32];
				vi_copy(rest, VI_TEXT, m.artist);
				wsprintfW(rest + wcslen(rest), L"\t%d", (int)(m.dur_ms / 1000));
				vi_push(L"track", m.title, rest);
			}
		}
		Sleep(1000);
	}
	return 0;
}

static void vi_media_key(WORD vk) {
	INPUT in[2] = {0};
	in[0].type = in[1].type = INPUT_KEYBOARD;
	in[0].ki.wVk = in[1].ki.wVk = vk;
	in[1].ki.dwFlags = KEYEVENTF_KEYUP;
	SendInput(2, in, sizeof(INPUT));
}

// vi_lyric is the index of the lyric line at the song's current position, -1 before the
// first line or without lyrics for this song. Call under vi_mu.
static int vi_lyric(INT64 pos) {
	if (!vi_lyr_n || !vi_mus.has) return -1;
	wchar_t key[VI_TEXT * 2 + 2];
	vi_copy(key, VI_TEXT, vi_mus.title);
	wcscat(key, L"\t");
	wcsncat(key, vi_mus.artist, VI_TEXT);
	if (wcscmp(key, vi_lyr_key)) return -1;
	int i = -1;
	while (i + 1 < vi_lyr_n && vi_lyr_ms[i + 1] <= pos) i++;
	return i;
}

// ---- clipboard history and the file shelf ------------------------------------------------

static void vi_clip_changed(void) {
	if (GetTickCount64() < vi_noclip_until) return;
	if (!OpenClipboard(vi_hwnd)) return;
	// Password managers mark what must not be kept; Windows' own history honors the same.
	int skip = (vi_cf_exclude && IsClipboardFormatAvailable(vi_cf_exclude)) || (vi_cf_ignore && IsClipboardFormatAvailable(vi_cf_ignore));
	if (!skip && vi_cf_history && IsClipboardFormatAvailable(vi_cf_history)) {
		HANDLE d = GetClipboardData(vi_cf_history);
		DWORD *v = d ? (DWORD *)GlobalLock(d) : NULL;
		skip = v && *v == 0;
		if (v) GlobalUnlock(d);
	}
	wchar_t *text = NULL;
	if (!skip && IsClipboardFormatAvailable(CF_UNICODETEXT)) {
		HANDLE d = GetClipboardData(CF_UNICODETEXT);
		const wchar_t *t = d ? (const wchar_t *)GlobalLock(d) : NULL;
		if (t) {
			size_t n = wcslen(t);
			if (n > 4000) n = 4000;
			text = malloc((n + 1) * sizeof(wchar_t));
			if (text) {
				memcpy(text, t, n * sizeof(wchar_t));
				text[n] = 0;
			}
			GlobalUnlock(d);
		}
	}
	CloseClipboard();
	if (!text) return;
	int blank = 1;
	for (wchar_t *p = text; *p && blank; p++) blank = iswspace(*p);
	if (blank) {
		free(text);
		return;
	}
	for (int i = 0; i < vi_nclips; i++) { // copied again: moves to the top
		if (!wcscmp(vi_clips[i], text)) {
			free(vi_clips[i]);
			memmove(vi_clips + i, vi_clips + i + 1, (vi_nclips - i - 1) * sizeof(wchar_t *));
			vi_nclips--;
			break;
		}
	}
	if (vi_nclips == VI_CLIPS) free(vi_clips[--vi_nclips]);
	memmove(vi_clips + 1, vi_clips, vi_nclips * sizeof(wchar_t *));
	vi_clips[0] = text;
	vi_nclips++;
	if (vi_expanded && vi_tab == VI_TAB_CLIPS) vi_layout();
}

static void vi_copy_clip(int i) {
	if (i < 0 || i >= vi_nclips || !OpenClipboard(vi_hwnd)) return;
	size_t n = (wcslen(vi_clips[i]) + 1) * sizeof(wchar_t);
	HGLOBAL g = GlobalAlloc(GMEM_MOVEABLE, n);
	if (g) {
		memcpy(GlobalLock(g), vi_clips[i], n);
		GlobalUnlock(g);
		EmptyClipboard();
		if (!SetClipboardData(CF_UNICODETEXT, g)) GlobalFree(g);
	}
	CloseClipboard();
}

static void vi_clear_clips(void) {
	while (vi_nclips) free(vi_clips[--vi_nclips]);
}

static void vi_remove_file(int i) {
	if (i < 0 || i >= vi_nfiles) return;
	memmove(vi_files[i], vi_files[i + 1], (vi_nfiles - i - 1) * sizeof(vi_files[0]));
	memmove(vi_file_dir + i, vi_file_dir + i + 1, (vi_nfiles - i - 1) * sizeof(int));
	vi_nfiles--;
}

static void vi_add_file(const wchar_t *path) {
	for (int i = 0; i < vi_nfiles; i++)
		if (!lstrcmpiW(vi_files[i], path)) vi_remove_file(i--);
	if (vi_nfiles == VI_FILES) vi_nfiles--;
	memmove(vi_files[1], vi_files[0], vi_nfiles * sizeof(vi_files[0]));
	memmove(vi_file_dir + 1, vi_file_dir, vi_nfiles * sizeof(int));
	vi_copy(vi_files[0], MAX_PATH, path);
	DWORD attr = GetFileAttributesW(path);
	vi_file_dir[0] = attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY);
	vi_nfiles++;
}

static const wchar_t *vi_base(const wchar_t *path) {
	const wchar_t *b = wcsrchr(path, L'\\');
	return b ? b + 1 : path;
}

// Dragging a file off the shelf: the shell builds the data object, this is the drop source.
static const GUID vi_iid_unknown = {0, 0, 0, {0xc0, 0, 0, 0, 0, 0, 0, 0x46}};
static const GUID vi_iid_drop_source = {0x00000121, 0, 0, {0xc0, 0, 0, 0, 0, 0, 0, 0x46}};
static const GUID vi_iid_data_object = {0x0000010e, 0, 0, {0xc0, 0, 0, 0, 0, 0, 0, 0x46}};
static const GUID vi_bhid_data_object = {0xb8c0bd9f, 0xed24, 0x455c, {0x83, 0xe6, 0xd5, 0x39, 0x0c, 0x4f, 0xe8, 0xc4}};

static HRESULT STDMETHODCALLTYPE vi_ds_qi(IDropSource *t, REFIID r, void **o) {
	if (!memcmp(r, &vi_iid_unknown, sizeof(GUID)) || !memcmp(r, &vi_iid_drop_source, sizeof(GUID))) {
		*o = t;
		return S_OK;
	}
	*o = NULL;
	return E_NOINTERFACE;
}
static ULONG STDMETHODCALLTYPE vi_ds_ref(IDropSource *t) {
	(void)t;
	return 1; // static object
}
static HRESULT STDMETHODCALLTYPE vi_ds_continue(IDropSource *t, BOOL esc, DWORD keys) {
	(void)t;
	if (esc) return DRAGDROP_S_CANCEL;
	return keys & MK_LBUTTON ? S_OK : DRAGDROP_S_DROP;
}
static HRESULT STDMETHODCALLTYPE vi_ds_feedback(IDropSource *t, DWORD effect) {
	(void)t;
	(void)effect;
	return DRAGDROP_S_USEDEFAULTCURSORS;
}
static IDropSourceVtbl vi_ds_vtbl = {vi_ds_qi, vi_ds_ref, vi_ds_ref, vi_ds_continue, vi_ds_feedback};
static IDropSource vi_ds = {&vi_ds_vtbl};

// vi_drag_file lets you drag shelf file i into another app; once dropped it leaves the shelf.
static void vi_drag_file(int i) {
	PIDLIST_ABSOLUTE pidl = NULL;
	IShellItemArray *arr = NULL;
	IDataObject *obj = NULL;
	if (FAILED(SHParseDisplayName(vi_files[i], NULL, &pidl, 0, NULL))) return;
	if (SUCCEEDED(SHCreateShellItemArrayFromIDLists(1, (PCIDLIST_ABSOLUTE_ARRAY)&pidl, &arr)) &&
		SUCCEEDED(arr->lpVtbl->BindToHandler(arr, NULL, &vi_bhid_data_object, &vi_iid_data_object, (void **)&obj))) {
		DWORD effect = DROPEFFECT_NONE;
		if (DoDragDrop(obj, &vi_ds, DROPEFFECT_COPY | DROPEFFECT_LINK, &effect) == DRAGDROP_S_DROP && effect != DROPEFFECT_NONE) {
			vi_remove_file(i);
		}
		obj->lpVtbl->Release(obj);
	}
	if (arr) arr->lpVtbl->Release(arr);
	CoTaskMemFree(pidl);
}

// ---- timer -----------------------------------------------------------------------------

static void vi_start_timer(ULONGLONG ms) {
	if (ms < 1000 || ms > 24ull * 3600 * 1000) return;
	vi_timer_total = ms;
	vi_timer_end = GetTickCount64() + ms;
}

// vi_parse_minutes reads "25" (minutes), "1:30" (m:ss), "90s" or "1.5h" into milliseconds.
static ULONGLONG vi_parse_minutes(const wchar_t *t) {
	const wchar_t *colon = wcschr(t, L':');
	if (colon) return (ULONGLONG)(_wtoi(t) * 60 + _wtoi(colon + 1)) * 1000;
	double v = _wtof(t);
	const wchar_t *end = t + wcslen(t);
	while (end > t && iswspace(end[-1])) end--;
	wchar_t unit = end > t ? towlower(end[-1]) : L'm';
	return (ULONGLONG)(v * (unit == L's' ? 1000 : unit == L'h' ? 3600000 : 60000));
}

static void vi_format_ms(wchar_t *out, INT64 ms) {
	INT64 s = (ms + 999) / 1000;
	if (s >= 3600) wsprintfW(out, L"%d:%02d:%02d", (int)(s / 3600), (int)(s / 60 % 60), (int)(s % 60));
	else wsprintfW(out, L"%d:%02d", (int)(s / 60), (int)(s % 60));
}

// ---- drawing -------------------------------------------------------------------------

// vi_fade multiplies a color's alpha by a (0..1).
static ARGB vi_fade(ARGB c, float a) {
	return ((ARGB)(((c >> 24) & 0xff) * a) << 24) | (c & 0xffffffu);
}

static int vi_light(ARGB c) {
	return (0.299f * ((c >> 16) & 0xff) + 0.587f * ((c >> 8) & 0xff) + 0.114f * (c & 0xff)) > 150;
}

static UINT vi_dpi(void) {
	typedef UINT(WINAPI * GetDpi)(HWND);
	static GetDpi get;
	if (!get) get = (GetDpi)GetProcAddress(GetModuleHandleW(L"user32.dll"), "GetDpiForWindow");
	UINT d = get ? get(vi_hwnd) : 96;
	return d ? d : 96;
}

static void vi_fonts(float s) {
	if (vi_font && s == vi_font_s) return;
	GpFont **all[] = {&vi_font, &vi_font_bold, &vi_font_small, &vi_font_big, &vi_font_lyric, &vi_icon, &vi_icon_big};
	for (int i = 0; i < 7; i++)
		if (*all[i]) GdipDeleteFont(*all[i]);
	GdipCreateFont(vi_family, 13.5f * s, FontStyleRegular, UnitPixel, &vi_font);
	GdipCreateFont(vi_semibold, 13.5f * s, vi_semibold == vi_family ? FontStyleBold : FontStyleRegular, UnitPixel, &vi_font_bold);
	GdipCreateFont(vi_family, 12 * s, FontStyleRegular, UnitPixel, &vi_font_small);
	GdipCreateFont(vi_family, 30 * s, FontStyleBold, UnitPixel, &vi_font_big);
	GdipCreateFont(vi_family, 16 * s, FontStyleBold, UnitPixel, &vi_font_lyric);
	GdipCreateFont(vi_icon_family, 14 * s, FontStyleRegular, UnitPixel, &vi_icon);
	GdipCreateFont(vi_icon_family, 16 * s, FontStyleRegular, UnitPixel, &vi_icon_big);
	vi_font_s = s;
}

static float vi_measure(const wchar_t *t, GpFont *f) {
	if (!t || !*t) return 0;
	RectF lay = {0, 0, 10000, 1000}, out = {0};
	GdipMeasureString(vi_mg, t, -1, f, &lay, vi_sf, &out, NULL, NULL);
	return out.Width;
}

static void vi_text(GpGraphics *g, const wchar_t *t, float x, float y, float w, float h, GpFont *f, ARGB c, GpStringFormat *sf) {
	if (!t || !*t || w <= 0) return;
	GpSolidFill *b;
	GdipCreateSolidFill(c, &b);
	RectF r = {x, y, w, h};
	GdipDrawString(g, t, -1, f, &r, sf, (GpBrush *)b);
	GdipDeleteBrush((GpBrush *)b);
}

static void vi_round(GpGraphics *g, float x, float y, float w, float h, float r, ARGB c) {
	if (r * 2 > h) r = h / 2;
	if (r * 2 > w) r = w / 2;
	GpPath *p;
	GdipCreatePath(FillModeAlternate, &p);
	if (r < 0.5f) {
		GdipAddPathRectangle(p, x, y, w, h);
	} else {
		float d = r * 2;
		GdipAddPathArc(p, x, y, d, d, 180, 90);
		GdipAddPathArc(p, x + w - d, y, d, d, 270, 90);
		GdipAddPathArc(p, x + w - d, y + h - d, d, d, 0, 90);
		GdipAddPathArc(p, x, y + h - d, d, d, 90, 90);
		GdipClosePathFigure(p);
	}
	GpSolidFill *b;
	GdipCreateSolidFill(c, &b);
	GdipFillPath(g, (GpBrush *)b, p);
	GdipDeleteBrush((GpBrush *)b);
	GdipDeletePath(p);
}

static void vi_dot(GpGraphics *g, float cx, float cy, float r, ARGB c) {
	GpSolidFill *b;
	GdipCreateSolidFill(c, &b);
	GdipFillEllipse(g, (GpBrush *)b, cx - r, cy - r, r * 2, r * 2);
	GdipDeleteBrush((GpBrush *)b);
}

static void vi_add_hit(float x, float y, float w, float h, int kind, int index, int btn) {
	if (vi_nhits >= (int)(sizeof(vi_hits) / sizeof(vi_hits[0]))) return;
	vi_hit *t = &vi_hits[vi_nhits++];
	t->r.X = x;
	t->r.Y = y;
	t->r.Width = w;
	t->r.Height = h;
	t->kind = kind;
	t->index = index;
	t->btn = btn;
}

// The distinct row colors, as dots on the collapsed pill.
static int vi_dots(ARGB *out, int max) {
	int n = 0;
	for (int i = 0; i < vi_m.nrows && n < max; i++) {
		int seen = 0;
		for (int j = 0; j < n; j++) seen |= out[j] == vi_m.rows[i].color;
		if (!seen) out[n++] = vi_m.rows[i].color;
	}
	return n;
}

// Colors for the current background.
static ARGB vi_fg(void) { return vi_light(vi_m.bg) ? 0xff111111u : 0xfff5f5f7u; }
static ARGB vi_tone(ARGB alpha) { return (vi_fg() & 0xffffffu) | alpha; }

// vi_pill_button draws a rounded text button and records it as a hit area; returns its width.
static float vi_pill_button(GpGraphics *g, const wchar_t *label, GpFont *f, float right, float y, float h, ARGB fill, ARGB text, float a, int kind, int index, int btn) {
	float bw = vi_measure(label, f) + 20 * vi_s, bx = right - bw;
	vi_round(g, bx, y, bw, h, h / 2, vi_fade(fill, a));
	vi_text(g, label, bx, y, bw, h, f, vi_fade(text, a), vi_sf_center);
	vi_add_hit(bx, y, bw, h, kind, index, btn);
	return bw;
}

// vi_glyph_button draws a round icon button centered at (cx, cy).
static void vi_glyph_button(GpGraphics *g, const wchar_t *glyph, float cx, float cy, float r, ARGB fill, ARGB text, GpFont *f, float a, int kind) {
	if (fill >> 24) vi_dot(g, cx, cy, r, vi_fade(fill, a));
	vi_text(g, glyph, cx - r, cy - r, r * 2, r * 2, f, vi_fade(text, a), vi_sf_center);
	vi_add_hit(cx - r, cy - r, r * 2, r * 2, kind, 0, 0);
}

static void vi_input_field(GpGraphics *g, float x, float y, float w, float a, const wchar_t *hint) {
	float s = vi_s, fh = 38 * s, fx = x + 12 * s, fw = w - 24 * s;
	vi_round(g, x, y, w, fh, 12 * s, vi_fade(vi_tone(0x20000000u), a));
	if (vi_input_len) {
		wchar_t shown[2050];
		lstrcpynW(shown, vi_input_buf, 2048);
		for (wchar_t *p = shown; *p; p++)
			if (*p == L'\r' || *p == L'\n' || *p == L'\t') *p = L' ';
		wcscat(shown, L"\x258f"); // a caret at the end; the field cannot move it
		vi_text(g, shown, fx, y, fw, fh, vi_font, vi_fade(vi_fg(), a), vi_measure(shown, vi_font) > fw ? vi_sf_tail : vi_sf);
	} else {
		vi_text(g, hint, fx, y, fw, fh, vi_font, vi_fade(vi_tone(0xb0000000u), a), vi_sf);
	}
}

// Collapsed content, most important first.
enum { VC_SUMMARY, VC_ALERT, VC_TIMER, VC_MUSIC };
static int vi_collapsed_kind(void) {
	if (vi_alerting) return VC_ALERT;
	if (vi_m.urgent) return VC_SUMMARY;
	if (vi_timer_end) return VC_TIMER;
	if (vi_mus.has && vi_mus.playing) return VC_MUSIC;
	return VC_SUMMARY;
}

// vi_music_line is what the collapsed pill says about the song: its lyric line, else its name.
static void vi_music_line(wchar_t *out, int cap) {
	EnterCriticalSection(&vi_mu);
	int li = vi_lyric(vi_music_pos(&vi_mus));
	if (li >= 0 && vi_lyr_txt[li][0]) vi_copy(out, cap, vi_lyr_txt[li]);
	else {
		vi_copy(out, cap, vi_mus.title);
		if (vi_mus.artist[0]) {
			wcsncat(out, L"  \x00b7  ", cap - 1 - wcslen(out));
			wcsncat(out, vi_mus.artist, cap - 1 - wcslen(out));
		}
	}
	LeaveCriticalSection(&vi_mu);
}

static float vi_tab_height(void) {
	float s = vi_s;
	switch (vi_tab) {
	case VI_TAB_AGENTS: return (vi_m.nrows ? vi_m.nrows * 46 * s : 44 * s) + (vi_input == 1 ? 48 * s : 0);
	case VI_TAB_MUSIC: return vi_mus.has ? 176 * s : 64 * s;
	case VI_TAB_CLIPS: return vi_nclips ? vi_nclips * 34 * s + 34 * s : 44 * s;
	case VI_TAB_FILES: return vi_nfiles ? vi_nfiles * 42 * s : 64 * s;
	default: return (vi_timer_end ? 112 * s : 52 * s) + (vi_input == 2 ? 48 * s : 0);
	}
}

static void vi_content_agents(GpGraphics *g, float w, float y, float a) {
	float s = vi_s, pad = 14 * s;
	ARGB fg = vi_fg(), dim = vi_tone(0xb0000000u);
	if (!vi_m.nrows) vi_text(g, L"No agent needs you", pad, y, w - 2 * pad, 44 * s, vi_font, vi_fade(dim, a), vi_sf_wrap);
	for (int i = 0; i < vi_m.nrows; i++, y += 46 * s) {
		vi_row *r = &vi_m.rows[i];
		if (i == vi_hover) vi_round(g, 6 * s, y, w - 12 * s, 44 * s, 12 * s, vi_fade(vi_tone(0x16000000u), a));
		vi_add_hit(6 * s, y, w - 12 * s, 44 * s, H_ROW, i, 0);
		vi_dot(g, pad + 4 * s, y + 22 * s, 4 * s, vi_fade(r->color, a));
		float right = w - pad;
		static const int order[] = {VI_REPLY, VI_DENY, VI_ALLOW}; // placed right to left
		for (int k = 0; k < 3; k++) {
			int b = order[k];
			if (!(r->buttons & b)) continue;
			ARGB fill = b == VI_ALLOW ? 0xff30d158u : b == VI_REPLY ? vi_m.accent : vi_tone(0x2e000000u);
			ARGB text = b == VI_DENY ? fg : vi_light(fill) ? 0xff111111u : 0xffffffffu;
			right -= vi_pill_button(g, b == VI_ALLOW ? L"Allow" : b == VI_DENY ? L"Deny" : L"Reply", vi_font_small, right, y + 9 * s, 26 * s, fill, text, a, H_BTN, i, b) + 6 * s;
		}
		float tx = pad + 16 * s, tw = right - tx;
		vi_text(g, r->title, tx, y + 4 * s, tw, 20 * s, vi_font_bold, vi_fade(fg, a), vi_sf);
		vi_text(g, r->detail, tx, y + 22 * s, tw, 18 * s, vi_font_small, vi_fade(dim, a), vi_sf);
	}
	if (vi_input == 1) {
		wchar_t hint[VI_TEXT + 64] = L"Reply to ";
		wcsncat(hint, vi_reply_title, VI_TEXT);
		wcscat(hint, L"  \x00b7  Enter sends, Esc cancels");
		vi_input_field(g, pad, y + 4 * s, w - 2 * pad, a, hint);
	}
}

static void vi_content_music(GpGraphics *g, float w, float y, float a) {
	float s = vi_s, pad = 16 * s;
	ARGB fg = vi_fg(), dim = vi_tone(0xb0000000u);
	if (!vi_mus.has) {
		vi_text(g, L"Nothing is playing", pad, y, w - 2 * pad, 64 * s, vi_font, vi_fade(dim, a), vi_sf_wrap);
		return;
	}
	vi_text(g, vi_mus.title, pad, y + 2 * s, w - 2 * pad, 20 * s, vi_font_bold, vi_fade(fg, a), vi_sf);
	vi_text(g, vi_mus.artist, pad, y + 21 * s, w - 2 * pad, 18 * s, vi_font_small, vi_fade(dim, a), vi_sf);
	INT64 pos = vi_music_pos(&vi_mus);
	EnterCriticalSection(&vi_mu);
	int li = vi_lyric(pos);
	if (li >= 0 || (vi_lyr_n && !wcsncmp(vi_lyr_key, vi_mus.title, wcslen(vi_mus.title)))) {
		vi_text(g, li >= 0 ? vi_lyr_txt[li] : L"\x266a", pad, y + 46 * s, w - 2 * pad, 26 * s, vi_font_lyric, vi_fade(fg, a), vi_sf);
		if (li + 1 < vi_lyr_n) vi_text(g, vi_lyr_txt[li + 1], pad, y + 72 * s, w - 2 * pad, 20 * s, vi_font, vi_fade(vi_tone(0x80000000u), a), vi_sf);
	} else {
		vi_text(g, L"No synced lyrics for this song", pad, y + 46 * s, w - 2 * pad, 26 * s, vi_font, vi_fade(vi_tone(0x80000000u), a), vi_sf);
	}
	LeaveCriticalSection(&vi_mu);
	float by = y + 104 * s, bw = w - 2 * pad;
	vi_round(g, pad, by, bw, 4 * s, 2 * s, vi_fade(vi_tone(0x30000000u), a));
	if (vi_mus.dur_ms > 0) vi_round(g, pad, by, bw * (float)pos / (float)vi_mus.dur_ms, 4 * s, 2 * s, vi_fade(vi_m.accent, a));
	wchar_t t1[16], t2[16];
	vi_format_ms(t1, pos);
	vi_format_ms(t2, vi_mus.dur_ms);
	vi_text(g, t1, pad, by + 6 * s, bw / 2, 16 * s, vi_font_small, vi_fade(dim, a), vi_sf);
	if (vi_mus.dur_ms > 0) vi_text(g, t2, pad + bw / 2, by + 6 * s, bw / 2, 16 * s, vi_font_small, vi_fade(dim, a), vi_sf_far);
	float cy = y + 148 * s, cx = w / 2;
	vi_glyph_button(g, L"\xE892", cx - 52 * s, cy, 18 * s, 0, fg, vi_icon, a, H_PREV);
	vi_glyph_button(g, vi_mus.playing ? L"\xE769" : L"\xE768", cx, cy, 22 * s, fg, vi_m.bg | 0xff000000u, vi_icon_big, a, H_PLAY);
	vi_glyph_button(g, L"\xE893", cx + 52 * s, cy, 18 * s, 0, fg, vi_icon, a, H_NEXT);
}

static void vi_content_clips(GpGraphics *g, float w, float y, float a) {
	float s = vi_s, pad = 14 * s;
	ARGB fg = vi_fg(), dim = vi_tone(0xb0000000u);
	if (!vi_nclips) {
		vi_text(g, L"Text you copy shows up here", pad, y, w - 2 * pad, 44 * s, vi_font, vi_fade(dim, a), vi_sf_wrap);
		return;
	}
	for (int i = 0; i < vi_nclips; i++, y += 34 * s) {
		if (i == vi_hover) vi_round(g, 6 * s, y, w - 12 * s, 32 * s, 10 * s, vi_fade(vi_tone(0x16000000u), a));
		vi_add_hit(6 * s, y, w - 12 * s, 32 * s, H_CLIP, i, 0);
		wchar_t line[200];
		lstrcpynW(line, vi_clips[i], 200);
		for (wchar_t *p = line; *p; p++)
			if (*p == L'\r' || *p == L'\n' || *p == L'\t') *p = L' ';
		vi_text(g, L"\xE8C8", pad, y, 16 * s, 32 * s, vi_icon, vi_fade(dim, a), vi_sf_center); // Copy
		vi_text(g, line, pad + 24 * s, y, w - 2 * pad - 24 * s, 32 * s, vi_font, vi_fade(fg, a), vi_sf);
	}
	vi_pill_button(g, L"Clear", vi_font_small, w - pad, y + 5 * s, 24 * s, vi_tone(0x2e000000u), fg, a, H_CLIP_CLEAR, 0, 0);
	vi_text(g, L"Click to copy again. Kept in memory only.", pad, y + 5 * s, w - 2 * pad - 70 * s, 24 * s, vi_font_small, vi_fade(vi_tone(0x80000000u), a), vi_sf);
}

static void vi_content_files(GpGraphics *g, float w, float y, float a) {
	float s = vi_s, pad = 14 * s;
	ARGB fg = vi_fg(), dim = vi_tone(0xb0000000u);
	if (!vi_nfiles) {
		vi_text(g, L"Drop files here to keep them at hand.\nDrag them out where you need them.", pad, y, w - 2 * pad, 64 * s, vi_font, vi_fade(dim, a), vi_sf_wrap);
		return;
	}
	for (int i = 0; i < vi_nfiles; i++, y += 42 * s) {
		if (i == vi_hover) vi_round(g, 6 * s, y, w - 12 * s, 40 * s, 12 * s, vi_fade(vi_tone(0x16000000u), a));
		vi_add_hit(6 * s, y, w - 12 * s, 40 * s, H_FILE, i, 0);
		vi_text(g, vi_file_dir[i] ? L"\xED25" : L"\xE7C3", pad, y, 18 * s, 40 * s, vi_icon_big, vi_fade(vi_m.accent, a), vi_sf_center);
		float right = w - pad;
		vi_glyph_button(g, L"\xE711", right - 13 * s, y + 20 * s, 13 * s, vi_tone(0x22000000u), fg, vi_icon, a, H_FILE_REMOVE); // Cancel
		vi_hits[vi_nhits - 1].index = i;
		vi_glyph_button(g, L"\xEC50", right - 43 * s, y + 20 * s, 13 * s, vi_tone(0x22000000u), fg, vi_icon, a, H_FILE_FOLDER); // FileExplorer
		vi_hits[vi_nhits - 1].index = i;
		float tx = pad + 28 * s, tw = right - 64 * s - tx;
		wchar_t folder[MAX_PATH];
		vi_copy(folder, MAX_PATH, vi_files[i]);
		wchar_t *slash = wcsrchr(folder, L'\\');
		if (slash) *slash = 0;
		vi_text(g, vi_base(vi_files[i]), tx, y + 3 * s, tw, 20 * s, vi_font_bold, vi_fade(fg, a), vi_sf);
		vi_text(g, folder, tx, y + 21 * s, tw, 16 * s, vi_font_small, vi_fade(dim, a), vi_sf);
	}
}

static void vi_content_timer(GpGraphics *g, float w, float y, float a) {
	float s = vi_s, pad = 14 * s;
	ARGB fg = vi_fg(), dim = vi_tone(0xb0000000u);
	if (vi_timer_end) {
		INT64 left = (INT64)(vi_timer_end - GetTickCount64());
		wchar_t t[16];
		vi_format_ms(t, left < 0 ? 0 : left);
		vi_text(g, t, pad, y + 4 * s, w - 2 * pad, 44 * s, vi_font_big, vi_fade(fg, a), vi_sf_center);
		float bw = w - 2 * pad, done = 1 - (float)left / (float)vi_timer_total;
		vi_round(g, pad, y + 58 * s, bw, 4 * s, 2 * s, vi_fade(vi_tone(0x30000000u), a));
		vi_round(g, pad, y + 58 * s, bw * (done < 0 ? 0 : done > 1 ? 1 : done), 4 * s, 2 * s, vi_fade(vi_m.accent, a));
		float bwid = vi_measure(L"Cancel", vi_font_small) + 20 * s;
		vi_pill_button(g, L"Cancel", vi_font_small, w / 2 + bwid / 2, y + 74 * s, 28 * s, vi_tone(0x2e000000u), fg, a, H_CANCEL, 0, 0);
		y += 112 * s;
	} else {
		float x = pad, h = 30 * s, by = y + 11 * s;
		for (int i = 0; i < (int)(sizeof(vi_presets) / sizeof(vi_presets[0])); i++) {
			wchar_t label[16];
			wsprintfW(label, vi_presets[i] < 60 ? L"%dm" : L"%dh", vi_presets[i] < 60 ? vi_presets[i] : vi_presets[i] / 60);
			float bw = vi_measure(label, vi_font_bold) + 22 * s;
			vi_round(g, x, by, bw, h, h / 2, vi_fade(vi_tone(0x22000000u), a));
			vi_text(g, label, x, by, bw, h, vi_font_bold, vi_fade(fg, a), vi_sf_center);
			vi_add_hit(x, by, bw, h, H_PRESET, vi_presets[i], 0);
			x += bw + 6 * s;
		}
		float rest = w - pad - x;
		if (rest > 40 * s) {
			vi_round(g, x, by, rest, h, h / 2, vi_fade(vi_m.accent, a));
			vi_text(g, L"Custom", x, by, rest, h, vi_font_bold, vi_fade(vi_light(vi_m.accent) ? 0xff111111u : 0xffffffffu, a), vi_sf_center);
			vi_add_hit(x, by, rest, h, H_CUSTOM, 0, 0);
		}
		y += 52 * s;
	}
	if (vi_input == 2) vi_input_field(g, pad, y + 4 * s, w - 2 * pad, a, L"Minutes, m:ss, 90s or 1.5h  \x00b7  Enter starts");
	(void)dim;
}

static void vi_content(GpGraphics *g, float w, float h, float a) {
	float s = vi_s, pad = 14 * s;
	ARGB fg = vi_fg(), dim = vi_tone(0xb0000000u);
	vi_nhits = 0;
	if (vi_expanded) {
		// Tab bar: icons on the left, the open-Valentine button on the right.
		vi_add_hit(0, 0, w, 40 * s, H_HEADER, 0, 0);
		float x = 10 * s;
		for (int i = 0; i < VI_TABS; i++, x += 38 * s) {
			int on = i == vi_tab;
			if (on) vi_round(g, x, 6 * s, 34 * s, 28 * s, 14 * s, vi_fade(vi_tone(0x24000000u), a));
			ARGB c = on ? fg : vi_tone(0x80000000u);
			if (i == VI_TAB_AGENTS && vi_m.urgent && !on) c = 0xffff9f0au;
			if (i == VI_TAB_MUSIC && vi_mus.playing && !on) c = vi_m.accent;
			if (i == VI_TAB_TIMER && vi_timer_end && !on) c = vi_m.accent;
			vi_text(g, vi_tab_glyph[i], x, 6 * s, 34 * s, 28 * s, vi_icon, vi_fade(c, a), vi_sf_center);
			vi_add_hit(x, 6 * s, 34 * s, 28 * s, H_TAB, i, 0);
		}
		vi_text(g, vi_tab == VI_TAB_AGENTS ? vi_m.sum : vi_tab_name[vi_tab], x + 6 * s, 6 * s, w - x - 54 * s, 28 * s, vi_font_small, vi_fade(dim, a), vi_sf);
		vi_glyph_button(g, L"\xE8A7", w - 26 * s, 20 * s, 14 * s, 0, vi_tone(0xb0000000u), vi_icon, a, H_OPEN); // OpenInNewWindow
		float y = 40 * s;
		switch (vi_tab) {
		case VI_TAB_AGENTS: vi_content_agents(g, w, y, a); break;
		case VI_TAB_MUSIC: vi_content_music(g, w, y, a); break;
		case VI_TAB_CLIPS: vi_content_clips(g, w, y, a); break;
		case VI_TAB_FILES: vi_content_files(g, w, y, a); break;
		default: vi_content_timer(g, w, y, a);
		}
		return;
	}
	int kind = vi_collapsed_kind();
	if (kind == VC_ALERT) {
		vi_dot(g, pad + 5 * s, h / 2, 5 * s, vi_fade(vi_alert_color, a));
		float x = pad + 18 * s, tw = vi_measure(vi_alert_title, vi_font_bold);
		if (tw > w - x - pad) tw = w - x - pad;
		vi_text(g, vi_alert_title, x, 0, tw + 2, h, vi_font_bold, vi_fade(fg, a), vi_sf);
		vi_text(g, vi_alert_detail, x + tw + 8 * s, 0, w - pad - (x + tw + 8 * s), h, vi_font, vi_fade(vi_alert_color, a), vi_sf);
	} else if (kind == VC_TIMER) {
		wchar_t t[16];
		INT64 left = (INT64)(vi_timer_end - GetTickCount64());
		vi_format_ms(t, left < 0 ? 0 : left);
		vi_text(g, L"\xE916", pad, 0, 18 * s, h, vi_icon, vi_fade(vi_m.accent, a), vi_sf_center);
		vi_text(g, t, pad + 24 * s, 0, w - pad * 2 - 24 * s + 2, h, vi_font_bold, vi_fade(fg, a), vi_sf);
	} else if (kind == VC_MUSIC) {
		wchar_t line[VI_TEXT * 2 + 8];
		vi_music_line(line, VI_TEXT * 2);
		vi_text(g, L"\xE8D6", pad, 0, 18 * s, h, vi_icon, vi_fade(vi_m.accent, a), vi_sf_center);
		vi_text(g, line, pad + 24 * s, 0, w - pad * 2 - 24 * s + 2, h, vi_font, vi_fade(fg, a), vi_sf);
	} else {
		ARGB dots[3];
		int nd = vi_dots(dots, 3);
		float x = pad;
		for (int i = 0; i < nd; i++, x += 12 * s) vi_dot(g, x + 4 * s, h / 2, 4 * s, vi_fade(dots[i], a));
		if (nd) x += 4 * s;
		vi_text(g, vi_m.sum, x, 0, w - x - pad + 2, h, vi_font, vi_fade(fg, a), vi_sf);
	}
}

// vi_schedule sets the one timer that repaints for a countdown, the song's progress or its
// next lyric line; nothing is scheduled while nothing changes.
static void vi_schedule(void) {
	INT64 next = -1;
	ULONGLONG now = GetTickCount64();
	if (vi_timer_end) {
		INT64 left = (INT64)(vi_timer_end - now);
		next = vi_hidden ? left : left % 1000 ? left % 1000 : 1000; // hidden: only its end matters
		if (next < 0) next = 0;
	}
	if (!vi_hidden && vi_mus.has && vi_mus.playing) {
		INT64 pos = vi_music_pos(&vi_mus), d = -1;
		if (vi_expanded && vi_tab == VI_TAB_MUSIC) d = 1000 - pos % 1000;
		int shows_lyric = vi_expanded ? vi_tab == VI_TAB_MUSIC : vi_collapsed_kind() == VC_MUSIC;
		EnterCriticalSection(&vi_mu);
		int li = shows_lyric ? vi_lyric(pos) : -2;
		if (li > -2 && li + 1 < vi_lyr_n && vi_lyr_n) {
			INT64 dl = vi_lyr_ms[li + 1] - pos;
			if (d < 0 || dl < d) d = dl;
		}
		LeaveCriticalSection(&vi_mu);
		if (d >= 0 && (next < 0 || d < next)) next = d;
	}
	if (next < 0) KillTimer(vi_hwnd, VI_T_TICK);
	else SetTimer(vi_hwnd, VI_T_TICK, (UINT)(next < 20 ? 20 : next + 5), NULL);
}

// vi_paint draws the island at its current size and puts it on screen.
static void vi_paint(void) {
	int w = (int)(vi_w + 0.5f), h = (int)(vi_h + 0.5f);
	if (vi_hidden || w < 4 || h < 4) { vi_schedule(); return; }
	float s = vi_s;
	MONITORINFO mi = {sizeof(mi)};
	POINT origin = {0, 0};
	GetMonitorInfoW(MonitorFromPoint(origin, MONITOR_DEFAULTTOPRIMARY), &mi);
	RECT mon = mi.rcMonitor;
	int x = vi_m.pos == 0 ? mon.left + (int)(12 * s) : vi_m.pos == 2 ? mon.right - w - (int)(12 * s) : mon.left + (mon.right - mon.left - w) / 2;
	int y = mon.top + (int)(6 * s);
	BITMAPINFO bi = {0};
	bi.bmiHeader.biSize = sizeof(bi.bmiHeader);
	bi.bmiHeader.biWidth = w;
	bi.bmiHeader.biHeight = -h; // top-down
	bi.bmiHeader.biPlanes = 1;
	bi.bmiHeader.biBitCount = 32;
	bi.bmiHeader.biCompression = BI_RGB;
	void *bits = NULL;
	HDC screen = GetDC(NULL), mem = CreateCompatibleDC(screen);
	HBITMAP dib = CreateDIBSection(screen, &bi, DIB_RGB_COLORS, &bits, NULL, 0);
	if (!dib) {
		DeleteDC(mem);
		ReleaseDC(NULL, screen);
		return;
	}
	HGDIOBJ old = SelectObject(mem, dib);
	GpBitmap *bmp = NULL;
	GpGraphics *g = NULL;
	// PARGB straight into the DIB: GDI+ writes the premultiplied BGRA UpdateLayeredWindow wants.
	GdipCreateBitmapFromScan0(w, h, w * 4, PixelFormat32bppPARGB, bits, &bmp);
	GdipGetImageGraphicsContext((GpImage *)bmp, &g);
	GdipSetSmoothingMode(g, SmoothingModeAntiAlias);
	GdipSetPixelOffsetMode(g, PixelOffsetModeHalf);
	// Grayscale: ClearType breaks the alpha of a layered window. Without grid fitting and with a
	// low contrast the stems stay full on a dark pill instead of thin and pale.
	GdipSetTextRenderingHint(g, TextRenderingHintAntiAlias);
	GdipSetTextContrast(g, 0);
	vi_round(g, 0, 0, (float)w, (float)h, vi_expanded ? 22 * s : h / 2.f, vi_m.bg);
	// Content fades in as the shape settles, the way the morph reads on iOS.
	float a = 1 - (fabsf(vi_tw - vi_w) + fabsf(vi_th - vi_h)) / (40 * s);
	if (a > 0) vi_content(g, (float)w, (float)h, a > 1 ? 1 : a);
	else vi_nhits = 0;
	GdipDeleteGraphics(g);
	GdipDisposeImage((GpImage *)bmp);
	POINT src = {0, 0}, dst = {x, y};
	SIZE sz = {w, h};
	BLENDFUNCTION bf = {AC_SRC_OVER, 0, (BYTE)(vi_m.opacity * 255 / 100), AC_SRC_ALPHA};
	UpdateLayeredWindow(vi_hwnd, screen, &dst, &sz, mem, &src, 0, &bf, ULW_ALPHA);
	SelectObject(mem, old);
	DeleteObject(dib);
	DeleteDC(mem);
	ReleaseDC(NULL, screen);
	vi_schedule();
}

// ---- layout and behavior ---------------------------------------------------------------

// vi_hide_for says whether the foreground window should hide the island: Valentine itself
// (it shows all of this already, and the pill would cover its title bar) or a fullscreen app.
static int vi_hide_for(HWND fg) {
	if (!fg || fg == vi_hwnd) return 0;
	DWORD pid = 0;
	GetWindowThreadProcessId(fg, &pid);
	if (pid == GetCurrentProcessId()) return 1;
	wchar_t cls[64] = L"";
	GetClassNameW(fg, cls, 64);
	if (!wcscmp(cls, L"Progman") || !wcscmp(cls, L"WorkerW") || !wcscmp(cls, L"Shell_TrayWnd")) return 0;
	RECT r;
	MONITORINFO mi = {sizeof(mi)};
	// shortcut: a maximized window over an auto-hidden taskbar also covers the monitor, so
	// only an unmaximized one counts; going fullscreen without a foreground change is missed.
	return !IsZoomed(fg) && GetWindowRect(fg, &r) && GetMonitorInfoW(MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST), &mi) &&
		r.left <= mi.rcMonitor.left && r.top <= mi.rcMonitor.top && r.right >= mi.rcMonitor.right && r.bottom >= mi.rcMonitor.bottom;
}

static void vi_layout(void) {
	int busy = vi_m.nrows || vi_alerting || vi_timer_end || (vi_mus.has && vi_mus.playing) || vi_input;
	int hide = !vi_m.enabled || (vi_fg_hide && !vi_input) || (vi_m.hide_idle && !busy && !vi_expanded);
	if (hide) {
		if (!vi_hidden) ShowWindow(vi_hwnd, SW_HIDE);
		vi_hidden = 1;
		vi_expanded = 0;
		KillTimer(vi_hwnd, VI_T_ANIM);
		vi_schedule();
		return;
	}
	float s = vi_s = vi_dpi() / 96.f * (vi_m.size == 0 ? 0.85f : vi_m.size == 2 ? 1.2f : 1.f);
	vi_fonts(s);
	if (vi_expanded) {
		vi_tw = 400 * s;
		vi_th = 40 * s + vi_tab_height() + 8 * s;
	} else {
		int kind = vi_collapsed_kind();
		vi_th = kind == VC_ALERT ? 44 * s : 34 * s;
		if (kind == VC_ALERT) {
			vi_tw = 14 * s + 18 * s + vi_measure(vi_alert_title, vi_font_bold) + 8 * s + vi_measure(vi_alert_detail, vi_font) + 16 * s;
			if (vi_tw < 220 * s) vi_tw = 220 * s;
		} else if (kind == VC_TIMER) {
			vi_tw = 14 * s + 24 * s + vi_measure(L"00:00", vi_font_bold) + 18 * s; // steady while it counts
		} else if (kind == VC_MUSIC) {
			wchar_t line[VI_TEXT * 2 + 8];
			vi_music_line(line, VI_TEXT * 2);
			vi_tw = 14 * s + 24 * s + vi_measure(line, vi_font) + 18 * s;
		} else {
			ARGB dots[3];
			int nd = vi_dots(dots, 3);
			vi_tw = 14 * s + nd * 12 * s + (nd ? 4 * s : 0) + vi_measure(vi_m.sum, vi_font) + 16 * s;
		}
		if (vi_tw < 110 * s) vi_tw = 110 * s;
		if (vi_tw > 520 * s) vi_tw = 520 * s;
	}
	vi_tw = floorf(vi_tw);
	vi_th = floorf(vi_th);
	if (vi_hidden) { // grow in from a smaller pill
		vi_w = vi_tw * 0.5f;
		vi_h = vi_th * 0.8f;
		vi_hidden = 0;
		ShowWindow(vi_hwnd, SW_SHOWNOACTIVATE);
		SetWindowPos(vi_hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
	}
	if (fabsf(vi_tw - vi_w) >= 0.6f || fabsf(vi_th - vi_h) >= 0.6f) SetTimer(vi_hwnd, VI_T_ANIM, 15, NULL);
	vi_paint();
}

static void vi_animate(void) {
	float k = 0.3f;
	vi_w += (vi_tw - vi_w) * k;
	vi_h += (vi_th - vi_h) * k;
	if (fabsf(vi_tw - vi_w) < 0.6f && fabsf(vi_th - vi_h) < 0.6f) {
		vi_w = vi_tw;
		vi_h = vi_th;
		KillTimer(vi_hwnd, VI_T_ANIM);
	}
	vi_paint();
}

static vi_hit *vi_hit_at(LPARAM lp) {
	float x = (float)(short)LOWORD(lp), y = (float)(short)HIWORD(lp);
	vi_hit *found = NULL;
	for (int i = 0; i < vi_nhits; i++) { // buttons come after their row: the last hit wins
		vi_hit *t = &vi_hits[i];
		if (x >= t->r.X && x < t->r.X + t->r.Width && y >= t->r.Y && y < t->r.Y + t->r.Height) found = t;
	}
	return found;
}

static void vi_alert(ARGB color, const wchar_t *title, const wchar_t *detail) {
	vi_alert_color = color;
	vi_copy(vi_alert_title, VI_TEXT, title);
	vi_copy(vi_alert_detail, VI_TEXT * 2, detail);
	vi_alerting = 1;
	SetTimer(vi_hwnd, VI_T_ALERT, 4500, NULL);
}

static void vi_expand(void) {
	KillTimer(vi_hwnd, VI_T_HOVER);
	if (vi_expanded) return;
	if (vi_m.urgent || vi_alerting) vi_tab = VI_TAB_AGENTS; // what it was shouting about
	else if (!vi_tab_set) vi_tab = vi_m.nrows ? VI_TAB_AGENTS : vi_mus.playing ? VI_TAB_MUSIC : vi_timer_end ? VI_TAB_TIMER : VI_TAB_AGENTS;
	vi_expanded = 1;
	vi_alerting = 0;
	KillTimer(vi_hwnd, VI_T_ALERT);
	vi_layout();
}

static void vi_collapse(void) {
	vi_expanded = 0;
	vi_hover = -1;
	vi_layout();
}

static void vi_end_input(void) {
	vi_input = 0;
	vi_input_len = 0;
	vi_input_buf[0] = 0;
	HWND prev = vi_prev_fg;
	vi_prev_fg = NULL;
	if (prev && IsWindow(prev)) SetForegroundWindow(prev);
}

static void vi_start_input(int mode, const wchar_t *key, const wchar_t *title) {
	vi_copy(vi_reply_key, 64, key);
	vi_copy(vi_reply_title, VI_TEXT, title);
	vi_input_len = 0;
	vi_input_buf[0] = 0;
	vi_input = mode;
	vi_prev_fg = GetForegroundWindow();
	// The click is this process's input, so Windows lets it take the keyboard.
	SetForegroundWindow(vi_hwnd);
	SetFocus(vi_hwnd);
	vi_layout();
}

static void vi_type(wchar_t ch) {
	if (ch == 27) { // Esc
		vi_end_input();
		vi_layout();
	} else if (ch == L'\r') {
		if (vi_input == 1 && vi_input_len) vi_push(L"reply", vi_reply_key, vi_input_buf);
		if (vi_input == 2) vi_start_timer(vi_parse_minutes(vi_input_buf));
		int collapse = vi_input == 1;
		vi_end_input();
		if (collapse) vi_expanded = 0;
		vi_layout();
	} else if (ch == 8) {
		if (vi_input_len) vi_input_buf[--vi_input_len] = 0;
		vi_paint();
	} else if (ch == 0x16) { // Ctrl+V
		if (OpenClipboard(vi_hwnd)) {
			HANDLE d = GetClipboardData(CF_UNICODETEXT);
			const wchar_t *t = d ? (const wchar_t *)GlobalLock(d) : NULL;
			for (; t && *t && vi_input_len < 2047; t++) vi_input_buf[vi_input_len++] = *t;
			vi_input_buf[vi_input_len] = 0;
			if (d) GlobalUnlock(d);
			CloseClipboard();
		}
		vi_paint();
	} else if (ch >= 32 && vi_input_len < 2047) {
		vi_input_buf[vi_input_len++] = ch;
		vi_input_buf[vi_input_len] = 0;
		vi_paint();
	}
}

static void vi_click(vi_hit *t) {
	if (!t) return;
	switch (t->kind) {
	case H_TAB:
		if (vi_input) vi_end_input();
		vi_tab = t->index;
		vi_tab_set = 1;
		vi_hover = -1;
		vi_layout();
		return;
	case H_OPEN: vi_push(L"pill", L"", L""); return;
	case H_ROW:
		if (vi_input) vi_end_input();
		vi_push(L"click", vi_m.rows[t->index].key, L"");
		{ vi_collapse(); return; }
	case H_BTN:
		if (t->btn == VI_REPLY) { vi_start_input(1, vi_m.rows[t->index].key, vi_m.rows[t->index].title); return; }
		if (vi_input) vi_end_input();
		vi_push(L"btn", vi_m.rows[t->index].key, t->btn == VI_ALLOW ? L"allow" : L"deny");
		{ vi_collapse(); return; }
	case H_CLIP:
		vi_alert(vi_m.accent, L"Copied", vi_clips[t->index]);
		vi_copy_clip(t->index);
		{ vi_collapse(); return; }
	case H_CLIP_CLEAR: vi_clear_clips(); { vi_layout(); return; }
	case H_FILE: ShellExecuteW(NULL, L"open", vi_files[t->index], NULL, NULL, SW_SHOWNORMAL); { vi_collapse(); return; }
	case H_FILE_FOLDER: {
		wchar_t args[MAX_PATH + 16] = L"/select,\"";
		wcsncat(args, vi_files[t->index], MAX_PATH);
		wcscat(args, L"\"");
		ShellExecuteW(NULL, L"open", L"explorer.exe", args, NULL, SW_SHOWNORMAL);
		{ vi_collapse(); return; }
	}
	case H_FILE_REMOVE: vi_remove_file(t->index); { vi_layout(); return; }
	case H_PREV: vi_media_key(VK_MEDIA_PREV_TRACK); return;
	case H_NEXT: vi_media_key(VK_MEDIA_NEXT_TRACK); return;
	case H_PLAY:
		vi_media_key(VK_MEDIA_PLAY_PAUSE);
		vi_mus.pos_ms = vi_music_pos(&vi_mus); // the music thread confirms within a second
		vi_mus.at = GetTickCount64();
		vi_mus.playing = !vi_mus.playing;
		{ vi_paint(); return; }
	case H_PRESET: vi_start_timer((ULONGLONG)t->index * 60000); { vi_layout(); return; }
	case H_CUSTOM: { vi_start_input(2, L"", L""); return; }
	case H_CANCEL: vi_timer_end = 0; { vi_layout(); return; }
	}
}

static void CALLBACK vi_foreground(HWINEVENTHOOK hook, DWORD ev, HWND h, LONG obj, LONG child, DWORD thread, DWORD time) {
	(void)hook; (void)ev; (void)obj; (void)child; (void)thread; (void)time;
	int hide = vi_hide_for(h);
	if (h == vi_hwnd || hide == vi_fg_hide) return;
	vi_fg_hide = hide;
	vi_layout();
}

static LRESULT CALLBACK vi_proc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
	switch (msg) {
	case VI_MODEL_MSG:
		EnterCriticalSection(&vi_mu);
		vi_m = vi_next;
		LeaveCriticalSection(&vi_mu);
		if (vi_m.alert_seq != vi_last_seq) {
			if (vi_last_seq >= 0 && vi_m.alert_seq > 0) vi_alert(vi_m.alert_color, vi_m.alert_title, vi_m.alert_detail); // the first model only sets the count
			vi_last_seq = vi_m.alert_seq;
		}
		if (vi_hover >= vi_m.nrows && vi_tab == VI_TAB_AGENTS) vi_hover = -1;
		vi_fg_hide = vi_hide_for(GetForegroundWindow());
		vi_layout();
		return 0;
	case VI_MUSIC_MSG:
		EnterCriticalSection(&vi_mu);
		vi_mus = vi_music_next;
		LeaveCriticalSection(&vi_mu);
		vi_layout();
		return 0;
	case VI_REPAINT_MSG:
		vi_layout();
		return 0;
	case WM_TIMER:
		if (wp == VI_T_ANIM) vi_animate();
		else if (wp == VI_T_HOVER) {
			if (vi_tracking) vi_expand();
			else KillTimer(h, VI_T_HOVER);
		} else if (wp == VI_T_COLLAPSE) {
			KillTimer(h, VI_T_COLLAPSE);
			if (!vi_input) vi_collapse();
		} else if (wp == VI_T_ALERT) {
			KillTimer(h, VI_T_ALERT);
			vi_alerting = 0;
			vi_layout();
		} else if (wp == VI_T_TICK) {
			KillTimer(h, VI_T_TICK);
			if (vi_timer_end && GetTickCount64() >= vi_timer_end) {
				wchar_t t[16];
				vi_format_ms(t, (INT64)vi_timer_total);
				vi_timer_end = 0;
				MessageBeep(MB_ICONASTERISK);
				vi_alert(vi_m.accent, L"Timer done", t);
			}
			vi_layout(); // a lyric line or the countdown changed: the width may too
		}
		return 0;
	case WM_MOUSEMOVE: {
		if (!vi_tracking) {
			TRACKMOUSEEVENT t = {sizeof(t), TME_LEAVE, h, 0};
			TrackMouseEvent(&t);
			vi_tracking = 1;
		}
		KillTimer(h, VI_T_COLLAPSE);
		if (!vi_expanded) { // a short wait: passing over it on the way to a tab does not open it
			SetTimer(h, VI_T_HOVER, 300, NULL);
			return 0;
		}
		if (vi_press_file >= 0 && (wp & MK_LBUTTON) &&
			(abs((short)LOWORD(lp) - vi_press_x) > 5 || abs((short)HIWORD(lp) - vi_press_y) > 5)) {
			int i = vi_press_file;
			vi_press_file = -1;
			vi_drag_file(i);
			vi_layout();
			return 0;
		}
		vi_hit *t = vi_hit_at(lp);
		int row = t && (t->kind == H_ROW || t->kind == H_CLIP || t->kind == H_FILE || t->kind == H_BTN || t->kind == H_FILE_FOLDER || t->kind == H_FILE_REMOVE) ? t->index : -1;
		if (row != vi_hover) {
			vi_hover = row;
			vi_paint();
		}
		return 0;
	}
	case WM_MOUSELEAVE:
		vi_tracking = 0;
		KillTimer(h, VI_T_HOVER);
		if (vi_input && GetForegroundWindow() != h) { // it never got the keyboard: do not stay stuck open
			vi_input = 0;
			vi_input_len = 0;
			vi_prev_fg = NULL;
		}
		if (vi_hover != -1) {
			vi_hover = -1;
			vi_paint();
		}
		if (!vi_input) SetTimer(h, VI_T_COLLAPSE, 400, NULL);
		return 0;
	case WM_LBUTTONDOWN: {
		vi_hit *t = vi_expanded ? vi_hit_at(lp) : NULL;
		vi_press_file = t && t->kind == H_FILE ? t->index : -1;
		vi_press_x = (short)LOWORD(lp);
		vi_press_y = (short)HIWORD(lp);
		return 0;
	}
	case WM_LBUTTONUP:
		vi_press_file = -1;
		if (!vi_expanded) vi_expand();
		else vi_click(vi_hit_at(lp));
		return 0;
	case WM_DROPFILES: {
		HDROP d = (HDROP)wp;
		UINT n = DragQueryFileW(d, 0xFFFFFFFF, NULL, 0);
		wchar_t path[MAX_PATH] = L"";
		for (UINT i = 0; i < n; i++)
			if (DragQueryFileW(d, i, path, MAX_PATH)) vi_add_file(path);
		DragFinish(d);
		if (n) {
			wchar_t detail[MAX_PATH + 32];
			if (n == 1) vi_copy(detail, MAX_PATH, vi_base(path));
			else wsprintfW(detail, L"%u files", n);
			vi_tab = VI_TAB_FILES;
			vi_tab_set = 1;
			vi_alert(vi_m.accent, L"On the shelf", detail);
			vi_layout();
		}
		return 0;
	}
	case WM_CLIPBOARDUPDATE:
		vi_clip_changed();
		return 0;
	case WM_MOUSEACTIVATE:
		return vi_input ? MA_ACTIVATE : MA_NOACTIVATE;
	case WM_CHAR:
		if (vi_input) vi_type((wchar_t)wp);
		return 0;
	case WM_ACTIVATE:
		if (LOWORD(wp) == WA_INACTIVE && vi_input) { // clicked elsewhere: drop what was typed
			vi_input = 0;
			vi_input_len = 0;
			vi_prev_fg = NULL;
			SetTimer(h, VI_T_COLLAPSE, 400, NULL);
			vi_layout();
		}
		return 0;
	case WM_DPICHANGED:
	case WM_DISPLAYCHANGE:
		if (!vi_hidden) vi_layout();
		return 0;
	case WM_SETCURSOR:
		SetCursor(LoadCursorW(NULL, MAKEINTRESOURCEW(32649))); // IDC_HAND
		return TRUE;
	}
	return DefWindowProcW(h, msg, wp, lp);
}

static HANDLE vi_ready;

static DWORD WINAPI vi_thread(LPVOID arg) {
	(void)arg;
	// Per-monitor DPI for this thread's window only (DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2).
	typedef void *(WINAPI * SetCtx)(void *);
	SetCtx set = (SetCtx)GetProcAddress(GetModuleHandleW(L"user32.dll"), "SetThreadDpiAwarenessContext");
	if (set) set((void *)-4);
	OleInitialize(NULL); // dragging files off the shelf
	GdiplusStartupInput in = {1, NULL, FALSE, FALSE};
	ULONG_PTR token;
	if (GdiplusStartup(&token, &in, NULL) != Ok) return SetEvent(vi_ready), 1;
	if (GdipCreateFontFamilyFromName(L"Segoe UI Variable Text", NULL, &vi_family) != Ok &&
		GdipCreateFontFamilyFromName(L"Segoe UI", NULL, &vi_family) != Ok) return SetEvent(vi_ready), 1;
	if (GdipCreateFontFamilyFromName(L"Segoe UI Variable Text Semibold", NULL, &vi_semibold) != Ok &&
		GdipCreateFontFamilyFromName(L"Segoe UI Semibold", NULL, &vi_semibold) != Ok) vi_semibold = vi_family;
	if (GdipCreateFontFamilyFromName(L"Segoe Fluent Icons", NULL, &vi_icon_family) != Ok &&
		GdipCreateFontFamilyFromName(L"Segoe MDL2 Assets", NULL, &vi_icon_family) != Ok) vi_icon_family = vi_family;
	GdipCreateStringFormat(StringFormatFlagsNoWrap, 0, &vi_sf);
	GdipSetStringFormatTrimming(vi_sf, StringTrimmingEllipsisCharacter);
	GdipSetStringFormatLineAlign(vi_sf, StringAlignmentCenter);
	GdipCreateStringFormat(StringFormatFlagsNoWrap, 0, &vi_sf_center);
	GdipSetStringFormatAlign(vi_sf_center, StringAlignmentCenter);
	GdipSetStringFormatLineAlign(vi_sf_center, StringAlignmentCenter);
	GdipCreateStringFormat(StringFormatFlagsNoWrap, 0, &vi_sf_far);
	GdipSetStringFormatAlign(vi_sf_far, StringAlignmentFar);
	GdipSetStringFormatLineAlign(vi_sf_far, StringAlignmentCenter);
	GdipCreateStringFormat(StringFormatFlagsNoWrap, 0, &vi_sf_tail); // shows the end of a long input
	GdipSetStringFormatAlign(vi_sf_tail, StringAlignmentFar);
	GdipSetStringFormatLineAlign(vi_sf_tail, StringAlignmentCenter);
	GdipCreateStringFormat(0, 0, &vi_sf_wrap); // empty states: wrapped and centered
	GdipSetStringFormatAlign(vi_sf_wrap, StringAlignmentCenter);
	GdipSetStringFormatLineAlign(vi_sf_wrap, StringAlignmentCenter);
	GdipCreateBitmapFromScan0(1, 1, 0, PixelFormat32bppPARGB, NULL, &vi_mbmp);
	GdipGetImageGraphicsContext((GpImage *)vi_mbmp, &vi_mg);
	GdipSetTextRenderingHint(vi_mg, TextRenderingHintAntiAlias);
	vi_cf_exclude = RegisterClipboardFormatW(L"ExcludeClipboardContentFromMonitorProcessing");
	vi_cf_history = RegisterClipboardFormatW(L"CanIncludeInClipboardHistory");
	vi_cf_ignore = RegisterClipboardFormatW(L"Clipboard Viewer Ignore");
	WNDCLASSEXW wc = {sizeof(wc)};
	wc.lpfnWndProc = vi_proc;
	wc.hInstance = GetModuleHandleW(NULL);
	wc.lpszClassName = L"ValentineIsland";
	RegisterClassExW(&wc);
	HWND h = CreateWindowExW(WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_ACCEPTFILES,
		L"ValentineIsland", L"Valentine Island", WS_POPUP, 0, 0, 1, 1, NULL, NULL, wc.hInstance, NULL);
	if (h) {
		SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, NULL, vi_foreground, 0, 0, WINEVENT_OUTOFCONTEXT);
		AddClipboardFormatListener(h);
		DragAcceptFiles(h, TRUE);
	}
	vi_hwnd = h;
	SetEvent(vi_ready);
	if (!h) return 1;
	MSG m;
	while (GetMessageW(&m, NULL, 0, 0) > 0) {
		TranslateMessage(&m);
		DispatchMessageW(&m);
	}
	return 0;
}

// valentine_island_start creates the island (hidden until the UI sends a model); 1 on success.
static int valentine_island_start(void) {
	InitializeCriticalSection(&vi_mu);
	vi_ev = CreateEventW(NULL, FALSE, FALSE, NULL);
	vi_ready = CreateEventW(NULL, TRUE, FALSE, NULL);
	HANDLE t = CreateThread(NULL, 0, vi_thread, NULL, 0, NULL);
	if (!t || !vi_ev || !vi_ready) return 0;
	CloseHandle(t);
	WaitForSingleObject(vi_ready, 5000);
	if (!vi_hwnd) return 0;
	HANDLE mt = CreateThread(NULL, 0, vi_music_thread, NULL, 0, NULL);
	if (mt) CloseHandle(mt);
	return 1;
}

#endif
#endif
