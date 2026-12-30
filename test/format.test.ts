import { expect, test } from "vite-plus/test";

import format, { format_source } from "../src/format.ts";

test("strips redundant constructor and literal types", () => {
	// Non-generic constructor form.
	expect(format("var Text title = Text(win)\n")).toBe("var title = Text(win)\n");
	// Literals are stripped only when the declared type equals the inferred type.
	expect(format('var string name = "Andrew"\n')).toBe('var name = "Andrew"\n');
	expect(format("var int x = 5\n")).toBe("var x = 5\n");
	expect(format("var float pi = 3.14\n")).toBe("var pi = 3.14\n");
	expect(format("var bool ok = true\n")).toBe("var ok = true\n");
	// `uint` is kept: the literal `0` infers `int`, not `uint`.
	expect(format("var uint size = 0\n")).toBe("var uint size = 0\n");
	// `int8` is kept: declared type differs from the inferred `int`.
	expect(format("var int8 b = 5\n")).toBe("var int8 b = 5\n");
	// Enum shorthand must keep its type.
	expect(format("var Direction d = .east\n")).toBe("var Direction d = .east\n");
	// Generic constructors strip when the written type arguments are
	// identical: the constructed type is exactly the declared type, so the
	// checker has nothing to infer.
	expect(format("var Buffer<T> items = Buffer<T>()\n")).toBe("var items = Buffer<T>()\n");
	expect(format("var Map<int, int> keys = Map<int, int>()\n")).toBe("var keys = Map<int, int>()\n");
	// A constructor that differs from the declared type (different name, or
	// type arguments left for the checker to infer) keeps the annotation.
	expect(format("var Buffer<int> items = Buffer()\n")).toBe("var Buffer<int> items = Buffer()\n");
	expect(format("var Map<int, int> keys = Map(pairs)\n")).toBe(
		"var Map<int, int> keys = Map(pairs)\n",
	);
});

test("strips a declared type on a negated number literal", () => {
	// The checker warns these as redundant, so format must drop them too.
	expect(format("var int x = -1\n")).toBe("var x = -1\n");
	expect(format("const float f = -0.5\n")).toBe("const f = -0.5\n");
	// A sized or unsigned type stays, as for an unsigned literal.
	expect(format("var int8 a = -1\n")).toBe("var int8 a = -1\n");
	// Arithmetic is not a literal.
	expect(format("var int y = -1 + n\n")).toBe("var int y = -1 + n\n");
});

test("strips a declared type when the literal infers exactly it", () => {
	// An integer literal infers `int`, so only `int` matches.
	expect(format("var int x = 5\n")).toBe("var x = 5\n");
	expect(format("var int count = 42\n")).toBe("var count = 42\n");
	// `uint` is kept: the inferred `int` does not match `uint`.
	expect(format("var uint y = 12\n")).toBe("var uint y = 12\n");
	expect(format("var uint z = 0\n")).toBe("var uint z = 0\n");
	// Other sized integer types are likewise kept.
	expect(format("var int8 a = 5\n")).toBe("var int8 a = 5\n");
	expect(format("var int64 b = 5\n")).toBe("var int64 b = 5\n");
	expect(format("var uint16 c = 7\n")).toBe("var uint16 c = 7\n");
	// A float literal infers `float` and matches, but an int literal does not.
	expect(format("var float pi = 3.14\n")).toBe("var pi = 3.14\n");
	expect(format("var float f = 5\n")).toBe("var float f = 5\n");
	// An int literal does not infer `float` even when written with a trailing dot.
	expect(format("var int n = 5.0\n")).toBe("var int n = 5.0\n");
});

test("canonicalizes the `T ! E` separator; operator `!` stays tight", () => {
	// The `!` is triple-role (prefix not, postfix propagate, infix result
	// separator) and its spacing is decided by ROLE, not by the author's
	// whitespace: the separator canonicalizes to SPEC's spaced `T ! E`
	// spelling (an early formatter squashed it to `!MathError`, reading the
	// `!` as a prefix operator), and the operator roles stay tight.
	expect(format("func divide = (int a, int b, out int ! MathError) {\n\treturn a / b\n}\n")).toBe(
		"func divide = (int a, int b, out int ! MathError) {\n\treturn a / b\n}\n",
	);
	// The glued separator spelling canonicalizes on both sides.
	expect(format("func divide = (int a, int b, out int !MathError) {\n\treturn a / b\n}\n")).toBe(
		"func divide = (int a, int b, out int ! MathError) {\n\treturn a / b\n}\n",
	);
	// The unit-result form (`out ! E`) canonicalizes too.
	expect(format("func close = (out !E) {\n\treturn\n}\n")).toBe(
		"func close = (out ! E) {\n\treturn\n}\n",
	);
	// Prefix not stays tight.
	expect(
		format(
			"func f = (bool ready, out bool) {\n\tif !ready {\n\t\treturn false\n\t}\n\treturn true\n}\n",
		),
	).toBe(
		"func f = (bool ready, out bool) {\n\tif !ready {\n\t\treturn false\n\t}\n\treturn true\n}\n",
	);
	// Postfix propagate stays tight — including before a keyword, which is
	// a continuation (`expr! catch`), not an operand (`int ! E`).
	expect(format("var e = divide(1, 2)!\n")).toBe("var e = divide(1, 2)!\n");
	expect(format("try divide(1, 2)! catch {\n\treturn 0\n}\n")).toBe(
		"try divide(1, 2)! catch {\n\treturn 0\n}\n",
	);
});

test("reindents from spaces to tabs by default", () => {
	const source = "func f = () {\n    if true {\n        return 1\n    }\n}\n";
	const expected = "func f = () {\n\tif true {\n\t\treturn 1\n\t}\n}\n";
	expect(format(source)).toBe(expected);
});

test("uses spaces when use_tabs is false", () => {
	const source = "func f = () {\n    return 1\n}\n";
	const expected = "func f = () {\n    return 1\n}\n";
	expect(format(source, { use_tabs: false })).toBe(expected);
});

test("sorts runs of imports", () => {
	const source = "import System::IO\nimport System::Controls\n";
	const expected = "import System::Controls\nimport System::IO\n";
	expect(format(source)).toBe(expected);
	// When disabled, the order is preserved.
	expect(format(source, { sort_imports: false })).toBe(source);
});

test("keeps namespace paths tight", () => {
	expect(format("import System:: Controls\n")).toBe("import System::Controls\n");
	expect(format("import System :: Controls\n")).toBe("import System::Controls\n");
	expect(format("var Size s = Controls :: Size()\n")).toBe("var Size s = Controls::Size()\n");
});

test("binds panic and todo tightly to their parens", () => {
	expect(format('panic ( "key not found" )\n')).toBe('panic("key not found")\n');
	expect(format('todo ( "not done" )\n')).toBe('todo("not done")\n');
	// Control-flow keywords keep their space.
	expect(format("func f = () {\n\tif ( x ) { return }\n}\n")).toBe(
		"func f = () {\n\tif (x) { return }\n}\n",
	);
});

test("binds a call to a keyword member name after a dot", () => {
	// `mv` is a keyword, but after a `.` it is a member name, so the call
	// binds tight.
	expect(format("var int k = old_keys . mv ( 0 )\n")).toBe("var int k = old_keys.mv(0)\n");
	expect(format("var Buffer<int> b = b . swap ( other )\n")).toBe(
		"var Buffer<int> b = b.swap(other)\n",
	);
});

test("keeps hyphenated import names intact", () => {
	// Module names may contain hyphens; the general spacing rules render a
	// `-` as a binary minus, which the tokenizer reads identically — so the
	// safety net passes the mangle through and `import render - console`
	// then fails to resolve.
	expect(format("import render-console\n")).toBe("import render-console\n");
	expect(format("import render - console\n")).toBe("import render-console\n");
	expect(format("import render-console as rc\n")).toBe("import render-console as rc\n");
	expect(format("import System:: sub-pack ::Thing\n")).toBe("import System::sub-pack::Thing\n");
});

test("empty braces stay tight (blocks and declared field sets)", () => {
	// `ref self {}` declares that a method displaces nothing; the space
	// inside is not cosmetic — `{ }` is not the canonical spelling.
	expect(format("func f = (ref self {})\n")).toBe("func f = (ref self {})\n");
	expect(format("func f = (ref self { })\n")).toBe("func f = (ref self {})\n");
	// A non-empty set keeps its inner spaces.
	expect(format("func f = (ref self { stats })\n")).toBe("func f = (ref self { stats })\n");
	expect(format("struct S {}\n")).toBe("struct S {}\n");
});

test("field sets are removed from every parameter but self", () => {
	for (const [before, after] of [
		["(ref Item item { stats }, int by)", "(ref Item item, int by)"],
		[
			"(ref self { a, b }, ref Map<int, Box<T>> m {})",
			"(ref self { a, b }, ref Map<int, Box<T>> m)",
		],
		[
			"(func(ref Item it {}) each, ref Item item { stats }, int n)",
			"(func(ref Item it) each, ref Item item, int n)",
		],
		["(int i: i > 0 && f(i), ref Item item {})", "(int i: i > 0 && f(i), ref Item item)"],
		["(\n\tref Item item {\n\t\ta,\n\t\tb\n\t},\n\tint n\n)", "(\n\tref Item item,\n\tint n\n)"],
	]) {
		expect(format(`func f = ${before}\n`)).toBe(`func f = ${after}\n`);
	}
	// A comment inside the braces isn't ours to drop.
	const kept = "func f = (ref Item item { a /* why */ })\n";
	expect(format(kept)).toBe(kept);
	// Braces after a parameter list are the body's.
	const body = "func f = (ref Item item) { item.n = 1 }\n";
	expect(format(body)).toBe(body);
	const value = "const g = func(ref Item item) { item.n = 1 }\n";
	expect(format(value)).toBe(value);
});

test("trailing comments keep their column gap", () => {
	// Alignment between code and a trailing comment is meaningful: preserve
	// the author's gap instead of collapsing it to one space.
	expect(format("var x = 1            // aligned\n")).toBe("var x = 1            // aligned\n");
	expect(format("var x = 1 // one space\n")).toBe("var x = 1 // one space\n");
	// A comment glued to the code stays glued.
	expect(format("var x = 1// glued\n")).toBe("var x = 1// glued\n");
	// Import lines keep theirs too.
	expect(format("import System        // note\n")).toBe("import System        // note\n");
});

test("wraps an argument list past the print width", () => {
	const source =
		"func f = (int aaaaaaaaa, int bbbbbbbbbb, int cccccccccc, int dddddddddd, int eeeeeeeeee) {}\n";
	const result = format(source, { print_width: 40 });
	expect(result.split("\n").length).toBeGreaterThan(2);
	// And it is idempotent.
	expect(format(result, { print_width: 40 })).toBe(result);
});

test("reflows a long single-line signature onto one parameter per line", () => {
	const source =
		"func f = (int aaaaaaaaaa, int bbbbbbbbbb, int cccccccccc, int dddddddddd, int eeeeeeeeee, int ffffffffff) {\n\treturn 1\n}\n";
	const expected =
		"func f = (\n" +
		"\tint aaaaaaaaaa,\n" +
		"\tint bbbbbbbbbb,\n" +
		"\tint cccccccccc,\n" +
		"\tint dddddddddd,\n" +
		"\tint eeeeeeeeee,\n" +
		"\tint ffffffffff\n" +
		") {\n\treturn 1\n}\n";
	expect(format(source)).toBe(expected);
	// A parameter list is not a list context, so no trailing comma is added —
	// and the reflow is idempotent.
	expect(format(expected)).toBe(expected);
});

test("keeps a generic-typed parameter whole when reflowing", () => {
	const source =
		"func f = (ref Map<string, List<int>> table_data, int another_parameter_here_ok, bool flag) {\n\treturn 1\n}\n";
	const result = format(source, { print_width: 60 });
	// The commas inside `<...>` type arguments are not separators: the
	// parameter stays on one line, written as tightly as the source had it.
	expect(result).toBe(
		"func f = (\n" +
			"\tref Map<string, List<int>> table_data,\n" +
			"\tint another_parameter_here_ok,\n" +
			"\tbool flag\n" +
			") {\n\treturn 1\n}\n",
	);
	expect(format(result, { print_width: 60 })).toBe(result);
});

test("still splits on commas after an unclosed angle bracket", () => {
	// The `<` never closes, so it was a comparison — every comma separates.
	const source = "check_limits(alpha < beta, gamma, delta, epsilon_very_long_name)\n";
	const result = format(source, { print_width: 50 });
	expect(result).toBe(
		"check_limits(\n\talpha < beta,\n\tgamma,\n\tdelta,\n\tepsilon_very_long_name,\n)\n",
	);
});

test("keeps a generic constructor argument whole when wrapping a call", () => {
	const source = "process(Map<int, string>(source_items, capacity_limit), another_argument)\n";
	const result = format(source, { print_width: 60 });
	expect(result).toBe(
		"process(\n\tMap<int, string>(source_items, capacity_limit),\n\tanother_argument,\n)\n",
	);
});

test("leaves raw blocks and multiline strings untouched", () => {
	const source = 'func f = () {\n\t#raw {\nline  one\n  line  two\n}\n\tvar s = "a\n  b"\n}\n';
	const expected = 'func f = () {\n\t#raw {\nline  one\n  line  two\n}\n\tvar s = "a\n  b"\n}\n';
	expect(format(source)).toBe(expected);
});

test("reports no change when already formatted", () => {
	const source = "func f = () {\n\treturn 1\n}\n";
	const result = format_source(source);
	expect(result.changed).toBe(false);
	expect(result.unsafe).toBeUndefined();
});

test("abandons formatting when it would change the tokens", () => {
	// `a -1` vs `a - 1`: a spacing slip would flip the sign onto the number, so
	// the formatter must refuse rather than risk changing the program.
	const source = "func f = (int a) {\n\treturn a -1\n}\n";
	const result = format_source(source);
	expect(result.unsafe).toBeDefined();
	expect(result.code).toBe(source);
});

test("a line opening with a binary operator continues the expression", () => {
	const input = `func f = () {
	const s = "a" + "b"
	+"c"
			+ "d"
	const n = 1
	- 2
	const xs = [
		-5,
		-6,
	]
}
`;
	expect(format(input)).toBe(`func f = () {
	const s = "a" + "b"
		+ "c"
		+ "d"
	const n = 1
		- 2
	const xs = [
		-5,
		-6,
	]
}
`);
});

test("spaces a with block's binding off its target", () => {
	const input = `func f = (Locked<int> n, Mutex mu) {
	with(n)(ref v) {
		v += 1
	}
	with( mu ){
		v = 0
	}
}
`;
	expect(format(input)).toBe(`func f = (Locked<int> n, Mutex mu) {
	with(n) (ref v) {
		v += 1
	}
	with(mu) {
		v = 0
	}
}
`);
});

test("a multi-line string that starts after `=` ends its statement", () => {
	// The string's lines are verbatim; the line after them used to inherit
	// the `=` line's continuation indent.
	const source =
		"func f = (out int) {\n" +
		"\tconst t =\n" +
		'\t\t"abc\n' +
		'\t\t"def\n' +
		"\tif t.length > 2 {\n" +
		"\t\treturn 1\n" +
		"\t}\n" +
		"\treturn 0\n" +
		"}\n";
	expect(format_source(source, { use_tabs: true }).code).toBe(source);
});

test("keeps `#{...}` splices glued to the text around them", () => {
	const source = [
		"@soa",
		"pub struct Star {",
		"\tpub var int x",
		"}",
		"",
		'#for t of META.types_with("soa") {',
		"\tpub mv struct #{t.name}Columns: Boxed<#{t.name}> {",
		"\t\t#for f of META.info(#t).fields {",
		"\t\t\tpub var #{f.name}_count = 0",
		"\t\t\tpub var int #{f.name}",
		"\t\t\tpub var #{f.type} old_#{f.name}_#{t.name}",
		"\t\t}",
		"\t\tpub func get_#{t.name} = (self, #{t.name}? row, out [#{t.name}, int]) {",
		"\t\t\treturn [#{t.name}Columns(1), 2 as #{f.type.name}]",
		"\t\t}",
		"\t}",
		"}",
		"",
	].join("\n");
	expect(format(source)).toBe(source);
	expect(format("@soa\npub struct Star {}\n")).toBe("@soa\npub struct Star {}\n");
	expect(format("var #{ f.name }_count = 0\n")).toBe("var #{f.name}_count = 0\n");
});

test("a string may end in an escaped backslash", () => {
	const line = String.raw`f( "\\", "g","\\\"" )`;
	const result = format_source(`${line}\n`);
	expect(result.unsafe).toBeUndefined();
	expect(result.code).toBe(String.raw`f("\\", "g", "\\\"")` + "\n");
});
