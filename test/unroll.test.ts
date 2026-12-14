import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { set_loop_unrolling_enabled } from "../src/build_aarch64/unroll.ts";
import { parse_raw } from "./parse_with_imports.ts";

// The unroller ships default-off (pending ASM_PLAN_2 tranche B); these tests
// exercise it explicitly.
set_loop_unrolling_enabled(true);

/**
 * Full unrolling of fixed-trip loops (ASM_PLAN_2 tranche A): `while i < B`
 * with B an integer literal, a 0-init/+1-step induction the body never
 * reads, and no break/continue at this level → the loop machinery is
 * deleted and the body is emitted B straight times. Everything else keeps
 * its loop.
 */

function compile(source: string): string {
	const parsed = parse_raw(source, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64" });
	expect(result.errors ?? []).toEqual([]);
	return result.code;
}

/** The user `f` body: from the line-anchored `f:` label to `_main:`. A
 *  plain indexOf("f:") can't be used — the joined System library's
 *  functions (e.g. `string_index_of:`) contain the substring, and its
 *  functions surround the user code in the single-TU build. */
function user_fn(code: string): string {
	const start = code.search(/^f:$/m);
	const end = code.search(/^_main:$/m);
	expect(start).toBeGreaterThan(-1);
	expect(end).toBeGreaterThan(start);
	return code.slice(start, end);
}

const KERNEL = `
import System

func kernel = (float cr, float ci, out int) {
	var zr = 0.0
	var zi = 0.0
	var tr = 0.0
	var ti = 0.0
	var outer = 0
	while outer < 10; outer += 1 {
		var inner = 0
		while inner < 5; inner += 1 {
			zi = (zr + zr) * zi + ci
			zr = tr - ti + cr
			tr = zr * zr
			ti = zi * zi
		}
		if tr + ti > 4.0 {
			return 0
		}
	}
	return 1
}
pub func main = () {}
`;

test("mandelbrot kernel: a 10-trip outer stays a loop around the unrolled inner", () => {
	const code = compile(KERNEL);
	const fn = code.slice(code.indexOf("kernel:"), code.indexOf("main:"));
	// The outer runs 10 times, past the 8-trip cap (MAX_TRIP), so it keeps
	// its loop; the 5-trip inner unrolls inside it.
	const loops = (fn.match(/\.while_\d+:/g) ?? []).length;
	expect(loops).toBe(1);
	// 5 copies of the inner's 4-statement FP chain.
	const fp = (fn.match(/^\s*f(mul|add|sub)/gm) ?? []).length;
	expect(fp).toBeGreaterThanOrEqual(20);
});

test("mandelbrot kernel composes within the cap: both loops unroll", () => {
	const code = compile(KERNEL.replace("outer < 10", "outer < 8"));
	const fn = code.slice(code.indexOf("kernel:"), code.indexOf("main:"));
	// Outer-first composition (tranche E addendum): the inner's init is a
	// literal 0, so it plans under every outer copy → both loops are gone.
	const loops = (fn.match(/\.while_\d+:/g) ?? []).length;
	expect(loops).toBe(0);
	// 8 × 5 × 4 FP ops of straight-line inner chain.
	const fp = (fn.match(/^\s*f(mul|add|sub)/gm) ?? []).length;
	expect(fp).toBeGreaterThanOrEqual(35);
});

test("outer with a non-plannable nested body stays a loop", () => {
	const code = compile(
		`
import System

func kernel = (int n, out int) {
	var zr = 0.0
	var zi = 0.0
	var outer = 0
	while outer < 10; outer += 1 {
		var inner = 0
		while inner < n; inner += 1 {
			zi = (zr + zr) * zi + 1.0
			zr = zr * zr
		}
	}
	return 1
}
pub func main = () {}
`,
	);
	// The inner's bound is a param → it never plans → the composition gate
	// keeps the outer a loop too (the clang shape: outer looped).
	const fn = code.slice(code.indexOf("kernel:"), code.indexOf("main:"));
	expect((fn.match(/\.while_\d+:/g) ?? []).length).toBe(2);
});

test("induction-index reads unroll with constant substitution", () => {
	const code = compile(
		`
import System

pub func main = () {
	var b = Buffer<float>()
	b.alloc_float(8)
	if b.cap >= 8 {
		var i = 0
		while i < 8; i += 1 {
			b.store_float(i, 1.0)
		}
	}
}
`,
	);
	// Loop machinery gone; the copies store with constant indices.
	const fn = code.slice(code.indexOf("pub func main"), code.length);
	expect(fn).not.toContain(".while_");
});

test("non-literal bound keeps the loop", () => {
	const code = compile(
		`
import System

func f = (int n) {
	if n >= 1 {
		var i = 0
		while i < n; i += 1 {
			var int x = 0
		}
	}
}
pub func main = () {}
`,
	);
	expect(code).toContain(".while_");
});

test("break at this loop level keeps the loop", () => {
	const code = compile(
		`
import System

func f = () {
	var i = 0
	while i < 8; i += 1 {
		if i == 3 {
			break
		}
	}
}
pub func main = () {}
`,
	);
	expect(code).toContain(".while_");
});

test("break inside a NESTED loop keeps both loops looping", () => {
	const code = compile(
		`
import System

func f = (out int) {
	var i = 0
	while i < 4; i += 1 {
		var j = 0
		while j < 3; j += 1 {
			if j == 1 {
				break
			}
			j += 1
		}
	}
	return 7
}
pub func main = () {}
`,
	);
	// Outer contains a nested loop → outer stays; the inner's own break
	// rejects the inner's unroll → both remain loops (two end labels).
	const fn = user_fn(code);
	expect((fn.match(/\.end_while_\d+:/g) ?? []).length).toBe(2);
});

test("non-scalar declaration keeps the loop", () => {
	const code = compile(
		`
import System

func f = () {
	var i = 0
	while i < 4; i += 1 {
		var string s = "x"
	}
}
pub func main = () {}
`,
	);
	expect(code).toContain(".while_");
});

test("default is off; kill-switch restores the loop emission", () => {
	set_loop_unrolling_enabled(false);
	try {
		const code = compile(KERNEL);
		expect(code).toContain(".while_");
	} finally {
		set_loop_unrolling_enabled(true);
	}
});

test("behavioral: unrolled recurrence chains print exact results", async () => {
	// x = x*2 + 1 five times from x=0 → 31; nested 3×2 grid of the same →
	// deterministic; both shapes ride the unrolled path.
	const { default: build_and_check_output } = await import("./build_and_check_output");
	await build_and_check_output(
		`
import System

func chain = (out float) {
	var x = 0.0
	var i = 0
	while i < 5; i += 1 {
		x = x * 2.0 + 1.0
	}
	return x
}

func grid = (out float) {
	var x = 0.0
	var outer = 0
	while outer < 3; outer += 1 {
		var inner = 0
		while inner < 2; inner += 1 {
			x = x + 0.5
		}
	}
	return x
}
pub func main = () {
	Console.write("\\{chain()} \\{grid()}")
}
`,
		"unroll_chain",
		"31.0 3.0",
		true,
	);
});

test("comparison must be `<` — count-down shapes keep their loop", () => {
	const code = compile(
		`
import System

func f = (out int) {
	var i = 0
	while i > 5; i += 1 {
		var int x = 0
	}
	return 1
}
pub func main = () {}
`,
	);
	// The trip-count arithmetic is bound - init — a `>` bound would have
	// miscompiled into 5 copies of a loop that never runs.
	const fn = user_fn(code);
	expect(fn).toContain(".while_");
});

test("non-zero literal init unrolls with per-copy constants", () => {
	const code = compile(
		`
import System

func f = (out float) {
	var acc = 0.0
	var i = 2
	while i < 5; i += 1 {
		acc = acc + i as float
	}
	return acc
}
pub func main = () {}
`,
	);
	const fn = user_fn(code);
	// Trips 2, 3, 4 — the plan's init is the literal, not just 0.
	expect(fn).not.toContain(".while_");
	expect((fn.match(/mov x0, #[234]\n/g) ?? []).length).toBeGreaterThanOrEqual(3);
});

test("zero-trip loop unrolls to the post-loop store only", async () => {
	const { default: build_and_check_output } = await import("./build_and_check_output");
	await build_and_check_output(
		`
import System

func f = (out int) {
	var i = 5
	while i < 5; i += 1 {
		var int x = 0
	}
	return i
}
pub func main = () {
	Console.write("\\{f()}")
}
`,
		"unroll_zero_trip",
		"5",
		true,
	);
});

test("composition: outer index-constant unroll constant-folds the inner init", () => {
	const code = compile(
		`
import System

func kernel = (out float) {
	var acc = 0.0
	var i = 0
	while i < 3; i += 1 {
		var int j = i + 1
		while j < 3; j += 1 {
			acc = acc + i as float * 10.0 + j as float
		}
	}
	return acc
}
pub func main = () {}
`,
	);
	const fn = code.slice(code.indexOf("kernel:"), code.indexOf("main:"));
	// `j = i + 1` resolves per outer copy (k+1) → the inner plans under
	// every copy → both loops are gone.
	expect(fn).not.toContain(".while_");
});

test("behavioral: composed double loop prints exact pair sums (incl. zero-trip copy)", async () => {
	const { default: build_and_check_output } = await import("./build_and_check_output");
	await build_and_check_output(
		`
import System

func pairs = (out float) {
	var acc = 0.0
	var i = 0
	while i < 4; i += 1 {
		var int j = i + 1
		while j < 4; j += 1 {
			acc = acc + i as float * 10.0 + j as float
		}
	}
	return acc
}
pub func main = () {
	Console.write("\\{pairs()}")
}
`,
		"unroll_compose",
		"54.0",
		true,
	);
});

test("composition gate: non-constant inner init keeps both loops", () => {
	const code = compile(
		`
import System

func f = (int n, out int) {
	var i = 0
	while i < 3; i += 1 {
		var int j = n + 1
		while j < 3; j += 1 {
			var int x = 0
		}
	}
	return 1
}
pub func main = () {}
`,
	);
	// `j = n + 1` never resolves (n is a param) → the inner rejects under
	// every copy → the outer rejects too. Both stay loops.
	const fn = user_fn(code);
	expect((fn.match(/\.while_\d+:/g) ?? []).length).toBe(2);
});

test("composition gate: inner break at its own level keeps both loops", () => {
	const code = compile(
		`
import System

func f = (out int) {
	var i = 0
	while i < 3; i += 1 {
		var int j = i + 1
		while j < 3; j += 1 {
			if j == 1 {
				break
			}
		}
	}
	return 1
}
pub func main = () {}
`,
	);
	// The break targets the inner loop; unrolling the inner would delete
	// its target, and the outer inherits the rejection via the gate.
	const fn = user_fn(code);
	expect((fn.match(/\.while_\d+:/g) ?? []).length).toBe(2);
});

test("unrolled induction reads fold inside int-op operands (promoted in-place bypass)", async () => {
	// Regression (ASM_PLAN_3, mandelbrot corruption receipt): a promoted
	// induction read as an int-op OPERAND must fold to the copy's constant.
	// The direct-source selectors (int trees, root-op in-place sources)
	// read the operand's promoted REGISTER, which still holds the pre-loop
	// init during emission — with the stale read, `128 >> bit` evaluated
	// with bit=0 in every copy (checksum 1024 instead of 255; mandelbrot's
	// checksum was wrong the same way).
	const { default: check_output } = await import("./check_output");
	const parsed = parse_raw(
		`
import System

func mb = (float cr, float ci, out int) {
	var zr = 0.0
	var zi = 0.0
	var outer = 0
	while outer < 10; outer += 1 {
		zi = (zr + zr) * zi + ci
		zr = zr * zr - zi * zi + cr
	}
	if zr * zi > 4.0 {
		return 0
	}
	return 1
}

pub func main = (Init init) {
	var checksum = 0
	var bit = 0
	while bit < 8; bit += 1 {
		const int xi = bit * 3
		const float cr = (xi as float) * 0.5 - 1.5
		const int r = mb(cr, 0.5)
		if r == 1 {
			checksum = checksum + (128 >> bit)
		}
	}
	Console.write("checksum \\{checksum}\\n")
}
`,
		{ arch: "aarch64" },
	);
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", audit: true });
	expect(result.errors ?? []).toEqual([]);
	await check_output("unroll_induction_operand_fold", result, "checksum 255", {
		arch: "aarch64",
		audit: true,
	});
});

test("behavioral: a composed pair loop with SLP-hinted declares stays exact", async () => {
	// nbody's shape: `j = i + 1` composes under the outer copies, and the
	// SLP planner hints (dx, dy) as a lane pair. Inside an unrolled copy the
	// pair declares decline to fuse, so the `dx*dx + dy*dy` square-sum must
	// not read dy from the vector lane (it lives in its slot) — and the
	// duplicate-load pass must not serve copy 2's reload of dy's slot from
	// copy 1's register.
	const { default: build_and_check_output } = await import("./build_and_check_output");
	await build_and_check_output(
		`
import System

struct Body {
	var float x
	var float y
	var float z
	var float vx
	var float vy
	var float vz
}

func step = (ref Body[3] bodies) {
	var i = 0
	while i < 3; i += 1 {
		const bi_x = bodies.at(i).x
		const bi_y = bodies.at(i).y
		const bi_z = bodies.at(i).z
		var vx = bodies.at(i).vx
		var vy = bodies.at(i).vy
		var j = i + 1
		while j < 3; j += 1 {
			const dx = bi_x - bodies.at(j).x
			const dy = bi_y - bodies.at(j).y
			const dz = bi_z - bodies.at(j).z
			const d_sq = dx * dx + dy * dy + dz * dz
			vx = vx - dx * d_sq
			vy = vy - dy * d_sq
		}
		bodies.at(i).vx = vx
		bodies.at(i).vy = vy
	}
}

pub func main = () {
	var Body[3] bodies = [
		Body(1.0, 2.0, 3.0, 0.0, 0.0, 0.0),
		Body(4.0, 7.0, 5.0, 0.0, 0.0, 0.0),
		Body(-2.0, 1.0, 0.5, 0.0, 0.0, 0.0),
	]
	step(ref bodies)
	Console.write("\\{bodies.at(0).vx} \\{bodies.at(0).vy} \\{bodies.at(1).vx} \\{bodies.at(1).vy}")
}
`,
		"unroll_pair_slp",
		"65.25 173.75 -553.5 -553.5",
		true,
	);
});

describe("unroll_callee_saves", () => {
	// A fully-unrolled loop releases each copy's pinned element registers so
	// the next copy reuses them — but the function still writes them, so its
	// prologue must save every callee-saved register it touches (nbody's
	// `advance` wrote x25/x26 unsaved).

	const SOURCE = `
import System

struct Body {
	var x = 0.0
	var y = 0.0
	var z = 0.0
	var vx = 0.0
	var vy = 0.0
	var vz = 0.0
	var mass = 0.0
}
func advance = (ref Body[5] bodies, float dt) {
	var i = 0
	while i < 5; i += 1 {
		const float bi_x = bodies.at(i).x
		const float bi_y = bodies.at(i).y
		const float bi_z = bodies.at(i).z
		var float vx = bodies.at(i).vx
		var float vy = bodies.at(i).vy
		var float vz = bodies.at(i).vz
		const float mass_i = bodies.at(i).mass

		var int j = i + 1
		while j < 5; j += 1 {
			const float dx = bi_x - bodies.at(j).x
			const float dy = bi_y - bodies.at(j).y
			const float dz = bi_z - bodies.at(j).z

			const float bj_mass = bodies.at(j).mass
			const float d_sq = dx * dx + dy * dy + dz * dz
			const float dist = Math.sqrt(d_sq)
			const float mag = dt / (d_sq * dist)

			const bj_mass_mag = bj_mass * mag
			vx = vx - dx * bj_mass_mag
			vy = vy - dy * bj_mass_mag
			vz = vz - dz * bj_mass_mag

			const bi_mass_mag = mass_i * mag
			bodies.at(j).vx = bodies.at(j).vx + dx * bi_mass_mag
			bodies.at(j).vy = bodies.at(j).vy + dy * bi_mass_mag
			bodies.at(j).vz = bodies.at(j).vz + dz * bi_mass_mag
		}

		bodies.at(i).vx = vx
		bodies.at(i).vy = vy
		bodies.at(i).vz = vz

		bodies.at(i).x = bi_x + dt * vx
		bodies.at(i).y = bi_y + dt * vy
		bodies.at(i).z = bi_z + dt * vz
	}
}


pub func main = (Init init) {
	var Body[5] bodies = [Body(), Body(), Body(), Body(), Body()]
	var i = 0
	while i < 5; i += 1 {
		bodies.at(i).x = (i as float) * 1.5
		bodies.at(i).mass = 1.0 + (i as float)
	}
	var n = 0
	while n < 10; n += 1 {
		advance(ref bodies, 0.01)
	}
	Console.write("\\{bodies.at(0).vx}\\n")
}
`;

	function saved_and_written(
		asm: string,
		name: string,
	): { saved: Set<string>; written: Set<string> } {
		const start = asm.indexOf(`\n${name}:\n`);
		expect(start).toBeGreaterThanOrEqual(0);
		const body = asm.slice(start, asm.indexOf(".p2align", start + 1)).split("\n");
		const saved = new Set<string>();
		const written = new Set<string>();
		for (const raw of body) {
			const t = raw.trim();
			const push = /^(?:str (x\d+)|stp (x\d+), (x\d+)), \[sp, #-\d+\]!$/.exec(t);
			if (push) {
				for (const r of [push[1], push[2], push[3]]) if (r) saved.add(r);
				continue;
			}
			const def = /^(?!str|stp|ldp x29|cmp|tst|cb|b)[a-z.0-9]+ (x(?:19|2[0-8]))\b/.exec(t);
			if (def && !/\[sp\], #\d+$/.test(t)) written.add(def[1]);
		}
		return { saved, written };
	}

	test("an unrolled loop's pinned registers are saved by the prologue", () => {
		const parsed = parse_raw(SOURCE, { arch: "aarch64" });
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		const { saved, written } = saved_and_written(result.code ?? "", "advance");
		for (const r of written) expect(saved, r).toContain(r);
	});
});
