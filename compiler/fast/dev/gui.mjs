// gui.mjs [--c] [filter]: the tests of the controls (test/gui). Each program is made with nomenf and run without showing
// in the Dock or taking the keyboard (test/gui_quiet.m). The C that the tests have in their own programs goes into a
// library that is loaded with them. Programs that are only checked are compared with what the current compiler said
// (build/t/capture.jsonl).
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.join(here, "../../..");
const out = path.join(here, "../build/gui");
const args = process.argv.slice(2);
const flags = args.filter((it) => it.startsWith("--"));
const only = args.find((it) => !it.startsWith("--")) ?? "";
const nomenf = path.join(here, "../build/nomenf");

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, "t"), { recursive: true });
fs.writeFileSync(
	path.join(out, "stub.ts"),
	`import { spawnSync } from "node:child_process";
import fs from "node:fs";
const anything: any = new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => "" : k === Symbol.iterator ? function* () {} : k === "then" ? undefined : anything), apply: () => anything });
let file = "";
const names: string[] = [];
const waits: Promise<unknown>[] = [];
const all: unknown[] = [];
export const get_library = anything;
const said = { same: 0, other: 0 };
let n = 0;
/** What nomenf says of a program. */
export function parse_skipping(source: string) {
	const at = ${JSON.stringify(out)} + "/c" + n++;
	fs.mkdirSync(at);
	fs.writeFileSync(at + "/main.nm", /\\bfunc main = /.test(source) ? source : source + "\\npub func main = () {}\\n");
	const ran = spawnSync(${JSON.stringify(nomenf)}, ["target", at + "/main.nm", "-o", at + "/out"], { encoding: "utf8", cwd: ${JSON.stringify(path.join(here, "../build"))} });
	const errors = [...(ran.stdout + ran.stderr).matchAll(/^Error: (.*)$/gm)].map((it) => ({ message: it[1], at }));
	return { ok: !errors.length, errors, warnings: [], root: anything };
}
export const parse_program = parse_skipping;
export function expect(got: any) {
	return { toEqual(want: unknown) {
		const plain = (it: any) => JSON.stringify(Array.isArray(it) ? it.map((x) => x?.message ?? x) : it);
		if (plain(got) === plain(want)) said.same++;
		else { said.other++; console.log(current + "\\n  got  " + plain(got) + "\\n  want " + plain(want)); }
	}, toBe: anything, toContain: anything, not: anything };
}
export const describe: any = (name: string, ...rest: any[]) => { names.push(name); rest.at(-1)(); names.pop(); };
describe.each = anything;
export const test: any = (name: string, ...rest: any[]) => {
	const full = [...names, name].join(" > ");
	current = full;
	waits.push(Promise.resolve(rest.find((it) => typeof it === "function")()).catch((e) => console.log(full, String(e).slice(0, 200))));
};
let current = "";
export function check(source: string, name: string, expected: unknown, ...rest: unknown[]) {
	all.push({ file, test: current, source, name, expected, rest });
	return Promise.resolve(anything);
}
export default parse_skipping;
export async function load(files: string[], to: string) {
	for (const one of files) { file = one; await import(one); await Promise.all(waits); }
	console.log("checked:", said);
	fs.writeFileSync(to, JSON.stringify(all));
}
`,
);
fs.writeFileSync(path.join(out, "check.ts"), 'export { check as default } from "./stub.ts";\n');
const files = [];
for (const name of fs.readdirSync(path.join(root, "test/gui"))) {
	const text = fs
		.readFileSync(path.join(root, "test/gui", name), "utf8")
		.replace(/^(import .* from )"(.*)";$/gm, (all, head, from) => {
			if (from === "node:path" || from.startsWith("./")) return all;
			if (from.endsWith("run_cases")) return `${head}"${path.join(root, "test/run_cases.ts")}";`;
			return `${head}"${from.endsWith("build_and_check_output") ? "../check.ts" : "../stub.ts"}";`;
		});
	fs.writeFileSync(path.join(out, "t", name), text);
	if (name.endsWith(".test.ts")) files.push(path.join(out, "t", name));
}
fs.writeFileSync(
	path.join(out, "load.ts"),
	`import { load } from "./stub.ts";\nawait load(${JSON.stringify(files)}, ${JSON.stringify(path.join(out, "all.json"))});\n`,
);
execFileSync("npx", ["tsx", path.join(out, "load.ts")], { cwd: root, stdio: "inherit" });

function close(text, at) {
	let depth = 1;
	while (depth) {
		const c = text[at];
		if (c === '"' || c === "'") {
			at++;
			while (text[at] !== c) at += text[at] === "\\" ? 2 : 1;
		} else if (c === "/" && text[at + 1] === "/") at = text.indexOf("\n", at);
		else if (c === "{") depth++;
		else if (c === "}") depth--;
		at++;
	}
	return at;
}
const types = {
	int: "long long",
	uint64: "unsigned long long",
	float: "double",
	bool: "long long",
};

/** Take the C out of a program: gives what is left, and the C. */
function take_c(source, name) {
	let c = "";
	let foreign = "";
	let text = source;
	const changes = [];
	for (const m of source.matchAll(/^\t?(?:pub |internal )*func (\w+) = \(/gm)) {
		const params_end = source.indexOf(")", m.index + m[0].length);
		const open = source.indexOf("{", source.indexOf(")", params_end)) + 1;
		const end = close(source, open) - 1;
		const body = source.slice(open, end);
		const arm = /#if META\.arch == "aarch64" && META\.platform == "macos" \{\s*#raw\("c"\) \{/.exec(
			body,
		);
		if (!arm) continue;
		const from = arm.index + arm[0].length;
		let code = body.slice(from, close(body, from) - 1);
		const [given, taken, passed] = [[], [], []];
		let result = "";
		for (const param of source.slice(m.index + m[0].length, params_end).split(",")) {
			const words = param.trim().split(/\s+/);
			if (words[0] === "out") result = words[1];
			else if (types[words[0]]) {
				given.push(`${types[words[0]]} ${words[1]}`);
				taken.push(words[0] === "bool" ? `int ${words[1]}` : `${words[0]} ${words[1]}`);
				passed.push(words[0] === "bool" ? `(if ${words[1]} -> 1 else -> 0)` : words[1]);
			}
		}
		const fields = new Map();
		code = code.replace(/\b([a-z_]\w*)->([\w.]+)/g, (_, what, field) => {
			const key = `${what}_${field.replaceAll(".", "_")}`;
			fields.set(key, `${what}.${field}`);
			return key;
		});
		for (const [key, place] of fields) {
			given.push(`unsigned long long ${key}`);
			taken.push(`uint64 ${key}`);
			passed.push(place);
		}
		const label = `test_${m[1]}`;
		const type = result ? (types[result] ?? "nomen_string") : "void";
		if (type === "nomen_string") throw new Error(`${name}: ${m[1]} gives a ${result}`);
		c += `${type} ${label}(${given.join(", ") || "void"}) {${code}}\n`;
		const out = result === "bool" ? "int" : result;
		foreign += `foreign func ${label} = (${[...taken, ...(out ? [`out ${out}`] : [])].join(", ")})\n`;
		changes.push([
			open,
			end,
			`\n${result ? "return " : ""}${label}(${passed.join(", ")})${result === "bool" ? " != 0" : ""}\n`,
		]);
	}
	for (const [from, end, now] of changes.reverse())
		text = text.slice(0, from) + now + text.slice(end);
	return [`${text}\n${foreign}`, c];
}

const quiet = fs.readFileSync(path.join(root, "test/gui_quiet.m"), "utf8");
const count = { ok: 0, wrong: 0, refused: 0 };
const all = JSON.parse(fs.readFileSync(path.join(out, "all.json"), "utf8"));
for (const it of all) {
	const label = `${path.basename(it.file, ".test.ts")}: ${it.test}`;
	if (!label.includes(only)) continue;
	const folder = path.join(out, String(count.ok + count.wrong + count.refused));
	fs.mkdirSync(folder);
	const at = path.join(folder, "main");
	const has_main = /\bfunc main = /.test(it.source);
	const whole = has_main
		? it.source
		: `import System\nimport System::Controls\npub func main = () {\n${it.source.replace(/^\s*import .*$/gm, "")}\n}\n`;
	const [text, c] = take_c(whole, label);
	fs.writeFileSync(`${at}.nm`, text);
	fs.writeFileSync(
		`${at}.m`,
		`#import <Cocoa/Cocoa.h>\n#include <objc/message.h>\n#include <objc/runtime.h>\ntypedef struct { char *ptr; long long len; } nomen_string;\n${quiet}\n${c}`,
	);
	const tell = (kind, more) => {
		count[kind]++;
		if (kind !== "ok") console.log(`${kind} ${path.basename(folder)} ${label}\n${more}`);
	};
	execFileSync("clang", [
		"-dynamiclib",
		"-w",
		`${at}.m`,
		"-framework",
		"Cocoa",
		"-o",
		`${at}.dylib`,
		"-install_name",
		`${at}.dylib`,
	]);
	const made = spawnSync(nomenf, ["target", `${at}.nm`, "-o", `${at}.out`, ...flags], {
		encoding: "utf8",
		cwd: path.join(here, "../build"),
		// (Through C it is linked, which needs the library.)
		env: { ...process.env, CCC_OVERRIDE_OPTIONS: `#+${at}.dylib` },
	});
	if (made.status !== 0) {
		tell(
			"refused",
			`${made.stdout}${made.stderr}`
				.split("\n")
				.filter((l) => /^(Error| File|Und|ld)/.test(l))
				.slice(0, 8)
				.join("\n"),
		);
		continue;
	}
	const ran = spawnSync(`${at}.out`, [], {
		encoding: "utf8",
		timeout: 30000,
		env: { ...process.env, DYLD_INSERT_LIBRARIES: `${at}.dylib` },
	});
	const got = (ran.stdout ?? "").trim();
	if (got === String(it.expected).trim() && ran.status === 0) tell("ok");
	else
		tell(
			"wrong",
			`exit ${ran.status ?? ran.signal}\n${got.slice(0, 600)}\n-- expected\n${String(it.expected).trim().slice(0, 600)}\n${(ran.stderr ?? "").slice(0, 400)}`,
		);
}
console.log(count);
