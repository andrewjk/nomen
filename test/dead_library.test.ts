import path from "node:path";

import { expect, test } from "vitest";

import build from "../src/build.ts";
import compile_program, { build_program, parse_program } from "../src/compile_program.ts";
import { get_library } from "../src/lib.ts";
import type BaseNode from "../src/nodes/BaseNode.ts";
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

test("the JS backend never skips", () => {
	const parsed = parse_program(PROGRAM, system, undefined, { arch: "js" });
	expect(parsed.errors).toEqual([]);
	expect(functions_of(parsed.root).some((f) => f.body_skipped)).toBe(false);
});
