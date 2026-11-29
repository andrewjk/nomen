import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";

// A `Box<int>` is a pointer, not an `int`: it doesn't pass into an `int`
// parameter, declaration, assignment or return (it used to, and the callee
// read the box's address as the number). Same rule as a `Box<P>` into a `P`.

const system = get_library(path.resolve("core"));

function errors(body: string): string[] {
	return parse(
		`import System

func make = (out Box<int>) {
	return Box<int>(7)
}

func show = (int x) {
	Console.write("\\{x}")
}

${body}
`,
		system,
	).errors.map((e) => e.message);
}

test("a Box<int> is not an int argument", () => {
	expect(
		errors(`pub func main = () {
	show(make())
	const m = make()
	show(m)
}`),
	).toEqual([
		"Type mismatch in param: Box<int> (expected int)",
		"Type mismatch in param: Box<int> (expected int)",
	]);
});

test("a Box<int> is not an int declaration, assignment or return", () => {
	expect(
		errors(`func ret = (out int) {
	const b = make()
	return b
}

pub func main = () {
	const int x = make()
	var y = 1
	y = make()
}`),
	).toEqual([
		"Type mismatch in return: Box<int> (expected int)",
		"Type mismatch in declaration: Box<int> (expected int)",
		"Type mismatch in assignment: Box<int> (expected int)",
	]);
});

test("an int is not a Box<int>", () => {
	expect(
		errors(`func take = (mv Box<int> b) {
	Console.write("\\{b}")
}

pub func main = () {
	take(mv 5)
}`),
	).toEqual(["Type mismatch in param: int (expected Box<int>)"]);
});
