import fs from "node:fs";
import path from "node:path";

import { expect, test } from "vitest";

import build from "../src/build.ts";
import compile_program, { build_program, parse_program } from "../src/compile_program.ts";
import { get_library } from "../src/lib.ts";
import type BaseNode from "../src/nodes/BaseNode.ts";
import { child_nodes } from "../src/nodes/child_nodes.ts";
import type FunctionNode from "../src/nodes/FunctionNode.ts";

const system = get_library(path.resolve(import.meta.dirname, "../core"));

const PROGRAM = `import System

pub func main = () {
	Console.write_line("ab".repeat(2))
}
`;

/** Every top-level function and struct method of a checked program, with
 *  the label it is emitted under (an overload's ends in `__<types>`). */
function labelled_functions(root: BaseNode): { func: FunctionNode; label: string }[] {
	const out: { func: FunctionNode; label: string }[] = [];
	for (const st of (root as unknown as { statements: BaseNode[] }).statements) {
		if (st.node_type === "func") {
			const func = st as unknown as FunctionNode;
			out.push({ func, label: func.name });
		}
		if (st.node_type === "struct") {
			const struct = st as unknown as { name: string; functions: FunctionNode[] };
			for (const func of struct.functions) {
				out.push({ func, label: `${struct.name}_${func.name}` });
			}
		}
	}
	return out;
}

function functions_of(root: BaseNode): FunctionNode[] {
	return labelled_functions(root).map((f) => f.func);
}

test("library bodies nothing names are skipped", () => {
	const parsed = parse_program(PROGRAM, system, undefined, { arch: "c" });
	expect(parsed.errors).toEqual([]);
	const functions = functions_of(parsed.root);
	const skipped = functions.filter((f) => f.body_skipped);
	expect(skipped.length).toBeGreaterThan(50);
	expect(skipped.every((f) => f.is_library)).toBe(true);
	// What main names stays.
	const repeat = functions.filter((f) => f.name === "repeat" && f.is_library);
	expect(repeat.length).toBeGreaterThan(0);
	expect(repeat.some((f) => f.body_skipped)).toBe(false);
});

test("printing a string keeps no number or list code", () => {
	for (const arch of ["c", "aarch64"]) {
		const source = `import System\npub func main = () {\n\tConsole.write("hi")\n}\n`;
		const { parsed, result } = compile_program(source, system, undefined, {}, { arch });
		expect(parsed.errors).toEqual([]);
		expect(result?.skipped_reached).toBe(false);
		const live = labelled_functions(parsed.root)
			.filter(({ func }) => !func.body_skipped)
			.map(({ label }) => label);
		// A `float` parameter does not make a float (StringBuilder.append,
		// Buffer.store_float), and a skipped signature makes no `List<string>`.
		expect(live).not.toContain("float_to_string");
		expect(live).not.toContain("StringBuilder_append_binary");
		expect(live.filter((label) => label.startsWith("List_string_"))).toEqual([]);
	}
});

test("a whole compile emits no skipped body", () => {
	const { parsed, result } = compile_program(PROGRAM, system, undefined, {}, { arch: "c" });
	expect(parsed.errors).toEqual([]);
	expect(result?.skipped_reached).toBe(false);
	expect(result?.code).toContain("string_repeat(");
	const skipped = labelled_functions(parsed.root).filter((f) => f.func.body_skipped);
	expect(skipped.length).toBeGreaterThan(0);
	for (const { label } of skipped) {
		// No definition (`<label>(...) {` or an overload's `<label>__…`).
		expect(result?.code).not.toMatch(new RegExp(`[\\s*]${label}(__\\w+)?\\([^;{]*\\)\\s*\\{`));
	}
});

test("a skipped body the build reaches is reported, and compiled in full", () => {
	const options = { arch: "c" };
	const parsed = parse_program(PROGRAM, system, undefined, options);
	expect(parsed.errors).toEqual([]);
	// Pretend the liveness pass missed the call main makes.
	for (const f of functions_of(parsed.root)) {
		if (f.name === "repeat" && f.is_library) f.body_skipped = true;
	}
	expect(build(parsed.root, { arch: "c" }).skipped_reached).toBe(true);

	const built = build_program(parsed, PROGRAM, system, undefined, options, { arch: "c" });
	expect(built.parsed).not.toBe(parsed);
	expect(built.result?.skipped_reached).toBe(false);
	expect(built.result?.code).toMatch(/string_repeat\(.*\)\s*\{/);
});

/** Programs that call library functions their source doesn't name. Each used
 *  to reach a skipped body, so it was checked and built twice. */
const COMPILED_ONCE: Record<string, string> = {
	"a GUI program with composite controls": fs.readFileSync(
		path.resolve(import.meta.dirname, "../demos/controls/src/main.nm"),
		"utf8",
	),
	"an operator": `import System

pub func main = () {
	const a = Uuid.v7()
	const b = Uuid.v7()
	Console.write_line("\\{a < b}")
}
`,
	"a loop over a map's pairs": `import System

pub func main = () {
	var m = SortedMap<string, int>()
	m.set("a", 1)
	for [k, v] of m {
		Console.write_line("\\{k} \\{v}")
	}
}
`,
	"a program with tasks": `import System
import System::Net

pub func main = () {
	var h = Http()
	match h.get("http://127.0.0.1:1/") {
		case .ok(body) -> Console.write_line(body)
		case .fail(e) -> Console.write_line("failed")
	}
}
`,
	"a format spec": `import System

pub func main = () {
	const n = 1234
	const f = 1.5
	Console.write_line("\\{"ab":>5} \\{n:>8n} \\{n:x} \\{f:.2} \\{n:#,##0}")
}
`,
};

for (const [title, source] of Object.entries(COMPILED_ONCE)) {
	test(`${title} is compiled once`, () => {
		for (const arch of ["c", "aarch64"] as const) {
			const parsed = parse_program(source, system, undefined, { arch });
			expect(parsed.errors).toEqual([]);
			expect(functions_of(parsed.root).some((f) => f.body_skipped)).toBe(true);
			expect(build(parsed.root, { arch }).skipped_reached).toBe(false);
		}
	});
}

test("the JS backend never skips", () => {
	const parsed = parse_program(PROGRAM, system, undefined, { arch: "js" });
	expect(parsed.errors).toEqual([]);
	expect(functions_of(parsed.root).some((f) => f.body_skipped)).toBe(false);
});

/** The instance `name` of a checked program (`List_int`). */
function instance(root: BaseNode, name: string): { functions: FunctionNode[] } {
	const found = (root as unknown as { statements: BaseNode[] }).statements.find(
		(st) => st.node_type === "struct" && (st as unknown as { name: string }).name === name,
	);
	expect(found).toBeDefined();
	return found as unknown as { functions: FunctionNode[] };
}

const INSTANCES = `import System

struct First {
	func check = (self, List<string> xs, out bool) {
		return xs.contains("b")
	}
}

struct Second {
	func check = (self, List<string> xs, out bool) {
		return xs.contains("c")
	}
}

pub func main = () {
	var ints = List<int>()
	ints.push(1)
	var words = List<string>()
	words.push("a")
	Console.write_line(ints.contains(1).to_string())
	Console.write_line(First().check(words).to_string())
	Console.write_line(Second().check(words).to_string())
}
`;

test("a library instance's methods are checked once something calls them", () => {
	for (const arch of ["c", "aarch64"]) {
		const parsed = parse_program(INSTANCES, system, undefined, { arch });
		expect(parsed.errors).toEqual([]);
		const method = (struct: string, name: string) =>
			instance(parsed.root, struct).functions.find((f) => f.name === name)!;
		// `contains` is called on both instances; `to_array` on neither.
		for (const struct of ["List_int", "List_string"]) {
			expect(method(struct, "contains").checked_on_demand).toBe(true);
			expect(method(struct, "contains").body_skipped).toBeFalsy();
		}
		const unused = method("List_int", "to_array");
		expect(unused.checked_on_demand).toBe(true);
		expect(unused.body_skipped).toBe(true);
		const { result } = compile_program(INSTANCES, system, undefined, {}, { arch });
		expect(result?.skipped_reached).toBe(false);
	}
});

test("calls into an instance land in the instance the program emits", () => {
	// System's own methods name `Buffer<string>` in several scopes, and the
	// instance is shared between them (RootNode.mono_structs).
	const source = `import System

pub func main = () {
	const words = "a b c".split(" ").to_list()
	Console.write_line(words.length.to_string())
	Console.write_line(words.contains("b").to_string())
}
`;
	const parsed = parse_program(source, system, undefined, { arch: "c" });
	expect(parsed.errors).toEqual([]);
	const statements = (parsed.root as unknown as { statements: BaseNode[] }).statements;
	const emitted = new Set(statements.filter((st) => st.node_type === "struct"));
	// Every call into an instance resolves to the instance the program emits.
	let calls = 0;
	const visit = (node: BaseNode): void => {
		const resolved = (node as { resolved_function?: FunctionNode }).resolved_function;
		const owner = resolved?.scope as (BaseNode & { generic_name?: string }) | undefined;
		if (owner?.node_type === "struct" && owner.generic_name) {
			calls++;
			expect(emitted.has(owner)).toBe(true);
		}
		for (const child of child_nodes(node)) visit(child);
	};
	for (const st of statements) visit(st);
	expect(calls).toBeGreaterThan(0);
});
