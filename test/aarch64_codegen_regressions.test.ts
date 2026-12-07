import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_fp_slot_promotion_enabled } from "../src/build_aarch64/asm_fp_dce";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports, { parse_raw } from "./parse_with_imports";

describe("asm_validator_adrp", () => {
	/**
	 * asm validator vs the backend's own adrp/@PAGE vtable loads (pre-existing):
	 * any build that defines a trait-conforming struct emits the vtable pointer
	 * install in its init:
	 *
	 *   adrp x9, _<T>_traits@PAGE
	 *   add  x9, x9, _<T>_traits@PAGEOFF
	 *
	 * The validator's mnemonic table knew neither `adrp` nor the `@PAGE`/
	 * `@PAGEOFF` relocation operand forms, so `build(..., { arch: "aarch64" })`
	 * returned asm errors for perfectly valid code (clang assembles it fine).
	 */

	const SRC = `
import System

trait Area {
	func area = (self, out float)
}

struct Circle : Area {
	var float r
	func area = (self, out float) {
		return 3.0 * self.r * self.r
	}
}

pub func main = () {
	var Circle c = Circle(2.0)
	Console.write("\\{c.area()}\\n")
}
`;

	describe("asm validator accepts the backend's adrp/@PAGEOFF vtable loads", () => {
		test("trait-conforming struct builds with no asm errors", () => {
			const parsed = parse_raw(SRC, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			// The vtable install really is in the output (the shape we validate).
			expect(result.code).toContain("adrp x9, _Circle_traits@PAGE");
			expect(result.code).toContain("add x9, x9, _Circle_traits@PAGEOFF");
		});
	});
});

describe("slot_ptr_splice", () => {
	// The element-borrow slot accessors (`Buffer.slot_ptr`,
	// `StableList.slot_ptr_tail`) are raw-asm-only methods. The auto-inliner
	// now admits a raw-only body that makes no call and touches no frame or
	// callee-saved register besides x19 (scan_inline_candidates.ts,
	// is_spliceable_raw_body), and a `ptr T` return is an address in x0, not a
	// struct sret — so `StableList.slot_ptr` (which calls both) splices too.
	// The standalone symbols stay: in-place stores still `bl` them by name.

	test("JsonTree node accessors splice their slot pointers", () => {
		const parsed = parse_with_imports(
			`
var tree = JsonTree()
const r = Json.parse("{ \\"a\\": [1, 2, 3] }", ref tree)
Console.write("\\{r}")
`,
			{ arch: "aarch64" },
		);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64", optimize: true });
		expect(result.errors ?? []).toEqual([]);
		expect(result.code).not.toContain("bl StableList_JsonNode_slot_ptr");
		expect(result.code).not.toContain("bl Buffer_JsonNode_slot_ptr");
		expect(result.code).not.toContain("bl StableList_JsonNode_slot_ptr_tail");
	});

	test("behavioral: borrows past the first slab write through (both backends)", async () => {
		// 600 elements: the first 256 live in the items buffer, the rest in
		// directory chunks (slot_ptr_tail's sdiv/msub arithmetic).
		const input = `
struct Cell {
	var int value
	var int hits
}

var cells = StableList<Cell>()
var i = 0
while i < 600; i += 1 {
	cells.push(Cell(i, 0))
}
var k = 0
while k < 1800; k += 1 {
	const j = (k * 7) % 600
	if j >= 0 && j < cells.length {
		ref c = cells.at(j)
		c.hits += 1
		c.value += j
	}
}
var total = 0
var hits = 0
var last = 0
var mid = 0
for m of 0 .. cells.length {
	ref c = cells.at(m)
	total += c.value
	hits += c.hits
	if m == 599 {
		last = c.value
	}
	if m == 300 {
		mid = c.hits
	}
}
Console.write("\\{total} \\{hits} \\{last} \\{mid}")
`;
		await build_and_check_output(input, "slot_ptr_splice", "718800 1800 2396 3");
	});
});

describe("method_struct_param_spill", () => {
	// On aarch64 a method parks `self` and its first three struct params in
	// callee-saved registers. A further struct param used to get no home at all
	// (it resolved as a global symbol and failed to link); it now spills its
	// pointer to a stack slot, as a free function's does.
	test("a method's fifth struct param spills to the stack", async () => {
		await build_and_check_output(
			`import System

struct P {
	var int v
}

struct Acc {
	var int base

	pub func sum = (self, P a, P b, P c, P d, P e, out int) {
		return self.base + a.v + b.v + c.v + d.v + e.v
	}

	pub func bump = (self, P a, P b, P c, ref P d) {
		d.v = self.base + a.v + b.v + c.v + d.v
	}
}

pub func main = () {
	const acc = Acc(100)
	var d = P(4)
	acc.bump(P(1), P(2), P(3), ref d)
	Console.write_line("\\{acc.sum(P(1), P(2), P(3), P(4), P(5))} \\{d.v}")
}
`,
			"method_struct_param_spill",
			"115 110\n",
			true,
			{ js: true, audit: true },
		);
	});
});

describe("param_loop_promotion", () => {
	/**
	 * Param-type-aware loop promotion: a loop candidate with NO scoped
	 * declaration and NO body-declare record (i.e. a parameter) used to resolve
	 * to `type_name: ""` — the ""→int default legitimately promoted int params
	 * (`while i < n`) but also claimed X-REGISTERS for FLOAT params
	 * (mandelbrot's `mbrot` claimed x25/x26 for cr/ci through the int branch).
	 * The prologue now records param types (`status.function_param_types`) and
	 * promote_loop_locals routes known floats to the float pool; a known
	 * non-scalar param is skipped entirely.
	 */

	function compile(source: string): string {
		const parsed = parse_raw(source, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		return result.code;
	}

	const FLOAT_PARAM_SHAPE = `
import System

func mbrot = (float cr, float ci, out int) {
	var zr = 0.0
	var zi = 0.0
	var i = 0
	while i < 5; i += 1 {
		zi = (zr + zr) * zi + ci
		zr = zr * zr + cr
	}
	if zr * zr + zi * zi > 4.0 {
		return 0
	}
	return 1
}
pub func main = () {
	var inside = 0
	var k = 0
	while k < 4; k += 1 {
		inside = inside + mbrot(k as float * 0.5, k as float * 0.5)
	}
	Console.write("\\{inside}\\n")
}
`;

	test("float params promote into the float pool, not the int pool", () => {
		// The late FP slot promotion would move these slots into registers
		// too; the allocator's own choice is what this pins.
		set_fp_slot_promotion_enabled(false);
		let code: string;
		try {
			code = compile(FLOAT_PARAM_SHAPE);
		} finally {
			set_fp_slot_promotion_enabled(true);
		}
		const fn = code.slice(code.indexOf("\nmbrot:"), code.indexOf("\n_main:"));
		// cr (slot #0) and ci (slot #8) must be claimed by the FLOAT pool: their
		// loop-entry cache fills are FP loads into claimed d-registers.
		expect(fn).toMatch(/ldr d\d+, \[x29, #0\]/);
		expect(fn).toMatch(/ldr d\d+, \[x29, #8\]/);
		// …and no int-pool claim of the float param slots (the bug's signature:
		// `ldr x25/x26, [x29, #0/#8]` entry loads through the ""→int default).
		expect(fn).not.toMatch(/ldr x\d+, \[x29, #0\]/);
		expect(fn).not.toMatch(/ldr x\d+, \[x29, #8\]/);
	});

	test("behavioral: float params riding promoted d-registers keep exact results", async () => {
		const { default: build_and_check_output } = await import("./build_and_check_output");
		await build_and_check_output(FLOAT_PARAM_SHAPE, "param_float_promotion", "1\n", true);
	});
});

describe("while_true_break_return_slot", () => {
	// `while true` + `break`/`continue` with locals in a function returning a
	// non-nullable struct corrupted results on aarch64: the loop promotion
	// bracket-shared body-declared locals (t/matched) onto registers holding
	// loop-carried values (search) — the plan's pairwise interference adjacency
	// carries no edge for a header-only read (search is read once per iteration
	// at the top, so its live range never textually overlaps an in-loop
	// candidate), and the bracket's entry load then ran the scan from a garbage
	// index (the returned fields kept their pre-loop sentinel values). The plan
	// now publishes its loop-carried registers and the promotion refuses to
	// claim or bracket-share them; candidates/occupants unknown to the plan
	// never share at all.

	describe("while true + break in a return-slot function", () => {
		test("raw-text scan shape (PORT.md repro E2)", async () => {
			const input = `
import System

struct Span {
	var text_end = 0
	var next = 0
}

func find_raw_text_end = (string content, int from, string tag, out Span) {
	var int search = from
	var text_end = content.length
	var resume = content.length
	while true {
		var lt = content.index_of_from("<", search)
		if lt == -1 || lt + 1 >= content.length {
			break
		}
		if content.char_code_at_or(lt + 1, -1) != 47 {
			search = lt + 1
			continue
		}
		var matched = true
		var t = 0
		while t < tag.length; t += 1 {
			var tc = content.char_code_at_or(lt + 2 + t, -1)
			if (tc | 32) != tag.char_code_at_or(t, -1) {
				matched = false
				break
			}
		}
		if !matched {
			search = lt + 1
			continue
		}
		var after = content.char_code_at_or(lt + 2 + tag.length, -1)
		if after == 62 || after == 47 || (after == 32 || after == 9 || after == 10 || after == 13 || after == 12) {
			text_end = lt
			resume = content.length
			var gt = content.index_of_from(">", lt)
			if gt != -1 {
				resume = gt + 1
			}
			break
		}
		search = lt + 1
	}
	var result = Span()
	result.text_end = text_end
	result.next = resume
	return result
}

pub func main = (Init init) {
	var content = "<p>a</p><script>alert(1)</script><p>b</p>"
	var span = find_raw_text_end(content, 16, "script")
	Console.write("text_end=\\{span.text_end} next=\\{span.next}\\n")
}
`;
			await build_and_check_output(
				input,
				"while_true_break_return_slot",
				"text_end=24 next=33\n",
				true,
			);
		});

		test("inner-loop locals shared onto a loop-carried register stay correct", async () => {
			const input = `
import System

struct Span {
	var text_end = 0
	var next = 0
}

func probe = (string content, int from, out Span) {
	var search = from
	var text_end = content.length
	var resume = content.length
	while true {
		var lt = content.index_of_from("<", search)
		if lt == -1 {
			break
		}
		var matched = true
		var t = 0
		while t < 2; t += 1 {
			if content.char_code_at_or(lt + 1 + t, -1) == 0 {
				matched = false
			}
		}
		if !matched {
			search = lt + 1
			continue
		}
		text_end = lt
		resume = lt + 1
		break
	}
	var result = Span()
	result.text_end = text_end
	result.next = resume
	return result
}

pub func main = (Init init) {
	var span = probe("ab<cd<ef", 0)
	Console.write("text_end=\\{span.text_end} next=\\{span.next}\\n")
}
`;
			await build_and_check_output(
				input,
				"while_true_break_inner_locals",
				"text_end=2 next=3\n",
				true,
			);
		});
	});
});

describe("destination hint under a non-hinting root", () => {
	// `t = (t * 3 + k(c)) % m` with `t` in a callee-saved register: the `%`
	// root doesn't emit into the target register, and its destination hint
	// once leaked to the inner `+`, which wrote `t` directly while the `%`
	// result was dropped.
	test("a modulo of a sum assigns the modulo", async () => {
		const input = `
import System
func k = (int c, out int) {
	return c & 7
}
pub func main = () {
	var tot = 0
	var c = -3
	while c <= 60; c += 1 {
		tot = (tot * 3 + k(c)) % 1000000007
	}
	var lt = false
	var below = 0
	var d = 0
	while d < 10; d += 1 {
		lt = (d * 3 + k(d)) < 20
		if lt {
			below += 1
		}
	}
	Console.write("\\{tot} \\{below}\\n")
}
`;
		await build_and_check_output(input, "dest_hint_modulo_root", "155995402 5\n", true);
	});
});

describe("logical expressions as values", () => {
	// `return a && b`, `x = !(a || b)`: the value form branches through the
	// expression like a condition and loads 1 or 0 at the ends. Short-circuit
	// order and the `!` over a group must survive.
	test("&&, || and ! as returned and assigned values", async () => {
		const input = `
import System
func tick = (ref int n, bool v, out bool) {
	n += 1
	return v
}
func ends_number = (int c, out bool) {
	return !((c >= 48 && c <= 57) || c == 46 || c == 45)
}
func both = (int a, int b, out bool) {
	return a > 0 && b > 0
}
func either = (int a, int b, out bool) {
	return a > 0 || (b > 0 && a == 0)
}
pub func main = () {
	var ends = 0
	var c = 40
	while c < 60; c += 1 {
		if ends_number(c) {
			ends += 1
		}
	}
	var n = 0
	const x = tick(ref n, false) && tick(ref n, true)
	const y = tick(ref n, true) || tick(ref n, true)
	const z = !(tick(ref n, false) || tick(ref n, false))
	var bits = 0
	if x {
		bits += 1
	}
	if y {
		bits += 2
	}
	if z {
		bits += 4
	}
	var m = 0
	var a = -1
	while a <= 1; a += 1 {
		var b = -1
		while b <= 1; b += 1 {
			if both(a, b) {
				m += 1
			}
			if either(a, b) {
				m += 10
			}
		}
	}
	Console.write("\\{ends} \\{n} \\{bits} \\{m}\\n")
}
`;
		await build_and_check_output(input, "logical_value_branches", "8 4 6 41\n", true);
	});
});

describe("a break under an || condition", () => {
	// `if a || b { break }`: the body label between the two tests is dropped
	// late, which used to leave `b.cc Lnext; b Lend; Lnext:` in the loop — a
	// branch over a branch. The final cleanup inverts it.
	test("no branch over a branch is left in the loop", async () => {
		const input = `
import System
func span = (string s, int stop, out int) {
	var i = 0
	while i < s.length {
		const code = s.at(i) as int
		if code == stop || code == 93 {
			break
		}
		i += 1
	}
	return i
}
pub func main = () {
	const a = span("12,3]", 44)
	const b = span("12,3]", 0)
	const c = span("abc", 44)
	Console.write_line("\\{a} \\{b} \\{c}")
}
`;
		const parsed = parse_raw(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64", optimize: true });
		const lines = result.code
			.split("\n")
			.map((l) => l.trim())
			.filter((l) => l !== "" && !l.startsWith("//"));
		for (let i = 0; i + 2 < lines.length; i++) {
			const over = /^b\.\w+ (\S+)$/.exec(lines[i]);
			if (over && /^b \S+$/.test(lines[i + 1])) {
				expect(lines[i + 2]).not.toBe(`${over[1]}:`);
			}
		}
		await build_and_check_output(input, "break_under_or", "2 4 3\n", true);
	});
});
