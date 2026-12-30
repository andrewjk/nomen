import { expect, test } from "vite-plus/test";

import { parse_program } from "./parse_with_imports.ts";

// In a program with many globals a function's check starts with only those it
// can have anything to do with (src/check/utils/visible_globals.ts). Leaving
// one out must not change what is reported.

const MANY = Array.from({ length: 100 }, (_, i) => `var spare_${i} = ${i}`).join("\n");

function codes(source: string): (string | undefined)[] {
	const { errors } = parse_program(`import System\n${MANY}\n${source}`);
	return errors.map((e) => e.code);
}

test("a global is found wherever a function names it", () => {
	expect(
		codes(`
const LIMIT = 3
const FEW = 1
const MANY = 9
var count = 0
var names = List<string>()

func label = (int n, out string) {
	return match n {
		case FEW -> "few"
		case MANY -> "many"
		case _ -> "\\{count}"
	}
}

func step = (int n: n < LIMIT, int by = LIMIT) {
	count += by
	switch {
		case n == FEW {
			names.push(label(n))
		}
		case n == MANY {
			names = List<string>()
		}
	}
}

pub func main = () {
	step(1)
	for name of names {
		Console.write_line(name)
	}
}
`),
	).toEqual([]);
});

test("a call that writes a global nobody names here drops nothing else", () => {
	expect(
		codes(`
var n = 1
var hidden = 0

func touch = () {
	hidden += 1
}

pub func main = () {
	const xs = [1, 2, 3]
	if n >= 0 && n < xs.length {
		touch()
		Console.write_line("\\{xs.at(n)}")
	}
}
`),
	).toEqual([]);
});

test("a contract can name a global its caller doesn't", () => {
	expect(
		codes(`
var limit = 3

func under = (int n: n < limit, out int) {
	return n
}

pub func main = (Init init) {
	Console.write_line("\\{under(init.argc)}")
}
`),
	).toEqual(["parameter_constraint_not_verified"]);
});
