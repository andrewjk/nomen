import { execFileSync } from "node:child_process";
// library.mjs: make the library for the fast compiler: a copy of `core`, with the bodies in library/bodies.nm
// in place of assembly and C. Usage: node library.mjs <core> <to>
import fs from "node:fs";
import path from "node:path";

import controls from "./library/gui.mjs";
import natives from "./library/native.mjs";
const [from, to] = process.argv.slice(2);
const here = path.dirname(new URL(import.meta.url).pathname);
fs.rmSync(to, { recursive: true, force: true });
fs.cpSync(from, to, { recursive: true });
const native = natives(from);
controls(from, to);
fs.writeFileSync(
	path.join(to, "System/Fast.nm"),
	`${fs.readFileSync(path.join(here, "library/Fast.nm"), "utf8")}\n${native.foreign}`,
);
fs.copyFileSync(path.join(here, "core/System/Memory.nm"), path.join(to, "System/Memory.nm"));

// What `nomen test` can expect here, and not in the current compiler.
{
	const file = path.join(to, "System/Test/Test.nm");
	const text = fs.readFileSync(file, "utf8");
	const place = text.indexOf("	/**\n	 * Expect `source` not to compile");
	const more = fs.readFileSync(path.join(here, "library/tester.nm"), "utf8");
	const changed = (text.slice(0, place) + more + text.slice(place))
		.replace(
			"	internal var expects_panic = false\n",
			"	internal var expects_panic = false\n	/**\n	 * Whether the current test said it would end the program (internal).\n	 **/\n	internal var expects_exit = false\n",
		)
		.replace(
			"		self.expects_panic = false\n",
			"		self.expects_panic = false\n		self.expects_exit = false\n",
		)
		.replace(
			"		if self.passed == 0 && ",
			'		if self.expects_exit {\n			self.fail("expected the program to end, but the test reached its end")\n		}\n		if self.passed == 0 && ',
		)
		.replace('"\\\\nomen|done|"', '"\\n\\\\nomen|done|"')
		.replace(
			"expect_error = (ref self {}, string source, string message)",
			"expect_error = (ref self {}, string source, string message, int line = 0)",
		)
		.replace(
			'	 *	t.expect_error("const n = missing", "unknown_value")\n	 **/',
			`	 *	t.expect_error("const n = missing", "unknown_value")
	 *
	 * A source with imports of its own is a whole file, and is compiled by itself. With \`line\`, the error also has to be
	 * on that line of the source.
	 **/`,
		);
	fs.writeFileSync(file, changed);
}

/** The index after the bracket that closes the one before `at`. */
function close(text, at, open, shut) {
	let depth = 1;
	while (depth) {
		const c = text[at];
		if (c === '"') {
			at++;
			while (text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
		} else if (c === "'") {
			at += text[at + 1] === "\\" ? 3 : text[at + 2] === "'" ? 2 : 0;
		} else if (c === "/" && text[at + 1] === "/") {
			at = text.indexOf("\n", at);
		} else if (c === open) depth++;
		else if (c === shut) depth--;
		at++;
	}
	return at;
}

/** The kernels in library/kernels.s, as words. */
const kernels = {};
{
	const object = path.join(to, "kernels.o");
	execFileSync("clang", [
		"-c",
		"-arch",
		"arm64",
		path.join(here, "library/kernels.s"),
		"-o",
		object,
	]);
	for (const line of execFileSync("otool", ["-tv", "-X", object], { encoding: "utf8" }).split(
		"\n",
	)) {
		if (/^_\w+:$/.test(line)) kernels[line.slice(1, -1)] = [];
	}
	// (The words themselves, in the same order: each kernel ends with one that is all ones.)
	const names = Object.keys(kernels);
	let at = 0;
	for (const line of execFileSync("otool", ["-t", "-X", object], { encoding: "utf8" }).split(
		"\n",
	)) {
		for (const word of line.trim().split(/\s+/).slice(1)) {
			if (word === "ffffffff") at++;
			else kernels[names[at]].push(`0x${word}`);
		}
	}
	fs.rmSync(object);
}

// The lines that show that the library is right (dev/shown.py).
{
	const parts = fs.readFileSync(path.join(here, "library/shown.txt"), "utf8").split(/^== /m);
	for (const part of parts.slice(1)) {
		const file = path.join(to, `System/${part.slice(0, part.indexOf("\n"))}.nm`);
		const before = `\n${fs.readFileSync(file, "utf8")}`;
		const changes = [];
		for (const [block] of part.matchAll(/^-.*\n(?:-.*\n)*(?:\+.*(?:\n|$))*/gm)) {
			const side = (mark) =>
				`\n${block
					.split("\n")
					.filter((l) => l[0] === mark)
					.map((l) => `${l.slice(1)}\n`)
					.join("")}`;
			const was = side("-");
			if (before.split(was).length !== 2) {
				throw new Error(`library/shown.txt: ${file} no longer has (once):${was}`);
			}
			changes.push([before.indexOf(was), was.length, side("+")]);
		}
		let text = before;
		for (const [at, length, now] of changes.sort((a, b) => b[0] - a[0])) {
			// (The line end before and the one after can be another change's.)
			text = text.slice(0, at + 1) + now.slice(1) + text.slice(at + length);
		}
		fs.writeFileSync(file, text.slice(1));
	}
}

// (What `Json` does for any kind of list is written out for each, so that it can be shown to be right.)
{
	const file = path.join(to, "System/Text/Json.nm");
	let text = fs.readFileSync(file, "utf8");
	for (const what of ["decode", "encode"]) {
		const own = new RegExp(`^func json_${what}_items(_into)?<C> = [\\s\\S]*?\n\\}\n`, "m").exec(
			text,
		);
		text = text.replace(own[0], "");
		for (const [name, type] of [
			["list", "List"],
			["stable", "StableList"],
		]) {
			const body = own[0]
				.replace("_items", `_${name}`)
				.replace("<C>", "<E>")
				.replace("C list", `${type}<E> list`)
				.replace(", type E)", ")");
			const wrapper = new RegExp(`^func json_${what}_${name}(_into)?<E> = [\\s\\S]*?\n\\}\n`, "m");
			text = text.replace(wrapper.exec(text)[0], body);
		}
	}
	fs.writeFileSync(file, text);
}

const files = new Map();
const read = (name) => {
	if (!files.has(name))
		files.set(name, fs.readFileSync(path.join(to, `System/${name}.nm`), "utf8"));
	return files.get(name);
};
const parts = fs.readFileSync(path.join(here, "library/bodies.nm"), "utf8").split(/^== /m).slice(1);
for (const [name, body] of Object.entries(native.bodies)) parts.push(`${name}\n${body}\n`);
const added = {
	"Buffer drop_all": "\tinternal func drop_all = (ref self {}) {",
	"Buffer malloc": "",
	"StringBuilder reserve_bytes": "\tinternal func reserve_bytes = (ref self {}, int needed) {",
};
for (const part of parts) {
	const [head, ...lines] = part.split("\n");
	const [file, name] = head.split(" ");
	const text = read(file);
	const body = lines
		.join("\n")
		.trimEnd()
		.replace(/asm_kernel\((\w+)\)/, (_, kernel) => `asm_words(${kernels[kernel].join(", ")})`);
	const start = new RegExp(
		`^\\t?(?:pub |internal |inline |final )*(?:func )?${name.replace("#", "\\#")} = \\(`,
		"m",
	).exec(text);
	if (!start) {
		const opener = added[`${file} ${name}`];
		if (!opener) throw new Error(`${file} has no ${name}`);
		const at = /^pub (?:mv )?struct .*\{\n/m.exec(text);
		const end = at.index + at[0].length;
		files.set(file, `${text.slice(0, end)}${opener}\n${body}\n\t}\n${text.slice(end)}`);
		continue;
	}
	const params = close(text, start.index + start[0].length, "(", ")");
	const open = text.indexOf("{", params);
	const end = close(text, open + 1, "{", "}");
	// (What is in Nomen for Linux stays.)
	const mark = '#if META.arch == "aarch64" && META.platform == "linux" {';
	const arm = text.slice(0, end).indexOf(mark, open);
	const own = (arm < 0 ? "" : text.slice(arm, close(text, arm + mark.length, "{", "}"))).replace(
		/#raw \{\s*(\/\/.*\s*)*\}/,
		"",
	);
	const whole =
		own && !own.includes("#raw") ? `\t\t${own} else {\n${body.replace(/^/gm, "\t")}\n\t\t}` : body;
	files.set(file, `${text.slice(0, open + 1)}\n${whole}\n\t}${text.slice(end)}`);
}
// (`uint` and `uint64` are one type, which has the functions of `uint`.)
for (const name of ["parse", "parse_or_null"]) {
	const at = read("uint64").indexOf(`\tpub func ${name} = (`);
	const body = read("uint64").slice(at, read("uint64").indexOf("\n\t}\n", at));
	const own = read("uint");
	const from = own.indexOf(`\tpub func ${name} = (`);
	files.set("uint", own.slice(0, from) + body + own.slice(own.indexOf("\n\t}\n", from)));
}
files.set(
	"Buffer",
	read("Buffer")
		.replace(/(inline func (?:store|store_take|replace) = \([^)]*?), T val\)/g, "$1, mv T val)")
		.replace(
			/(internal func store_in_slab = \([^)]*?)\tT val,([^{]*\{)([\s\S]*?\n\t\})/,
			(_, before, after, body) =>
				`${before}\tmv T val,${after}${body.replace(/\(slot, val\)/g, "(slot, mv val)")}`,
		),
);
// (Signal has two functions of each name: those that do the work come second.)
{
	const text = read("Signal");
	const at = text.indexOf("internal struct SignalOs");
	files.set(
		"Signal",
		`${text.slice(0, at)}internal struct SignalOs {
	internal func catch_interrupt = () { fast_catch_interrupt() }
	internal func take_interrupt = (out int) => fast_take_interrupt()
}
`,
	);
}
for (const [name, text] of files) fs.writeFileSync(path.join(to, `System/${name}.nm`), text);
// A value that a container was given goes into its place: it needn't be copied.
for (const name of fs.readdirSync(path.join(to, "System"))) {
	if (!name.endsWith(".nm")) continue;
	const at = path.join(to, "System", name);
	const text = fs.readFileSync(at, "utf8");
	const next = text
		.replace(/= nomen_is_static_lit\(/g, "= fast_is_static(")
		.replace(/(self\.chunk_slot\(self\.length, slots\),\n\t*)value\n/, "$1mv value\n")
		.replace(/dst\.push\(copied\)/g, "dst.push(mv copied)")
		.replace(
			/\.(store_take|replace|set)\(([^()]*|[^()]*\([^()]*\)), (value|key|priority|copied)\)/g,
			(all, call, place, value) =>
				name === "Buffer.nm" && call === "set" ? all : `.${call}(${place}, mv ${value})`,
		);
	// (`store` takes values that are only lent too, so there it depends on the function.)
	let given = new Set();
	const lines = next.split("\n").map((line) => {
		if (/^\t(?:pub |internal |inline |final )*func /.test(line)) {
			given = new Set([...line.matchAll(/\bmv [\w<>]+ (value|key|priority)\b/g)].map((m) => m[1]));
		}
		return line.replace(
			/\.store\(([^()]*|[^()]*\([^()]*\)), (value|key|priority)\)/g,
			(all, place, value) => (given.has(value) ? `.store(${place}, mv ${value})` : all),
		);
	});
	const last = lines.join("\n");
	if (last !== text) fs.writeFileSync(at, last);
}
