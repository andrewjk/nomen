import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, test } from "vite-plus/test";

import { extract_bench_functions, extract_test_functions } from "../cli/src/discover_tests.ts";
import { run_test_file } from "../cli/src/test.ts";
import { analyze_text } from "../lsp/src/documents.ts";
import join from "../src/join.ts";
import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";

// `nomen test` runs every function that can be a test, and the checker
// reports the ones that look like tests but can't run, so none is skipped
// without a word.

const core = path.resolve("core");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-discovery-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function write(name: string, source: string): string {
	const file = path.join(dir, name);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, source);
	return file;
}

const HEADER = "import System\nimport System::Test\n\n";

/** Every shape `nomen test` runs. */
const RUNNABLE = `${HEADER}func add_once = () {
	const _ = 1 + 1
}

// pub func test_commented = (ref Tester t) {}
/* pub func test_block_commented = (ref Tester t) {} */
const quoted_source = "pub func test_quoted = (ref Tester t) {}"

pub func test_other_name = (ref Tester tester) {
	tester.expect(true, "\\{quoted_source.length} { braces")
}

pub func test_field_set = (ref Tester t {}) {
	t.expect(true, "field set")
}

pub func test_trailing_comma = (
	ref Tester t,
) {
	t.expect(true, "trailing comma")
}

pub func test_qualified = (ref Test::Tester t) {
	t.expect(true, "qualified")
}

pub func test_arrow = (ref Tester t) => t.expect(true, "arrow")

pub inline func test_inline = (ref Tester t) {
	t.expect(true, "inline")
}

#if META.arch == "c" {
	pub func test_per_target = (ref Tester t) {
		t.expect(true, "c")
	}
} else {
	pub func test_per_target = (ref Tester t) {
		t.expect(true, "not c")
	}
}

pub func bench_other_name = (ref Tester tester) {
	tester.bench_n("a \\"quoted\\" label", add_once, 1_0)
}

pub func free_name = (ref Tester t) {
	t.expect(true, "no prefix needed")
}
`;

const RUNNABLE_TESTS = [
	"test_other_name",
	"test_field_set",
	"test_trailing_comma",
	"test_qualified",
	"test_arrow",
	"test_inline",
	"test_per_target",
	"free_name",
];

/** Functions that look like tests, and why each can't run as one. */
const REJECTED: [name: string, source: string, reason: string][] = [
	["test_x", "pub func test_x = (ref Tester t, int n) {\n}", "it takes other parameters"],
	["test_x", "pub func test_x = (ref Tester t, int n = 3) {\n}", "it takes other parameters"],
	["bench_x", "func bench_x = (ref Tester t) {\n}", "it isn't 'pub'"],
	["test_x", "internal func test_x = (ref Tester t) {\n}", "it isn't 'pub'"],
	["test_x", "pub func test_x = (Tester t) {\n}", "its Tester isn't a 'ref'"],
	["smoke", "pub func smoke = (Tester t) {\n}", "its Tester isn't a 'ref'"],
	["test_x", "pub func test_x = (mv Tester t) {\n}", "its Tester isn't a 'ref'"],
	["test_x", "pub func test_x = (ref Tester t, out int) => 1", "it returns a value"],
	["test_x", "pub func test_x<T> = (ref Tester t) {\n}", "it's generic"],
	["test_x", "pub func test_x = () {\n}", "it doesn't take a Tester"],
	["test_x", 'pub func test_x = (out string) => "data"', "it doesn't take a Tester"],
	[
		"Suite.test_x",
		"struct Suite {\n\tpub func test_x = (self, ref Tester t) {\n\t}\n}",
		"it's a method",
	],
	["Suite.test_x", "struct Suite {\n\tpub func test_x = (ref Tester t) {\n\t}\n}", "it's a method"],
];

/** Helpers a test file may declare. */
const HELPERS = `${HEADER}struct Suite {
	var count = 0

	pub func check = (self, ref Tester t) {
		t.expect(self.count == 0, "count")
	}

	pub func test_count = (self, out int) => self.count
}

func test_data = (out string) => "data"

func test_case = (ref Tester t, int n) {
	t.expect(n > 0, test_data())
}

pub func check_near = (ref Tester t, float a, float b) {
	t.expect(a - b < 0.1, "near")
}

pub func make = (out int) => 1

pub func test_all = (ref Tester t) {
	test_case(ref t, make())
	check_near(ref t, 1.0, 1.0)
	const suite = Suite()
	suite.check(ref t)
	t.expect(suite.test_count() == 0, "count")
}
`;

function found(source: string, file: string) {
	return parse(source, get_library(core), file).errors.map(({ code, line, message }) => ({
		code,
		line,
		message,
	}));
}

describe("discovery", () => {
	test("finds every runnable shape, and nothing in comments, strings or bodies", () => {
		const names = extract_test_functions(RUNNABLE).map((t) => t.name);
		// (`test_per_target` is there twice: once in each arm of an `#if`.)
		const all = [...RUNNABLE_TESTS, "test_per_target", "bench_other_name"];
		expect(names.sort()).toEqual(all.sort());
		expect(
			extract_test_functions(`
pub func outer = () {
	pub func test_nested = (ref Tester t) {}
}
struct Suite {
	pub func test_static = (ref Tester t) {}
}
`),
		).toEqual([]);
	});

	test("finds benchmarks through any Tester name, label or sample spelling", () => {
		expect(extract_bench_functions(RUNNABLE)).toEqual([
			{ name: "bench_other_name", label: 'a \\"quoted\\" label', target: "add_once", samples: 10 },
		]);
		const benches = extract_bench_functions(`
pub func test_not_a_bench = (ref Tester t) => t.expect(true, "t.bench(x, y)")
pub func bench_label = (ref Tester t {}) {
	other.t.bench("no", nope)
	t.bench("\\{name(1, ")")}, {", work,)
}
`);
		expect(benches).toHaveLength(1);
		expect(benches[0]).toMatchObject({ name: "bench_label", target: "work" });
	});

	test("leaves the shapes the checker rejects alone", () => {
		for (const [, source] of REJECTED) expect(extract_test_functions(source)).toEqual([]);
	});

	test("every runnable shape checks and runs", async () => {
		const file = write("runnable.test.nm", RUNNABLE);
		expect(found(RUNNABLE, file)).toEqual([]);
		for (const arch of ["aarch64", "c"]) {
			const result = await run_test_file(file, core, arch);
			expect(result.crashed).toBeUndefined();
			expect(result.ok).toBe(true);
			expect(result.tests.map((t) => t.name)).toEqual(RUNNABLE_TESTS);
			expect(result.benches.map((b) => b.n)).toEqual([10]);
		}
	}, 180_000);
});

describe("test_function_signature", () => {
	for (const [name, source, reason] of REJECTED) {
		test(`${source.replace(/\s+/g, " ")}: ${reason}`, () => {
			const line = source.startsWith("struct") ? 5 : 4;
			const expected = [
				{
					code: "test_function_signature",
					line,
					message: expect.stringContaining(`'${name}' won't run as a test because ${reason} -->`),
				},
			];
			const program = HEADER + source + "\n";
			expect(found(program, path.join(dir, "bad.test.nm"))).toEqual(expected);
			// Only a test file has tests.
			expect(found(program, path.join(dir, "bad.nm"))).toEqual([]);
			expect(parse(program, get_library(core)).errors).toEqual([]);
		});
	}

	test("a test a '#for' generates", () => {
		const source = `${HEADER}struct Point {
	var x = 0
}

#for field of META.info(Point).fields {
	pub func test_#{field.name} = (ref Tester t) {
	}
}
`;
		const errors = found(source, path.join(dir, "generated.test.nm"));
		expect(errors.map((e) => [e.code, e.line])).toEqual([["test_function_signature", 9]]);
	});

	test("helpers are fine", () => {
		expect(found(HELPERS, path.join(dir, "helpers.test.nm"))).toEqual([]);
	});

	test("nomen test reports it at its own line, and only for the entry file", async () => {
		// The program's own module may name its functions as it likes.
		write("project/src/net.nm", `pub func test_connection = (out bool) => true\n`);
		const good = write(
			"project/test/good.test.nm",
			`${HEADER}func work = () {
}

pub func test_net = (ref Tester t) {
	t.expect(test_connection(), "connected")
}

pub func bench_work = (ref Tester t) {
	t.bench_n("work", work, 5)
}
`,
		);
		const bad = write(
			"project/test/bad.test.nm",
			`${HEADER}pub func test_net = (ref Tester t, int n) {\n}\n`,
		);
		const ran = await run_test_file(good, core, "c");
		expect(ran.crashed).toBeUndefined();
		expect(ran.tests.map((t) => t.name)).toEqual(["test_net"]);
		expect(ran.benches).toHaveLength(1);

		const failed = await run_test_file(bad, core, "c");
		expect(failed.ok).toBe(false);
		expect(failed.crashed).toContain("it takes other parameters");
		expect(failed.crashed).toContain("bad.test.nm:4:1");

		const joined = join(bad, core);
		expect(found(joined, bad).map((e) => e.code)).toEqual(["test_function_signature"]);
	}, 180_000);

	test("the editor reports the open file's, not its neighbours'", () => {
		const analyze = (file: string) => {
			const text = fs.readFileSync(file, "utf8");
			const document = {
				uri: `file://${file}`,
				version: 1,
				getText: () => text,
			} as Parameters<typeof analyze_text>[0];
			return analyze_text(document, text).errors.map((e) => [e.code, e.line]);
		};
		write("editor/package.jsonc", JSON.stringify({ imports: { System: core } }));
		write("editor/src/net.nm", `pub func test_connection = (out bool) => true\n`);
		const good = write(
			"editor/test/good.test.nm",
			`${HEADER}pub func test_net = (ref Tester t) {\n\tt.expect(test_connection(), "")\n}\n`,
		);
		const bad = write("editor/test/bad.test.nm", `${HEADER}pub func test_bad = () {\n}\n`);
		expect(analyze(good)).toEqual([]);
		expect(analyze(bad)).toEqual([["test_function_signature", 4]]);
	});
});
