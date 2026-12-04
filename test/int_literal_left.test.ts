import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// An int literal on the LEFT of arithmetic or a comparison takes the sized
// int type on the right, as a literal on the right already does (`3 * x`
// with `x` an `int64` is `int64`, like `x * 3`).

test("a left int literal adapts to a sized int", async () => {
	await build_and_check_output(
		`import System

pub func main = () {
	const x = 7 as int64
	const b = 200 as uint8
	const z = 3 * x
	const w = 3 + x
	const u = 3 - x
	const c = 3 < x
	const d = 255 - b
	Console.write_line("\\{z} \\{w} \\{u} \\{c} \\{d}")
}
`,
		"int_literal_left",
		"21 10 -4 true 55",
		true,
		{ audit: true, js: true },
	);
});

test("a left int literal is range-checked against the sized int", () => {
	const parsed = parse_with_imports(`const b = 200 as uint8
const d = 300 - b`);
	expect(parsed.errors.map((e) => e.message)).toEqual([
		"Type mismatch in operation: int (expected uint8)",
	]);
});
