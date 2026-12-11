module main

import json
import regex

const deny_list = $embed_file('deny.txt')

fn deny_rules() []string {
	return deny_list.to_string().split_into_lines().map(it.trim_space()).filter(it != '' && !it.starts_with('#'))
}

// V's regex has no \b (nor ^ or $ inside groups): a boundary becomes a non-word character, and
// deny_hit pads the text with spaces so one exists at both ends.
fn word_bounds(rule string) string {
	parts := rule.split('\\b')
	mut out := parts[0]
	for p in parts[1..] {
		// after ".*" the previous boundary already consumed the separator
		out += if out.ends_with('.*') { '' } else { '[^a-z0-9_]' } + p
	}
	return out
}

// V's regex fails on an alternation group after ".*", so (a|b) is split into one pattern per
// alternative. Groups in the rules are flat and unnested.
fn expand_alts(rule string) []string {
	open := rule.index_u8(`(`)
	close := rule.index_u8(`)`)
	if open < 0 || close < open {
		return [rule]
	}
	mut out := []string{}
	for alt in rule[open + 1..close].split('|') {
		out << expand_alts(rule[..open] + alt + rule[close + 1..])
	}
	return out
}

struct DenyRule {
	rule string
	res  []&regex.RE
}

// Compiled once at startup. A rule that does not compile panics here instead of being skipped,
// so a broken deny.txt cannot ship (the tests load it too).
const compiled_rules = compile_rules()

fn compile_rules() []DenyRule {
	mut out := []DenyRule{}
	for rule in deny_rules() {
		mut res := []&regex.RE{}
		for pat in expand_alts(word_bounds(rule)) {
			re := regex.regex_opt(pat) or { panic('deny.txt: cannot compile ${rule} as ${pat}: ${err}') }
			res << &re
		}
		out << DenyRule{rule, res}
	}
	return out
}

// deny_hit returns the first rule matching text, none when it is clean.
fn deny_hit(text string) ?string {
	low := ' ' + text.to_lower() + ' '
	for r in compiled_rules {
		for p in r.res {
			mut re := unsafe { p }
			start, _ := re.find(low)
			if start >= 0 {
				return r.rule
			}
		}
	}
	return none
}

struct HookEvent {
	hook_event_name string
	tool_name       string
	tool_input      struct {
		command string
	}
}

// pretooluse_verdict is the refusal message for a Bash or PowerShell call Main must not make, none to allow.
fn pretooluse_verdict(body string) ?string {
	ev := json.decode(HookEvent, body) or { return none }
	if ev.hook_event_name != 'PreToolUse' || ev.tool_name !in ['Bash', 'PowerShell'] {
		return none
	}
	rule := deny_hit(ev.tool_input.command) or { return none }
	return 'Valentine: refused while you are Main: ${rule}. Use leave_for_user.'
}
