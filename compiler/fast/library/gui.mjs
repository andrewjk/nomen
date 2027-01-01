// gui.mjs: the controls (core/System/Controls) for the fast compiler. What they do in C goes into one file, which is
// compiled with the runtime (library/runtime.mts), and each of those functions gets a body here that calls it.
import fs from "node:fs";
import path from "node:path";

/** The index after the bracket that closes the one before `at`, in Nomen or C. */
function close(text, at, open = "{", shut = "}") {
	let depth = 1;
	while (depth) {
		const c = text[at];
		if (c === undefined) throw new Error("a bracket isn't closed");
		if (c === '"' || c === "'") {
			at++;
			while (text[at] !== c) at += text[at] === "\\" ? 2 : 1;
		} else if (c === "/" && text[at + 1] === "/") at = text.indexOf("\n", at);
		else if (c === "/" && text[at + 1] === "*") at = text.indexOf("*/", at) + 1;
		else if (c === open) depth++;
		else if (c === shut) depth--;
		at++;
	}
	return at;
}

/** Split at the commas that aren't inside brackets. */
function split(text) {
	const parts = [""];
	let depth = 0;
	for (const c of text) {
		if ("([{".includes(c)) depth++;
		if (")]}".includes(c)) depth--;
		if (c === "," && !depth) parts.push("");
		else parts[parts.length - 1] += c;
	}
	return parts.map((it) => it.trim()).filter(Boolean);
}

const numbers = {
	int: "long long",
	int64: "long long",
	uint64: "unsigned long long",
	float: "double",
};
const field_types = { ...numbers, bool: "unsigned char", string: "nomen_string" };

// What the C calls in Nomen goes through one function, which it is given the address of before it can be needed.
const back = `
foreign func fast_gui_start = (uint64 to)

/** What the C of the controls calls: lay a container out (0), or say how large it wants to be (1) or its padding (2). **/
func fast_gui_back = (int what, uint64 at, uint64 window, int most, out int) {
	ref grid = slot_ref(at as ptr Container, 0)
	if what == 0 {
		ref win = slot_ref(window as ptr Window, 0)
		nomen_layout_thunk(ref grid, win)
		return 0
	}
	if what == 1 {
		const [width, height] = nomen_scroll_measure(ref grid, most)
		return width * 4294967296 + height
	}
	return grid.padding
}

func fast_gui_open = () {
	const to = fast_gui_back
	fast_gui_start(asm_address(to))
}

func fast_gui_take<T> = (uint64 at, mv out T) {
	const value = slot_take(at as ptr T, 0)
	fast_free(at)
	return mv value
}
`;
const back_c = `
static struct { long long (*code)(void *, void *, void *, long long, void *, void *, void *, void *, void *, void *, void *); void *env; } fast_back;
void fast_gui_start(void *to) { memcpy(&fast_back, to, 16); }
static long long fast_gui_call(long long what, void *grid, void *win, long long most) {
	return fast_back.code((void *)what, grid, win, most, 0, 0, 0, 0, 0, 0, fast_back.env);
}
struct Container;
struct Window;
typedef struct Container nm_Container;
typedef struct Window nm_Window;
struct _Tuple_int_int { long long _0, _1; };
typedef struct _Tuple_int_int nm__Tuple_int_int;
void nomen_layout_thunk(struct Container *grid, struct Window *win) { fast_gui_call(0, grid, win, 0); }
struct _Tuple_int_int nomen_scroll_measure(struct Container *grid, long long most) {
	long long size = fast_gui_call(1, grid, 0, most);
	struct _Tuple_int_int to = { size >> 32, size & 0xFFFFFFFF };
	return to;
}
`;

/** What the C of a function is for this target: what goes outside functions, and what goes inside. */
function parts_of(body) {
	let [outer, inner, has] = ["", "", false];
	for (const m of body.matchAll(/#if ([^{]*)\{/g)) {
		const on = /META\.arch == "aarch64"/.test(m[1]) && !/"ios"/.test(m[1]);
		if (!on) continue;
		const from = m.index + m[0].length;
		const arm = body.slice(from, close(body, from) - 1);
		const raw = /^\s*#raw\("c"(, "file")?\) \{/.exec(arm);
		if (!raw) throw new Error(`no C: ${arm.slice(0, 80)}`);
		const code = arm.slice(raw[0].length, close(arm, raw[0].length) - 1);
		has = true;
		if (raw[1]) outer += `${code}\n`;
		else inner += code;
	}
	return has ? { outer, inner } : undefined;
}

/** The first fields of a type, as C. */
function struct_of(text, name) {
	const head = new RegExp(`^pub (?:mv )?struct ${name}\\b[^{]*\\{`, "m").exec(text);
	if (!head) return "";
	const from = head.index + head[0].length;
	const inside = text.slice(from, close(text, from) - 1);
	let fields = "";
	for (const line of inside.split("\n")) {
		if (/^\t[a-z ]*func /.test(line)) break;
		const m = /^\t(?:pub |internal |readonly )*(?:var|const|mv) (?:(\w+) )?(\w+)(?: = (.*))?$/.exec(
			line,
		);
		if (!m) {
			if (/^\t[a-z]/.test(line)) break;
			continue;
		}
		const value = m[3] ?? "";
		const type =
			m[1] ??
			(/^-?\d+$/.test(value)
				? "int"
				: /^-?\d+\.\d+$/.test(value)
					? "float"
					: /^(true|false)$/.test(value)
						? "bool"
						: value.startsWith('"')
							? "string"
							: "");
		if (!field_types[type]) break;
		fields += ` ${field_types[type]} ${m[2]};`;
	}
	return `struct ${name} {${fields} };\n`;
}

/** For each control with a `#handle`, the type that only refers to one: its methods that only read the control. */
function add_handles(text) {
	const hook = "\t#handle = () { }\n";
	let at;
	while ((at = text.indexOf(hook)) >= 0) {
		text = text.slice(0, at) + text.slice(at + hook.length);
		const head = [...text.slice(0, at).matchAll(/^pub (?:mv )?struct (\w+)[^{]*\{/gm)].at(-1);
		const from = head.index + head[0].length;
		const inside = text.slice(from, close(text, from) - 1);
		let methods = "";
		for (const m of inside.matchAll(/^\tpub func \w+ = \(self\b/gm)) {
			const body =
				inside.indexOf("{", close(inside, inside.indexOf("(", m.index) + 1, "(", ")")) + 1;
			methods += `\n${inside.slice(m.index, close(inside, body))}\n`;
		}
		text += `
/** Refers to a ${head[1]}, and can be copied. **/
pub struct ${head[1]}Handle {
	internal var uint64 handle = 0

	pub func #init = (self, ${head[1]} from) {
		self.handle = from.handle
	}
${methods}}
`;
	}
	return text;
}

/**
 * Change the controls in `to`, if it is given. Returns the C of all of them.
 */
export default function controls(core, to) {
	const folder = path.join(core, "System/Controls");
	let [outer, inner, structs, heads, foreign] = ["", "", "", "", ""];
	const seen = new Set();
	for (const file of fs.readdirSync(folder).sort()) {
		if (!file.endsWith(".nm")) continue;
		let text = fs.readFileSync(path.join(folder, file), "utf8");
		for (const [, name] of text.matchAll(/^pub (?:mv )?struct (\w+)/gm))
			structs += struct_of(text, name);
		const changes = [];
		for (const m of text.matchAll(
			/^(\t?)((?:pub |internal |inline |final )*)func (#?\w+) = \(/gm,
		)) {
			const params_from = m.index + m[0].length;
			const params_end = close(text, params_from, "(", ")") - 1;
			const open = text.indexOf("{", params_end) + 1;
			if (!/^\)\s*\{$/.test(text.slice(params_end, open))) continue;
			const end = close(text, open) - 1;
			const parts = parts_of(text.slice(open, end));
			if (!parts) continue;
			const before = text.slice(0, m.index);
			const owner = m[1] ? [...before.matchAll(/^pub (?:mv )?struct (\w+)/gm)].at(-1)[1] : "";
			let label = `fast_gui_${owner ? `${owner}_` : ""}${m[3].replace("#", "")}`;
			while (seen.has(label)) label += "_";
			seen.add(label);
			if (parts.outer) outer += parts.outer;
			const code = parts.inner.replace(/\bgrid->padding\b/g, "fast_gui_call(2, grid, 0, 0)");
			const uses = (what) => new RegExp(`(?<![\\w>.])${what}\\b`).test(code);
			const [given, taken, passed] = [[], [], []];
			let result = "";
			let room = "";
			for (const param of split(text.slice(params_from, params_end))) {
				const plain = param.replace(/\{[^}]*\}/, "").replace(/\b(mv|view|internal|ref) /g, "");
				const it = /^(?:(out) )?(\[.*?\]|\w+)(?: (\w+))?/.exec(plain.trim());
				if (it[1]) {
					result = it[2];
					continue;
				}
				const [type, name] = it[3] ? [it[2], it[3]] : [owner, it[2]];
				if (!uses(name)) continue;
				if (type === "string") {
					given.push(`nomen_string ${name}`);
					taken.push(`string ${name}`, `int ${name}_length`);
					passed.push(/\bview /.test(param) ? `${name}.copy()` : name, `${name}.length`);
				} else if (type === "bool") {
					given.push(`long long ${name}`);
					taken.push(`int ${name}`);
					passed.push(`(if ${name} -> 1 else -> 0)`);
				} else if (numbers[type]) {
					given.push(`${numbers[type]} ${name}`);
					taken.push(`${type} ${name}`);
					passed.push(name);
				} else {
					given.push(`struct ${type} *${name}`);
					taken.push(`uint64 ${name}`);
					passed.push(`asm_address(${name})`);
				}
			}
			let type = "void";
			if (result) {
				type =
					result === "bool"
						? "long long"
						: result === "string"
							? "nomen_string"
							: (numbers[result] ??
								(result[0] === "[" ? "struct _Tuple_int_int" : `struct ${result}`));
			}
			const in_memory = type === "nomen_string" || type.startsWith("struct");
			const tab = m[1];
			const call = `${label}(${[...passed, ...(in_memory ? ["to"] : [])].join(", ")})`;
			if (in_memory) {
				const made = result === "string" ? "fast_take_text(to)" : `fast_gui_take<${result}>(to)`;
				room = `\n${tab}\tconst to = fast_malloc(64)\n${tab}\t${call}\n${tab}\treturn ${made}\n`;
			} else {
				room = `\n${tab}\t${result ? "return " : ""}${call}${result === "bool" ? " != 0" : ""}\n`;
			}
			if (
				/_thunk|nomen_set_resize_target|nomen_scroll_measure|_reg_grid/.test(code + parts.outer)
			) {
				room = `\n${tab}\tfast_gui_open()${room}`;
			}
			if (in_memory) taken.push("uint64 to");
			const out = in_memory ? "" : result === "bool" ? "int" : result;
			foreign += `foreign func ${label} = (${[...taken, ...(out ? [`out ${out}`] : [])].join(", ")})\n`;
			// In C: one with the values as they are written, and one that a program calls.
			const args = given.join(", ") || "void";
			const names = given.map((it) => /\w+$/.exec(it)[0]);
			const flat = given.map((it) =>
				it.startsWith("nomen_string")
					? `char *${it.slice(13)}_ptr, long long ${it.slice(13)}_len`
					: it,
			);
			const whole = given.map((it, i) =>
				it.startsWith("nomen_string")
					? `(nomen_string){ ${names[i]}_ptr, ${names[i]}_len }`
					: names[i],
			);
			const is_direct = !in_memory && !given.some((it) => it.startsWith("nomen_string"));
			if (is_direct) {
				heads += `${type} ${label}(${args});\n`;
				inner += `${type} ${label}(${args}) {\nfast_ready();${code}}\n`;
				if (m[3].startsWith("nomen_")) {
					// (C calls these by their own names.)
					seen.add(m[3]);
					heads += `${type} ${m[3]}(${args});\n`;
					inner += `${type} ${m[3]}(${args}) { ${result ? "return " : ""}${label}(${names.join(", ")}); }\n`;
				}
			} else {
				inner += `static ${type} ${label}_(${args}) {\nfast_ready();${code}}\n`;
				const does = `${label}_(${whole.join(", ")})`;
				inner += in_memory
					? `void ${label}(${[...flat, `${type} *to`].join(", ")}) { *to = ${does}; }\n`
					: `${type} ${label}(${flat.join(", ")}) { ${result ? "return " : ""}${does}; }\n`;
			}
			changes.push([open, end, room + tab]);
		}
		if (!to) continue;
		for (const [from, end, now] of changes.reverse())
			text = text.slice(0, from) + now + text.slice(end);
		fs.writeFileSync(path.join(to, "System/Controls", file), add_handles(text));
	}
	if (to) {
		fs.writeFileSync(
			path.join(to, "System/Controls/Native.nm"),
			`import System\n\n// What the controls do in C.\n${back}\n${foreign}`,
		);
	}
	// (All of them are declared before any of this.)
	const known = [...seen, "nomen_layout_thunk", "nomen_scroll_measure"].join("|");
	const clean = (code) =>
		code
			.replace(new RegExp(`^\\s*extern [^;{]*\\b(${known})\\([^;]*;.*$`, "gm"), "")
			.replace(/^.*extern void \*_?Window_traits(\[\])?;.*$/gm, "")
			.replace(/^.*\b\w+\._vt = .*$/gm, "")
			// (What the controls keep for themselves isn't the program's: an audit doesn't count it.)
			.replace(/\bfree\(/g, "(free)(")
			.replace(/return strdup\(/g, "return (strdup)(")
			.replace(/(?<!char \*dup) = (\([\w *]+\))?(strdup|calloc|realloc)\(/g, " = $1($2)(");
	return `#import <Cocoa/Cocoa.h>
#include <objc/message.h>
#include <objc/runtime.h>
${back_c}
#ifdef FAST_C
#define fast_ready()
#else
// (Nothing else finds the selectors in a program that no linker made.)
extern __attribute__((visibility("hidden"))) SEL fast_selectors[] __asm__("section$start$__DATA$__objc_selrefs");
extern __attribute__((visibility("hidden"))) SEL fast_selectors_end[] __asm__("section$end$__DATA$__objc_selrefs");
static int fast_is_ready = 0;
static void fast_make_ready(void) {
	fast_is_ready = 1;
	for (SEL *at = fast_selectors; at < fast_selectors_end; at++) *at = sel_registerName((const char *)*at);
}
#define fast_ready() do { if (!fast_is_ready) fast_make_ready(); } while (0)
#endif
${structs}
${heads}
${clean(outer)}
${clean(inner)}`;
}
