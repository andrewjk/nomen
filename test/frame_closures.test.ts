import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// A capturing lambda written directly as a call argument is a one-shot: the
// callee borrows it and the call site disposes of it when the call returns
// (CLOSURE.md). Its descriptor and env now live in the caller's frame
// (owned = 0) instead of two mallocs, and the call site still runs the env
// destructor, so string and struct captures are freed exactly once (the
// audit run checks the balance).
const SOURCE = `
struct Pair {
	var int a
	var int b
}

struct Scaler {
	var int factor

	func run = (self, func (int, out int) f, out int) {
		return f(self.factor)
	}
}

func pick = (func (out int) make, out int) {
	return make()
}

func apply = (int x, func (int, out int) f, out int) {
	return f(x)
}

var total = 0
for i of 0..10 {
	total += pick(() => i * 2)
}
const name = "abcd"
const pair = Pair(a = 3, b = 4)
const len = apply(1, (v) => v + name.length)
const sum = apply(10, (v) => v + pair.a * pair.b)
const s = Scaler(factor = 5)
const base = 100
const via_method = s.run((v) => v + base)
var m = Map<int, int>()
for j of 0..6 {
	const k = j % 3
	ref slot = m.get_or_insert(k, () => k * 10)
	slot += 1
}
Console.write_line("\\{total} \\{len} \\{sum} \\{via_method} \\{m.get_or(2, -1)}")
`;

test("inline capturing lambdas run balanced on both backends", async () => {
	await build_and_check_output(SOURCE, "frame_closures", "90 5 22 105 22\n");
});

test("an inline capturing lambda builds its closure in the frame (C)", () => {
	const parsed = parse_with_imports(SOURCE, { arch: "c" });
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "c" }).code;
	// Each one-shot closure points at its wrapper's frame storage...
	expect(code).toMatch(/struct _nomen_env_\w+ \*_e = &_nomen_lambda_arg_\d+_e;/);
	expect(code).toMatch(/struct nomen_closure \*_c = &_nomen_lambda_arg_\d+_d;/);
	// ...no one-shot descriptor is malloc'd...
	expect(code).not.toMatch(/_nomen_lambda_arg_\d+ = \(\{ struct _nomen_env_\w+ \*_e = \(struct/);
	// ...and the string capture's env destructor runs after its call.
	expect(code).toMatch(/_nomen_env_free_\w+\(&_nomen_lambda_arg_\d+_e\)/);
});

test("an inline capturing lambda builds its closure in the frame (aarch64)", () => {
	const parsed = parse_with_imports(SOURCE, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "aarch64" }).code;
	const main = code.slice(code.indexOf("\n_main:"));
	// The descriptor is stamped owned = 0 (frame), never owned = 1 (heap).
	expect(main).toMatch(/str wzr, \[x0, #16\]/);
	expect(main).not.toMatch(/mov w10, #1\nstr w10, \[x0, #16\]/);
});
