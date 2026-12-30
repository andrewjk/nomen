import { expect, test } from "vite-plus/test";

import { parse_raw } from "./parse_with_imports";

/** The lines an error adds about a constraint it couldn't prove. */
function note_of(source: string): string[] {
	const { errors } = parse_raw(`import System\n${source}`, { arch: "c" });
	expect(errors.length).toBe(1);
	const lines = errors[0].message.split("\n").map((line) => line.trim());
	return lines.filter((l) => /^(Not known|Not true|Known|Nothing rules out|The compiler)/.test(l));
}

/** The note for reading `xs.at(index)` where `condition` holds. */
function note_for(index: string, condition = "true"): string[] {
	return note_of(`func read = (List<int> xs, List<int> ys, int i, int j, out int) {
	if ${condition} {
		return xs.at(${index})
	}
	return 0
}`);
}

test("with nothing known, it gives a value that breaks the rule", () => {
	expect(note_for("i", "j > 0")).toEqual([
		"Not known: i >= 0 && i < xs.length",
		"Nothing rules out: i = -1",
	]);
});

test("it leaves out the half that is proved", () => {
	expect(note_for("i", "i >= 0")).toEqual([
		"Not known: i < xs.length",
		"Known: i >= 0",
		"Nothing rules out: i = 0, xs.length = 0",
	]);
});

test("an off-by-one gives the values where it is off", () => {
	expect(note_for("i", "i >= 0 && i <= xs.length")).toEqual([
		"Not known: i < xs.length",
		"Known: i >= 0, i <= xs.length",
		"Nothing rules out: i = 0, xs.length = 0",
	]);
	expect(note_for("i + 1", "i >= 0 && i < xs.length")).toEqual([
		"Not known: i + 1 < xs.length",
		"Known: i >= 0, i < xs.length",
		"Nothing rules out: i = 0, xs.length = 1",
	]);
});

test("a guard about another list shows as what is known", () => {
	expect(note_for("i", "i >= 0 && i < ys.length")).toContain("Known: i >= 0, i < ys.length");
});

test("a value the code fixes is a fact, not an example", () => {
	expect(
		note_of(`func read = (out int) {
	const int[3] xs = [1, 2, 3]
	return xs.at(5)
}`),
	).toEqual(["Not true: 5 < xs.length", "Known: xs.length == 3"]);
});

test("an example fits every fact, a `!= 0` guard too", () => {
	expect(
		note_of(`func show = (int n: n > 0) {
	Console.write_line("\\{n}")
}
func call = (int n) {
	if n != 0 {
		show(n)
	}
}`),
	).toEqual(["Known: n != 0", "Nothing rules out: n = -1"]);
});

test("arithmetic it can't follow is undecided, not wrong", () => {
	expect(note_for("i % xs.length", "xs.length > 0")).toEqual([
		"Not known: i % xs.length >= 0",
		"Known: xs.length >= 1",
		"The compiler couldn't decide: it may be true, but isn't proved",
	]);
});

test("a call's result is shown as it was written", () => {
	expect(
		note_of(`func pick = (int i, out int) => i * 2
func read = (List<int> xs, int i, out int) {
	return xs.at(pick(i))
}`),
	).toEqual(["Not known: pick(i) >= 0 && pick(i) < xs.length"]);
});

test("a divisor, a return and an assignment say what is known too", () => {
	expect(note_of(`func f = (int a, int b, out int) {\n\treturn a / b\n}`)).toEqual([
		"Not known: b != 0",
		"Nothing rules out: b = 0",
	]);
	expect(note_of(`func f = (int n, out int: out > 0) {\n\treturn n\n}`)).toEqual([
		"Not known: n > 0",
		"Nothing rules out: n = 0",
	]);
	expect(
		note_of(`func f = (int n) {
	var int x: x >= 1 && x < 10 = 3
	if n > 0 {
		x = n
	}
	Console.write_line("\\{x}")
}`),
	).toEqual(["Not known: n < 10", "Known: n >= 1", "Nothing rules out: n = 10"]);
});
