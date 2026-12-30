import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { ColdPanics } from "../src/build_aarch64/asm_cold_panics";
import { keep_leaf_slots_in_registers } from "../src/build_aarch64/asm_leaf_param_regs";
import { value_reuse_lines } from "../src/build_aarch64/asm_value_reuse";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("checked_reads");

/** A function's lines between its frame record's push and its `ret`. */
function reuse(body: string[]): string[] {
	return value_reuse_lines(["f:", ...body, "ret"])
		.slice(1, -1)
		.filter((l) => l !== "");
}

test("a load and a check the path already made go", () => {
	const out = reuse([
		"cmp x5, #20",
		"b.hs L9",
		"ldr x3, [x4, x5, lsl #3]",
		"cmp x3, x6",
		"b.le L2",
		"cmp x5, #20",
		"b.hs L9",
		"ldr x6, [x4, x5, lsl #3]",
		"L2:",
		"mov x0, x6",
		"b L10",
		"L9:",
		"mov x0, #1",
		"L10:",
	]);
	expect(out.filter((l) => l.startsWith("ldr"))).toHaveLength(1);
	expect(out.filter((l) => l === "b.hs L9")).toHaveLength(1);
	expect(out).toContain("mov x6, x3");
});

test("a store, a changed index and a second way in each keep the load", () => {
	const loads = (between: string[]): number =>
		reuse([
			"ldr x3, [x4, x5, lsl #3]",
			"cbz x3, L2",
			...between,
			"ldr x6, [x4, x5, lsl #3]",
			"add x0, x3, x6",
			"L2:",
		]).filter((l) => l.startsWith("ldr")).length;
	expect(loads([])).toBe(1);
	expect(loads(["str x7, [x8]"])).toBe(2);
	expect(loads(["add x5, x5, #1"])).toBe(2);
	expect(loads(["bl g"])).toBe(2);
	expect(loads(["cbz x7, L3", "str x7, [x8]", "L3:"])).toBe(2);
});

test("a check with another bound or another index stays", () => {
	const checks = (second: string[]): number =>
		reuse([
			"ldr x3, [x4, x5, lsl #3]",
			"cmp x5, #20",
			"b.hs L9",
			...second,
			"b.hs L9",
			"ldr x0, [x4, x5, lsl #3]",
			"L9:",
		]).filter((l) => l === "b.hs L9").length;
	expect(checks(["cmp x5, #20"])).toBe(1);
	expect(checks(["cmp x5, #19"])).toBe(2);
	expect(checks(["sub x5, x5, #1", "cmp x5, #20"])).toBe(2);
});

test("a signed two-sided check the path already made goes", () => {
	const kept = (between: string[], second: string[]): string[] =>
		reuse([
			"cmp x5, #0",
			"b.lt L9",
			"cmp x5, x6",
			"b.ge L9",
			"ldr x3, [x4, x5, lsl #3]",
			...between,
			...second,
			"ldr x0, [x7, x5, lsl #3]",
			"add x0, x0, x3",
			"b L10",
			"L9:",
			"mov x0, #1",
			"L10:",
		]).filter((l) => l.startsWith("b."));
	const again = ["cmp x5, #0", "b.lt L9", "cmp x5, x6", "b.ge L9"];
	expect(kept([], again)).toHaveLength(2);
	// 0 <= x5 < x6 answers the unsigned form too, and the swapped one.
	expect(kept([], ["cmp x5, x6", "b.hs L9"])).toHaveLength(2);
	expect(kept([], ["cmp x6, x5", "b.le L9"])).toHaveLength(2);
	// Not the opposite test, another bound, or an index that moved.
	expect(kept([], ["cmp x5, x6", "b.lt L9"])).toHaveLength(3);
	expect(kept([], ["cmp x5, x8", "b.ge L9"])).toHaveLength(3);
	expect(kept(["sub x5, x5, #1"], again)).toHaveLength(4);
	// Both ways round an `if` have made the test; it stays when one moved x5.
	expect(kept(["cbz x3, L3", "str x3, [x8]", "L3:"], again)).toHaveLength(2);
	expect(kept(["cbz x3, L3", "sub x5, x5, #1", "L3:"], again)).toHaveLength(4);
});

test("a test made on one way in, or before a loop, stays", () => {
	const one_way = reuse([
		"ldr x3, [x4]",
		"cbz x3, L3",
		"cmp x5, x6",
		"b.ge L9",
		"L3:",
		"cmp x5, x6",
		"b.ge L9",
		"ldr x0, [x4, x5, lsl #3]",
		"L9:",
	]);
	expect(one_way.filter((l) => l === "b.ge L9")).toHaveLength(2);
	const loop = reuse([
		"cmp x5, x6",
		"b.ge L9",
		"L3:",
		"ldr x3, [x4, x5, lsl #3]",
		"add x5, x5, #1",
		"cmp x5, x6",
		"b.lt L3",
		"L9:",
	]);
	expect(loop.filter((l) => l.startsWith("b."))).toHaveLength(2);
});

test("panics wait past the end of their function, one for each message", () => {
	const panic = (name: string): string[] => [
		"mov x0, #2",
		`adr x1, ${name}`,
		"mov x2, #19",
		"mov x16, #4",
		"svc #0x80",
		"mov x0, #1",
		"mov x16, #1",
		"svc #0x80",
	];
	const input = [
		"f:",
		...["cmp x1, #4", "b.lo .La", ...panic("_str_one"), ".La:"],
		...["cmp x2, #4", "b.lo .Lb", ...panic("_str_one"), ".Lb:"],
		...["cmp x3, #4", "b.lo .Lc", ...panic("_str_two"), ".Lc:"],
		"mov x0, x1",
		"ret",
	];
	const panics = new ColdPanics();
	const park = (lines: string[]) => panics.park(lines);
	const restore = (lines: string[]) => panics.restore(lines);
	const parked = park(input);
	expect(parked.slice(0, parked.indexOf("ret")).filter((l) => /^b\.|svc/.test(l))).toEqual([
		"b.hs .Lpanic_0",
		"b.hs .Lpanic_0",
		"b.hs .Lpanic_1",
	]);
	const out = panics.restore(parked);
	expect(out.filter((l) => l === "svc #0x80")).toHaveLength(4);
	expect(out.indexOf("ret")).toBeLessThan(out.indexOf("svc #0x80"));
});

test("a panic both sides of a check reach moves in the second round", () => {
	const input = [
		"f:",
		"cmp x1, #0",
		"b.lt .Lp",
		"cmp x1, x2",
		"b.lt .La",
		".Lp:",
		"mov x0, #2",
		"adr x1, _str_one",
		"mov x2, #19",
		"mov x16, #4",
		"svc #0x80",
		"mov x0, #1",
		"mov x16, #1",
		"svc #0x80",
		".La:",
		"mov x0, x1",
		"ret",
	];
	const panics = new ColdPanics();
	expect(panics.park(input)).toEqual(input);
	const parked = panics.park_labelled(input);
	expect(parked.slice(0, parked.indexOf("ret")).filter((l) => /^b\.|svc/.test(l))).toEqual([
		"b.lt .Lpanic_0",
		"b.ge .Lpanic_0",
	]);
	const out = panics.restore(parked);
	expect(out.filter((l) => l === "svc #0x80")).toHaveLength(2);
	expect(out.indexOf("ret")).toBeLessThan(out.indexOf("svc #0x80"));
});

test("a slot a frame pointer can reach stays in the frame", () => {
	const slot = (table: number): boolean =>
		keep_leaf_slots_in_registers(
			[
				"f:",
				"stp x29, x30, [sp, #-16]!",
				"sub sp, sp, #64",
				"mov x29, sp",
				"str x0, [x29, #16]",
				`add x9, x29, #${table}`,
				"L1:",
				"str x3, [x9, x4, lsl #3]",
				"ldr x0, [x29, #16]",
				"cmp x3, x0",
				"b.lt L1",
				"add sp, sp, #64",
				"ldp x29, x30, [sp], #16",
				"ret",
			].join("\n"),
		).includes("ldr x0, [x29, #16]");
	expect(slot(32)).toBe(false);
	expect(slot(24)).toBe(true); // the header word is at 16
	expect(slot(8)).toBe(true);
});

test("a checked read is one compare and a load, with no call", () => {
	const parsed = parse_raw(
		`import System

func f = (string s, int i, out int) {
	var int[9] t
	return t.at_or_panic(i) + s.char_code_at_or_panic(i)
}
pub func main = () { Console.write_line("\\{f("abc", 1)}") }`,
		{ arch: "aarch64" },
	);
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "aarch64", audit: false, optimize: true }).code;
	const at = code.search(/^(?:__nm_)?f:$/m);
	expect(at).toBeGreaterThanOrEqual(0);
	const body = code.slice(at, code.indexOf("\nret", at));
	expect(body).not.toMatch(/\bbl\b/);
	expect(body.match(/^cmp /gm)).toHaveLength(2);
});

batch.test(
	"checked reads of tables, lists and strings",
	`import System

struct Cells {
	var int[6] cells = [1, 2, 3, 4, 5, 6]
	var int16[3] small = [-1, 2, -3]
}

func pick = (int[] xs, int i, out int) {
	return xs.at_or_panic(i)
}

func pick_heap = (Array<int> xs, int i, out int) {
	return xs.at_or_panic(i)
}

func pick_all = (int i, ...int xs, out int) {
	return xs.at_or_panic(i)
}

func bump = (ref int[4] xs, int i, out int) {
	if i >= 0 && i < xs.length {
		xs.set(i, xs.at_or_panic(i) + 10)
	}
	return xs.at_or_panic(i)
}

func cell = (Cells g, int i, out int) {
	return g.cells.at_or_panic(i) + g.small.at_or_panic(i / 2)
}

func least = (int[] xs, out int) {
	var best = 1000
	var i = 0
	while i < xs.length; i += 1 {
		if xs.at_or_panic(i) + 1 < best {
			best = xs.at_or_panic(i) + 1
		}
	}
	return best
}

func climbs = (string s, out int) {
	var total = 0
	var i = 1
	while i < s.length; i += 1 {
		if s.char_code_at_or_panic(i) > s.char_code_at_or_panic(i - 1) {
			total += s.char_code_at_or_panic(i) - s.char_code_at_or_panic(i - 1)
		}
	}
	return total
}

// The store between the two reads changes what the second one gives.
func reread = (int i, out int) {
	var int[20] t
	var sum = 0
	if i >= 0 && i < t.length - 1 {
		sum = t.at_or_panic(i)
		t.set(i, 7)
		t.set(i + 1, 5)
		sum = sum * 100 + t.at_or_panic(i) * 10 + t.at_or_panic(i + 1)
	}
	return sum
}

// Every slot of a table starts at zero, whatever its length.
func cleared = (int seed, out int) {
	var int[17] a
	var int[31] b
	var int[64] c
	var sum = seed
	for i of 0..17 { sum += a.at_or_panic(i) }
	for i of 0..31 { sum += b.at_or_panic(i) }
	for i of 0..64 { sum += c.at_or_panic(i) }
	for i of 0..17 { a.set(i, 9) }
	for i of 0..31 { b.set(i, 9) }
	for i of 0..64 { c.set(i, 9) }
	return sum + a.at_or_panic(16) + b.at_or_panic(30) + c.at_or_panic(63)
}

pub func main = () {
	const int8[4] tiny = [-1, 2, -128, 127]
	const uint8[2] bytes = [200, 255]
	const int32[2] mid = [-70000, 70000]
	const float[2] reals = [1.5, -2.5]
	const bool[2] flags = [true, false]
	const k = "abc".length
	Console.write_line("\\{tiny.at_or_panic(0) as int} \\{tiny.at_or_panic(k - 1) as int} \\{bytes.at_or_panic(1) as int} \\{mid.at_or_panic(0) as int}")
	Console.write_line("\\{reals.at_or_panic(1)} \\{flags.at_or_panic(0)}")
	const list = [10, 20, 30]
	Console.write_line("\\{pick(list, 2)} \\{pick_heap(Array.with(5, 8), 4)} \\{pick_all(1, 6, 7, 8)}")
	var int[4] four = [1, 2, 3, 4]
	Console.write_line("\\{bump(ref four, 3)} \\{four.at_or_panic(3)} \\{cell(Cells(), 5)}")
	Console.write_line("\\{least([5, 3, 9])} \\{climbs("acbzz!~")} \\{reread(3)} \\{cleared(2)} \\{cleared(3)}")
}
`,
	"checked_read_values",
	"-1 -128 255 -70000\n-2.5 true\n30 5 7\n14 14 3\n4 119 75 29 30\n",
	{ raw: true, js: true },
);

batch.test(
	"small negative ints keep their sign out of an array",
	`import System

struct Small {
	var int8[3] a = [-1, 2, -3]
	var int8 one = -5
}

func views = (view int16 xs, out int) {
	if xs.length > 1 {
		return xs.at(1) + 6
	}
	return 0
}

func param = (int32[3] xs, out int) {
	const int n = xs.at(1)
	return n + 6
}

pub func main = () {
	const int8[3] a = [-1, 2, -3]
	const int16[3] b = [-1, 2, -3]
	const int32[3] c = [-1, -3, 2]
	const int64[2] w = [-1, -3]
	const int8 m = -3
	const h = Array.with(m, 3)
	const int32 m2 = -3
	const hc = Array.with(m2, 3)
	var sum = 0
	for x of a { sum += x }
	for x of b { sum += x }
	for x of c { sum += x }
	for x of h { sum += x }
	for x of hc { sum += x }
	const int first = a.first()
	const int last = b.at_end()
	const int ho = if hc.length > 1 -> hc.at(1) else -> 0
	const int hp = hc.at_or_panic(1)
	const int hq = h.at_or_panic(1)
	const g = Small()
	const int f = g.one
	const int fa = g.a.at(2)
	const neg = if a.at(2) < 0 -> 1 else -> 0
	const lt = if c.at(1) < b.at(1) -> 1 else -> 0
	Console.write_line("\\{sum} \\{first} \\{last} \\{ho} \\{hp} \\{hq} \\{f} \\{fa} \\{neg} \\{lt} \\{param(c)} \\{w.at(1)}")
	const nested = [[m, m], [m, m]]
	const int n = nested.at(1).at(0)
	Console.write_line("\\{n} \\{c.at(1) * 2} \\{a.at(2) + a.at(0)} \\{c.at(1) / 2}")
}
`,
	"checked_read_signs",
	"-24 -1 -3 -3 -3 -3 -5 -3 1 1 3 -3\n-3 -6 -4 -1\n",
	{ raw: true, js: true },
);

for (const [name, read] of [
	["a table, below", "t.at_or_panic(n - 4)"],
	["a table, above", "t.at_or_panic(n + 1)"],
	["a list, above", "Array.with(1, 4).at_or_panic(n + 1)"],
	["a string, below", "s.char_code_at_or_panic(n - 4)"],
	["a string, above", "s.char_code_at_or_panic(n)"],
]) {
	test(`a checked read panics out of range: ${name}`, async () => {
		const input = `
var int[4] t
const s = "abc"
const n = s.length
Console.write_line("\\{t.at_or_panic(n)}\\{${read}}")
`;
		const file = `checked_read_panic_${name.replace(/\W+/g, "_")}`;
		await expect(build_and_check_output(input, file, "")).rejects.toThrow("index out of range");
	});
}
