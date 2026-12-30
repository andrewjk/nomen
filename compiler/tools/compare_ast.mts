/// <reference types="node" />
// Compare the Nomen parser's AST dump with the TypeScript parser's.
//   npx tsx compiler/tools/compare_ast.mts <nomen compiler binary> <files…>
//   npx tsx compiler/tools/compare_ast.mts <nomen compiler binary> -l <file listing files>
//   npx tsx compiler/tools/compare_ast.mts bench <file>
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const S = path.dirname(process.argv[1]);
import add_error from "../../src/add_error.ts";
import { attach_doc_comments } from "../../src/doc_comments.ts";
import RootNode from "../../src/nodes/RootNode.ts";
import parse_statement from "../../src/parse/parse_statement.ts";
import lower from "../../src/parse/utils/lower_early_exits.ts";
import tokenize from "../../src/tokenize.ts";
const spec = JSON.parse(fs.readFileSync(S + "/nodes.json", "utf8"));
const NOT_OFFSET = new Set(["destructure_index", "width", "precision"]);
const unknown = new Map<string, number>();
export function run_ts(source: string, file: string): string {
	let map: (n: number) => number = (n) => n;
	if (/[^\x00-\x7f]/.test(source)) {
		const off = new Int32Array(source.length + 1);
		let b = 0;
		for (let i = 0; i < source.length; i++) {
			off[i] = b;
			const c = source.charCodeAt(i);
			b += c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c < 0xe000 ? 2 : 3;
		}
		off[source.length] = b;
		map = (n) => (n >= 0 && n <= source.length ? off[n] : n);
	}
	const esc = (s: string) =>
		s
			.replaceAll("\\", "\\\\")
			.replaceAll("\n", "\\n")
			.replaceAll("\r", "\\r")
			.replace(/(__with_hold_|_async_|_await_)(\d+)/g, (_, p, n) => p + map(+n));
	const out: string[] = [];
	const kid = (k: string, v: any) => (k === "n" ? node(v) : k === "t" ? type(v) : pattern(v));
	const fields = (F: any[], o: any, what: string) => {
		for (const [f, k, x] of F) {
			let v = o[f];
			if (f === "swap_value") v = o.swap;
			if (f === "swap_indices") v = o.swap_params && [...o.swap_params.keys()];
			if (f === "swap_values") v = o.swap_params && [...o.swap_params.values()];
			if (f === "field_set_span_start") v = o.field_set_span?.start;
			if (f === "field_set_span_end") v = o.field_set_span?.end;
			if (f.startsWith("with_")) v = o.with_info?.[f.slice(5)];
			if (f === "kind" && typeof v !== "string") continue;
			if (k === "F" || v === undefined || v === null || v === false || v === "") continue;
			const key = ` ${f}=`;
			if (k === "s" || k === "V" || k === "D" || k === "K") out.push(key, esc(v), ";");
			else if (k === "b" || k === "HR") out.push(key, "1");
			else if (k === "i") {
				if (v !== -1)
					out.push(
						key,
						String(NOT_OFFSET.has(f) || (f === "name_start" && v < o.start) ? v : map(v)),
					);
			} else if (k === "n" || k === "t" || k === "p") {
				out.push(key);
				kid(k, v);
			} else if (k === "RT") {
				out.push(key);
				type(v);
			} else if (k === "TL")
				for (const l of v) {
					out.push("/");
					if (l?.length) {
						out.push(key);
						l.forEach(type);
					}
				}
			else if (k === "SL")
				for (const l of v) {
					out.push("/");
					if (l.length) out.push(key, l.map((s: string) => esc(s) + ",").join(""));
				}
			else if (k === "W")
				for (const r of v) {
					out.push(key);
					if (r) fields(spec.W[x], r, x);
				}
			else if (v.length) {
				out.push(key);
				if (k === "S") out.push(Array.from(v as string[], (s) => esc(s ?? "") + ",").join(""));
				else if (k === "I")
					out.push((v as number[]).map((n) => (f === "param_starts" ? map(n) : n) + ",").join(""));
				else for (const e of v) (k === "T" ? type : k === "P" ? pattern : node)(e);
			}
		}
		const known = new Set([
			...F.map((f) => f[0]),
			"node_type",
			"start",
			"swap",
			"swap_params",
			"field_set_span",
			"with_info",
		]);
		for (const key of Object.keys(o)) {
			const v = o[key];
			if (
				!known.has(key) &&
				v !== undefined &&
				v !== false &&
				v !== null &&
				v !== "" &&
				!(Array.isArray(v) && !v.length)
			)
				unknown.set(what + "." + key, (unknown.get(what + "." + key) ?? 0) + 1);
		}
	};
	const type = (t: any) => {
		out.push("\n<");
		fields(spec.TYPE, t, "Type");
		out.push(">");
	};
	const pattern = (p: any) => {
		out.push("\n{");
		fields(spec.PATTERN, p, "pattern");
		out.push("}");
	};
	const node = (n: any) => {
		out.push(`\n(${n.node_type} ${map(n.start)}`);
		fields([...spec.BASE, ...spec.N[n.node_type]], n, n.node_type);
		out.push(")");
	};
	const t = parse_ts(source, file);
	node(t.root);
	out.push("\n");
	for (const e of t.errors) out.push(`E ${map(e.start)} ${e.code} ${esc(e.message)}\n`);
	return out.join("");
}
export function parse_ts(source: string, file: string): any {
	const block_comments: any[] = [];
	const tokens = tokenize(source, false, block_comments) as any[];
	const root = new RootNode();
	const status: any = {
		tokens,
		source,
		i: 0,
		stack: [root],
		namespace: "",
		qualified_paths: [],
		errors: [],
		embed_root: path.dirname(file),
	};
	for (const tk of tokens)
		if (tk.unterminated)
			add_error(
				status,
				"unterminated_string_close",
				`Unterminated string --> close it with '"', or start each following line with '"' for a multiline string`,
				tk.i,
			);
	let marker = source.indexOf("\n// file://");
	for (const c of block_comments) {
		const L = source.length;
		if (marker >= 0 && marker < c.start) marker = source.indexOf("\n// file://", c.start);
		if (c.start >= L || !(!c.closed || c.end > L || (marker >= 0 && marker < c.end))) continue;
		const end = Math.min(L, marker >= 0 ? marker : L);
		if (c.nested_at !== undefined && c.nested_at < end)
			add_error(
				status,
				"unterminated_block_comment_block",
				"Unterminated block comment --> block comments nest, and this `/*` opens an inner comment; close it with `*/` or reword it",
				c.nested_at,
			);
		else
			add_error(
				status,
				"unterminated_block_comment_close",
				"Unterminated block comment --> close it with `*/`",
				c.start,
			);
	}
	parse_statement(status);
	if (status.saw_early_exit) lower(root, status);
	attach_doc_comments(root, source);
	return { root, errors: status.errors };
}
const [bin, ...args] = process.argv.slice(2);
if (bin === "bench") {
	const src = fs.readFileSync(args[0], "utf8");
	for (let i = 0; i < 10; i++) {
		const a = performance.now();
		parse_ts(src, args[0]);
		console.log(Math.round((performance.now() - a) * 1000), "us");
	}
	process.exit(0);
}
const files = args[0] === "-l" ? fs.readFileSync(args[1], "utf8").trim().split("\n") : args;
let same = 0,
	threw = 0;
const bad: string[] = [];
for (const f of files) {
	let want: string;
	try {
		want = run_ts(fs.readFileSync(f, "utf8"), f);
	} catch (e: any) {
		want = "THREW " + e.message;
	}
	let got: string;
	try {
		got = execFileSync(bin, ["ast", f], {
			encoding: "utf8",
			maxBuffer: 1 << 30,
			timeout: 20000,
			stdio: ["ignore", "pipe", "pipe"],
		});
	} catch (e: any) {
		got = "CRASH " + (e.signal ?? e.status) + " " + String(e.stderr).slice(0, 200);
	}
	if (want.startsWith("THREW")) {
		threw++;
		if (got.startsWith("CRASH")) bad.push(f + "  (both fail) " + got);
		continue;
	}
	if (got === want) {
		same++;
		continue;
	}
	const a = want.split("\n"),
		b = got.split("\n");
	let i = 0;
	while (a[i] === b[i]) i++;
	bad.push(`${f} line ${i}\n   TS ${a[i]?.slice(0, 260)}\n   NM ${b[i]?.slice(0, 260)}`);
}
console.log(`${same} same, ${bad.length} different, ${threw} where TS threw, of ${files.length}`);
for (const b of bad.slice(0, +(process.env.SHOW ?? 12))) console.log(b);
if (unknown.size) console.log("fields not in the port:", Object.fromEntries(unknown));
