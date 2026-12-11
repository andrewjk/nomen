import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// A borrowed `Array<T>` argument built from a literal or copied from a stack
// array keeps its buffer in the caller's frame (DeclarationNode.stack_buffer):
// no malloc, and the scope-exit cleanup frees only owned elements. An `mv`
// parameter (the callee owns the buffer) and an array over the size cap keep
// the heap buffer.
const SOURCE = `
func sum = (Array<int> a, out int) {
	var t = 0
	for v of a {
		t += v
	}
	return t
}

func total_length = (Array<string> a, out int) {
	var t = 0
	for s of a {
		t += s.length
	}
	return t
}

func first = (Array<int> a, out int) {
	return a.at_or(0, -1)
}

func take = (mv Array<int> a, out int) {
	return a.length
}

var t = 0
for i of 0..5 {
	t += sum([i, i * 2, 3])
}
const local = Array<int>(4, 5, 6)
const name = "ab"
const big = 0..200
Console.write_line("\\{t} \\{sum(local)} \\{total_length([name.copy(), name + "c", "d"])} \\{first([9])} \\{sum(big)} \\{take([7, 8])}")
`;

test("borrowed array arguments run balanced on both backends", async () => {
	await build_and_check_output(SOURCE, "stack_array_args", "45 15 6 9 19900 2\n");
});

test("only the borrowed, small temps skip malloc (C)", () => {
	const parsed = parse_with_imports(SOURCE, { arch: "c" });
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "c" }).code;
	// sum([...]) in the loop, sum(local), total_length([...]) and first([9]).
	expect(code.match(/_Alignas\(16\) unsigned char _param_\d+_buf\[/g)?.length).toBe(4);
	// take([7, 8]) hands its buffer to the callee: still malloc'd.
	expect(code).toMatch(/_param_\d+ = malloc\(sizeof\(struct Array_int\) \+ 2L \* sizeof/);
});

test("only the borrowed, small temps skip malloc (aarch64)", () => {
	const parsed = parse_with_imports(SOURCE, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "aarch64" }).code;
	const main = code.slice(code.indexOf("\n_main:"));
	// Four frame blocks addressed off x29 (then stored to the temp's slot),
	// one per borrowed temp.
	const blocks = main.match(/add x0, x29, #\d+\n(?:mov x9, x0\n)?str x0, \[x29, #\d+\]/g);
	expect(blocks?.length).toBe(4);
});
