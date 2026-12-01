import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// A function declared inside another function's body emits under its
// uniquified label (`main_add3`), but the inline candidates are keyed by
// source name, so the call-site lookup by label never found it and every
// nested callee kept its `bl`. The lookup now goes by the resolved
// function's own name and only takes that same function.
const NESTED = `import System

pub func main = () {
	func add3 = (int a, out int) {
		return a + 3
	}
	var t = 0
	var i = 0
	while i < 5; i += 1 {
		t += add3(i)
	}
	Console.write_line("\\{t}")
}
`;

test("a nested free function splices on aarch64", () => {
	const parsed = parse_raw(NESTED, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	expect(result.errors ?? []).toEqual([]);
	// A real call, not the `.globl main_add3` symbol line.
	expect(result.code).not.toMatch(/^bl main_add3$/m);
});

test("a spliced nested free function computes the same result", async () => {
	await build_and_check_output(NESTED, "nested_function_splice", "25\n", true, { js: true });
});
