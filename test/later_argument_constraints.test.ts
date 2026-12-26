import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch.ts";
import { parse_program } from "./parse_with_imports.ts";

const batch = output_batch("later_argument_constraints");

// Every argument runs before the callee does, so what proved one argument's
// constraint must still hold once the later ones have run.

const HELPERS = `func drop = (ref List<int> x, out int) {
	x.clear()
	return 0
}
func bump = (ref int n, out int) {
	n += 1
	return 0
}
func cut = (ref string s, out int) {
	s = ""
	return 0
}
func trim = (ref List<int> x, ref int n, out int) {
	x.clear()
	x.push(1)
	n = 0
	return 0
}
func pure = (int n, out int) { return n }
func item = (List<int> xs, int i: i >= 0 && i < xs.length, int z, out int) { return xs.at(i) + z }
func same = (List<int> xs, List<int> ys: ys.length == xs.length, int z, out int) { return z }
func letter = (string s, int i: i >= 0 && i < s.length, int z, out int) { return i + z }
`;

const GLOBALS = `var List<int> shared = List<int>()
var count = 0
func wipe = (out int) {
	shared.clear()
	return 0
}
func tally = (out int) {
	count += 1
	return count
}
`;

const program = (body: string, globals = "") => `import System
${HELPERS}${globals}
pub func main = () {
	var a = List<int>()
	a.push(7)
	var b = List<int>()
	b.push(8)
	var i = 0
	var t = "abc"
	${body}
}
`;

describe("a later argument that undoes a proof", () => {
	test.each([
		["clears the list", "const r = item(a, 0, drop(ref a))"],
		["clears the list, deeper in", "const r = item(a, 0, 1 + pure(drop(ref a)))"],
		["pops the list", "const r = item(a, 0, a.pop())"],
		[
			"clears the list before its last index is used",
			"const r = item(a, a.length - 1, drop(ref a))",
		],
		[
			"clears the list a guard was about",
			"if i >= 0 && i < a.length { const r = item(a, i, drop(ref a)) }",
		],
		[
			"changes both the list and the index",
			"if i >= 0 && i < a.length { const r = item(a, i, trim(ref a, ref i)) }",
		],
		["comes last by name", "const r = item(xs = a, i = 0, z = drop(ref a))"],
		["is a method's", "a.set(0, drop(ref a))"],
		[
			"changes one of two equal lengths",
			"if b.length == a.length { const r = same(a, b, drop(ref a)) }",
		],
		["changes the other", "if b.length == a.length { const r = same(a, b, drop(ref b)) }"],
		["clears a global", "if shared.length > 0 { const r = item(shared, 0, wipe()) }"],
	])("%s", (_, body) => {
		const errors = parse_program(program(body, GLOBALS)).errors;
		expect(errors.map((e) => e.code)).toEqual(["parameter_constraint_not_verified"]);
	});

	test("replaces the string a method was called on", () => {
		const errors = parse_program(program("view u = t.slice(0, cut(ref t) + 2)")).errors;
		expect(errors.map((e) => e.code)).toContain("parameter_constraint_not_verified");
	});
});

batch.test(
	"a later argument that leaves the proof alone",
	program(`Console.write("\\{item(a, 0, drop(ref b))} ")
	Console.write("\\{item(a, 0, pure(3))} ")
	if i >= 0 && i < a.length { Console.write("\\{item(a, i, bump(ref i))} ") }
	a.set(0, a.at(0) + pure(1))
	a.set(a.length - 1, pure(1) + a.at(0))
	Console.write("\\{a.at(0)} ")
	b.push(1)
	if b.length == a.length { Console.write("\\{same(a, b, pure(5))} ") }
	Console.write("\\{letter(t, 1, drop(ref b))} ")`),
	"later_argument_ok",
	"7 10 7 9 5 1 ",
	{ raw: true },
);

batch.test(
	"a later argument that writes another global",
	program(
		`if count >= 0 && count < a.length { Console.write("\\{item(a, count, tally())}") }`,
		GLOBALS,
	),
	"later_argument_global",
	"8",
	// It is about file-scope globals.
	{ raw: true, alone: true },
);
