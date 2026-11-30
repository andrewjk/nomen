import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";

/**
 * Diagnostics for the import mistakes a project migration hits: each one
 * names the user-visible declaration and the fix, fires once, and doesn't
 * cascade into errors about compiler internals or empty types.
 */
const core = path.resolve(import.meta.dirname, "../core");
const dir = "/virtual/proj";

function errors_of(source: string, file_path = `${dir}/main.nm`) {
	return parse(source, get_library(core), file_path).errors.map((e) => ({
		message: e.message,
		line: e.line,
		column: e.column,
	}));
}

describe("import diagnostics", () => {
	test("a file missing `import System` reports once, naming the type", () => {
		const errors = errors_of(`// file://${dir}/main.nm
import System
import utils

pub func main = () {
	Console.write_line(helper().to_string())
}
// file://${dir}/utils/p.nm
import System

pub struct Point {
	pub var x = 0
}
// file://${dir}/utils/x.nm
pub func helper = (out int) {
	var list = List<int>()
	list.push(1)
	var b = Box<Point>(Point())
	b.x = 4
	return list.length + b.x
}
`);
		expect(errors).toEqual([
			{
				message: "Namespace System is not imported: List --> add 'import System' to this file",
				line: 16,
				column: 13,
			},
		]);
	});

	test("a through-Box field access never names the internal `__value` slot", () => {
		const errors = errors_of(`// file://${dir}/main.nm
import System
import utils

pub func main = () {
	Console.write_line(helper().to_string())
}
// file://${dir}/utils/p.nm
import System

pub struct Point {
	pub var x = 0
}

pub func make_box = (out Box<Point>) {
	return Box<Point>(Point())
}
// file://${dir}/utils/x.nm
pub func helper = (out int) {
	const b = make_box()
	return b.x
}
`);
		expect(errors.map((e) => e.message)).toEqual([
			"Namespace System is not imported: Box --> add 'import System' to this file",
		]);
	});

	test("a param typed from an un-imported namespace reports once, at the signature", () => {
		const errors = errors_of(`// file://${dir}/main.nm
import System
import types
import utils

pub func main = () {
	var s = BlockParserState()
	Console.write_line(helper(ref s).to_string())
}
// file://${dir}/types/state.nm
pub struct BlockParserState {
	pub var src = 0
	pub var pos = 0
}
// file://${dir}/utils/x.nm
pub func helper = (ref BlockParserState state, out int) {
	var a = state.src
	if state.src == 1 {
		return 2
	}
	while state.pos > 3 {
		return 4
	}
	return a + state.pos
}
`);
		expect(errors).toEqual([
			{
				message:
					"Namespace types is not imported: BlockParserState --> add 'import types' to this file",
				line: 16,
				column: 20,
			},
		]);
	});
});
