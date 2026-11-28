import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// The `_or` accessor family: every index/key-constrained accessor in the
// library has a bounds-checked variant — `<accessor>_or(i, fallback)` for
// "out of range / missing is an expected case" and `<accessor>_or_panic(i)`
// for "out of range / missing is a bug". They are the runtime-checked
// escape hatch for indices the constraint checker can't prove (see
// PERF.md gap 5 and PERF_RESPONSE.md).
//
// The panic paths exit with EXIT_FAILURE, which the run-based harness treats
// as a failure — so those are verified build-and-inspect style (the emitted
// code contains the panic message; the branch structure is the same guard
// the run paths exercise), mirroring test/control.test.ts.

describe("List at_or / at_or_panic", () => {
	test("at_or in-bounds returns the element", async () => {
		const input = `
var List<int> xs = List<int>()
xs.push(10)
xs.push(20)
Console.write("\\{xs.at_or(1, 0)}")
`;
		await build_and_check_output(input, "list_at_or_hit", "20");
	});

	test("at_or out-of-bounds and negative return the fallback", async () => {
		const input = `
var List<int> xs = List<int>()
xs.push(10)
xs.push(20)
Console.write("\\{xs.at_or(2, -1)} \\{xs.at_or(-1, -2)} \\{xs.at_or(0, -3)}")
`;
		await build_and_check_output(input, "list_at_or_miss", "-1 -2 10");
	});

	test("at_or on an empty list returns the fallback", async () => {
		const input = `
var List<int> xs = List<int>()
Console.write("\\{xs.at_or(0, 42)}")
`;
		await build_and_check_output(input, "list_at_or_empty", "42");
	});

	test("at_or with string elements", async () => {
		const input = `
var List<string> xs = List<string>()
xs.push("real")
Console.write("\\{xs.at_or(0, "fallback")}\\{xs.at_or(5, "fallback")}")
`;
		await build_and_check_output(input, "list_at_or_string", "realfallback");
	});

	test("at_or_panic in-bounds returns the element", async () => {
		const input = `
var List<int> xs = List<int>()
xs.push(7)
Console.write("\\{xs.at_or_panic(0)}")
`;
		await build_and_check_output(input, "list_at_or_panic_hit", "7");
	});

	test("at_or_panic out-of-bounds emits the trap", () => {
		const input = `
var List<int> xs = List<int>()
xs.push(7)
var int i = 0
i += 2
Console.write("\\{xs.at_or_panic(i)}")
`;
		for (const arch of ["aarch64", "c"] as const) {
			const parsed = parse_with_imports(input, { arch });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch, audit: false });
			expect(result.code).toContain("index out of range");
		}
	});
});

// `set` carries the same compile-time constraint as `at`, so a cross-module
// call with a runtime index can never discharge it ("Parameter constraint
// cannot be verified: i" — the allmark port had to emulate writes with
// pop+push). `set_or_panic` is the runtime-checked escape hatch, mirroring
// `at_or_panic` for writes.

describe("List set_or_panic", () => {
	test("set_or_panic with a runtime index writes in-bounds", async () => {
		const input = `
var List<int> xs = List<int>()
xs.push(10)
xs.push(20)
xs.push(30)
var int i = 0
i += 1
xs.set_or_panic(i, 99)
Console.write("\\{xs.at_or(0, -1)} \\{xs.at_or(1, -1)} \\{xs.at_or(2, -1)}")
`;
		await build_and_check_output(input, "list_set_or_panic_hit", "10 99 30");
	});

	test("set_or_panic with owned string elements", async () => {
		const input = `
var List<string> xs = List<string>()
xs.push("a")
xs.push("b")
var int i = 0
i += 1
xs.set_or_panic(i, "z")
Console.write("\\{xs.at_or(0, "q")}\\{xs.at_or(1, "q")}\\{xs.at_or(2, "q")}")
`;
		await build_and_check_output(input, "list_set_or_panic_string", "azq");
	});

	test("set_or_panic out-of-bounds emits the trap", () => {
		const input = `
var List<int> xs = List<int>()
xs.push(7)
var int i = 0
i += 5
xs.set_or_panic(i, 0)
Console.write("unreachable")
`;
		for (const arch of ["aarch64", "c"] as const) {
			const parsed = parse_with_imports(input, { arch });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch, audit: false });
			expect(result.code).toContain("index out of range");
		}
	});
});

// Array.at_or / at_or_panic were the first Array methods with Nomen-level
// bodies (every other member is a raw #arch body) — they drove the receiver
// fixes that made those work: C non-heap receivers are wrapped in a
// `struct Array_<T>` header temp at the call site, and aarch64 method bodies
// read self.length at [self - 8], the first-element convention the call
// sites already pass. See PERF_RESPONSE.md "The `_or` accessor family".

describe("Array at_or / at_or_panic", () => {
	test("at_or on a stack array", async () => {
		const input = `
var arr = Array(10, 20, 30)
Console.write("\\{arr.at_or(0, -1)} \\{arr.at_or(2, -1)} \\{arr.at_or(3, -7)} \\{arr.at_or(-1, -9)}")
`;
		await build_and_check_output(input, "array_at_or_stack", "10 30 -7 -9");
	});

	test("at_or on a heap array", async () => {
		const input = `
var Array<int> arr = Array.with(5, 3)
Console.write("\\{arr.at_or(0, -1)} \\{arr.at_or(2, -1)} \\{arr.at_or(3, -7)}")
`;
		await build_and_check_output(input, "array_at_or_heap", "5 5 -7");
	});

	test("at_or on a heap array from a literal", async () => {
		const input = `
var Array<int> arr = [7, 8, 9]
Console.write("\\{arr.at_or(1, -1)} \\{arr.at_or(9, -7)}")
`;
		await build_and_check_output(input, "array_at_or_heap_literal", "8 -7");
	});

	test("at_or with string elements", async () => {
		const input = `
var arr = Array("a", "b", "c")
Console.write("\\{arr.at_or(1, "z")}\\{arr.at_or(9, "z")}")
`;
		await build_and_check_output(input, "array_at_or_string", "bz");
	});

	test("at_or on a variadic receiver", async () => {
		const input = `
func pick = (...int xs) {
	Console.write("\\{xs.at_or(0, -1)} \\{xs.at_or(9, -5)}")
}
pick(4, 5, 6)
`;
		await build_and_check_output(input, "array_at_or_variadic", "4 -5");
	});

	test("at_or_panic in-bounds returns the element", async () => {
		const input = `
var arr = Array(10, 20, 30)
Console.write("\\{arr.at_or_panic(1)}")
`;
		await build_and_check_output(input, "array_at_or_panic_hit", "20");
	});

	test("at_or_panic out-of-bounds emits the trap", () => {
		const input = `
var arr = Array(10, 20, 30)
var int i = 0
i += 5
Console.write("\\{arr.at_or_panic(i)}")
`;
		for (const arch of ["aarch64", "c"] as const) {
			const parsed = parse_with_imports(input, { arch });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch, audit: false });
			expect(result.code).toContain("index out of range");
		}
	});
});

describe("string at_or / at_or_panic", () => {
	test("at_or in-bounds and out-of-bounds", async () => {
		const input = `
var string s = "abc"
Console.write("\\{s.at_or(1, '-')}\\{s.at_or(3, '!')}")
`;
		await build_and_check_output(input, "string_at_or", "b!");
	});

	test("at_or_panic in-bounds returns the char", async () => {
		const input = `
var string s = "abc"
Console.write("\\{s.at_or_panic(2)}")
`;
		await build_and_check_output(input, "string_at_or_panic_hit", "c");
	});

	test("at_or_panic out-of-bounds emits the trap", () => {
		const input = `
var string s = "abc"
var int i = 0
i += 4
Console.write("\\{s.at_or_panic(i)}")
`;
		for (const arch of ["aarch64", "c"] as const) {
			const parsed = parse_with_imports(input, { arch });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch, audit: false });
			expect(result.code).toContain("index out of range");
		}
	});
});

describe("LinkedList at_or / at_or_panic", () => {
	test("at_or in-bounds and out-of-bounds", async () => {
		const input = `
var LinkedList<int> xs = LinkedList<int>()
xs.add(1)
xs.add(2)
Console.write("\\{xs.at_or(1, 0)} \\{xs.at_or(9, -1)}")
`;
		await build_and_check_output(input, "linked_list_at_or", "2 -1");
	});

	test("at_or_panic in-bounds returns the element", async () => {
		const input = `
var LinkedList<int> xs = LinkedList<int>()
xs.add(5)
Console.write("\\{xs.at_or_panic(0)}")
`;
		await build_and_check_output(input, "linked_list_at_or_panic_hit", "5");
	});
});

describe("Map get_or_panic", () => {
	test("get_or_panic returns the value for an existing key", async () => {
		const input = `
var Map<int, int> m = Map<int, int>()
m.set(3, 30)
Console.write("\\{m.get_or_panic(3)}")
`;
		await build_and_check_output(input, "map_get_or_panic_hit", "30");
	});

	test("get_or_panic on an existing key with value 0 is unambiguous", async () => {
		const input = `
var Map<int, int> m = Map<int, int>()
m.set(1, 0)
Console.write("\\{m.get_or_panic(1)}")
`;
		await build_and_check_output(input, "map_get_or_panic_zero", "0");
	});

	test("get_or_panic missing key emits the trap", () => {
		const input = `
var Map<int, int> m = Map<int, int>()
m.set(3, 30)
Console.write("\\{m.get_or_panic(4)}")
`;
		for (const arch of ["aarch64", "c"] as const) {
			const parsed = parse_with_imports(input, { arch });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch, audit: false });
			expect(result.code).toContain("key not found");
		}
	});
});

describe("Set get_or / get_or_panic", () => {
	test("get_or returns the stored value for a member", async () => {
		const input = `
var Set<int> s = Set<int>()
s.add(11)
Console.write("\\{s.get_or(11, 0)} \\{s.get_or(99, -1)}")
`;
		await build_and_check_output(input, "set_get_or", "11 -1");
	});

	test("get_or_panic in-bounds returns the member", async () => {
		const input = `
var Set<int> s = Set<int>()
s.add(11)
Console.write("\\{s.get_or_panic(11)}")
`;
		await build_and_check_output(input, "set_get_or_panic_hit", "11");
	});

	test("get_or_panic missing member emits the trap", () => {
		const input = `
var Set<int> s = Set<int>()
s.add(11)
Console.write("\\{s.get_or_panic(12)}")
`;
		for (const arch of ["aarch64", "c"] as const) {
			const parsed = parse_with_imports(input, { arch });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch, audit: false });
			expect(result.code).toContain("value not found in set");
		}
	});
});

// On a NESTED array the element is a row: the library mono only sees the
// innermost element, so `at_or` / `at_or_panic` lower inline (a bounds
// check around `.at(i)`), typed as the row.
describe("nested array at_or / at_or_panic", () => {
	test("rows, fallback rows, and deeper levels", async () => {
		const input = `
mv struct Rec {
	mv string name
}
const w = [["ab", "cd"], ["ef"]]
const row = w.at_or_panic(1)
Console.write_line("\\{row.length} " + row.at_or(0, "?"))
Console.write_line("\\{w.at_or_panic(0).length} \\{w.at_or(5, ["x", "y", "z"]).length}")
const n = [[5, 6], [7]]
const fb = [1, 2, 3, 4]
var i = 1
Console.write_line("\\{n.at_or(i, [1]).length} \\{n.at_or(i + 1, fb).length} \\{n.at_or(-1, [9]).at_or(0, 0)}")
const t = [[[1, 2], [3]], [[4]]]
Console.write_line("\\{t.at_or_panic(0).length} \\{t.at(1).at_or_panic(0).length} \\{t.at_or_panic(1).at_or_panic(0).at_or(0, 0)}")
const r = [[Rec("a"), Rec("b")], [Rec("c")]]
Console.write_line(r.at_or_panic(1).at_or_panic(0).name)
`;
		await build_and_check_output(input, "nested_at_or", "1 ef\n2 3\n1 4 9\n2 1 4\nc\n", false, {
			audit: true,
			js: true,
		});
	});

	test("row bindings of string and mv-struct rows", async () => {
		const input = `
mv struct Rec {
	mv string name
}
const r = [[Rec("a"), Rec("b")], [Rec("c")]]
var i = 1
const row = r.at_or_panic(i)
Console.write_line(row.at_or_panic(0).name + r.at_or_panic(0).at_or_panic(1).name)
const w = [["ab", "cd"], ["ef"]]
const wr = w.at_or(i + 4, ["x", "y", "z"])
Console.write_line("\\{wr.length} " + wr.at_or(2, "?"))
`;
		await build_and_check_output(input, "nested_at_or_bindings", "cb\n3 z\n", false, {
			audit: true,
			js: true,
		});
	});

	test("at_or_panic out of range panics", async () => {
		const input = `
const n = [[5, 6], [7]]
var i = 1
i += 1
Console.write_line("\\{n.at_or_panic(i).length}")
`;
		await expect(build_and_check_output(input, "nested_at_or_panic", "")).rejects.toThrow(
			"index out of range",
		);
	});

	test("a fallback that is not a row is rejected", () => {
		const input = `
const n = [[5, 6], [7]]
Console.write_line("\\{n.at_or(0, 1).length}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.map((e) => e.message)).toContain(
			"Type mismatch in param: int (expected Array<int>)",
		);
	});
});
