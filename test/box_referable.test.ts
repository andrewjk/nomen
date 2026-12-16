import { describe, expect, test } from "vite-plus/test";

import { parse_program } from "./parse_with_imports";

// `BoxReferable<T>` (core/System/BoxReferable.nm) is the marker that gives a
// struct the Box representation. Its field is the shape contract: a
// conformer is generic and declares exactly `mv T __value`, with `T` bound
// by the conformance. These programs reach the internal trait the way
// System's own code does (parse_program allows internal names).

function errors(input: string, allow_internal = true): string[] {
	return parse_program(input, { allow_internal }).errors.map((e) => e.message);
}

function program(decl: string): string {
	return `import System

${decl}

pub func main = () {
}
`;
}

describe("BoxReferable shape contract", () => {
	test("a well-formed conformer is a box", () => {
		const input = `import System

struct P {
	var int v
}

mv struct Cell<T> : BoxReferable<T> {
	mv T __value
}

pub func main = () {
	var c = Cell<P>(P(4))
	c.v += 1
	Console.write_line("\\{c.v}")
}
`;
		expect(errors(input)).toEqual([]);
	});

	test("a conformer must be generic", () => {
		expect(
			errors(
				program(`mv struct Cell : BoxReferable<string> {
	mv string __value
}`),
			),
		).toEqual([
			"'Cell' conforms to BoxReferable but isn't generic — a box wraps its type parameter: 'mv struct Cell<T> : BoxReferable<T>'",
		]);
	});

	test("the field must be declared", () => {
		expect(
			errors(
				program(`mv struct Cell<T> : BoxReferable<T> {
}`),
			),
		).toEqual(["'Cell' conforms to BoxReferable, so it must declare 'mv T __value'"]);
	});

	test("the field must be spelled mv", () => {
		expect(
			errors(
				program(`mv struct Cell<T> : BoxReferable<T> {
	var T __value
}`),
			),
		).toEqual(["'Cell' conforms to BoxReferable, so it must declare 'mv T __value'"]);
	});

	test("the field must hold the bound parameter", () => {
		expect(
			errors(
				program(`mv struct Cell<T> : BoxReferable<T> {
	mv T? __value
}`),
			),
		).toEqual(["'Cell' conforms to BoxReferable, so it must declare 'mv T __value'"]);
	});

	test("a conformer holds nothing else", () => {
		expect(
			errors(
				program(`mv struct Cell<T> : BoxReferable<T> {
	mv T __value
	var int count
}`),
			),
		).toEqual([
			"'Cell' conforms to BoxReferable, which holds only 'mv T __value' — a box is one pointer to its value, so 'count' has nowhere to live",
		]);
	});

	test("user code can't conform to the internal marker", () => {
		expect(
			errors(
				program(`mv struct Cell<T> : BoxReferable<T> {
	mv T __value
}`),
				false,
			),
		).toEqual(["Can't access internal type: BoxReferable"]);
	});
});
