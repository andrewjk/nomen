import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib.ts";
import { parse_skipping as parse } from "./parse_with_imports";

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

	test("an unknown condition doesn't cascade into an empty-type bool error", () => {
		const errors = errors_of(`import System

pub func main = () {
	if nope {
		Console.write_line("a")
	}
	while nope2 {
		Console.write_line("b")
	}
}
`);
		const messages = errors.map((e) => e.message);
		expect(messages).toEqual(["Unknown value: nope", "Unknown value: nope2"]);
	});

	test("an unresolved return type doesn't cascade into a `?` mismatch", () => {
		const errors = errors_of(`import System

struct LinkReference {
	var url = ""
}

func find = (out Missing) {
	return Missing()
}

pub func main = () {
	var LinkReference? r = find()
	Console.write_line((r == null).to_string())
}
`);
		const messages = errors.map((e) => e.message);
		expect(messages.some((m) => m.includes("Missing"))).toBe(true);
		expect(messages.some((m) => m.includes("Type mismatch"))).toBe(false);
		expect(messages.some((m) => m.includes(": ?"))).toBe(false);
	});

	test("a hyphenated namespace folder suggests renaming it", () => {
		const errors = errors_of(`import System
import render-console

pub func main = () {
}
`);
		expect(errors).toEqual([
			{
				message:
					"Can't import 'render-console': namespace folder names must be identifiers --> rename the folder 'render-console' to 'render_console' and use 'import render_console'",
				line: 2,
				column: 1,
			},
		]);
	});

	test("importing a module file suggests its namespace", () => {
		const errors = errors_of(`import System
import System::Text::Regex

pub func main = () {
}
`);
		expect(errors.map((e) => e.message)).toEqual([
			"Can't import System::Text::Regex: imports name namespaces (folders), not module files or types --> use 'import System::Text'",
		]);
	});

	test("an import path that names nothing stays unknown", () => {
		const errors = errors_of(`import System
import System::Txet

pub func main = () {
}
`);
		expect(errors.map((e) => e.message)).toEqual(["Unknown import path: System::Txet"]);
	});

	test("importing System::Stream names both namespaces that replaced it", () => {
		const message =
			"System::Stream was split into System::IO and System::Net --> use 'import System::IO' for File, FileLock and Directory, and 'import System::Net' for Tcp, Tls and Http";
		// Its types still resolve, so the import is the only error.
		const source = `import System
import System::Stream

pub func main = () {
	Console.write_line("\\{File.exists("a")} \\{HttpServer.reason_phrase(200)}")
}
`;
		const parsed = parse(source, get_library(core), `${dir}/main.nm`);
		expect(parsed.errors.map((e) => [e.code, e.message, e.line])).toEqual([
			["namespace_moved", message, 2],
		]);

		const qualified = errors_of(`import System

pub func main = () {
	var f = System::Stream::File()
}
`);
		expect(qualified.map((e) => e.message)).toEqual([message]);
	});
});
