import { expect, describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("oob_buffer_access");

// Buffer bounds checking: load_int/store_int have an `i >= 0 && i < self.cap`
// constraint. The compiler verifies this at compile time via flow analysis
// (e.g. cap tracked from grow_int, alias tracking for `var int c = buf.get_cap()`,
// post-loop bounds). There is no runtime clamp — out-of-bounds access is a
// compile error when provable.

describe("buffer bounds checking", () => {
	test("negative constant index is caught at compile time", () => {
		const input = `
var Buffer<int> buf = Buffer<int>()
buf.grow_int(4)
buf.store_int(0, 111)
var int neg = buf.load_int(-1)
Console.write("\\{neg}\\n")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("constraint");
	});

	test("index past capacity is caught at compile time", () => {
		const input = `
var Buffer<int> buf = Buffer<int>()
buf.grow_int(4)
buf.store_int(0, 111)
var int past = buf.load_int(100)
Console.write("past=\\{past}\\n")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("constraint");
	});

	test("write past capacity is caught at compile time", () => {
		const input = `
var Buffer<int> buf = Buffer<int>()
buf.grow_int(2)
buf.store_int(0, 11)
buf.store_int(1, 22)
buf.store_int(5, 999)
Console.write("\\{buf.load_int(0)}\\n")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("constraint");
	});

	batch.test(
		"verifiable in-bounds access compiles clean",
		`
var Buffer<int> buf = Buffer<int>()
buf.grow_int(4)
buf.store_int(0, 111)
buf.store_int(1, 222)
buf.store_int(2, 333)
buf.store_int(3, 444)
var int a = buf.load_int(0)
var int b = buf.load_int(3)
Console.write("\\{a} \\{b}\\n")
`,
		"oob_in_bounds",
		"111 444\n",
	);

	batch.test(
		"runtime index inside `if i < cap` verifies",
		`
var Buffer<int> buf = Buffer<int>()
buf.grow_int(4)
buf.store_int(0, 10)
buf.store_int(1, 20)
buf.store_int(2, 30)
buf.store_int(3, 40)
var int i = 0
var int sum = 0
while i < buf.cap {
	sum = sum + buf.load_int(i)
	i = i + 1
}
Console.write("\\{sum}\\n")
`,
		"oob_runtime_bounded",
		"100\n",
	);
});

// Buffer OOB gap: previously the verifier silently allowed unverifiable
// `Buffer.load_int`/`store_int` index constraints (the `silent_core` carve-out
// in check_function_call.ts). The `cap` field on Buffer is a normal `pub`
// property, so user code can — and must — guard runtime indices with
// `if i < buf.cap` (or a hoisted loop bound). These tests pin the
// requirement: an index whose bound against `buf.cap` cannot be proven is
// now a compile error, not a silent trust-me.
describe("unverifiable buffer index is rejected (no silent_core carve-out)", () => {
	test("load_int(slot_count) where slot_count == cap is rejected", () => {
		const input = `
var int slot_count = 10
var Buffer<int> flags = Buffer<int>()
flags.alloc_int(slot_count)
var int x = flags.load_int(slot_count)
Console.write("\\{x}\\n")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("constraint");
	});

	test("while i <= slot_count lets i reach cap (off-by-one) is rejected", () => {
		const input = `
var int slot_count = 10
var Buffer<int> flags = Buffer<int>()
flags.alloc_int(slot_count)
var int i = 0
var int sum = 0
while i <= slot_count {
	sum = sum + flags.load_int(i)
	i = i + 1
}
Console.write("\\{sum}\\n")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.some((e) => e.message.includes("constraint"))).toBe(true);
	});

	test("for i of 0 .. n with n > cap is rejected (needs a guard)", () => {
		// `n` is a runtime value unrelated to the buffer's allocation, so the
		// verifier cannot prove `i < flags.cap` for `i` drawn from `0 .. n`.
		// The programmer must guard: `if n <= flags.cap { for i of 0 .. n { ... } }`.
		const input = `
var Buffer<int> flags = Buffer<int>()
flags.alloc_int(10)
var int n = 100
for i of 0 .. n {
	Console.write("\\{flags.load_int(i)}")
}
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.some((e) => e.message.includes("constraint"))).toBe(true);
	});

	test("nsieve-style loop with slot derived from a runtime n is rejected", () => {
		// The slot index `i >> 6` is not provably < flags.cap when `n` is
		// a runtime value unrelated to the buffer's allocation. The
		// programmer must hoist a guard: `if (n - 1) >> 6 < flags.cap { ... }`.
		const input = `
var int slot_count = 10
var Buffer<int> flags = Buffer<int>()
flags.alloc_int(slot_count)
var int n = 100
var int i = 3
while i < n {
	var int slot = i >> 6
	if (flags.load_int(slot) & 1) == 0 {
		Console.write("x")
	}
	i = i + 2
}
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.some((e) => e.message.includes("constraint"))).toBe(true);
	});

	test("runtime index guarded by `if i < buf.cap` is accepted", () => {
		const input = `
var int slot_count = 10
var Buffer<int> flags = Buffer<int>()
flags.alloc_int(slot_count)
var int i = 0
while i < 100 {
	if i < flags.cap {
		Console.write("\\{flags.load_int(i)}")
	}
	i = i + 1
}
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});

	test("runtime upper bound hoisted once outside the loop is accepted", () => {
		// Hoisting the guard outside the loop is the performant escape
		// hatch: check the loop's upper bound against `flags.cap` once,
		// then the inner loop's load_int is provably in bounds because
		// `i < n` and `n <= flags.cap` together imply `i < flags.cap`.
		const input = `
var int slot_count = 10
var Buffer<int> flags = Buffer<int>()
flags.alloc_int(slot_count)
var int n = 8
if n <= flags.cap {
	var int i = 0
	while i < n {
		Console.write("\\{flags.load_int(i)}")
		i = i + 1
	}
}
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});

	// A loop that re-allocates the buffer to the same size on every path
	// keeps its capacity: the value holds on entry and at the body's end.
	test("capacity re-established by the loop body survives the loop", () => {
		const input = `
var buf = Buffer<uint64>()
buf.alloc_int(8)
var i = 0
while i < 4; i += 1 {
	if i == 2 {
		buf = Buffer<uint64>()
		buf.alloc_int(8)
	}
}
Console.write("\\{buf.load_int(7)}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});

	test("capacity is forgotten when a loop path leaves it unknown", () => {
		const cases = [
			// a size read from a var the loop changes
			`var n = 8
while i < 4; i += 1 {
	buf = Buffer<uint64>()
	buf.alloc_int(n)
	n = 2
}`,
			// a path that skips the re-allocation
			`while i < 4; i += 1 {
	buf = Buffer<uint64>()
	if i == 2 {
		continue
	}
	buf.alloc_int(8)
}`,
			// a different size
			`while i < 4; i += 1 {
	buf.alloc_int(4)
}`,
		];
		for (const loop of cases) {
			const parsed = parse_with_imports(`
var buf = Buffer<uint64>()
buf.alloc_int(8)
var i = 0
${loop}
Console.write("\\{buf.load_int(7)}")
`);
			expect(parsed.errors.map((e) => e.message.split("\n")[0])).toEqual([
				"Parameter constraint cannot be verified: i",
			]);
		}
	});
});
