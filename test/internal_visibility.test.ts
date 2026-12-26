import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import type CompileError from "../src/types/CompileError";
import { parse_skipping as parse } from "./parse_with_imports";

/**
 * A tiny in-memory library used to exercise `internal` across the
 * namespace boundary (docs/SCOPING.md). The library's files live under a
 * `<dir>/System/` root so the parse stamps them into the `System`
 * namespace — the user program (namespace "") sees only `pub`.
 */
const TEST_LIB_DIR = path.resolve("/nonexistent-test-library");

/**
 * `Widget` is `pub` so user code can construct it and reach the members
 * whose own visibility is under test; `lib_helper` and `use_internals`
 * exercise free functions.
 */
const LIB_SOURCE = `pub struct Widget {
	internal var int secret = 0
	pub var int shown = 0
	internal func hidden = (self, out int) { return self.secret }
	pub func visible = (self, out int) { return self.shown }
}
internal func lib_helper = (out int) { return 7 }
pub func use_internals = (ref Widget w, out int) {
	return w.hidden() + w.secret + lib_helper()
}
`;

const library = {
	name: "Test",
	source: LIB_SOURCE,
	types: new Map([
		[
			"Widget",
			{
				name: "Widget",
				source: LIB_SOURCE,
				path: path.join(TEST_LIB_DIR, "System", "Widget.nm"),
				deps: [],
			},
		],
	]),
	functions: new Map([
		[
			"lib_helper",
			{
				name: "lib_helper",
				source: LIB_SOURCE,
				path: path.join(TEST_LIB_DIR, "System", "Widget.nm"),
				deps: [],
			},
		],
	]),
	private_functions: new Map(),
	namespaces: new Map<string, Set<string>>(),
	dir: TEST_LIB_DIR,
};

/**
 * A second mini-library whose *type* (not just members) is `internal`, plus a
 * `pub` function that names it — the library's own use must stay legal.
 */
const HIDDEN_SOURCE = `internal struct Hidden {
	var int x = 0
}
pub func make_hidden = (out Hidden) {
	return Hidden()
}
`;

const hidden_library = {
	name: "Hidden",
	source: HIDDEN_SOURCE,
	types: new Map([
		[
			"Hidden",
			{
				name: "Hidden",
				source: HIDDEN_SOURCE,
				path: path.join(TEST_LIB_DIR, "System", "Hidden.nm"),
				deps: [],
			},
		],
	]),
	functions: new Map([
		[
			"make_hidden",
			{
				name: "make_hidden",
				source: HIDDEN_SOURCE,
				path: path.join(TEST_LIB_DIR, "System", "Hidden.nm"),
				deps: [],
			},
		],
	]),
	private_functions: new Map(),
	namespaces: new Map<string, Set<string>>(),
	dir: TEST_LIB_DIR,
};

/** Build the expected error by locating `needle` in `source`. */
function at(source: string, needle: string, message: string): CompileError {
	const start = source.indexOf(needle);
	const before = source.slice(0, start);
	const line = before.split("\n").length;
	const column = start - before.lastIndexOf("\n");
	return { code: expect.any(String) as CompileError["code"], message, start, line, column };
}

const system = get_library(path.resolve(import.meta.dirname, "../core"));

describe("internal visibility", () => {
	test("internal item is visible throughout a single-module program", () => {
		const input = `
internal struct Secret {
	var int value = 0
}
internal func helper = (out int) { return 1 }
pub func main = () {
	var Secret s = Secret()
	var int x = helper()
}
`;
		expect(parse(input).errors).toEqual([]);
	});

	test("internal field of a public struct is hidden from user code", () => {
		const input = `import System
pub func main = () {
	var Widget w = Widget()
	var int a = w.secret
}
`;
		expect(parse(input, library).errors).toEqual([
			at(input, "secret", "Can't access internal field: secret"),
		]);
	});

	test("internal method of a public struct is hidden from user code", () => {
		const input = `import System
pub func main = () {
	var Widget w = Widget()
	var int a = w.hidden()
}
`;
		expect(parse(input, library).errors).toEqual([
			at(input, "hidden", "Can't access internal function: hidden"),
		]);
	});

	test("internal free function is hidden from user code", () => {
		const input = `import System
pub func main = () {
	var int a = lib_helper()
}
`;
		expect(parse(input, library).errors).toEqual([
			at(input, "lib_helper", "Can't access internal function: lib_helper"),
		]);
	});

	test("library code may use its own internal members", () => {
		const input = `import System
pub func main = () {
	var Widget w = Widget()
	var int a = w.visible()
}
`;
		expect(parse(input, library).errors).toEqual([]);
	});

	test("allow_internal trusts user code to reach internal members", () => {
		const input = `import System
pub func main = () {
	var Widget w = Widget()
	var int a = w.secret + w.hidden() + lib_helper()
}
`;
		expect(parse(input, library, undefined, { allow_internal: true }).errors).toEqual([]);
	});

	test("internal is rejected on trait members", () => {
		const input = `
trait Broken {
	internal var int x
	internal func y = (self)
}
`;
		expect(parse(input).errors).toEqual([
			at(input, "internal var int x", "Trait fields cannot be internal"),
			at(input, "internal func y", "Trait functions cannot be internal"),
		]);
	});

	test("an internal library type cannot be named from user code", () => {
		const input = `import System
pub func main = () {
	var Hidden h = null
}
`;
		const errors = parse(input, hidden_library).errors;
		expect(errors.some((e) => e.message === "Can't access internal type: Hidden")).toBe(true);
	});

	test("library code may name its own internal type", () => {
		// `make_hidden` (library) both returns and constructs `Hidden`; pulling
		// the library in must not raise an internal-type error for its own use.
		const input = `import System
pub func main = () {
	var _ = make_hidden()
}
`;
		expect(parse(input, hidden_library).errors).toEqual([]);
	});

	test("allow_internal may name an internal type", () => {
		const input = `import System
pub func main = () {
	var Hidden h = make_hidden()
}
`;
		expect(parse(input, hidden_library, undefined, { allow_internal: true }).errors).toEqual([]);
	});

	test("Buffer is public but its raw primitives stay internal", () => {
		const construct = `import System
pub func main = () {
	var Buffer<int> b = Buffer<int>()
	var int c = b.cap
}
`;
		expect(parse(construct, system).errors).toEqual([]);

		const misuse = `import System
pub func main = () {
	var Buffer<int> b = Buffer<int>()
	b.alloc_int(4)
}
`;
		const errors = parse(misuse, system).errors;
		expect(errors.length).toBe(1);
		expect(errors[0].message).toMatch(/^Can't access internal function: alloc_int/);
	});
});
