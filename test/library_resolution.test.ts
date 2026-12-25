import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib.ts";
import parse, { resolve_linked_types } from "../src/parse.ts";
import { output_batch } from "./output_batch";

const batch = output_batch("library_resolution");

const core = path.resolve(import.meta.dirname, "../core");

describe("library resolution", () => {
	test("importing System::Text does not drag Controls (ObjC) into the build", () => {
		const input = `
import System
import System::Text

pub func main = () {
	if Regex.test("a", "abc") {
		Console.write_line("yes")
	}
}
`;
		const library = get_library(core);
		const resolved = resolve_linked_types(input, library);
		expect(resolved).not.toContain("objc_msgSend");
		expect(resolved).not.toContain("NSWindow");
	});

	test("importing System::Text::Regex still resolves the Regex module", () => {
		const input = `
import System
import System::Text

pub func main = () {
	if Regex.test("a", "abc") {
		Console.write_line("yes")
	}
}
`;
		const parsed = parse(input, get_library(core));
		expect(parsed.errors).toEqual([]);
	});

	test("a namespace import still pulls the whole namespace", () => {
		const input = `
import System
import System::Text

pub func main = () {
	var StringBuilder sb = StringBuilder()
	sb.seed("hi")
	Console.write_line(sb.to_string())
}
`;
		const parsed = parse(input, get_library(core));
		expect(parsed.errors).toEqual([]);
	});

	test("a library file importing System::Text does not drag Controls in either", () => {
		// Url.nm has `import System::Text`: the folder, not Controls/Text.nm.
		const input = `
import System
import System::Net

pub func main = () {
	const u = Url()
	Console.write_line(u.to_string())
}
`;
		const resolved = resolve_linked_types(input, get_library(core));
		expect(resolved).toContain("pub mv struct Url");
		expect(resolved).not.toContain("objc_msgSend");
		expect(resolved).not.toContain("NSWindow");
	});

	test("types genuinely referenced by name still resolve", () => {
		const input = `
import System

pub func main = () {
	var List<int> xs = List<int>()
	xs.push(1)
	Console.write_line(xs.at_or_panic(0).to_string())
}
`;
		const parsed = parse(input, get_library(core));
		expect(parsed.errors).toEqual([]);
	});

	test("an attribute name does not link the library type of the same name", () => {
		// `@Table("users")` is metadata: its NAME must not be scanned as a
		// type reference. Controls::Table (and its whole dependency subtree —
		// Window, the ObjC runtime) used to be dragged in by the identifier
		// alone, changing JS emission and pulling GUI deps for a plain struct.
		const input = `
import System

@Table("users")
pub struct User {
	var int id
}

pub func main = () {
	Console.write_line("ok")
}
`;
		const library = get_library(core);
		const resolved = resolve_linked_types(input, library);
		expect(resolved).not.toContain("objc_msgSend");
		expect(resolved).not.toContain("NSWindow");
		// The attribute changes nothing: the appended library tail is the same
		// as the source without it.
		const bare = input.replace('@Table("users")\n', "");
		expect(resolved.substring(input.length)).toBe(
			resolve_linked_types(bare, library).substring(bare.length),
		);
	});
});

describe("library_func_resolution", () => {
	// Free library functions (`pub func` at library file scope) must resolve
	// from any user program, independent of which types the program happens to
	// reference. The library resolver indexes free functions by name; before
	// that, `parse_int("41")` resolved only when something else pulled in
	// Init.nm — e.g. a `main = (Init init)` signature — so a parameterless
	// `main` failed with "Function not found: parse_int".

	const core = get_library(path.resolve(import.meta.dirname, "../core"));

	describe("free library function resolution", () => {
		test("callable from a parameterless main", () => {
			const input = `import System
pub func main = () {
	const int n = parse_int("41")
	Console.write("\\{n}")
}
`;
			expect(parse(input, core).errors).toEqual([]);
		});

		test("callable with no other library reference in the program", () => {
			// No struct, trait, or type token from the declaring file appears —
			// only the function name itself.
			const input = `import System
pub func main = () {
	Console.write("\\{parse_int(init_dummy())}")
}
`;
			const errors = parse(input, core).errors;
			// init_dummy is unknown, but parse_int itself must resolve.
			expect(errors.some((e) => e.message.includes("parse_int"))).toBe(false);
		});

		test("user declaration shadows the library function without duplicates", () => {
			const input = `import System
func parse_int = (string s, out int) {
	return 7
}
pub func main = () {
	Console.write("\\{parse_int("x")}")
}
`;
			expect(parse(input, core).errors).toEqual([]);
		});
	});
});

describe("library_helper_names", () => {
	// A program may declare a function under the name of an unexported System
	// helper (Sha256.nm's `rotr` and `append_word`): the helper isn't visible to
	// it, so the names don't clash. The test harness links a prebuilt System
	// object that exports every helper, so it renames the program's own copy;
	// this covers that path, with and without the helper's namespace imported.
	describe("functions named like System helpers", () => {
		const funcs = `func rotr = (int x, int n, out int) {
	return x * 100 + n
}

func append_word = (int w, out int) {
	return w + 1
}`;

		batch.test(
			"without importing the helper's namespace",
			`import System

${funcs}

pub func main = () {
	Console.write_line("\\{rotr(3, 4)} \\{append_word(9)}")
}
`,
			"library_helper_names",
			"304 10\n",
			{ raw: true, js: true },
		);

		batch.test(
			"with the helper's namespace imported and in use",
			`import System
import System::Crypto
import System::Text

${funcs}

pub func main = () {
	Console.write_line("\\{rotr(3, 4)} \\{append_word(9)} \\{Hex.encode(Sha256.hash("abc")).substring(0, 8)}")
}
`,
			"library_helper_names_imported",
			"304 10 ba7816bf\n",
			{ raw: true, js: true },
		);
	});
});
