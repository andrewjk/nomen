import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_fp_slot_promotion_enabled } from "../src/build_aarch64/asm_fp_dce";
import build_and_check_output from "./build_and_check_output";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw } from "./parse_with_imports";
import { load_system_struct_names, require_system_lib } from "./system_lib";

describe("aarch64_churn", () => {
	const opts = { arch: "aarch64", audit: false } as const;

	describe("aarch64 string churn then more concats", () => {
		test(
			"churn loop + concat print loop + interpolated print stays clean",
			{ timeout: 120_000 },
			async () => {
				const input = `
var string s = ""
var int i = 0
while i < 64 {
	s = s + "x"
	i += 1
}
var int j = 0
while j < 4 {
	Console.write_line("A" + j.to_string())
	j += 1
}
Console.write_line("done \\{s.length}")
`;
				const parsed = parse_with_imports(input, { arch: "aarch64" });
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch: "aarch64" });
				await check_output("aarch64_churn_corruption", result, "A0\nA1\nA2\nA3\ndone 64\n", opts);
			},
		);
	});

	describe("aarch64_churn_shapes", () => {
		const SHAPES: { name: string; source: string; expected: string }[] = [
			{
				name: "shared counter reused across churn and print loops",
				source: `
var string s = ""
var int i = 0
while i < 96 {
	s = s + "x"
	i += 1
}
i = 0
while i < 4 {
	Console.write_line("A" + i.to_string())
	i += 1
}
Console.write_line("tail \\{s.length}!")
Console.write_line("\\{s.length}")
`,
				expected: "A0\nA1\nA2\nA3\ntail 96!\n96\n",
			},
			{
				name: "churn then concat chains inside function calls",
				source: `
func report = (string tag, int n, out string) {
	return tag + ":" + n.to_string()
}

var string s = ""
var int i = 0
while i < 80 {
	s = s + "ab"
	i += 1
}
var int j = 0
while j < 4 {
	Console.write_line(report("N", j))
	j += 1
}
Console.write_line(report("len", s.length))
`,
				expected: "N:0\nN:1\nN:2\nN:3\nlen:160\n",
			},
			{
				name: "churn feeding list of strings then print loop",
				source: `
var List<string> parts = List<string>()
var int i = 0
while i < 24 {
	parts.push("p" + i.to_string())
	i += 1
}
var string s = ""
for p of parts {
	s = s + p
}
var int j = 0
while j < 3 {
	Console.write_line("K" + j.to_string())
	j += 1
}
Console.write_line("\\{s.length}")
`,
				expected: "K0\nK1\nK2\n62\n",
			},
		];

		for (const shape of SHAPES) {
			test(`churn shape: ${shape.name}`, { timeout: 120_000 }, async () => {
				const parsed = parse_with_imports(shape.source, { arch: "aarch64" });
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch: "aarch64" });
				await check_output(
					`aarch64_churn_${shape.name.length}_${SHAPES.indexOf(shape)}`,
					result,
					shape.expected,
					{
						arch: "aarch64",
						audit: true,
					},
				);
			});
		}
	});

	describe("aarch64_churn_variants", () => {
		test(
			"variant: churn helper func, then print loop, then interpolated print",
			{ timeout: 120_000 },
			async () => {
				const input = `
func churn = (int n, out string) {
	var string s = ""
	var int i = 0
	while i < n {
		s = s + "x"
		i += 1
	}
	return s
}

var string s = churn(48)
var int j = 0
while j < 3 {
	Console.write_line("A" + j.to_string())
	j += 1
}
Console.write_line("done \\{s.length}")
`;
				const parsed = parse_with_imports(input, { arch: "aarch64" });
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch: "aarch64" });
				await check_output("aarch64_churn_func", result, "A0\nA1\nA2\ndone 48\n", {
					arch: "aarch64",
					audit: true,
				});
			},
		);

		test(
			"variant: churn 32x2 chars + print loop + interpolated print",
			{ timeout: 120_000 },
			async () => {
				const input = `
var string s = ""
var int i = 0
while i < 32 {
	s = s + "xy"
	i += 1
}
var int j = 0
while j < 3 {
	Console.write_line("B" + j.to_string())
	j += 1
}
Console.write_line("\\{s.length}")
`;
				const parsed = parse_with_imports(input, { arch: "aarch64" });
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch: "aarch64" });
				await check_output("aarch64_churn_audit", result, "B0\nB1\nB2\n64\n", {
					arch: "aarch64",
					audit: true,
				});
			},
		);
	});
});

describe("aarch64_codegen_regressions", () => {
	const batch = output_batch("aarch64_codegen_regressions");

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

		// 600 elements: the first 256 live in the items buffer, the rest in
		// directory chunks (slot_ptr_tail's sdiv/msub arithmetic).
		batch.test(
			"behavioral: borrows past the first slab write through (both backends)",
			`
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
`,
			"slot_ptr_splice",
			"718800 1800 2396 3",
		);
	});

	describe("method_struct_param_spill", () => {
		// On aarch64 a method parks `self` and its first three struct params in
		// callee-saved registers. A further struct param used to get no home at all
		// (it resolved as a global symbol and failed to link); it now spills its
		// pointer to a stack slot, as a free function's does.
		batch.test(
			"a method's fifth struct param spills to the stack",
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
			{ raw: true, js: true },
		);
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

		batch.test(
			"behavioral: float params riding promoted d-registers keep exact results",
			FLOAT_PARAM_SHAPE,
			"param_float_promotion",
			"1\n",
			{ raw: true },
		);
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
			batch.test(
				"raw-text scan shape (PORT.md repro E2)",
				`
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
`,
				"while_true_break_return_slot",
				"text_end=24 next=33\n",
				{ raw: true },
			);

			batch.test(
				"inner-loop locals shared onto a loop-carried register stay correct",
				`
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
`,
				"while_true_break_inner_locals",
				"text_end=2 next=3\n",
				{ raw: true },
			);
		});
	});

	describe("destination hint under a non-hinting root", () => {
		// `t = (t * 3 + k(c)) % m` with `t` in a callee-saved register: the `%`
		// root doesn't emit into the target register, and its destination hint
		// once leaked to the inner `+`, which wrote `t` directly while the `%`
		// result was dropped.
		batch.test(
			"a modulo of a sum assigns the modulo",
			`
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
`,
			"dest_hint_modulo_root",
			"155995402 5\n",
			{ raw: true },
		);
	});

	describe("logical expressions as values", () => {
		// `return a && b`, `x = !(a || b)`: the value form branches through the
		// expression like a condition and loads 1 or 0 at the ends. Short-circuit
		// order and the `!` over a group must survive.
		batch.test(
			"&&, || and ! as returned and assigned values",
			`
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
`,
			"logical_value_branches",
			"8 4 6 41\n",
			{ raw: true },
		);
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

	describe("dup_load_cse_reused_register", () => {
		// A hand-scalarized n-body step (a fixed array's fields held in locals
		// across a loop): the allocator spills the pair deltas and reloads them
		// into one register in turn, and asm_load_cse deleted the reload of an
		// earlier slot into that register against its stale record (a load miss
		// never retired the register's old records) — the y/vy fields came out
		// wrong.
		const input = `
import System

struct Body {
	var float x
	var float y
	var float z
	var float vx
	var float vy
	var float vz
	var float mass
}

func advance = (ref Body[4] bodies, float dt, int n) {
	var b0x = bodies.at(0).x
	var b0y = bodies.at(0).y
	var b0z = bodies.at(0).z
	var b0vx = bodies.at(0).vx
	var b0vy = bodies.at(0).vy
	var b0vz = bodies.at(0).vz
	const m0 = bodies.at(0).mass
	var b1x = bodies.at(1).x
	var b1y = bodies.at(1).y
	var b1z = bodies.at(1).z
	var b1vx = bodies.at(1).vx
	var b1vy = bodies.at(1).vy
	var b1vz = bodies.at(1).vz
	const m1 = bodies.at(1).mass
	var b2x = bodies.at(2).x
	var b2y = bodies.at(2).y
	var b2z = bodies.at(2).z
	var b2vx = bodies.at(2).vx
	var b2vy = bodies.at(2).vy
	var b2vz = bodies.at(2).vz
	const m2 = bodies.at(2).mass
	var b3x = bodies.at(3).x
	var b3y = bodies.at(3).y
	var b3z = bodies.at(3).z
	var b3vx = bodies.at(3).vx
	var b3vy = bodies.at(3).vy
	var b3vz = bodies.at(3).vz
	const m3 = bodies.at(3).mass
	var step = 0
	while step < n; step += 1 {
		const bi_x_0 = b0x
		const bi_y_0 = b0y
		const bi_z_0 = b0z
		var vx_0 = b0vx
		var vy_0 = b0vy
		var vz_0 = b0vz
		const dx_0_1 = bi_x_0 - b1x
		const dy_0_1 = bi_y_0 - b1y
		const dz_0_1 = bi_z_0 - b1z
		const d_sq_0_1 = dx_0_1 * dx_0_1 + dy_0_1 * dy_0_1 + dz_0_1 * dz_0_1
		const dist_0_1 = Math.sqrt(d_sq_0_1)
		const mag_0_1 = dt / (d_sq_0_1 * dist_0_1)
		const bjm_0_1 = m1 * mag_0_1
		vx_0 = vx_0 - dx_0_1 * bjm_0_1
		vy_0 = vy_0 - dy_0_1 * bjm_0_1
		vz_0 = vz_0 - dz_0_1 * bjm_0_1
		const bim_0_1 = m0 * mag_0_1
		b1vx = b1vx + dx_0_1 * bim_0_1
		b1vy = b1vy + dy_0_1 * bim_0_1
		b1vz = b1vz + dz_0_1 * bim_0_1
		const dx_0_2 = bi_x_0 - b2x
		const dy_0_2 = bi_y_0 - b2y
		const dz_0_2 = bi_z_0 - b2z
		const d_sq_0_2 = dx_0_2 * dx_0_2 + dy_0_2 * dy_0_2 + dz_0_2 * dz_0_2
		const dist_0_2 = Math.sqrt(d_sq_0_2)
		const mag_0_2 = dt / (d_sq_0_2 * dist_0_2)
		const bjm_0_2 = m2 * mag_0_2
		vx_0 = vx_0 - dx_0_2 * bjm_0_2
		vy_0 = vy_0 - dy_0_2 * bjm_0_2
		vz_0 = vz_0 - dz_0_2 * bjm_0_2
		const bim_0_2 = m0 * mag_0_2
		b2vx = b2vx + dx_0_2 * bim_0_2
		b2vy = b2vy + dy_0_2 * bim_0_2
		b2vz = b2vz + dz_0_2 * bim_0_2
		const dx_0_3 = bi_x_0 - b3x
		const dy_0_3 = bi_y_0 - b3y
		const dz_0_3 = bi_z_0 - b3z
		const d_sq_0_3 = dx_0_3 * dx_0_3 + dy_0_3 * dy_0_3 + dz_0_3 * dz_0_3
		const dist_0_3 = Math.sqrt(d_sq_0_3)
		const mag_0_3 = dt / (d_sq_0_3 * dist_0_3)
		const bjm_0_3 = m3 * mag_0_3
		vx_0 = vx_0 - dx_0_3 * bjm_0_3
		vy_0 = vy_0 - dy_0_3 * bjm_0_3
		vz_0 = vz_0 - dz_0_3 * bjm_0_3
		const bim_0_3 = m0 * mag_0_3
		b3vx = b3vx + dx_0_3 * bim_0_3
		b3vy = b3vy + dy_0_3 * bim_0_3
		b3vz = b3vz + dz_0_3 * bim_0_3
		b0vx = vx_0
		b0vy = vy_0
		b0vz = vz_0
		b0x = bi_x_0 + dt * vx_0
		b0y = bi_y_0 + dt * vy_0
		b0z = bi_z_0 + dt * vz_0
		const bi_x_1 = b1x
		const bi_y_1 = b1y
		const bi_z_1 = b1z
		var vx_1 = b1vx
		var vy_1 = b1vy
		var vz_1 = b1vz
		const dx_1_2 = bi_x_1 - b2x
		const dy_1_2 = bi_y_1 - b2y
		const dz_1_2 = bi_z_1 - b2z
		const d_sq_1_2 = dx_1_2 * dx_1_2 + dy_1_2 * dy_1_2 + dz_1_2 * dz_1_2
		const dist_1_2 = Math.sqrt(d_sq_1_2)
		const mag_1_2 = dt / (d_sq_1_2 * dist_1_2)
		const bjm_1_2 = m2 * mag_1_2
		vx_1 = vx_1 - dx_1_2 * bjm_1_2
		vy_1 = vy_1 - dy_1_2 * bjm_1_2
		vz_1 = vz_1 - dz_1_2 * bjm_1_2
		const bim_1_2 = m1 * mag_1_2
		b2vx = b2vx + dx_1_2 * bim_1_2
		b2vy = b2vy + dy_1_2 * bim_1_2
		b2vz = b2vz + dz_1_2 * bim_1_2
		const dx_1_3 = bi_x_1 - b3x
		const dy_1_3 = bi_y_1 - b3y
		const dz_1_3 = bi_z_1 - b3z
		const d_sq_1_3 = dx_1_3 * dx_1_3 + dy_1_3 * dy_1_3 + dz_1_3 * dz_1_3
		const dist_1_3 = Math.sqrt(d_sq_1_3)
		const mag_1_3 = dt / (d_sq_1_3 * dist_1_3)
		const bjm_1_3 = m3 * mag_1_3
		vx_1 = vx_1 - dx_1_3 * bjm_1_3
		vy_1 = vy_1 - dy_1_3 * bjm_1_3
		vz_1 = vz_1 - dz_1_3 * bjm_1_3
		const bim_1_3 = m1 * mag_1_3
		b3vx = b3vx + dx_1_3 * bim_1_3
		b3vy = b3vy + dy_1_3 * bim_1_3
		b3vz = b3vz + dz_1_3 * bim_1_3
		b1vx = vx_1
		b1vy = vy_1
		b1vz = vz_1
		b1x = bi_x_1 + dt * vx_1
		b1y = bi_y_1 + dt * vy_1
		b1z = bi_z_1 + dt * vz_1
		const bi_x_2 = b2x
		const bi_y_2 = b2y
		const bi_z_2 = b2z
		var vx_2 = b2vx
		var vy_2 = b2vy
		var vz_2 = b2vz
		const dx_2_3 = bi_x_2 - b3x
		const dy_2_3 = bi_y_2 - b3y
		const dz_2_3 = bi_z_2 - b3z
		const d_sq_2_3 = dx_2_3 * dx_2_3 + dy_2_3 * dy_2_3 + dz_2_3 * dz_2_3
		const dist_2_3 = Math.sqrt(d_sq_2_3)
		const mag_2_3 = dt / (d_sq_2_3 * dist_2_3)
		const bjm_2_3 = m3 * mag_2_3
		vx_2 = vx_2 - dx_2_3 * bjm_2_3
		vy_2 = vy_2 - dy_2_3 * bjm_2_3
		vz_2 = vz_2 - dz_2_3 * bjm_2_3
		const bim_2_3 = m2 * mag_2_3
		b3vx = b3vx + dx_2_3 * bim_2_3
		b3vy = b3vy + dy_2_3 * bim_2_3
		b3vz = b3vz + dz_2_3 * bim_2_3
		b2vx = vx_2
		b2vy = vy_2
		b2vz = vz_2
		b2x = bi_x_2 + dt * vx_2
		b2y = bi_y_2 + dt * vy_2
		b2z = bi_z_2 + dt * vz_2
		const bi_x_3 = b3x
		const bi_y_3 = b3y
		const bi_z_3 = b3z
		var vx_3 = b3vx
		var vy_3 = b3vy
		var vz_3 = b3vz
		b3vx = vx_3
		b3vy = vy_3
		b3vz = vz_3
		b3x = bi_x_3 + dt * vx_3
		b3y = bi_y_3 + dt * vy_3
		b3z = bi_z_3 + dt * vz_3
	}
	bodies.at(0).x = b0x
	bodies.at(0).y = b0y
	bodies.at(0).z = b0z
	bodies.at(0).vx = b0vx
	bodies.at(0).vy = b0vy
	bodies.at(0).vz = b0vz
	bodies.at(1).x = b1x
	bodies.at(1).y = b1y
	bodies.at(1).z = b1z
	bodies.at(1).vx = b1vx
	bodies.at(1).vy = b1vy
	bodies.at(1).vz = b1vz
	bodies.at(2).x = b2x
	bodies.at(2).y = b2y
	bodies.at(2).z = b2z
	bodies.at(2).vx = b2vx
	bodies.at(2).vy = b2vy
	bodies.at(2).vz = b2vz
	bodies.at(3).x = b3x
	bodies.at(3).y = b3y
	bodies.at(3).z = b3z
	bodies.at(3).vx = b3vx
	bodies.at(3).vy = b3vy
	bodies.at(3).vz = b3vz
}

pub func main = (Init init) {
	var Body[4] bodies = [
		Body(1.5, 0.25, 0.125, 0.1, -0.2, 0.03, 1.0),
		Body(2.5, 2.25, 1.125, 0.2, -0.3, 0.04, 2.0),
		Body(3.5, 4.25, 2.125, 0.3, -0.4, 0.05, 3.0),
		Body(4.5, 6.25, 3.125, 0.4, -0.5, 0.06, 4.0),
	]
	advance(ref bodies, 0.01, 1)
	Console.write("\\{bodies.at(1).y:.12}\\n")
	Console.write("\\{bodies.at(1).vy:.12}\\n")
	Console.write("\\{bodies.at(2).y:.12}\\n")
	Console.write("\\{bodies.at(2).vy:.12}\\n")
	Console.write("\\{bodies.at(3).y:.12}\\n")
	Console.write("\\{bodies.at(3).vy:.12}\\n")
}
`;

		test("a reload into a reused holding register survives", async () => {
			await build_and_check_output(
				input,
				"dup_load_cse_reused_register",
				"2.247040824829\n-0.295917517095\n4.246023814484\n-0.397618551639\n6.244950859002\n-0.504914099793\n",
				true,
			);
		});
	});
});

describe("aarch64_init_main_direct", () => {
	// The harness tests build through build_and_check_output, whose split pipeline
	// (emit_mode "user" against the prebuilt system.o) is only one of the two
	// drivers. Driving the backends DIRECTLY — `parse_raw` + `build(arch:
	// "aarch64")` for a single TU, or a user-TU build with the system struct set —
	// used to crash on `(Init init)` mains (FOLLOWUP.md: a declaration node with no
	// name/type/value routed into build_declaration_node, and an if/else with no
	// condition reaching build_if_else_node). These tests pin the direct driver on
	// those shapes: both must BUILD with zero errors, on both backends.

	function build_direct(
		input: string,
		options: Parameters<typeof build>[1] = {},
	): ReturnType<typeof build> {
		// Check with the target the build will use (stage 5: raw arms fold at
		// check time).
		const parsed = parse_raw(input, { arch: options.arch as string | undefined });
		expect(parsed.errors).toEqual([]);
		return build(parsed.root, { audit: true, ...options });
	}

	test("full-TU Init main builds directly on both backends", () => {
		const input = `
import System

func fake_int = (int k, out int) {
	return k * 2
}

pub func main = (Init init) {
	var List<int> nums = List<int>()
	nums.push(fake_int(21))
	Console.write("\\{nums.pop()}")
}
`;
		for (const arch of ["aarch64", "c"] as const) {
			const result = build_direct(input, { arch });
			expect(result.errors ?? []).toEqual([]);
		}
	});

	test("split user-TU Init main with StableList builds directly", () => {
		const input = `
import System

func fake_int = (int k, out int) {
	return k * 2
}

mv struct Rec {
	var int x
	var int y
}

func make_rec = (int x, int y, out Rec) {
	return Rec(x, y)
}

pub func main = (Init init) {
	var StableList<Rec> items = StableList<Rec>()
	var int i = 3
	items.push(make_rec(fake_int(i), i * 10))
	mv Rec r = items.at_or_panic(0)
	Console.write("\\{r.x},\\{r.y}")
}
`;
		const system_names = load_system_struct_names();
		for (const arch of ["aarch64", "c"] as const) {
			const parsed = parse_raw(input, { arch });
			expect(parsed.errors).toEqual([]);
			// Same split policy as build_and_check_output: user TU against the
			// prebuilt system object when the cached build is fresh for this
			// arch+audit pair, single TU otherwise.
			const split = require_system_lib(arch, true);
			const result = split
				? build(parsed.root, {
						arch,
						audit: true,
						emit_mode: "user",
						system_struct_names: system_names,
					})
				: build(parsed.root, { arch, audit: true });
			expect(result.errors ?? []).toEqual([]);
		}
	});

	// The ground-truth backstops: the malformed nodes the checker never produces
	// must be REPORTED as build errors, not crash the driver with a TypeError.

	test("an if with no condition is reported, not crashed on", () => {
		const input = `
import System

pub func main = (Init init) {
	var n = 1
	if n > 0 {
		Console.write("x")
	}
}
`;
		const parsed = parse_raw(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		// Simulate the desugar residue: an if node stripped of its condition.
		const find_if = (n: any): any => {
			for (const stmt of n.statements ?? []) {
				if (stmt.node_type === "if") return stmt;
				const deep = find_if(stmt);
				if (deep) return deep;
			}
			return undefined;
		};
		const main = parsed.root.statements.find(
			(s: any) => s.node_type === "func" && s.name === "main",
		);
		const if_node = find_if(main);
		expect(if_node).toBeDefined();
		if_node.condition = undefined;
		const result = build(parsed.root, { arch: "aarch64", audit: true });
		expect((result.errors ?? []).some((e) => e.message.includes("if with no condition"))).toBe(
			true,
		);
	});

	test("a declaration with no name/type/value is reported, not crashed on", () => {
		const input = `
import System

pub func main = (Init init) {
	var int x = 4
	Console.write("\\{x}")
}
`;
		const parsed = parse_raw(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const main = parsed.root.statements.find(
			(s: any) => s.node_type === "func" && s.name === "main",
		);
		expect(main).toBeDefined();
		const decl = (main as any).statements.find((s: any) => s.node_type === "declare");
		expect(decl).toBeDefined();
		// The historic residue shape: a declare-shaped node with no name/type and
		// a stray `statements` field (the block/func-shaped misroute).
		decl.name = undefined;
		decl.type = undefined;
		decl.value = undefined;
		decl.statements = [];
		const result = build(parsed.root, { arch: "aarch64", audit: true });
		expect((result.errors ?? []).some((e) => e.message.includes("declaration with no name"))).toBe(
			true,
		);
	});
});

describe("aarch64_regressions", () => {
	const batch = output_batch("aarch64_regressions");

	// Regression tests for aarch64 backend bugs found via the Differator port
	// (each ran correctly on C but crashed or corrupted memory on aarch64).

	// A struct param that misses the callee-saved register pool (x19..x22) is
	// spilled to a local slot holding the POINTER to the caller's struct. Every
	// consumer must load the pointer — taking the slot's address is a double
	// indirection that forwarded garbage (histogram's 9-param find_anchor chain
	// SIGSEGV'd reading a bogus List length).
	batch.test(
		"spilled struct param forwarding",
		`
func len_of = (List<int> xs, out int) {
  return xs.length
}

func spill = (List<int> a, List<int> b, List<int> c, List<int> d, List<int> e, out int) {
  return len_of(a) + len_of(b) + len_of(c) + len_of(d) + len_of(e)
}

var List<int> la = List<int>()
la.push(1)
var List<int> lb = List<int>()
lb.push(1)
lb.push(2)
var List<int> lc = List<int>()
lc.push(1)
lc.push(2)
lc.push(3)
var List<int> ld = List<int>()
ld.push(1)
ld.push(2)
ld.push(3)
ld.push(4)
var List<int> le = List<int>()
le.push(1)
le.push(2)
le.push(3)
le.push(4)
le.push(5)
Console.write("\\{spill(la, lb, lc, ld, le)}")
`,
		"spilled_struct_param_forward",
		"15",
	);

	// A value-struct declaration initialized from a non-`mv` field access —
	// including the checker-hoisted `_param_N` temp for a struct call argument —
	// is a shallow borrow whose buffer belongs to the owner. Destroying it at
	// scope exit freed the owner's data (render_text's `diff.changes` arg led to
	// a double-free abort once the diff list was destroyed).
	batch.test(
		"field struct borrow not destroyed",
		`
pub mv struct Holder {
  mv List<int> items = List<int>()
}

func count = (List<int> xs, out int) {
  return xs.length
}

var Holder h = Holder()
h.items.push(1)
h.items.push(2)
h.items.push(3)
const int n = count(h.items)
h.items.push(4)
Console.write("\\{n} \\{h.items.length}")
`,
		"field_struct_borrow_kept",
		"3 4",
	);

	// An inlined function body's returns run the heap-slot cleanup, which must
	// only free anchors the INLINE BODY created — walking the outer function's
	// cleanup stack freed its live class instances (find_anchor's inlined
	// abs_int aborted with POINTER_BEING_FREED_WAS_NOT_ALLOCATED).
	batch.test(
		"inline body does not free outer anchors",
		`
pub mv struct Thing {
  var v = 0
}

func sign = (int x, out int) {
  if x < 0 {
    return 0 - x
  }
  return x
}

var Thing a = Thing()
var Thing b = Thing()
const int r = sign(-7)
a.v = r
b.v = r + 1
const int r2 = sign(9)
Console.write("\\{a.v} \\{b.v} \\{r2}")
`,
		"inline_outer_anchors_kept",
		"7 8 9",
	);

	// A class-typed declaration initialized from a NON-mv method call
	// (`diffs.at(i)`) is a borrow — the container owns the element. The scope-exit
	// auto-destroy wrongly destroyed (and zeroed) the borrowed instance's fields,
	// so a later `.at` on the same element crashed on a nulled buffer.
	batch.test(
		"class borrow from at() not destroyed",
		`
import System

pub mv struct Box {
  mv List<int> items = List<int>()
}

func first_of = (List<int> xs, int i, out int) {
  if i >= 0 && i < xs.length {
    return xs.at(i)
  }
  return 0
}

func box_at = (List<Box> xs, int i, out Box) {
  var int j = i
  if j >= 0 && j < xs.length {
    var Box got = xs.at(j).copy()
    return mv got
  }
  var empty = Box()
  return mv empty
}

pub func main = () {
  var List<Box> boxes = List<Box>()
  var Box first = Box()
  first.items.push(10)
  var Box second = Box()
  second.items.push(20)
  boxes.push(mv first)
  boxes.push(mv second)

  var int total = 0
  const Box taken = box_at(boxes, 1)
  total += first_of(taken.items, 0)
  const Box again = box_at(boxes, 1)
  total += first_of(again.items, 0)
  const Box also_first = box_at(boxes, 0)
  total += first_of(also_first.items, 0)
  Console.write("\\{total}")
  Console.write("\\{boxes.length}")
}
`,
		"class_at_borrow_kept",
		"502",
		{ raw: true },
	);

	// A bool local promoted into a callee-saved register across calls was
	// loaded with a full-width `ldr` from its 1-byte `strb` slot — dirty stack
	// bytes above the slot made the register cache read `true` regardless of
	// the stored value, so `while ... && !done` never executed its body (the
	// writeback likewise `str`-ed 8 bytes into the 1-byte slot, corrupting a
	// neighbor). The cache load/store must use the slot's width (ldrb/strb).
	batch.test(
		"bool promoted across calls reads stored byte",
		`
func pad = (int a, out int) {
  var x1 = a + 1
  var x2 = a + 2
  var x3 = a + 3
  return x1 + x2 + x3
}

var total = 0
var k = 0
while k < 5 {
  total += pad(k)
  k += 1
}
var Map<string, int> m = Map<string, int>()
m.set("x", 42)
var idx = m.get_or("x", -1)
var done = false
var n = 0
while idx != -1 && !done && !done {
  n += 1
  done = true
}
Console.write("idx=\\{idx} n=\\{n}")
`,
		"bool_promoted_byte_load",
		"idx=42 n=1",
	);

	// Whole-function register allocation (phase 4): a scalar local read ≥4 times
	// across the function is promoted into a callee-saved register at its
	// declaration (initialized in the register, no loop load/store brackets) and
	// must survive calls (callee-saved), reassignment, and sub-word widths.
	// acc doubles + 1 each iteration: 2^10 - 1.
	batch.test(
		"whole-function promoted int survives calls and reassignment",
		`
func step = (int v, out int) {
  return v + 1
}

var acc = 0
var guard = 0
while guard < 10 {
  acc = step(acc) + acc
  guard = guard + 1
}
Console.write("acc=\\{acc}")
`,
		"wholefunc_promoted_int",
		"acc=1023",
	);

	// A ref-passed variable must NOT be whole-function promoted (the callee
	// writes through &slot; a register copy would go stale), while a hot sibling
	// local still promotes.
	// 0+0+1+2+3+4 = 10, then four bumps → 14.
	batch.test(
		"ref-passed local excluded from whole-function promotion",
		`
func bump = (ref int acc) {
  acc = acc + 1
}

var total = 0
var k = 0
while k < 5 {
  total = total + k
  k = k + 1
}
bump(ref total)
bump(ref total)
bump(ref total)
bump(ref total)
Console.write("total=\\{total}")
`,
		"wholefunc_ref_excluded",
		"total=14",
	);

	// A name shadowed by a second declaration anywhere in the function must not
	// be whole-function promoted (the two instances would share one register).
	batch.test(
		"shadowed name excluded from whole-function promotion",
		`
var x = 1
var i = 0
while i < 3 {
  x = x * 2
  i = i + 1
}
var result = 0
if x > 4 {
  var x = 100
  x = x + 1
  result = x
}
Console.write("out=\\{result}")
`,
		"wholefunc_shadow_excluded",
		"out=101",
	);

	// A variable shadowed inside an if-branch must not corrupt the OUTER variable:
	// the branch's declaration gets its own stack slot, and after the branch the
	// outer name resolves back to the outer slot. (stack_offsets used to be a flat
	// name-keyed map — the inner declaration clobbered the outer entry, so reads
	// after the branch saw the inner slot; the C backend always scoped correctly.)
	batch.test(
		"shadowed local read after its scope",
		`
var x = 1
var i = 0
while i < 3 { x = x * 2  i = i + 1 }
if x > 4 {
  var x = 100
  x = x + 1
  Console.write("inner=\\{x}")
}
Console.write("x=\\{x}")
`,
		"shadowed_local_read_after_scope",
		"inner=101x=8",
	);

	// A whole-function promoted float lives in a callee-saved d-register for the
	// entire function; its literal initializer must initialize the register.
	// f doubles each iteration: 2^8 = 256.
	batch.test(
		"whole-function promoted float initializes in register",
		`
var float f = 1.0
var i = 0
while i < 8 {
  f = f * 1.5 + f * 0.5
  i = i + 1
}
Console.write("f=\\{f}")
`,
		"wholefunc_promoted_float",
		"f=256",
	);

	// Whole-function register allocation (phase 4, params tranche): a hot scalar
	// PARAM initializes its callee-saved register in the prologue (mov/fmov from
	// the incoming param register instead of a slot spill) and must survive real
	// calls (callee-saved) inside loops.
	// t' = 3t - floor(t/2) from 6: 15, 38, 95, 238, 595, 1488, 3720, 9300,
	// 23250, 58125. Return 58125 + 12 = 58137. (`peek` contains a call, so it
	// is NOT inlined — n/x23 must survive the real bl each iteration.)
	batch.test(
		"whole-function promoted int param survives calls and reassignment",
		`
func id = (int x, out int) {
  return x
}

func peek = (int v, out int) {
  return id(v) * 2
}

func spin = (int n, out int) {
  var i = 0
  var t = n * 2
  while i < 10 {
    t = peek(t) - t / 2 + t
    i = i + 1
  }
  return t + n + n + n + n
}

Console.write("n=\\{spin(3)}")
`,
		"wholefunc_promoted_int_param",
		"n=58137",
	);

	// A hot float param is promoted into a callee-saved d-register; the incoming
	// raw bits ride an x param register, so the prologue init is an fmov.
	// per iter: (a*b - a) * 2 = (1.0 - 2.0) * 2 = -2.0 → acc = -16;
	// -16 + 2.0 + 0.5 = -13.5.
	batch.test(
		"whole-function promoted float param initializes via fmov",
		`
func scale = (float a, float b, out float) {
  var i = 0
  var float acc = 0.0
  while i < 8 {
    acc = acc + a * b - a + a * b - a
    i = i + 1
  }
  return acc + a + b
}

Console.write("r=\\{scale(2.0, 0.5)}")
`,
		"wholefunc_promoted_float_param",
		"r=-13.5",
	);

	// A sub-word (bool) promoted param keeps its spill but adds a width-aware
	// load (ldrb), so the register holds exactly the zero-extended byte a slot
	// read would produce — full-width compares on the register see clean bits.
	// false → +1 each = 4; true → +2 each = 8.
	batch.test(
		"whole-function promoted bool param reads correct byte",
		`
func flagtest = (bool flag, out int) {
  var n = 0
  if flag {
    n = n + 2
  } else {
    n = n + 1
  }
  if flag {
    n = n + 2
  } else {
    n = n + 1
  }
  if flag {
    n = n + 2
  } else {
    n = n + 1
  }
  if flag {
    n = n + 2
  } else {
    n = n + 1
  }
  return n
}

Console.write("\\{flagtest(false)} \\{flagtest(true)}")
`,
		"wholefunc_promoted_bool_param",
		"4 8",
	);

	// A hot param promotes while a hot sibling LOCAL that is ref-passed must NOT
	// (the callee writes through &slot; a register copy would go stale).
	// t = 5 * 12 = 60; shared 10 → 12; 60*100 + 12 = 6012.
	batch.test(
		"ref-passed local excluded beside promoted param",
		`
func bump = (ref int acc) {
  acc = acc + 1
}

func mix = (int hot, out int) {
  var i = 0
  var t = 0
  var shared = 10
  while i < 5 {
    t = t + hot + hot + hot + hot
    i = i + 1
  }
  bump(ref shared)
  bump(ref shared)
  return t * 100 + shared
}

Console.write("r=\\{mix(3)}")
`,
		"wholefunc_param_ref_excluded",
		"r=6012",
	);

	// A param whose name is redeclared as a local anywhere in the function must
	// not be promoted (the register would be shared by two variables).
	// t = 8; 8 > 4 → inner v = 100, t = 108.
	batch.test(
		"param shadowed by local excluded from whole-function promotion",
		`
func shady = (int v, out int) {
  var t = v + v + v + v
  if t > 4 {
    var v = 100
    t = t + v
  }
  return t
}

Console.write("r=\\{shady(2)}")
`,
		"wholefunc_param_shadow_excluded",
		"r=108",
	);

	// A promoted param past the 8 register-arg boundary arrives in the caller's
	// outgoing stack area; the prologue init must load it straight into the
	// promoted register via the overflow placeholder.
	// t = 4 * 40 = 160; + 36 = 196.
	batch.test(
		"overflow param promoted into callee-saved register",
		`
func wide = (int a, int b, int c, int d, int e, int f, int g, int h, int hot, out int) {
  var i = 0
  var t = 0
  while i < 4 {
    t = t + hot + hot + hot + hot
    i = i + 1
  }
  return t + a + b + c + d + e + f + g + h
}

Console.write("r=\\{wide(1, 2, 3, 4, 5, 6, 7, 8, 10)}")
`,
		"wholefunc_overflow_param",
		"r=196",
	);

	// An inlined method's param sharing a name with the caller's promoted local
	// must read ITS OWN value, not the caller's register or slot: the inline
	// body previously saw the caller's register_allocations, and the
	// float-operand fast path also probed the caller's stack_offsets before the
	// inline param's register — so the body's `n` grabbed the caller's copy.
	// 3+2=5, 4*2=8, 0.5+2=2.5, 8*2=16, n stays 2 (multi-arg interpolation
	// formats floats with %f).
	batch.test(
		"inline body param does not alias caller's promoted register",
		`
struct F {
  inline func twice = (self, float n, out float) {
    return n + n
  }
}

var F f = F()
var float n = 2.0
var float r1 = f.twice(1.5) + n
var float r2 = f.twice(n) * n
var float r3 = f.twice(0.25) + n
var float r4 = f.twice(4.0) * n
Console.write("\\{r1} \\{r2} \\{r3} \\{r4} \\{n}")
`,
		"inline_param_no_alias_promoted_reg",
		"5.0 8.0 2.5 16.0 2.0",
	);

	// An int16/uint16 param spills into a 2-byte slot; the store must be `strh`
	// (the old code fell through to a full-width `str`, writing 8 bytes into the
	// 2-byte slot). Same for a custom #init's sub-word params (that path used a
	// full-width `str` for EVERY sub-word size, including bool).
	// narrow: 2*(1000+2000) = 6000; x: 1000+1 = 1001; y: 50000 stores and
	// reloads through its 2-byte slot intact.
	batch.test(
		"int16 params spill with halfword stores",
		`
func narrow = (int16 a, int16 b, out int16) {
  return a + b + a + b
}

struct S {
  var uint16 s
  var bool f
  pub func #init = (ref self, uint16 s, bool f) {
    self.s = s
    self.f = f
  }
  pub func parts = (self, out int) {
    if self.f {
      return (self.s as int) + 1
    }
    return self.s as int
  }
}

var int16 one = 1000
var int16 two = 2000
var uint16 big = 50000
var S x = S(one as uint16, true)
var S y = S(big, false)
Console.write("\\{narrow(one, two) as int} \\{x.parts()} \\{y.parts()}")
`,
		"int16_param_halfword_spill",
		"6000 1001 50000",
	);

	// A struct declared INSIDE a function with whole-function promotions: the
	// method body must build with the enclosing's promotion maps cleared (a
	// same-named method local previously aliased the enclosing's register), and
	// the enclosing's claimed-register set must survive the method build (it was
	// cleared, dropping the enclosing's prologue saves — clobbering the CALLER's
	// promoted register across the bl).
	// outer(12): t=24 (promoted in outer); P.read: t=7 (its OWN t, not
	// outer's 24), returns 7+7+7=21; n = 4*(21+72) = 372; return 24+372=396.
	// main's m (5 reads, whole-function promoted) must survive the bl outer.
	batch.test(
		"nested struct method under enclosing promotions",
		`
func outer = (int a, out int) {
  struct P {
    var int x
    pub func read = (self, out int) {
      var t = 4
      var i = 0
      while i < 3 {
        t = t + 1
        i = i + 1
      }
      return self.x + t + t
    }
  }
  var P p = P(7)
  var t = a * 2
  var n = 0
  var j = 0
  while j < 4 {
    n = n + p.read() + t + t + t
    j = j + 1
  }
  return t + n
}

var m = 3
var r = outer(m + m + m + m)
Console.write("m=\\{m} r=\\{r}")
`,
		"nested_struct_under_promotions",
		"m=3 r=396",
	);

	// A plain `func` nested inside another function body is an inline candidate
	// (the scan used to only visit root statements, so the test harness — which
	// wraps everything in main — never inlined user helpers). The checker
	// rejects closures, so a nested body is safe to inline anywhere.
	// step(i) = 2i+1 summed over 0..4 = 2*10 + 5 = 25.
	batch.test(
		"nested function statement is inlined at call sites",
		`
func step = (int x, out int) {
  return x + x + 1
}

var t = 0
var i = 0
while i < 5 {
  t = t + step(i)
  i = i + 1
}
Console.write("t=\\{t}")
`,
		"nested_func_inlined",
		"t=25",
	);

	// Two siblings may each declare a same-named nested func: call resolution is
	// parent-scoped during checking, but both backends hoist nested funcs to file
	// scope — previously BOTH emitted the flat bare label (duplicate symbol,
	// assembler/linker error). Each now emits under `<parent>_<name>`.
	// Each parent's helper resolves to its OWN body: 5*2=10, 5*3=15.
	batch.test(
		"sibling nested functions share a name without colliding",
		`
func one = (int x, out int) {
  func helper = (int a, out int) {
    return a * 2
  }
  return helper(x)
}

func two = (int x, out int) {
  func helper = (int a, out int) {
    return a * 3
  }
  return helper(x)
}

Console.write("\\{one(5)} \\{two(5)}")
`,
		"sibling_nested_funcs_unique_labels",
		"10 15",
	);

	// Monomorphized clones of a generic parent duplicate the parent's body —
	// including its nested funcs. Previously every instantiation emitted the
	// same flat `pick:` label (duplicate symbol); each clone now gets its own.
	// pick(1,2)=1, pick(2,3)=2 → 3 per instantiation.
	batch.test(
		"generic parent's nested func is uniquified per instantiation",
		`
mv struct Box<T> {
  var T value
}

func pickin<T> = (Box<T> a, Box<T> b, out int) {
  func pick = (int x, int y, out int) {
    if x != y {
      return x
    }
    return y
  }
  return pick(1, 2) + pick(2, 3)
}

var Box<int> p = Box<int>(3)
var Box<int> q = Box<int>(4)
var Box<string> r = Box<string>("x")
var Box<string> w = Box<string>("y")
Console.write("\\{pickin(p, q)} \\{pickin(r, w)}")
`,
		"mono_clone_nested_func_labels",
		"3 3",
	);

	// A call whose LAST-built argument auto-derefs a `ref` scalar param, with a
	// hoisted class-typed variable as arg 0: the arg-0 materialization used the
	// stale AAPCS param register (x0 — the arg-0 target itself), so the `mov`
	// degenerated to a no-op and x0 still held the ref deref at the `bl` (the
	// list arg arrived as an int → SIGSEGV inside the callee).
	batch.test(
		"ref deref as later arg keeps hoisted arg 0",
		`
import System

pub mv struct Token {
  mv text = ""
  var index = 0
}

pub mv struct Change {
  var a = 0
  var b = 0
}

func token_index = (List<Token> toks, int i, out int) {
  var int j = i
  if j >= 0 && j < toks.length {
    const Token t = toks.at(j)
    return t.index
  }
  return 0
}

func flush_delete = (ref int del_start, ref List<Change> changes, List<Token> ta) {
  if del_start == -1 {
    return
  }
  var c = Change()
  c.a = token_index(ta, del_start)
  changes.push(mv c)
  del_start = -1
}

func make = (string s, int idx, out Token) {
  var t = Token()
  t.text = s.copy()
  t.index = idx
  return t
}

pub func main = (Init init) {
  var List<Token> ta = List<Token>()
  ta.push(mv make("x", 5))
  var List<Change> cs = List<Change>()
  var int d = 0
  flush_delete(ref d, ref cs, ta)
	if cs.length > 0 {
    Console.write_line("a=\\{cs.at(0).a}")
  }
}
`,
		"ref_deref_later_arg_keeps_arg0",
		"a=5",
		{ raw: true },
	);

	// The same shape through a STATIC method call: the arg in slot 0 (x0) is
	// built in-loop (class types take the by-pointer branch before the deferral
	// check), then the deferred ref-deref leaf parks through x0 and clobbers it.
	batch.test(
		"ref deref as later static-call arg keeps x0 arg",
		`
import System

pub mv struct Token {
  mv text = ""
  var index = 0
}

pub mv struct Tokens {
  func index_of = (List<Token> toks, int i, out int) {
    var int j = i
    if j >= 0 && j < toks.length {
      const Token t = toks.at(j)
      return t.index
    }
    return 0
  }
}

func make = (string s, int idx, out Token) {
  var t = Token()
  t.text = s.copy()
  t.index = idx
  return t
}

func flush = (ref int del_start, List<Token> ta, out int) {
  if del_start == -1 {
    return 0
  }
  var int got = Tokens.index_of(ta, del_start)
  del_start = -1
  return got
}

pub func main = (Init init) {
  var List<Token> ta = List<Token>()
  ta.push(mv make("x", 5))
  var int d = 0
  Console.write_line("a=\\{flush(ref d, ta)}")
}
`,
		"ref_deref_static_call_keeps_arg0",
		"a=5",
		{ raw: true },
	);

	// A lambda argument in a NON-FIRST interpolation slot used to swallow the
	// preceding slot's hoisted `_param_N` declaration into its own body: the
	// outer statement kept only the reference, so aarch64 emitted
	// `adr xN, _param_N` (a data-label load) and clang rejected the assembly.
	// The checker now gives each nested function a fresh allocation scope, so an
	// enclosing expression's hoisted temporaries stay in the enclosing function.
	// Both backsends must compile and run this.
	batch.test(
		"lambda argument in a non-first interpolation slot",
		`import System

func run = (func (out int) f, int x, out int) { return f() + x }

pub func main = (Init init) {
  var int a = 5
  Console.write_line("\\{a} \\{run(() => 9, 0)}")
}
`,
		"interp_lambda_second_slot",
		"5 9\n",
		{ raw: true },
	);

	// An owned-temp receiver of a consuming `mv out string` call
	// (`mk(3).to_string()`, the string_to_string path) frees the temp after the
	// callee copies it. The free emission hardcoded the audit wrapper
	// (`bl _nomen_free_wrap`), so every NON-audit aarch64 link failed with
	// "Undefined symbols: _nomen_free_wrap" — the wrapper only exists in
	// audit_runtime.c. The emission must go through emit_free (audit-conditional).
	{
		const input = `
import System

func mk = (int n, out string) {
	return n.to_string()
}

pub func main = (Init init) {
	Console.write_line(mk(3).to_string())
	Console.write_line("done")
}
`;
		batch.test(
			"owned-temp to_string receiver links in non-audit builds",
			input,
			"owned_temp_to_string_free_link",
			"3\ndone\n",
			{ raw: true },
		);
		test("owned-temp to_string receiver links in non-audit builds (checks)", () => {
			// The suite links the audit runtime unconditionally, so the broken config
			// (a plain `nomen run`/`nomen build` without --audit) can't be exercised
			// here — assert the emission instead: a non-audit aarch64 build must not
			// reference the audit-only wrapper at all.
			const parsed = parse_raw(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64", audit: false });
			expect(result.errors ?? []).toEqual([]);
			expect(result.code).not.toContain("_nomen_free_wrap");
		});
	}

	// A nullable STRUCT local (`var T? p = make()`) whose recorded heap string
	// fields are released at scope exit must honor the `_has` flag: the null
	// representation leaves the value bytes UNINITIALIZED (a `return null`
	// callee writes only the flag word), so an unguarded free reads stale stack
	// garbage. In a loop, the previous iteration's freed string pointers stay in
	// the slots — the next null iteration freed them AGAIN (allmark's spec
	// binaries aborted in parse_link_inline's null path once a successful parse
	// had warmed the slots). The aarch64 backend now guards the release on the
	// flag, mirroring the C backend's `if (<name>_has)` auto-free guard.
	batch.test(
		"nullable struct local frees guarded on _has flag",
		`
import System

pub mv struct Pair {
	pub mv name = ""
	pub mv title = ""
}

func make = (int n, mv out Pair?) {
	if n == 0 {
		return null
	}
	var p = Pair()
	p.name = "n\\{n}"
	p.title = "t\\{n}"
	return p
}

pub func main = (Init init) {
	for i of 0 .. 6 {
		var Pair? p = make(i % 2)
		if p != null {
			Console.write("\\{p.name};")
		}
	}
	Console.write_line("done")
}
`,
		"nullable_struct_flag_guarded_free",
		"n1;n1;n1;done\n",
		{ raw: true },
	);

	// A nullable struct local REASSIGNED mid-scope (`p = make(2)`, `p = null`)
	// must reclaim the old value's recorded heap string fields: the copy
	// overwrites the only pointers to them, and the flag-guarded scope-exit
	// release (see the test above) intentionally skips null/stale slots. The
	// reclaim is guarded on the `_has` flag (a null slot's bytes are garbage),
	// skips same-variable aliasing (`p = p`), and retargets the records to the
	// new value — only a normalized nullable-returning call re-establishes heap
	// ownership (constructors leave rodata borrows; variable copies alias).
	// Runs under audit on BOTH backends: any displaced value reports
	// `LEAK: N allocation(s)`.
	batch.test(
		"nullable struct reassignment reclaims old value",
		`
import System

pub mv struct Pair {
	pub mv name = ""
	pub mv title = ""
}

func make = (int n, mv out Pair?) {
	if n == 0 {
		return null
	}
	var p = Pair()
	p.name = "n\\{n}"
	p.title = "t\\{n}"
	return p
}

pub func main = (Init init) {
	var Pair? p = make(1)
	p = make(2)
	p = null
	p = make(3)
	if p != null {
		Console.write_line(p.name)
	}
	Console.write_line("done")
}
`,
		"nullable_struct_reassign_reclaim",
		"n3\ndone\n",
		{ raw: true },
	);

	// A method call whose receiver is a FIELD reached through a call result
	// (`s.get().children.push(7)`) used to take the field's VALUE for `ref self`
	// receivers instead of its address: the mutation landed on a copy (writes
	// lost, copy's buffer leaked) and, in the arena-shaped program, corrupted
	// the heap so a later Buffer grow aborted in realloc. The receiver path now
	// builds the object and adds the field offset for chains that cross a class
	// hop or contain a call segment; the field-VALUE read path (`.length` over
	// such a chain) takes the embedded struct field's address the same way.
	batch.test(
		"mutating a field through a call-chained receiver",
		`
import System

pub mv struct Box {
	pub mv children = List<int>()
}

pub mv struct Store {
	pub mv box = Box()
}

	pub func main = (Init init) {
	var s = Store()
	s.box.children.push(7)
	s.box.children.push(8)
	Console.write_line("\\{s.box.children.length} \\{s.box.children.at_or_panic(1)}")
}
`,
		"chained_field_receiver_mutation",
		"2 8\n",
		{ raw: true },
	);

	// The replacement value of a `mv ... swap` assignment (`x.f = mv y.f swap
	// T(...)`) inside an sret-returning function used to build its struct-returning
	// value into the ENCLOSING function's sret buffer instead of a fresh temp —
	// `status.struct_return_buffer` is live for a whole `out`-returning body.
	// Writing the replacement through the caller's saved sret pointer corrupts the
	// caller's frame; shape taken from the allmark markdown parser
	// (`result.arena = mv inline_state.arena swap Arena<...>()`). Here the swapped
	// value is larger than the small sret local, so the misdirected build
	// deterministically overruns it (the allmark shape corrupted the returned
	// structure's node arena the same way).
	batch.test(
		"swap replacement in an sret function builds into a temp",
		`
import System

mv struct Big {
	var int a1 = 0
	var int a2 = 0
	var int a3 = 0
	var int a4 = 0
	var int a5 = 0
	var int a6 = 0
	var int a7 = 0
	var int a8 = 0
	var int a9 = 0
	var int a10 = 0
	var int a11 = 0
	var int a12 = 0
	var int a13 = 0
	var int a14 = 0
	var int a15 = 0
	var int a16 = 0
	var int a17 = 0
	var int a18 = 0
	var int a19 = 0
	var int a20 = 0
}

mv struct Holder {
	mv Big big = Big()
}

mv struct Small {
	var int x = 0
}

func build = (out Small) {
	var h = Holder()
	var local = Big()
	local.a1 = 5
	h.big = mv local swap Big()
	var r = Small()
	r.x = 3
	return r
}

func caller = () {
	var s = build()
	Console.write_line("x: \\{s.x}")
}

pub func main = (Init init) {
	caller()
	Console.write_line("done")
}
`,
		"swap_replacement_sret_temp",
		"x: 3\ndone\n",
		{ raw: true },
	);

	// A string local initialized from a heap value (`src.substring(...)`, or any
	// owning call) and later reassigned a NON-heap value (a literal) drops its
	// heap mark at the reassignment, so when the reassignment is CONDITIONAL the
	// scope-exit/return free was lost on every path that skipped it — leaking the
	// original heap string (the allmark text rule's `var char = src.substring(...)`
	// then `char = "\n"` in the CRLF branch leaked one 2-byte chunk per parse; 3
	// per `parse("a b")`). The target now takes an owned copy of the new
	// non-heap value so it stays uniformly heap-owned and the scope-exit free is
	// valid on every path.
	batch.test(
		"conditional literal reassignment of a heap string local",
		`
import System

func probe = (string src, out bool) {
	var char = src.substring(0, 1)
	if src.length > 100 {
		char = "x"
	}
	if src.length > 0 {
		return true
	}
	Console.write_line(char)
	return false
}

pub func main = (Init init) {
	probe("a")
	probe("b")
	probe("c")
	Console.write_line("done")
}
`,
		"heap_string_conditional_reassign",
		"done\n",
		{ raw: true },
	);

	// A generic-typed local (`Task<string>`) reassigned inside a NESTED scope
	// (an `if` in `while`) displaced-destroys the old value through
	// emit_destroy_for_decl — but the inner scope's swapped declaration frame
	// hides the declaration, and the fallback dropped the type_args: the call
	// emitted the bare `Task_destroy`, which nothing defines (link failure).
	// The fallback now keeps the full declared Type, so the mangled
	// `Task_string_destroy` is emitted.
	batch.test(
		"generic-typed reassignment in a nested scope mangles the displaced destroy",
		`
import System

func work = (out string) {
	return "x"
}

pub func main = (Init init) {
	async {
		var Task<string> t = Task<string>()
		var bool go = true
		while go {
			if go {
				t = Coroutine(work()).start()
				go = false
			}
		}
		Console.write_line("done")
	}
}
`,
		"generic_displaced_destroy_nested_scope",
		"done\n",
		{ raw: true },
	);

	// A float value rides x0 as BITS (the convention unary minus and int→float
	// materialize with `fmov d0, x0`). The float→int CAST converted the raw d0
	// instead — fine when d0 happened to still hold the double, but any call
	// between the value's production and the cast (here, the interpolated
	// label's own write) left d0 holding something else: a stored 100.0 cast to
	// int printed 0. The cast now materializes the bits first.
	batch.test(
		"stored float converted to int after an intervening call",
		`
import System

func pos = (out float) {
	return 100.0
}

pub func main = (Init init) {
	var float p = pos()
	Console.write_line("independent")
	Console.write_line("p=\\{p as int}")
}
`,
		"float_stale_d0_cast",
		"independent\np=100\n",
		{ raw: true },
	);

	// A float field DEFAULT (`var float v = 0.0`) emitted `adr x1, 0.0` — the
	// default chain had no float branch, so the assembler saw the literal as an
	// operand. Floats ride x registers as BITS on this backend, so the fix pools
	// a `.double` entry (via function_data) and loads the bits. The auto ctor
	// also never set function_return_label, so pooled literals landed INLINE in
	// the instruction stream — ctor function_data now flushes after the ret.
	batch.test(
		"float field default materializes through a .double pool entry",
		`
import System

pub mv struct Hold {
	var float v = 2.5
	pub func get = (self, out float) {
		return self.v
	}
}

pub func main = (Init init) {
	var h = Hold()
	Console.write_line("v=\\{h.get()}")
}
`,
		"float_field_default",
		"v=2.5\n",
		{ raw: true },
	);

	// A float PARAM on an mv-struct method used to look broken — the failures
	// were stale binaries: the float-default bug blocked the rebuild, so an old
	// binary replayed. With the default bug fixed, a composite method takes a
	// float, stores it, and reads it back correctly on both backends.
	batch.test(
		"float param round-trips on an mv-struct method",
		`
import System

pub mv struct Hold {
	var float v = 0.0
	pub func set = (ref self, float x) {
		self.v = x
	}
	pub func get = (self, out float) {
		return self.v
	}
}

pub func main = (Init init) {
	var h = Hold()
	h.set(1.25)
	Console.write_line("got=\\{h.get()}")
}
`,
		"float_param_method",
		"got=1.25\n",
		{ raw: true },
	);

	// A string with 8+ `\{expr}` placeholders mis-lowered on aarch64: the
	// helper's fixed 80-byte frame overlapped arg 8's variadic slot with the
	// length temp, so the render snprintf read a length as a char* (SIGBUS /
	// garbage). Arity <= 7 only worked because their variadic reads sat below
	// the temp slots; the frame now grows with the arity and the temporaries
	// live above the variadic area.
	batch.test(
		"eight interpolations in one string",
		`
var string s1 = "one"
var string s2 = "two"
var string s3 = "three"
var string s4 = "four"
var string s5 = "five"
var string s6 = "six"
var string s7 = "seven"
var string s8 = "eight"
Console.write_line("\\{s1}\\{s2}\\{s3}\\{s4}\\{s5}\\{s6}\\{s7}")
Console.write_line("\\{s1}\\{s2}\\{s3}\\{s4}\\{s5}\\{s6}\\{s7}\\{s8}")
`,
		"interp_eight_args",
		"onetwothreefourfivesixseven\nonetwothreefourfivesixseveneight\n",
	);

	// Same bug, further along the arity curve: args 9/10 used to collide with
	// the buffer and pattern-ptr temp slots (the render corrupted even before
	// the length store). Pins the grow-with-arity frame at N=12.
	batch.test(
		"twelve interpolations in one string",
		`
var string s1 = "a"
var string s2 = "b"
var string s3 = "c"
var string s4 = "d"
var string s5 = "e"
var string s6 = "f"
var string s7 = "g"
var string s8 = "h"
var string s9 = "i"
var string s10 = "j"
var string s11 = "k"
var string s12 = "l"
Console.write_line("\\{s1} \\{s2} \\{s3} \\{s4} \\{s5} \\{s6} \\{s7} \\{s8} \\{s9} \\{s10} \\{s11} \\{s12}")
`,
		"interp_twelve_args",
		"a b c d e f g h i j k l\n",
	);

	// A `ref` scalar param used as a METHOD receiver (every `\{refparam}` in an
	// interpolation lowers to `param.to_string()`) handed the method the caller
	// variable's ADDRESS: the receiver prep dereferenced the ref slot once
	// (yielding &caller-storage) and the simple-target value load was gated off
	// for ref receivers — so int_to_string formatted the address and every
	// interpolation of a `ref int` printed a huge garbage number that looked
	// like a callee-side stack-arg mis-read (FOLLOWUP.md "aarch64: functions
	// with more than 8 parameters read garbage"). The value load now applies to
	// non-string ref receivers; struct/trait/class receivers keep passing
	// addresses and `ref self` methods keep receiving &storage.
	batch.test(
		"ref scalar params read as values through method calls",
		`
import System

func describe = (ref int a, ref bool flag, ref float ratio, out string) {
  return "a=\\{a} flag=\\{flag} ratio=\\{ratio}"
}

pub func main = () {
  var a = 41
  var flag = true
  var float ratio = 2.5
  Console.write_line(describe(ref a, ref flag, ref ratio))
}
`,
		"ref_scalar_receiver_value",
		"a=41 flag=true ratio=2.5\n",
		{ raw: true },
	);

	// A `ref` STRUCT param's methods still receive the instance by address (the
	// receiver deref stops at &caller-storage) and mutations through them reach
	// the caller's variable — guarding the fix above against over-dereferencing
	// non-simple receivers.
	batch.test(
		"ref struct param receiver stays by address",
		`
import System

mv struct Acc {
  var int n = 0
  pub func bump = (ref self) {
    self.n = self.n + 1
  }
  pub func get = (self, out int) {
    return self.n
  }
}

func describe = (ref Acc a, out string) {
  a.bump()
  return "n=\\{a.get()} raw=\\{a.n}"
}

pub func main = () {
  var Acc a = Acc()
  Console.write_line(describe(ref a))
  Console.write_line("\\{a.n}")
}
`,
		"ref_struct_receiver_address",
		"n=1 raw=1\n1\n",
		{ raw: true },
	);

	// A method call returning an ENUM WITH DATA rides sret like a struct, but the
	// call site's sret temp was sized with get_struct_size — which answers the
	// 8-byte default for an enum name (enums live in status.enums, not structs).
	// The callee's tag+payload blob copy then ran past the slot into the frame's
	// saved-register area: List<Item>.pop's inline `move` memcpy'd 32 bytes into
	// an 8-byte slot, clobbering the saved x19/x29, and the caller crashed on its
	// first x29-relative access (SIGSEGV, exit 139) right after the pop returned.
	// Any `List<mv-enum>` element pop/shape crashed — `match l.pop() { … }` was
	// just the shape that surfaced it (the C backend ran the same program fine).
	batch.test(
		"enum-with-data method return sret temp holds the blob",
		`
import System

mv enum Item {
  case missing
  case small(int id)
  case big(int id, int a, int b)
}

pub func main = (Init init) {
  var List<Item> l = List<Item>()
  l.push(Item.small(1))
  l.push(Item.big(2, 3, 4))
  var int total = 0
  while l.length > 0 {
    match l.pop() {
      case .missing { total += 0 }
      case .small(v) { total += v }
      case .big(id, a, b) { total += id + a + b }
    }
  }
  Console.write("\\{total} \\{l.length}")
}
`,
		"enum_sret_call_temp",
		"10 0",
		{ raw: true },
	);

	// The plain-variable form exercises the same path INSIDE the callee (pop's
	// own `return self.items.move(idx)` is a method call returning the enum) —
	// the standalone pop corrupted its own frame even when the caller never
	// matched on the result.
	batch.test(
		"enum-with-data pop into a variable",
		`
import System

mv enum Item {
  case missing
  case small(int id)
}

pub func main = (Init init) {
  var List<Item> l = List<Item>()
  l.push(Item.small(7))
  while l.length > 0 {
    var it = l.pop()
    match it {
      case .missing { Console.write("missing\\n") }
      case .small(v) { Console.write("\\{v}\\n") }
    }
  }
  Console.write("\\{l.length}")
}
`,
		"enum_pop_var",
		"7\n0",
		{ raw: true },
	);

	// A `+` chain inside a match ARM (`total += a + b`) inside a loop is
	// loop-invariant ONLY in its arm-scoped payload terms. The VN hoist never
	// saw the bindings (they're scoped by the match build, never written by a
	// statement), so it lifted the chain into the loop preheader — where the
	// arm's names are out of scope and build_value_node's fallback emitted bare
	// global symbols (`adrp x0, a@PAGE`) that failed to link. The hoist now
	// treats arm payload bindings as loop-internal names and refuses those
	// chains.
	batch.test(
		"match arm payload chain not hoisted out of scope",
		`
import System

mv enum Pair {
  case none
  case two(int a, int b)
}

pub func main = (Init init) {
  var List<Pair> l = List<Pair>()
  l.push(Pair.two(3, 4))
  l.push(Pair.two(5, 6))
  var int total = 0
  var int i = 0
  while i < l.length; i += 1 {
    match l.at_or_panic(i) {
      case .none { total += 0 }
      case .two(a, b) { total += a + b }
    }
  }
  Console.write("\\{total}")
}
`,
		"match_arm_chain_scope",
		"18",
		{ raw: true },
	);

	// The register allocator's backward liveness walk killed a variable at a
	// statement that reads AND writes it (`n = n * 16 + digit`), so `n` looked
	// dead above it and shared a register with `code` (921 instead of 233).
	batch.test(
		"a variable read and written by one statement stays live above it",
		`
func hex4 = (string raw, int at, out int) {
	var n = 0
	for k of 0 .. 4 {
		const code = raw.at_or(at + k, ' ') as int
		const digit = match code {
			case 48..=57 -> code - 48
			case 65..=70 -> code - 55
			case 97..=102 -> code - 87
			case _ -> 0
		}
		n = n * 16 + digit
	}
	return n
}

Console.write("\\{hex4("00e9", 0)} \\{hex4("x7FFF", 1)}")
`,
		"regalloc_read_write_stmt",
		"233 32767",
		{ js: true },
	);

	// `var s = ""` reassigned later is strdup'd at its declaration (malloc +
	// memcpy) — calls the NIR never showed, so `flag` landed in caller-saved x12
	// and the strdup clobbered it: the dead branch's store ran (printed 1).
	batch.test(
		"a literal string declaration is a call point for liveness",
		`
func f = (out int) {
	var flag = false
	var s = ""
	if flag {
		s = "z".copy()
	}
	return s.length
}

Console.write("\\{f()}")
`,
		"regalloc_strdup_call_point",
		"0",
		{ js: true },
	);

	// A method's float param read often enough to be planned into a callee-saved
	// d register: the entry load was emitted for x registers only, so every
	// read of `y` saw whatever d10 held (TerminalView's cursor drew at y = 0).
	batch.test(
		"a method's register-planned float param is loaded at entry",
		`
struct Drawer {
	var pad = 4.0
	var cell = 16.0
	var cur_row = 2
	var shape = 0

	func row = (self, int row) {
		const y = self.pad + row as float * self.cell
		self.show(row, 10 + row, y)
	}

	func put = (self, float x, float y, float w, float h) {
		Console.write_line("\\{x} \\{y} \\{w} \\{h}")
	}

	func show = (self, int row, int line, float y) {
		if self.cur_row != row {
			return
		}
		const cw = self.cell / 2.0
		const ch = self.cell
		const x = self.pad + line as float
		switch {
			case self.shape == 1 {
				self.put(x, y, 2.0, ch)
			}
			case _ {
				self.put(x, y, cw, 1.0)
				self.put(x, y + ch - 1.0, cw, 1.0)
				self.put(x, y, 1.0, ch)
				self.put(x + cw - 1.0, y, 1.0, ch)
			}
		}
	}
}

const d = Drawer()
d.row(0)
d.row(2)
`,
		"method_float_param_entry_load",
		"16.0 36.0 8.0 1.0\n16.0 51.0 8.0 1.0\n16.0 36.0 1.0 16.0\n23.0 36.0 1.0 16.0\n",
		{ js: true },
	);

	// The loop-promotion walk skipped `if`/`switch` arms, so `i` sat in a
	// register while the call wrote its slot (the write was lost). The C
	// side typed `i + 1` as `ref int` and took the address of an rvalue.
	batch.test(
		"a ref arg inside a loop's if arm reaches the loop variable",
		`
mv struct Parser {
	mv params = List<int>()

	func param = (self, int at, out int) {
		return self.params.at_or(at, -1)
	}

	func color = (self, ref int i, out int) {
		const kind = self.param(i + 1)
		if kind == 5 {
			const n = self.param(i + 2)
			i += 2
			return n
		}
		return -1
	}

	func walk = (self, out int) {
		var i = 0
		var n = 0
		while i < self.params.length {
			const p = self.params.at_or(i, 0)
			switch {
				case p == 38 {
					n += self.color(ref i)
				}
				case _ {
					n += 100
				}
			}
			if p == 48 {
				n += self.color(ref i) * 1000
			}
			i += 1
		}
		return n * 10 + i
	}
}

var p = Parser()
for v of [1, 38, 5, 9, 48, 5, 7, 2] {
	p.params.push(v)
}
Console.write_line("\\{p.walk()}")
`,
		"ref_arg_in_loop_arm",
		"73098\n",
		{ js: true },
	);

	// A local \`const\` array of literals is static data labelled with its
	// own name, so two functions' \`codes\` (or a function named \`codes\`)
	// failed to assemble: "symbol 'codes' is already defined".
	batch.test(
		"local const arrays in different functions keep their own data",
		`
import System

func codes = (out int) {
	return 7
}

func first = (out int) {
	const codes = [15, 17, 18]
	return codes.at_or(1, 0)
}

func second = (out int) {
	const codes = [4, 5]
	return codes.at_or(0, 0)
}

pub func main = () {
	Console.write_line("\\{codes()} \\{first()} \\{second()}")
}
`,
		"local_const_array_labels",
		"7 17 4\n",
		{ raw: true, js: true },
	);

	// A fixed-length array param is passed as a pointer, but its type name is the
	// element's, so a `uint32[4]` (or `uint8`/`int16`/`float32` one) was spilled
	// to its slot with the element's width — `str w0` — cutting the address.
	batch.test(
		"narrow-element fixed array params keep their address",
		`
func third = (uint32[4] xs, out uint32) => xs.at(2)
func second = (uint8[4] xs, out uint8) => xs.at(1)
func last = (int16[4] xs, out int16) => xs.at(3)
func high = (float32[2] xs, out float32) => xs.at(1)
func copy_in = (uint32[4] src, ref uint32[4] dst) {
	for i of 0 .. 4 {
		dst.set(i, src.at(i))
	}
}
const uint32[4] words = [5, 6, 7, 8]
const uint8[4] bytes = [1, 2, 3, 4]
const int16[4] halves = [1, 2, 3, -4]
const float32[2] floats = [1.5, 2.5]
var uint32[4] copied = [0, 0, 0, 0]
copy_in(words, ref copied)
Console.write("\\{third(words)} \\{second(bytes)} \\{last(halves)} \\{high(floats)} \\{copied.at(3)}")
`,
		"narrow_fixed_array_params",
		"7 2 -4 2.5 8",
	);
});

describe("stack array literal zero stores", () => {
	const batch = output_batch("stack_array_zero_init");

	test("zero elements store xzr directly and pair consecutive slots", () => {
		const parsed = parse_raw(
			`import System

func zeros = (out float) {
	var float[4] a = [0.0, 0.0, 0.0, 0.0]
	return a.at(0)
}

pub func main = () {}
`,
			{ arch: "aarch64" },
		);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		const body = (result.code as string).slice(
			(result.code as string).indexOf("zeros:"),
			(result.code as string).indexOf("_main:"),
		);
		expect(body).toContain("stp xzr, xzr, [x29,");
		// No `mov x0, #0` fill before each zero store.
		expect(body.match(/mov x0, #0\n/g)?.length ?? 0).toBeLessThanOrEqual(1);
	});

	batch.test(
		"negative zero keeps its sign bit in a local array literal",
		`import System

pub func main = (Init init) {
	var float[2] z = [-0.0, 0.0]
	Console.write_line("\\{z.at(0)} \\{z.at(1)}")
}
`,
		"stack_array_negative_zero",
		"-0.0 0.0\n",
		{ raw: true },
	);
});
