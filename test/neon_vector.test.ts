import path from "node:path";

import { expect, test } from "vite-plus/test";

import build from "../src/build";
import {
	neon_vectorization_enabled,
	set_neon_vectorization_enabled,
} from "../src/build_aarch64/neon_emit";
import { cached_compile } from "./build_cache";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("neon_vector");

/**
 * Phase 4 NEON auto-vectorization tranche 1 (ASM_PLAN): elementwise float
 * loops (`while i < n` count-ups whose body is straight-line load_float /
 * store_float traffic at index i) lower to a 2-lane .2d vector loop that
 * runs before the unchanged scalar loop (the tail). Every test compiles for
 * aarch64; soundness rejections must leave the output scalar-only, and the
 * behavioral runs must print exact results on both backends. (Loop-bearing
 * functions carry the `n <= b.cap` guard the checker requires to verify the
 * load/store bounds constraints — the same shape spectral-norm.nm uses.)
 */

function compile_aarch64(source: string): string {
	// Warm-run cache (test/build_cache.ts): keyed by the program plus the
	// NEON toggle state, since these tests flip it to prove what does and
	// does not vectorize.
	const cached = cached_compile(source, {
		arch: "aarch64",
		raw: true,
		audit: true,
		folder: path.resolve("test", "out", "neon_vector_cache"),
		extra: neon_vectorization_enabled() ? "neon:on" : "neon:off",
		parse: (s) => parse_raw(s, { arch: "aarch64" }),
		build: (root, options) => build(root as never, options as never),
	});
	if (!cached) throw new Error("cached_compile failed");
	expect(cached.parse_errors).toEqual([]);
	expect(cached.build_errors).toEqual([]);
	return cached.code;
}

function compiles_without_vector(source: string): string {
	const code = compile_aarch64(source);
	expect(code).not.toContain(".Lneon_");
	return code;
}

/** For shapes the checker itself rejects (unprovable bounds), the vectorizer
 *  must still never fire: compile leniently and assert no vector loop. */
function compiles_lenient_without_vector(source: string): void {
	const parsed = parse_raw(source, { arch: "aarch64" });
	const result = build(parsed.root, { arch: "aarch64" });
	expect((result.code as string).includes(".Lneon_")).toBe(false);
}

const INIT_LOOP = `
import System

func fill = (ref Buffer<float> u, ref Buffer<float> v, int n) {
	if n <= u.cap && n <= v.cap {
		var i = 0
		while i < n; i += 1 {
			u.store_float(i, 1.0)
			v.store_float(i, 1.0)
		}
	}
}
pub func main = () {
	var u = Buffer<float>()
	var v = Buffer<float>()
	u.alloc_float(5)
	v.alloc_float(5)
	if u.cap >= 5 && v.cap >= 5 {
		fill(ref u, ref v, 5)
		Console.write("\\{u.load_float(0)} \\{u.load_float(4)} \\{v.load_float(2)}")
	}
}
`;

test("elementwise float loop emits a 2-lane NEON vector loop plus scalar tail", () => {
	const code = compile_aarch64(INIT_LOOP);
	expect(code).toContain(".Lneon_0:");
	// Copy coalescing substitutes n's staging mv, so the lane count
	// reads its arrival register directly.
	expect(code).toMatch(/asr x9, x\d+, #1/);
	expect(code).toContain("mov x10, #0");
	expect(code).toContain("cmp x10, x9");
	expect(code).toContain("b.hs .Lneon_0_end");
	// Two distinct Buffers → two pinned data pointers (stores to both).
	expect(code).toContain("str q0, [x11, x10, lsl #4]");
	expect(code).toContain("str q0, [x12, x10, lsl #4]");
	// Induction sync hands the scalar tail the vector loop's exit counter.
	expect(code).toContain("lsl x0, x10, #1");
	// The scalar loop is still emitted (the tail).
	expect(code).toContain(".while_");
	expect(code).toContain(".end_while_");
});

test("same-buffer load+store elementwise loop vectorizes with one pinned pointer", () => {
	const code = compile_aarch64(`
import System

func double_all = (ref Buffer<float> b, int n) {
	if n <= b.cap {
		var i = 0
		while i < n; i += 1 {
			b.store_float(i, b.load_float(i) * 2.0)
		}
	}
}
pub func main = () {}
`);
	expect(code).toContain(".Lneon_0:");
	expect(code).toContain("ldr q0, [x11, x10, lsl #4]");
	expect(code).toContain("str q0, [x11, x10, lsl #4]");
	expect(code).toContain("fmul v0.2d, v0.2d, v1.2d");
	// The float literal splats across both lanes — leaves land in their
	// operand register directly, so the literal rides v1 beside the load.
	expect(code).toContain("dup v1.2d, v1.d[0]");
});

test("per-lane temps ride v-registers through the vector body", () => {
	const code = compile_aarch64(`
import System

func scale = (ref Buffer<float> a, ref Buffer<float> b, int n) {
	if n <= a.cap && n <= b.cap {
		var i = 0
		while i < n; i += 1 {
			const float x = a.load_float(i) * 2.0
			b.store_float(i, x + 1.0)
		}
	}
}
pub func main = () {}
`);
	expect(code).toContain(".Lneon_0:");
	// temp def → lane register, then read back by the store's value.
	// temp def → lane register, read back by the store's value. The
	// staging copies fold away (fp_dce's vector-copy coalescing): group 0
	// computes the temp and the stored value in v0 directly.
	expect(code).toMatch(
		/fmul v0\.2d, v0\.2d, v1\.2d\n(.*\n){2}fadd v0\.2d, v0\.2d, v1\.2d\nstr q0,/,
	);
	expect(code).not.toContain("mov v4.16b, v0.16b");
});

test("kill-switch restores scalar-only emission", () => {
	set_neon_vectorization_enabled(false);
	try {
		const code = compile_aarch64(INIT_LOOP);
		expect(code).not.toContain(".Lneon_");
		expect(code).not.toContain("asr x9, x9, #1");
	} finally {
		set_neon_vectorization_enabled(true);
	}
});

test("float reduction is NOT vectorized (reassociation forbidden)", () => {
	compiles_without_vector(`
import System

func dot = (ref Buffer<float> a, ref Buffer<float> b, int n, out float) {
	if n <= a.cap && n <= b.cap {
		var float acc = 0.0
		var i = 0
		while i < n; i += 1 {
			acc = acc + a.load_float(i) * b.load_float(i)
		}
		return acc
	}
	return 0.0
}
pub func main = () {}
`);
});

test("shifted element index (+1, two buffers) IS vectorized (event-order rule)", () => {
	// The ASM_PLAN_4-era lane-aliasing rejection is superseded: reads may
	// shift by a literal c >= 1 (scalar iteration k reads base+k+c before
	// iteration k+c writes it; the group loads all lanes before any store).
	const code = compile_aarch64(`
import System

pub func main = () {
	var a = Buffer<float>()
	a.alloc_float(9)
	var b = Buffer<float>()
	b.alloc_float(9)
	if b.cap >= a.cap {
		var i = 0
		while i < a.cap - 1; i += 1 {
			b.store_float(i, a.load_float(i + 1))
		}
	}
	Console.write("done")
}
`);
	expect(code).toContain(".Lneon_");
});

test("non-zero induction init is NOT vectorized", () => {
	compiles_without_vector(`
import System

func run = (ref Buffer<float> b, int n) {
	if n <= b.cap {
		var i = 1
		while i < n; i += 1 {
			b.store_float(i, 1.0)
			i += 1
		}
	}
}
pub func main = () {}
`);
});

test("bound assigned inside the loop is NOT vectorized", () => {
	// (Growing the bound also makes the index unprovable.)
	compiles_lenient_without_vector(`
import System

func run = (ref Buffer<float> b, int n) {
	if n <= b.cap {
		var m = n
		var i = 0
		while i < m; i += 1 {
			b.store_float(i, 1.0)
			i += 1
			m = m + 1
		}
	}
}
pub func main = () {}
`);
});

test("loop-carried temp (read in its own defining statement) is NOT vectorized", () => {
	compiles_without_vector(`
import System

func run = (ref Buffer<float> a, ref Buffer<float> b, int n) {
	if n <= a.cap && n <= b.cap {
		var float x = 0.0
		var i = 0
		while i < n; i += 1 {
			x = x + a.load_float(i)
			b.store_float(i, x)
		}
	}
}
pub func main = () {}
`);
});

test("control flow inside the loop body is NOT vectorized", () => {
	compiles_without_vector(`
import System

func run = (ref Buffer<float> b, int n) {
	if n <= b.cap {
		var i = 0
		while i < n; i += 1 {
			if i > 2 {
				b.store_float(i, 1.0)
			}
			i += 1
		}
	}
}
pub func main = () {}
`);
});

test("arithmetic element index (row * w + col) is NOT vectorized", () => {
	compiles_lenient_without_vector(`
import System

func run = (ref Buffer<float> m, int w, int h) {
	if w * h <= m.cap {
		var row = 0
		while row < h; row += 1 {
			var col = 0
			while col < w; col += 1 {
				m.store_float(row * w + col, 0.5)
				col += 1
			}
			row += 1
		}
	}
}
pub func main = () {}
`);
});

batch.test(
	"behavioral: elementwise vector loop prints exact results",
	`
import System

func scale_into = (ref Buffer<float> a, ref Buffer<float> b, int n) {
	if n <= a.cap && n <= b.cap {
		var i = 0
		while i < n; i += 1 {
			const float x = a.load_float(i) * 2.0
			b.store_float(i, x + 1.0)
		}
	}
}
pub func main = (Init init) {
	var a = Buffer<float>()
	var b = Buffer<float>()
	a.alloc_float(7)
	b.alloc_float(7)
	var i = 0
	while i < 7 {
		a.store_float(i, i as float * 0.5)
		i += 1
	}
	scale_into(ref a, ref b, 7)
	i = 0
	while i < 7 {
		Console.write("\\{b.load_float(i)} ")
		i += 1
	}
}
`,
	"neon_vector_elementwise",
	"1.0 2.0 3.0 4.0 5.0 6.0 7.0 ",
	{ raw: true },
);

batch.test(
	"behavioral: fill loop vectorized on both buffers prints exact values",
	INIT_LOOP,
	"neon_vector_fill",
	"1.0 1.0 1.0",
	{ raw: true },
);

// --- Tranche 2: unroll-by-2, for-range, int/uint32 element kinds, threshold --

test("vector loop is unrolled to two groups per iteration", () => {
	const code = compile_aarch64(INIT_LOOP);
	// Two lane copies: the second stores one group (16 bytes) past the first,
	// off bases computed before the loop (asm_loop_address.ts); the counter
	// steps 2 group units per iteration.
	const setup = code.slice(code.indexOf(".Lneon_0_np:"), code.indexOf(".Lneon_0_rot:"));
	for (const base of ["x11", "x12"]) {
		const second = new RegExp(`add (x\\d+), ${base}, #16\n`).exec(setup);
		expect(second).not.toBe(null);
		expect(code).toContain(`str q0, [${base}, x10, lsl #4]`);
		expect(code).toContain(`str q0, [${second![1]}, x10, lsl #4]`);
	}
	expect(code).toContain("add x10, x10, #2");
	// limit = floor(n/2) rounded down to whole double-groups
	// Copy coalescing substitutes n's staging mv, so the lane count
	// reads its arrival register directly.
	expect(code).toMatch(/asr x9, x\d+, #1/);
	expect(code).toContain("bic x9, x9, #1");
});

test("for i of 0 .. n range loops vectorize", () => {
	const code = compile_aarch64(`
import System

func fill = (ref Buffer<float> u, int n) {
	if n <= u.cap {
		for i of 0 .. n {
			u.store_float(i, 2.5)
		}
	}
}
pub func main = () {}
`);
	expect(code).toContain(".Lneon_0:");
	expect(code).toContain("dup v0.2d, v0.d[0]");
	// The scalar range loop is still emitted (the tail).
	expect(code).toContain(".for_");
});

test("non-zero range start is NOT vectorized", () => {
	compiles_without_vector(`
import System

func off = (ref Buffer<float> u, int n) {
	if n <= u.cap {
		for i of 2 .. n {
			u.store_float(i, 1.0)
		}
	}
}
pub func main = () {}
`);
});

test("8-byte int buffers vectorize with wrap-exact integer add", () => {
	const code = compile_aarch64(`
import System

func scale = (ref Buffer<int> a, ref Buffer<int> b, int n) {
	if n <= a.cap && n <= b.cap {
		var i = 0
		while i < n; i += 1 {
			const int x = a.load_int(i) + 3
			b.store_int(i, x + 1)
		}
	}
}
pub func main = () {}
`);
	expect(code).toContain(".Lneon_0:");
	expect(code).toContain("add v0.2d, v0.2d, v1.2d");
	// int literals splat from the gpr path into the leaf operand register
	expect(code).toContain("dup v1.2d, x0");
});

test("4-byte uint32 buffers vectorize as .4s groups", () => {
	const code = compile_aarch64(`
import System

func bump = (ref Buffer<uint32> a, ref Buffer<uint32> b, int n) {
	if n <= a.cap && n <= b.cap {
		var i = 0
		while i < n; i += 1 {
			b.store_u32(i, a.load_u32(i) + 5)
		}
	}
}
pub func main = () {}
`);
	expect(code).toContain(".Lneon_0:");
	expect(code).toContain("add v0.4s, v0.4s, v1.4s");
	expect(code).toContain("dup v1.4s, w0");
	// 4 elements per group: limit shift #2, sync shift #2
	expect(code).toMatch(/asr x9, x\d+, #2/);
	expect(code).toContain("lsl x0, x10, #2");
});

test("integer bitwise ops vectorize as .16b", () => {
	const code = compile_aarch64(`
import System

func mask = (ref Buffer<int> a, ref Buffer<int> b, int n) {
	if n <= a.cap && n <= b.cap {
		var i = 0
		while i < n; i += 1 {
			b.store_int(i, a.load_int(i) & 255)
		}
	}
}
pub func main = () {}
`);
	expect(code).toContain(".Lneon_0:");
	expect(code).toContain("and v0.16b, v0.16b, v1.16b");
});

test("integer division is NOT vectorized (no NEON int div)", () => {
	compiles_without_vector(`
import System

func half = (ref Buffer<int> a, ref Buffer<int> b, int n) {
	if n <= a.cap && n <= b.cap {
		var i = 0
		while i < n; i += 1 {
			b.store_int(i, a.load_int(i) / 2)
		}
	}
}
pub func main = () {}
`);
});

test("mixed element kinds in one loop are NOT vectorized", () => {
	compiles_without_vector(`
import System

func bad = (ref Buffer<float> a, ref Buffer<int> c, int n) {
	if n <= a.cap && n <= c.cap {
		var i = 0
		while i < n; i += 1 {
			a.store_float(i, 1.0)
			c.store_int(i, 2)
		}
	}
}
pub func main = () {}
`);
});

test("tiny literal bounds stay scalar (cost threshold)", () => {
	compiles_without_vector(`
import System

pub func main = () {
	var a = Buffer<float>()
	a.alloc_float(4)
	if 4 <= a.cap {
		var i = 0
		while i < 4; i += 1 {
			a.store_float(i, 1.0)
		}
	}
}
`);
});

// a[i] = i * 0.5; b[i] = a[i] * 2 + 1 = i + 1. n=9 exercises one full
// double-group (elements 0..3), a partial second (4..7) and a tail
// element (8).
batch.test(
	"behavioral: unrolled vector loop handles every remainder size",
	`
import System
func scale_into = (ref Buffer<float> a, ref Buffer<float> b, int n) {
	if n <= a.cap && n <= b.cap {
		var i = 0
		while i < n; i += 1 {
			b.store_float(i, a.load_float(i) * 2.0 + 1.0)
		}
	}
}
pub func main = (Init init) {
	var a = Buffer<float>()
	var b = Buffer<float>()
	a.alloc_float(9)
	b.alloc_float(9)
	if 9 <= a.cap && 9 <= b.cap {
		var i = 0
		while i < 9 {
			a.store_float(i, i as float * 0.5)
			i += 1
		}
		scale_into(ref a, ref b, 9)
		i = 0
		while i < 9 {
			Console.write("\\{b.load_float(i)} ")
			i += 1
		}
	}
}
`,
	"neon_vector_unroll_edges",
	"1.0 2.0 3.0 4.0 5.0 6.0 7.0 8.0 9.0 ",
	{ raw: true },
);

batch.test(
	"behavioral: int buffer vector loop prints exact values",
	`
import System
func scale_into = (ref Buffer<int> a, ref Buffer<int> b, int n) {
	if n <= a.cap && n <= b.cap {
		var i = 0
		while i < n; i += 1 {
			const int x = a.load_int(i) + 3
			b.store_int(i, x + 1)
		}
	}
}
pub func main = (Init init) {
	var a = Buffer<int>()
	var b = Buffer<int>()
	a.alloc_int(9)
	b.alloc_int(9)
	if 9 <= a.cap && 9 <= b.cap {
		var i = 0
		while i < 9 {
			a.store_int(i, i * 2)
			i += 1
		}
		scale_into(ref a, ref b, 9)
		i = 0
		while i < 9 {
			Console.write("\\{b.load_int(i)} ")
			i += 1
		}
	}
}
`,
	"neon_vector_int",
	"4 6 8 10 12 14 16 18 20 ",
	{ raw: true },
);

batch.test(
	"behavioral: for-range vector loop prints exact values",
	`
import System

func fill = (ref Buffer<float> u, int n) {
	if n <= u.cap {
		for i of 0 .. n {
			u.store_float(i, i as float * 0.5 + 1.0)
		}
	}
}
pub func main = (Init init) {
	var u = Buffer<float>()
	u.alloc_float(9)
	if 9 <= u.cap {
		fill(ref u, 9)
		var i = 0
		while i < 9 {
			Console.write("\\{u.load_float(i)} ")
			i += 1
		}
	}
}
`,
	"neon_vector_range",
	"1.0 1.5 2.0 2.5 3.0 3.5 4.0 4.5 5.0 ",
	{ raw: true },
);

// --- Tranche 3: float reductions behind the fast_math opt-in -----------------

const DOT = `
import System

func dot = (ref Buffer<float> a, ref Buffer<float> b, int n, out float) {
	if n <= a.cap && n <= b.cap {
		var float acc = 0.0
		var i = 0
		while i < n; i += 1 {
			acc += a.load_float(i) * b.load_float(i)
		}
		return acc
	}
	return 0.0
}
pub func main = () {}
`;

function compile_aarch64_fast(source: string, fast_math: boolean): string {
	const parsed = parse_raw(source, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", fast_math });
	expect(result.errors ?? []).toEqual([]);
	return result.code;
}

test("float reductions stay scalar without the fast_math opt-in", () => {
	const code = compile_aarch64_fast(DOT, false);
	expect(code).not.toContain(".Lneon_");
	expect(code).not.toContain("faddp");
});

test("fast_math vectorizes dot-product reductions (v2 accumulator + faddp)", () => {
	const code = compile_aarch64_fast(DOT, true);
	expect(code).toContain(".Lneon_0:");
	// accumulator seed (-0.0 lanes; the start folds in after the
	// combine), vector accumulate, horizontal combine
	expect(code).toContain("fneg v2.2d, v2.2d");
	expect(code).toContain("fadd v2.2d, v2.2d, v0.2d");
	expect(code).toMatch(/faddp d\d+, v2\.2d/);
	// the scalar loop is still the tail
	expect(code).toContain(".while_");
});

test("fast_math vectorizes two independent accumulators (v2 + v3)", () => {
	const code = compile_aarch64_fast(
		`
import System

func sums = (ref Buffer<float> a, ref Buffer<float> b, int n, out float) {
	if n <= a.cap && n <= b.cap {
		var float s1 = 0.0
		var float s2 = 0.0
		var i = 0
		while i < n; i += 1 {
			s1 = s1 + a.load_float(i)
			s2 = s2 + b.load_float(i)
		}
		return s1 + s2
	}
	return 0.0
}
pub func main = () {}
`,
		true,
	);
	expect(code).toContain(".Lneon_0:");
	expect(code).toContain("fneg v2.2d, v2.2d");
	expect(code).toContain("fneg v3.2d, v3.2d");
	expect(code).toContain("fadd v2.2d, v2.2d, v0.2d");
	expect(code).toContain("fadd v3.2d, v3.2d, v0.2d");
	expect(code).toMatch(/faddp d\d+, v2\.2d/);
	expect(code).toMatch(/faddp d\d+, v3\.2d/);
});

test("fast_math vectorizes multiplicative reductions", () => {
	const code = compile_aarch64_fast(
		`
import System

func prod = (ref Buffer<float> a, int n, out float) {
	if n <= a.cap {
		var float p = 1.0
		var i = 0
		while i < n; i += 1 {
			p = p * a.load_float(i)
		}
		return p
	}
	return 0.0
}
pub func main = () {}
`,
		true,
	);
	expect(code).toContain(".Lneon_0:");
	expect(code).toContain("fmul v2.2d, v2.2d, v0.2d");
	expect(code).toMatch(/fmul d\d+, v2\.d\[0\], v2\.d\[1\]/);
});

test("accumulator read outside its own reduction rejects", () => {
	const code = compile_aarch64_fast(
		`
import System

func bad = (ref Buffer<float> a, ref Buffer<float> b, int n) {
	if n <= a.cap && n <= b.cap {
		var float acc = 0.0
		var i = 0
		while i < n; i += 1 {
			acc = acc + a.load_float(i)
			b.store_float(i, acc)
		}
	}
}
pub func main = () {}
`,
		true,
	);
	expect(code).not.toContain(".Lneon_");
});

test("double reduction assignment rejects", () => {
	const code = compile_aarch64_fast(
		`
import System

func bad = (ref Buffer<float> a, int n) {
	if n <= a.cap {
		var float acc = 0.0
		var i = 0
		while i < n; i += 1 {
			acc = acc + a.load_float(i)
			acc = acc + 1.0
		}
	}
}
pub func main = () {}
`,
		true,
	);
	expect(code).not.toContain(".Lneon_");
});

test("non-associative accumulator ops (- and /) reject", () => {
	for (const op of ["-", "/"]) {
		const code = compile_aarch64_fast(
			`
import System

func bad = (ref Buffer<float> a, int n) {
	if n <= a.cap {
		var float acc = 0.0
		var i = 0
		while i < n; i += 1 {
			acc = acc ${op} a.load_float(i)
		}
	}
}
pub func main = () {}
`,
			true,
		);
		expect(code).not.toContain(".Lneon_");
	}
});

// Dyadic values (halves/quarters) sum exactly in f64, so reassociation
// cannot change the printed output; n=9 (vector+tail) and n=1 (tail
// only, vector accumulator still horizontally combined) both covered. s2
// starts at 2.0: a non-zero start counts once, not once per lane.
batch.test(
	"behavioral: vectorized reductions print exact dyadic results",
	`
import System

func dot = (ref Buffer<float> a, ref Buffer<float> b, int n, out float) {
	if n <= a.cap && n <= b.cap {
		var float acc = 0.0
		var i = 0
		while i < n; i += 1 {
			acc += a.load_float(i) * b.load_float(i)
		}
		return acc
	}
	return 0.0
}

func sums = (ref Buffer<float> a, ref Buffer<float> b, int n, out float) {
	if n <= a.cap && n <= b.cap {
		var float s1 = 0.0
		var float s2 = 2.0
		var i = 0
		while i < n; i += 1 {
			s1 = s1 + a.load_float(i)
			s2 = s2 + b.load_float(i)
		}
		return s1 + s2
	}
	return 0.0
}

pub func main = () {
	var a = Buffer<float>()
	var b = Buffer<float>()
	a.alloc_float(9)
	b.alloc_float(9)
	if 9 <= a.cap && 9 <= b.cap {
		var i = 0
		while i < 9 {
			a.store_float(i, 0.5)
			b.store_float(i, 0.25)
			i += 1
		}
		Console.write("\\{dot(ref a, ref b, 9)} \\{sums(ref a, ref b, 9)} ")
		Console.write("\\{dot(ref a, ref b, 1)} \\{sums(ref a, ref b, 1)}")
	}
}
`,
	"neon_vector_reduction",
	"1.125 8.75 0.125 2.75",
	{ raw: true, fast_math: true },
);

// --- Tranche 4: integer reductions (bit-exact, no opt-in) --------------------

test("int64 sum reductions vectorize WITHOUT fast_math (wrap-exact)", () => {
	const code = compile_aarch64_fast(
		`
import System

func total = (ref Buffer<int> a, int n, out int) {
	if n <= a.cap {
		var int acc = 0
		var i = 0
		while i < n; i += 1 {
			acc += a.load_int(i)
		}
		return acc
	}
	return 0
}
pub func main = () {}
`,
		false,
	);
	expect(code).toContain(".Lneon_0:");
	expect(code).toContain("add v2.2d, v2.2d, v0.2d");
	// .2d horizontal combine: scalar ADDP, bits routed through x0
	expect(code).toContain("addp d0, v2.2d");
	expect(code).toContain("fmov x0, d0");
});

test("uint32 sum reductions vectorize with an ADDV combine", () => {
	const code = compile_aarch64_fast(
		`
import System

func total = (ref Buffer<uint32> a, int n, out int) {
	if n <= a.cap {
		var uint32 acc = 0
		var i = 0
		while i < n; i += 1 {
			acc = acc + a.load_u32(i)
		}
		return acc as int
	}
	return 0
}
pub func main = () {}
`,
		false,
	);
	expect(code).toContain(".Lneon_0:");
	expect(code).toContain("add v2.4s, v2.4s, v0.4s");
	// .4s horizontal combine: add-across, 32-bit mv to x0
	expect(code).toContain("addv s0, v2.4s");
	expect(code).toContain("fmov w0, s0");
});

test("integer multiply reductions still reject (no horizontal combine)", () => {
	const code = compile_aarch64_fast(
		`
import System

func bad = (ref Buffer<int> a, int n) {
	if n <= a.cap {
		var int p = 1
		var i = 0
		while i < n; i += 1 {
			p = p * a.load_int(i)
		}
	}
}
pub func main = () {}
`,
		true,
	);
	expect(code).not.toContain(".Lneon_");
});

// total(9) sums (i-4)*1e6 → 0 (negatives included); range_sum rides the
// range-for reduction; total(1) is tail-only; the uint32 sum wraps mod
// 2^32: 9 × (2^32 - 1000) ≡ 2^32 - 9009 = 4294958287.
batch.test(
	"behavioral: int reductions are exact (negatives, range-for, tail, wrap)",
	`
import System

func total = (ref Buffer<int> a, int n, out int) {
	if n <= a.cap {
		var int acc = 0
		var i = 0
		while i < n; i += 1 {
			acc += a.load_int(i)
		}
		return acc
	}
	return 0
}

func range_sum = (ref Buffer<int> a, int n, out int) {
	if n <= a.cap {
		var int s = 0
		for i of 0 .. n {
			s += a.load_int(i)
		}
		return s
	}
	return 0
}

pub func main = () {
	var a = Buffer<int>()
	a.alloc_int(9)
	if 9 <= a.cap {
		var i = 0
		while i < 9 {
			a.store_int(i, (i - 4) * 1000000)
			i += 1
		}
		Console.write("\\{total(ref a, 9)} \\{range_sum(ref a, 9)} \\{total(ref a, 1)}")
	}
	var b = Buffer<uint32>()
	b.alloc_u32(9)
	if 9 <= b.cap {
		var i = 0
		while i < 9 {
			b.store_u32(i, 4294967295 - 1000)
			i += 1
		}
		var uint32 acc = 0
		var i2 = 0
		while i2 < 9; i2 += 1 {
			acc += b.load_u32(i2)
		}
		Console.write(" \\{acc as int}")
	}
}
`,
	"neon_vector_int_reduction",
	"0 0 -4000000 4294958287",
	{ raw: true },
);

// --- Tranche 5: loop-invariant path bounds (`while i < a.cap`) ---------------

test("capacity-bound loops vectorize without guard dances", () => {
	const code = compile_aarch64(`
import System

func fill = (ref Buffer<float> a) {
	var i = 0
	while i < a.cap; i += 1 {
		a.store_float(i, 1.5)
	}
}
pub func main = () {}
`);
	expect(code).toContain(".Lneon_0:");
	expect(code).toContain(".while_");
});

test("capacity-bound range loops vectorize", () => {
	const code = compile_aarch64(`
import System

func fill = (ref Buffer<float> a) {
	for i of 0 .. a.cap {
		a.store_float(i, 2.5)
	}
}
pub func main = () {}
`);
	expect(code).toContain(".Lneon_0:");
	expect(code).toContain(".for_");
});

test("cross-buffer capacity bounds stay scalar (caps unrelated)", () => {
	// `while i < a.cap` cannot prove `i < b.cap` for the store — the checker
	// rejects the program; the vectorizer must never fire.
	compiles_lenient_without_vector(`
import System

func bump = (ref Buffer<int> a, ref Buffer<int> b) {
	var i = 0
	while i < a.cap; i += 1 {
		const int x = a.load_int(i) * 3
		b.store_int(i, x + 1)
	}
}
pub func main = () {}
`);
});

batch.test(
	"behavioral: guard-free capacity-bound loops print exact results",
	`
import System

func fill = (ref Buffer<float> a) {
	var i = 0
	while i < a.cap; i += 1 {
		a.store_float(i, i as float * 0.5)
	}
}

func range_add = (ref Buffer<float> a) {
	for i of 0 .. a.cap {
		a.store_float(i, a.load_float(i) + 100.0)
	}
}

pub func main = () {
	var a = Buffer<float>()
	a.alloc_float(9)
	fill(ref a)
	range_add(ref a)
	var i = 0
	while i < a.cap {
		Console.write("\\{a.load_float(i)} ")
		i += 1
	}
	var b = Buffer<int>()
	b.alloc_int(9)
	if b.cap >= 9 {
		var i2 = 0
		while i2 < 9 {
			b.store_int(i2, i2)
			i2 += 1
		}
		var j = 0
		while j < b.cap; j += 1 {
			const int x = b.load_int(j) * 2
			b.store_int(j, x + 1)
		}
		j = 0
		while j < b.cap {
			Console.write("\\{b.load_int(j)} ")
			j += 1
		}
	}
}
`,
	"neon_vector_cap_bound",
	"100.0 100.5 101.0 101.5 102.0 102.5 103.0 103.5 104.0 1 3 5 7 9 11 13 15 17 ",
	{ raw: true },
);

// ── Shifted reads (`load_T(i + c)`, c >= 1 literal) ────────────────────────
// The per-element event-order rule: scalar iteration k reads base+k+c before
// iteration k+c writes it, and the vector group loads all lanes before any
// stores — the group sees exactly the scalar pre-group values. c <= 0 reads
// same-group fresh writes and refuses. The trip limit shrinks by the max
// shift; the scalar tail runs verbatim.

const SHIFT1 = `
import System

pub func main = (Init init) {
	var Buffer<int> buf = Buffer<int>()
	buf.grow_int(64)
	var int i = 0
	while i < 64; i += 1 {
		buf.store_int(i, i * 3 + 1)
	}
	if buf.cap >= 2 {
		var int j = 0
		while j < buf.cap - 1; j += 1 {
			buf.store_int(j, buf.load_int(j + 1))
		}
	}
	var int sum = 0
	var int k = 0
	while k < buf.cap; k += 1 {
		if k >= 0 && k < buf.cap {
			sum += buf.load_int(k)
		}
	}
	Console.write_line(sum.to_string())
}
`;

test("shifted read (+1 literal) plans a vector loop", () => {
	const code = compile_aarch64(SHIFT1);
	expect(code).toContain(".Lneon_");
	// The shifted group load rides the adjusted pointer register
	// (buf + 1 * 8 bytes) and the trip limit subtracts the max shift.
	expect(code).toMatch(/add x1[567], x\d+, #8\n/);
	expect(code).toMatch(/ldr q0, \[x1[567], x\d+, lsl #4\]/);
	expect(code).toContain("sub x0, x0, #1");
});

// Oracle: buf = [1,4,...,190] (64 elems); shift-left by 1 -> [4,...,190,190];
// sum = sum(3k+1, k=1..63) + 190 = 6301.
batch.test(
	"shifted copy behavior matches the scalar reference on both backends",
	SHIFT1,
	"neon_shift1",
	"6301\n",
	{ raw: true },
);

{
	const src = `
import System

pub func main = (Init init) {
	var Buffer<int> buf = Buffer<int>()
	buf.grow_int(1000)
	var int i = 0
	while i < 1000; i += 1 {
		buf.store_int(i, i + 5)
	}
	if buf.cap >= 4 {
		var int j = 0
		while j < buf.cap - 3; j += 1 {
			buf.store_int(j, buf.load_int(j + 3) + buf.load_int(j + 1))
		}
	}
	var int sum = 0
	var int k = 0
	while k < buf.cap; k += 1 {
		if k >= 0 && k < buf.cap {
			sum += buf.load_int(k)
		}
	}
	Console.write_line(sum.to_string())
}
`;
	batch.test(
		"max shift shrinks the trip limit (multi-shift loop, both backends)",
		src,
		"neon_shift_multi",
		"1008977\n",
		{ raw: true },
	);
	test("max shift shrinks the trip limit (multi-shift loop, both backends) (checks)", () => {
		const code = compile_aarch64(src);
		expect(code).toContain(".Lneon_");
		// Two distinct shifted pointers (shifts 1 and 3 -> +8 and +24 bytes),
		// materialized onto x15-x17 in first-appearance order.
		expect(code).toMatch(/add x1[567], x\d+, #8\n/);
		expect(code).toMatch(/add x1[567], x\d+, #24\n/);
		// Oracle (grow_int rounds cap to 1024): buf[k]=k+5; buf[j]=buf[j+3]+buf[j+1]
		// for j in 0..1020; sum = 1008977 (scalar reference verified identically).
	});
}

test("negative shift refuses (same-group fresh write)", () => {
	const src = `
import System

pub func main = (Init init) {
	var Buffer<int> buf = Buffer<int>()
	buf.grow_int(16)
	var int i = 0
	while i < buf.cap; i += 1 {
		buf.store_int(i, buf.load_int(i - 1))
	}
	Console.write_line("done")
}
`;
	compiles_lenient_without_vector(src);
});

test("shifted store refuses (stores stay exact-induction)", () => {
	const src = `
import System

pub func main = (Init init) {
	var Buffer<int> buf = Buffer<int>()
	buf.grow_int(16)
	var int i = 0
	while i < buf.cap - 1; i += 1 {
		buf.store_int(i + 1, buf.load_int(i))
	}
	Console.write_line("done")
}
`;
	compiles_lenient_without_vector(src);
});

// ── Byte (`.16b`) element kinds ────────────────────────────────────────────
// Buffer<uint8> loops ride the load_u8/store_u8 width-matched primitives
// (raw inlines — the scalar path is the naked-inline splice). One 16-byte
// group carries 16 lanes; shifts compose with the event-order rule like any
// other width. Reductions and `*` stay scalar/unplanned for e1 (no 16-lane
// horizontal combine; mul is 4s-only).

const BYTE_SHIFT = `
import System

pub func main = (Init init) {
	var Buffer<uint8> buf = Buffer<uint8>()
	buf.grow_int(1000)
	var int i = 0
	while i < buf.cap; i += 1 {
		buf.store_u8(i, (i % 251 + 1) as uint8)
	}
	if buf.cap >= 1 {
		var int j = 0
		while j < buf.cap - 1; j += 1 {
			buf.store_u8(j, buf.load_u8(j + 1))
		}
	}
	var int total = 0
	var int k = 0
	while k < 1000; k += 1 {
		if k >= 0 && k < buf.cap {
			total += buf.load_u8(k)
		}
	}
	Console.write_line(total.to_string())
}
`;

test("byte (+1 shifted read) plans a .16b vector loop", () => {
	const code = compile_aarch64(BYTE_SHIFT);
	expect(code).toContain(".Lneon_");
	// The shifted byte group load rides the adjusted pointer (1 byte/elem).
	expect(code).toMatch(/add x1[567], x\d+, #1\n/);
	expect(code).toMatch(/ldr q0, \[x1[567], x\d+, lsl #4\]/);
});

// Oracle (cap = 1024): buf[k] = k%251+1 everywhere; shift-left 1; the
// sum over the first 1000 slots = 125753 (scalar reference identical).
batch.test(
	"byte copy behavior matches the scalar reference on both backends",
	BYTE_SHIFT,
	"neon_byte_shift",
	"125753",
	{ raw: true },
);

test("byte reduction refuses (no 16-lane horizontal combine)", () => {
	const src = `
import System

pub func main = (Init init) {
	var Buffer<uint8> buf = Buffer<uint8>()
	buf.grow_int(64)
	var int total = 0
	var int i = 0
	while i < buf.cap; i += 1 {
		total += buf.load_u8(i)
	}
	Console.write_line(total.to_string())
}
`;
	compiles_lenient_without_vector(src);
});

// --- Straight-line lane-group peel (fixed-trip lane-compute shapes) --------
//
// The references' 8-wide f64 SIMD is straight-line: 4 `.2d` registers per
// op, zero loop machinery. When a plan's lane values fit the straight-line
// register file, the emitter runs the plan ONCE over 4 whole groups before
// the counted loop — a guarded prefix (runtime bounds skip it with one
// compare+branch; the counted loop resumes at group 4, so big-N trips keep
// full vector coverage and no element is computed twice). Single-consumer
// temps (checker-hoisted store args) inline into their consumer's tree.

const PEEL_KERNEL = `
import System

func step = (ref Buffer<float> zr, ref Buffer<float> zi, ref Buffer<float> d, ref Buffer<float> cr, float ci, int lanes) {
	if lanes <= zr.cap && lanes <= zi.cap && lanes <= d.cap && lanes <= cr.cap {
		var l = 0
		while l < lanes; l += 1 {
			const float zi1 = (zr.load_float(l) + zr.load_float(l)) * zi.load_float(l) + ci
			const float zr1 = d.load_float(l) + cr.load_float(l)
			zi.store_float(l, zi1)
			zr.store_float(l, zr1)
			d.store_float(l, zr1 * zr1 - zi1 * zi1)
		}
	}
}
pub func main = () {}
`;

test("lane-compute kernel peels 4 straight-line groups under one guard", () => {
	const code = compile_aarch64(PEEL_KERNEL);
	// One guard branch for the whole block (runtime bound): below 8 lanes
	// the peel is skipped and the counted loop starts at group 0.
	expect(code).toMatch(/cmp x\d+, #8\nb\.lt \.Lneon_\d+_np/);
	// Group addressing is immediate-offset — 4 groups of one .2d each,
	// buffers pinned in first-appearance order (zr, zi, d, cr).
	expect(code).toContain("ldr q13, [x11, #0]");
	expect(code).toContain("ldr q13, [x12, #48]");
	expect(code).toContain("fadd v4.2d, v15.2d, v14.2d");
	// Value-level cells: zi1 rides v0–v3, the ci splat (v9) is an operand
	// directly — no staging mov, no per-group rematerialization.
	expect(code).toContain("fadd v0.2d, v15.2d, v9.2d");
	expect(code).toContain("fadd v3.2d, v15.2d, v9.2d");
	// Stores read their cells straight (the old shape staged every store
	// through v0 with a mov).
	expect(code).toContain("str q0, [x12, #0]");
	expect(code).toContain("str q4, [x11, #0]");
	expect(code).toContain("str q7, [x11, #48]");
	// The checker-hoisted store arg (zr1*zr1 - zi1*zi1) is a
	// single-consumer temp: inlined into the d store's evaluation — its
	// fmuls read the zi1/zr1 cells, the fsub lands in the store slot.
	expect(code).toContain("fmul v15.2d, v4.2d, v4.2d");
	expect(code).toContain("fmul v14.2d, v0.2d, v0.2d");
	expect(code).toContain("fsub v15.2d, v15.2d, v14.2d");
	expect(code).toContain("str q15, [x13, #48]");
	// The counted loop resumes at group 4 (and still guards the tail).
	expect(code).toContain("mov x10, #4");
	expect(code).toContain(".Lneon_0_np:");
	expect(code).toContain("cmp x10, x9");
});

/** The emitted asm of a single top-level function (from its label to the
 *  next section directive) — assertions scope to it, since the System
 *  glue in the same TU carries its own vector loops. */
function func_body(code: string, name: string): string {
	const start = code.indexOf(`\n${name}:`);
	const end = code.indexOf(".p2align", start);
	return code.slice(start, end === -1 ? undefined : end);
}

test("peel refuses when lane cells exceed its bank", () => {
	const code = compile_aarch64(`
import System

func wide = (ref Buffer<float> a, ref Buffer<float> b, ref Buffer<float> c, int n) {
	if n <= a.cap && n <= b.cap && n <= c.cap {
		var l = 0
		while l < n; l += 1 {
			const float x = a.load_float(l) * 2.0
			const float y = b.load_float(l) * 3.0
			const float z = c.load_float(l) * 4.0
			const float v = x * y
			const float w = y * z
			a.store_float(l, x + y + v)
			b.store_float(l, x + z + w)
			c.store_float(l, y * v - z * w)
		}
	}
}
pub func main = () {}
`);
	// Five shared temps × 4 groups = 20 cells > 16, so the plan keeps the
	// counted loop alone (still vectorized).
	const body = func_body(code, "wide");
	expect(body).not.toMatch(/\.Lneon_\d+_np:/);
	expect(body).not.toContain("mov x10, #4");
	expect(body).toMatch(/\.Lneon_\d+:/);
	expect(body).toContain("cmp x10, x9");
});

test("peel refuses when a load follows a store to its buffer", () => {
	const code = compile_aarch64(`
import System

func rmw = (ref Buffer<float> a, ref Buffer<float> b, int n) {
	if n <= a.cap && n <= b.cap {
		var l = 0
		while l < n; l += 1 {
			a.store_float(l, 1.0)
			b.store_float(l, a.load_float(l) + b.load_float(l))
		}
	}
}
pub func main = () {}
`);
	// Statement-major emission would let the peel's stores of groups 0–3
	// feed the later load — the scalar order reads the pre-iteration value.
	const body = func_body(code, "rmw");
	expect(body).not.toMatch(/\.Lneon_\d+_np:/);
	expect(body).toMatch(/\.Lneon_\d+:/);
});

test("fast_math plans keep the counted loop (no peel under contraction)", () => {
	const parsed = parse_raw(PEEL_KERNEL, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", fast_math: true });
	expect(result.errors ?? []).toEqual([]);
	const body = func_body(result.code as string, "step");
	expect(body).toMatch(/\.Lneon_\d+:/);
	expect(body).not.toMatch(/\.Lneon_\d+_np:/);
	expect(body).not.toContain("mov x10, #4");
});

batch.test(
	"behavioral: peel matches scalar across trip regimes (5 / 8 / 20)",
	`
import System

func step = (ref Buffer<float> zr, ref Buffer<float> zi, ref Buffer<float> d, ref Buffer<float> cr, float ci, int lanes) {
	if lanes <= zr.cap && lanes <= zi.cap && lanes <= d.cap && lanes <= cr.cap {
		var l = 0
		while l < lanes; l += 1 {
			const float zi1 = (zr.load_float(l) + zr.load_float(l)) * zi.load_float(l) + ci
			const float zr1 = d.load_float(l) + cr.load_float(l)
			zi.store_float(l, zi1)
			zr.store_float(l, zr1)
			d.store_float(l, zr1 * zr1 - zi1 * zi1)
		}
	}
}

pub func main = (Init init) {
	var zr = Buffer<float>()
	var zi = Buffer<float>()
	var d = Buffer<float>()
	var cr = Buffer<float>()
	zr.alloc_float(20)
	zi.alloc_float(20)
	d.alloc_float(20)
	cr.alloc_float(20)
	var l = 0
	while l < 20; l += 1 {
		cr.store_float(l, (l as float) * 0.25)
	}
	var t = 0
	while t < 3; t += 1 {
		l = 0
		while l < 20; l += 1 {
			zr.store_float(l, 1.0)
			zi.store_float(l, 0.5)
			d.store_float(l, (l as float) * 0.125)
		}
		var lanes = 5
		if t == 1 {
			lanes = 8
		}
		if t == 2 {
			lanes = 20
		}
		step(ref zr, ref zi, ref d, ref cr, 0.125, lanes)
		l = 0
		while l < lanes; l += 1 {
			Console.write("\\{zr.load_float(l)},\\{zi.load_float(l)},\\{d.load_float(l)} ")
		}
		Console.write("\\n")
	}
}
`,
	"neon_peel_kernel",
	[
		"0.0,1.125,-1.265625 0.375,1.125,-1.125 0.75,1.125,-0.703125 1.125,1.125,0.0 1.5,1.125,0.984375 ",
		"0.0,1.125,-1.265625 0.375,1.125,-1.125 0.75,1.125,-0.703125 1.125,1.125,0.0 1.5,1.125,0.984375 1.875,1.125,2.25 2.25,1.125,3.796875 2.625,1.125,5.625 ",
		"0.0,1.125,-1.265625 0.375,1.125,-1.125 0.75,1.125,-0.703125 1.125,1.125,0.0 1.5,1.125,0.984375 1.875,1.125,2.25 2.25,1.125,3.796875 2.625,1.125,5.625 3.0,1.125,7.734375 3.375,1.125,10.125 3.75,1.125,12.796875 4.125,1.125,15.75 4.5,1.125,18.984375 4.875,1.125,22.5 5.25,1.125,26.296875 5.625,1.125,30.375 6.0,1.125,34.734375 6.375,1.125,39.375 6.75,1.125,44.296875 7.125,1.125,49.5 ",
	].join("\n") + "\n",
	{ raw: true },
);

test("a literal bound that the peel covers drops the counted loop", () => {
	// mandelbrot's 8-lane kernel: with `l < 8` the 4-group peel IS the
	// whole vector part, so neither the guard branch nor the counted loop
	// (nor its tail) is emitted — just the peel and the final induction.
	const code = compile_aarch64(
		PEEL_KERNEL.replace(", int lanes", "")
			.replace(/lanes <= (\w+)\.cap/g, "$1.cap == 8")
			.replace("l < lanes", "l < 8"),
	);
	const body = func_body(code, "step");
	expect(body).toContain("str q15, [x13, #48]");
	expect(body).not.toMatch(/\.Lneon_\d+_np/);
	expect(body).not.toMatch(/b\.lt \.Lneon/);
});

// --- An 8-lane Buffer kernel inside an outer loop: exact results ---

const LANE_KERNEL = `
import System

func kern = (ref Buffer<float> zr, ref Buffer<float> zi, ref Buffer<float> d, ref Buffer<float> cr, float ci) {
	if zi.cap == 8 && zr.cap == 8 && d.cap == 8 && cr.cap == 8 {
		var l = 0
		var j = 0
		while j < 3; j += 1 {
			l = 0
			while l < 8; l += 1 {
				const float zi1 = (zr.load_float(l) + zr.load_float(l)) * zi.load_float(l) + ci
				const float zr1 = d.load_float(l) + cr.load_float(l)
				zi.store_float(l, zi1)
				zr.store_float(l, zr1)
				d.store_float(l, zr1 * zr1 - zi1 * zi1)
			}
		}
	}
}
`;

const LANE_MAIN = `
pub func main = () {
	var zr = Buffer<float>()
	var zi = Buffer<float>()
	var d = Buffer<float>()
	var cr = Buffer<float>()
	zr.alloc_float(8)
	zi.alloc_float(8)
	d.alloc_float(8)
	cr.alloc_float(8)
	if zr.cap == 8 && zi.cap == 8 && d.cap == 8 && cr.cap == 8 {
		var i = 0
		while i < 8; i += 1 {
			zr.store_float(i, 0.0)
			zi.store_float(i, 0.0)
			d.store_float(i, 0.0)
			cr.store_float(i, i as float * 0.25 - 1.0)
		}
		kern(ref zr, ref zi, ref d, ref cr, 0.5)
		i = 0
		while i < 8; i += 1 {
			Console.write("\\{zr.load_float(i)},\\{zi.load_float(i)} ")
		}
	}
}
`;

batch.test(
	"behavioral: an 8-lane loop inside an outer loop prints exact results",
	LANE_KERNEL + LANE_MAIN,
	"neon_lane_kernel",
	"-1.1875,0.75 -0.62109375,0.71875 -0.25,0.5 -0.12109375,0.28125 -0.1875,0.25 -0.30859375,0.59375 -0.25,1.5 0.31640625,3.15625 ",
	{ raw: true },
);

// --- Min/max reductions: the direction follows the accumulator's side ---

const MIN_MAX_SPELLINGS = `
import System

func lo1 = (ref Buffer<float> u, int n, out int) {
	if n <= u.cap {
		var float m = 1000.0
		var i = 0
		while i < n; i += 1 {
			const float s = u.load_float(i) * u.load_float(i)
			if s < m {
				m = s
			}
		}
		if m < 2.0 {
			return 1
		}
		if m < 5.0 {
			return 2
		}
		return 3
	}
	return 0
}

func lo2 = (ref Buffer<float> u, int n, out int) {
	if n <= u.cap {
		var float m = 1000.0
		var i = 0
		while i < n; i += 1 {
			const float s = u.load_float(i) * u.load_float(i)
			if m > s {
				m = s
			}
		}
		if m < 2.0 {
			return 1
		}
		if m < 5.0 {
			return 2
		}
		return 3
	}
	return 0
}

func hi1 = (ref Buffer<float> u, int n, out int) {
	if n <= u.cap {
		var float m = -1000.0
		var i = 0
		while i < n; i += 1 {
			const float s = u.load_float(i) * u.load_float(i)
			if s > m {
				m = s
			}
		}
		if m > 20.0 {
			return 1
		}
		if m > 10.0 {
			return 2
		}
		return 3
	}
	return 0
}

func hi2 = (ref Buffer<float> u, int n, out int) {
	if n <= u.cap {
		var float m = -1000.0
		var i = 0
		while i < n; i += 1 {
			const float s = u.load_float(i) * u.load_float(i)
			if m < s {
				m = s
			}
		}
		if m > 20.0 {
			return 1
		}
		if m > 10.0 {
			return 2
		}
		return 3
	}
	return 0
}

pub func main = () {
	var u = Buffer<float>()
	u.alloc_float(16)
	if u.cap >= 16 {
		var i = 0
		while i < 16; i += 1 {
			u.store_float(i, 4.5 - (i as float) * 0.25)
		}
		Console.write("\\{lo1(ref u, 16)} \\{lo2(ref u, 16)} \\{hi1(ref u, 16)} \\{hi2(ref u, 16)}\\n")
		Console.write("\\{lo1(ref u, 7)} \\{lo2(ref u, 7)} \\{hi1(ref u, 3)} \\{hi2(ref u, 3)}\\n")
	}
}
`;

test("min/max reductions read the direction from the accumulator's side", () => {
	// `if e < acc { acc = e }` and `if acc > e { acc = e }` both keep the
	// smaller value; `if e > acc` and `if acc < e` keep the larger. The
	// mirrored min spelling used to be planned as a max.
	const code = compile_aarch64(MIN_MAX_SPELLINGS);
	for (const name of ["lo1", "lo2"]) {
		const body = func_body(code, name);
		expect(body).toContain("fminnm v2.2d");
		expect(body).not.toContain("fmaxnm");
	}
	for (const name of ["hi1", "hi2"]) {
		const body = func_body(code, name);
		expect(body).toContain("fmaxnm v2.2d");
		expect(body).not.toContain("fminnm");
	}
});

batch.test(
	"behavioral: every min/max spelling prints exact results",
	MIN_MAX_SPELLINGS,
	"neon_min_max_spellings",
	"1 1 1 1\n3 3 1 1\n",
	{ raw: true },
);

// --- Lane loops inside a block loop with early returns: exact results ---

const LANE_NEST = `
import System

func esc = (ref Buffer<float> zr, ref Buffer<float> zi, ref Buffer<float> d, ref Buffer<float> cr, float ci, int blocks, out int) {
	if zi.cap == 8 && zr.cap == 8 && d.cap == 8 && cr.cap == 8 {
		var l = 0
		var block = 0
		while block < blocks; block += 1 {
			var j = 0
			while j < 2; j += 1 {
				l = 0
				while l < 8; l += 1 {
					const float zi1 = (zr.load_float(l) + zr.load_float(l)) * zi.load_float(l) + ci
					const float zr1 = d.load_float(l) + cr.load_float(l)
					zi.store_float(l, zi1)
					zr.store_float(l, zr1)
					d.store_float(l, zr1 * zr1 - zi1 * zi1)
				}
			}
			var float min_s = 1000000000000000000000000000000.0
			l = 0
			while l < 8; l += 1 {
				const float s = zr.load_float(l) * zr.load_float(l) + zi.load_float(l) * zi.load_float(l)
				if s < min_s {
					min_s = s
				}
			}
			if min_s > 4.0 {
				return 100
			}
			var float max_s = 0.0
			l = 0
			while l < 8; l += 1 {
				const float s2 = zr.load_float(l) * zr.load_float(l) + zi.load_float(l) * zi.load_float(l)
				if s2 > max_s {
					max_s = s2
				}
			}
			if max_s > 1000.0 {
				return 200
			}
		}
		return block
	}
	return -1
}

`;

const LANE_NEST_MAIN = `
func show = (ref Buffer<float> zr, ref Buffer<float> zi, ref Buffer<float> d, int r) {
	if zr.cap == 8 && zi.cap == 8 && d.cap == 8 {
		Console.write("\\{r}:")
		var i = 0
		while i < 8; i += 1 {
			Console.write(" \\{zr.load_float(i)},\\{zi.load_float(i)},\\{d.load_float(i)}")
		}
		Console.write("\\n")
	}
}

func reset = (ref Buffer<float> zr, ref Buffer<float> zi, ref Buffer<float> d, ref Buffer<float> cr, float base, float step) {
	if zr.cap == 8 && zi.cap == 8 && d.cap == 8 && cr.cap == 8 {
		var i = 0
		while i < 8; i += 1 {
			zr.store_float(i, 0.0)
			zi.store_float(i, 0.0)
			d.store_float(i, 0.0)
			cr.store_float(i, base + (i as float) * step)
		}
	}
}

pub func main = () {
	var zr = Buffer<float>()
	var zi = Buffer<float>()
	var d = Buffer<float>()
	var cr = Buffer<float>()
	zr.alloc_float(8)
	zi.alloc_float(8)
	d.alloc_float(8)
	cr.alloc_float(8)
	// every lane escapes: the min check returns (the return edge syncs)
	reset(ref zr, ref zi, ref d, ref cr, 1.0, 0.125)
	show(ref zr, ref zi, ref d, esc(ref zr, ref zi, ref d, ref cr, 1.0, 5))
	// one lane far out: the max check returns
	reset(ref zr, ref zi, ref d, ref cr, -0.5, 0.0)
	cr.store_float(7, 6.0)
	show(ref zr, ref zi, ref d, esc(ref zr, ref zi, ref d, ref cr, 0.0, 5))
	// bounded orbits: runs every block and falls through
	reset(ref zr, ref zi, ref d, ref cr, -0.5, 0.0625)
	show(ref zr, ref zi, ref d, esc(ref zr, ref zi, ref d, ref cr, 0.125, 3))
	// resumes from the state the previous call left in memory
	show(ref zr, ref zi, ref d, esc(ref zr, ref zi, ref d, ref cr, 0.125, 2))
	// zero blocks: the loop never runs, memory is untouched
	show(ref zr, ref zi, ref d, esc(ref zr, ref zi, ref d, ref cr, 0.125, 0))
}
`;

batch.test(
	"behavioral: lane loops in a block loop with early returns print exact results",
	LANE_NEST + LANE_NEST_MAIN,
	"neon_lane_nest",
	"100: 1.0,3.0,-8.0 1.390625,3.25,-8.628662109375 1.8125,3.5,-8.96484375 2.265625,3.75,-8.929443359375 2.75,4.0,-8.4375 3.265625,4.25,-7.398193359375 3.8125,4.5,-5.71484375 4.390625,4.75,-3.284912109375\n200: -0.25,0.0,0.0625 -0.25,0.0,0.0625 -0.25,0.0,0.0625 -0.25,0.0,0.0625 -0.25,0.0,0.0625 -0.25,0.0,0.0625 -0.25,0.0,0.0625 42.0,0.0,1764.0\n3: -0.36026002044461125,0.0364742741109324,0.12845690965883227 -0.33209263256473404,0.05660116734848032,0.10708182445856478 -0.29661133619040425,0.07050220773760266,0.08300772346078093 -0.25657970814565934,0.08009885008439885,0.059417320847268716 -0.2136053037600677,0.08727271406636392,0.038010699173921476 -0.16832321831716873,0.09369922595934962,0.01955316087926799 -0.12058367055711078,0.10078772625340082,0.0043822558416953625 -0.06966627697883841,0.10969570299137185,-0.007179757106679036\n2: -0.37463704468176534,0.06186146691126268,0.1365260741594738 -0.3355319537566275,0.07245427681696501,0.1073320697626702 -0.2955928713376212,0.07834854974923977,0.08123665033781037 -0.25482502237006993,0.08291765422684358,0.058060454643424256 -0.2125467162174984,0.08776417801472056,0.03747355563224224 -0.16801636050531246,0.09356433561703517,0.019475212497993923 -0.12059824958625115,0.10070848663404233,0.004401738523148641 -0.06968095426520063,0.10971062404057454,-0.0071809856400633105\n0: -0.37463704468176534,0.06186146691126268,0.1365260741594738 -0.3355319537566275,0.07245427681696501,0.1073320697626702 -0.2955928713376212,0.07834854974923977,0.08123665033781037 -0.25482502237006993,0.08291765422684358,0.058060454643424256 -0.2125467162174984,0.08776417801472056,0.03747355563224224 -0.16801636050531246,0.09356433561703517,0.019475212497993923 -0.12059824958625115,0.10070848663404233,0.004401738523148641 -0.06968095426520063,0.10971062404057454,-0.0071809856400633105\n",
	{ raw: true },
);

// --- Arrays: `at`/`set` on dynamic, parameter and local fixed arrays ---

const ARRAY_LOOPS = `
import System

func scale = (ref Array<float> xs, float k) {
	var i = 0
	while i < xs.length; i += 1 {
		xs.set(i, xs.at(i) * k)
	}
}

func add = (Array<int> a, Array<int> b, ref Array<int> c, int n) {
	if n <= a.length && n <= b.length && n <= c.length {
		var i = 0
		while i < n; i += 1 {
			c.set(i, a.at(i) + b.at(i))
		}
	}
}

func bytes = (ref Array<uint8> xs, int n, uint8 k) {
	if n <= xs.length {
		var i = 0
		while i < n; i += 1 {
			xs.set(i, xs.at(i) + k)
		}
	}
}

func local = (float c, int n, out float) {
	var float[16] a = [0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0, 12.0, 13.0, 14.0, 15.0]
	var m = n
	if m > 16 {
		m = 16
	}
	var l = 0
	while l < m; l += 1 {
		a.set(l, a.at(l) * c + 1.0)
	}
	var s = 0.0
	for x of a {
		s += x
	}
	return s
}
`;

const ARRAY_MAIN = `
pub func main = () {
	var xs = Array.with(1.5, 20)
	scale(ref xs, 2.0)
	Console.write_line("scaled \\{xs.at(0)} \\{xs.at(19)} \\{xs.length}")
	const a = Array.with(3, 20)
	const b = Array.with(4, 20)
	var c = Array.with(0, 20)
	add(a, b, ref c, 19)
	Console.write_line("add \\{c.at(0)} \\{c.at(18)} \\{c.at(19)}")
	var bs = Array<uint8>.with(10, 40)
	bytes(ref bs, 35, 5)
	Console.write_line("bytes \\{bs.at(0)} \\{bs.at(34)} \\{bs.at(35)}")
	Console.write_line("local \\{local(0.5, 13)}")
}
`;

test("array at/set loops vectorize: dynamic, parameter and local fixed arrays", () => {
	const code = compile_aarch64(ARRAY_LOOPS + "pub func main = () {}\n");
	for (const name of ["scale", "add", "bytes", "local"]) {
		expect(func_body(code, name), name).toContain(".Lneon_");
	}
	expect(func_body(code, "scale")).toMatch(/fmul v\d+\.2d/);
	expect(func_body(code, "add")).toMatch(/add v\d+\.2d/);
	expect(func_body(code, "bytes")).toMatch(/add v\d+\.16b/);
	// A local fixed array's elements are addressed in the frame.
	expect(func_body(code, "local")).toMatch(/add x\d+, x29, #\d+/);
});

batch.test(
	"behavioral: vectorized array loops print exact results",
	ARRAY_LOOPS + ARRAY_MAIN,
	"neon_array_loops",
	"scaled 3.0 3.0 20\nadd 7 7 0\nbytes 15 15 10\nlocal 94.0\n",
	{ raw: true },
);

// A loop that merely ENCLOSES a vectorizable loop still has x11-x15
// clobbered by that inner loop's pins. Its bracket promotion must stay off
// the caller-saved int extension pool (x12-x15) as well as an inlined body's
// (which computes its own vector-scratch loop set). Seven hot accumulators
// exhaust the callee-saved pool, so the old miss promoted one into x12 and
// the vector loop overwrote it every iteration.
batch.test(
	"behavioral: enclosing loop promotion avoids an inner vector loop's pin pool",
	`
import System

pub struct S {
	var int pad = 0

	pub inline func spend = (self, int n, out int) {
		var float[8] u = [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0]
		var float[8] v = [2.0, 2.0, 2.0, 2.0, 2.0, 2.0, 2.0, 2.0]
		var m = n
		if m > 8 {
			m = 8
		}
		var i = 0
		var int a1 = 0
		var int a2 = 0
		var int a3 = 0
		var int a4 = 0
		var int a5 = 0
		var int a6 = 0
		var int a7 = 0
		while i < n; i += 1 {
			var j = 0
			while j < m; j += 1 {
				u.set(j, u.at(j) + v.at(j))
				v.set(j, v.at(j) + 2.0)
			}
			a1 = a1 + 1
			a2 = a2 + a1
			a3 = a3 + a2
			a4 = a4 + a3
			a5 = a5 + a4
			a6 = a6 + a5
			a7 = a7 + a6
		}
		var s = 0
		var k = 0
		while k < 8; k += 1 {
			s = s + (u.at(k) as int) + (v.at(k) as int)
		}
		return a1 + a2 + a3 + a4 + a5 + a6 + a7 + s
	}
}

pub func main = (Init init) {
	var s = S()
	Console.write("\\{s.spend(10)}\\n")
}
`,
	"neon_inline_enclosing_loop",
	"20511\n",
	{ raw: true },
);

// --- Unrolled vector copies keep their state in registers ---

const LANE_BLOCKS = `
import System

func lanes = (float[8] cr, float ci, out float) {
	var float[8] zr = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var float[8] zi = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var j = 0
	while j < 4; j += 1 {
		var l = 0
		while l < 8; l += 1 {
			const zi1 = (zr.at(l) + zr.at(l)) * zi.at(l) + ci
			const zr1 = zr.at(l) * zr.at(l) - zi.at(l) * zi.at(l) + cr.at(l)
			zi.set(l, zi1)
			zr.set(l, zr1)
		}
	}
	var s = 0.0
	for x of zr {
		s += x
	}
	for x of zi {
		s += x
	}
	return s
}
`;

test("unrolled vector copies forward their lanes instead of reloading them", () => {
	const body = func_body(compile_aarch64(LANE_BLOCKS + "pub func main = () {}\n"), "lanes");
	// Four copies of an 8-lane update: only the first copy loads zr, zi
	// and cr (4 groups each); later copies read registers. cr comes through
	// a pointer, which can't reach the frame (no frame address escapes), so
	// stores to the local arrays don't force it to be reloaded.
	// Without forwarding each copy loads 12 groups (48 in all).
	expect(body.match(/ldr q\d+, \[x\d+, #\d+\]/g)?.length).toBe(12);
	expect(body).toMatch(/mov v\d+\.16b, v\d+\.16b/);
});

batch.test(
	"behavioral: unrolled vector copies print exact results",
	LANE_BLOCKS +
		`
pub func main = () {
	var float[8] cr = [-0.5, -0.25, 0.0, 0.25, 0.5, -1.0, 0.125, 0.375]
	Console.write_line("\\{lanes(cr, 0.25)}")
}
`,
	"neon_lane_blocks",
	"2.8589593172073364\n",
	{ raw: true },
);

// --- Reduction seeds: a non-zero start counts once, and is read from the
// variable (its last definition may read it, like `m = m + k`) ---

batch.test(
	"behavioral: reductions with non-zero starts print exact results",
	`import System
func isum = (Array<int> a, int k, out int) {
	var m = k
	m = m + a.length
	for x of a {
		m = m + x
	}
	return m
}
func i32sum = (Array<int32> a, out int32) {
	var int32 m = 7
	for x of a {
		m = m + x
	}
	return m
}
func lo = (Array<float> a, out float) {
	var m = 0.5
	for x of a {
		if x < m {
			m = x
		}
	}
	return m
}
pub func main = () {
	const a = Array.with(3, 21)
	var b = Array<int32>.with(2, 19)
	const f = Array.with(1.5, 9)
	Console.write_line("\\{isum(a, 100)} \\{i32sum(b)} \\{lo(f)}")
}
`,
	"neon_reduction_seeds",
	"184 45 0.5\n",
	{ raw: true },
);

// --- Reductions in the straight-line peel ---

const PEEL_REDUCE = `
import System

// (A float min vectorizes only when the result is only compared: the
// vector and scalar forms may differ in the sign of a zero.)
func below = (float[8] a, float[8] b, float limit, out bool) {
	var m = 1000.0
	var l = 0
	while l < 8; l += 1 {
		const s = a.at(l) * a.at(l) + b.at(l)
		if s < m {
			m = s
		}
	}
	return m < limit
}

func total = (Array<int> a, int n, out int) {
	if n <= a.length {
		var t = 5
		var i = 0
		while i < n; i += 1 {
			t = t + a.at(i)
		}
		return t
	}
	return 0
}
`;

test("a literal-width min-reduction peels into a tree with no loop", () => {
	const body = func_body(compile_aarch64(PEEL_REDUCE + "pub func main = () {}\n"), "below");
	expect(body).not.toContain(".Lneon_");
	expect(body).not.toMatch(/_rot:/);
	// Four group partials fold pairwise, then into the accumulator.
	expect(body.match(/fminnm v\d+\.2d/g)?.length).toBe(4);
	expect(body).toMatch(/fminnm v2\.2d, v2\.2d, v\d+\.2d/);
});

test("a runtime-bound sum peels ahead of its counted loop", () => {
	const body = func_body(compile_aarch64(PEEL_REDUCE + "pub func main = () {}\n"), "total");
	expect(body).toMatch(/\.Lneon_\d+_np:/);
	expect(body).toMatch(/add v2\.2d, v2\.2d, v\d+\.2d/);
	// The peel's partials avoid the live accumulator: v2 is written only by
	// its seed and by accumulates into itself.
	const writes = body
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => /^\w+ [vqd]2\b/.test(l));
	for (const w of writes) expect(w).toMatch(/^(fmov d2, x\d+|add v2\.2d, v2\.2d, v\d+\.2d)$/);
});

batch.test(
	"behavioral: peeled reductions print exact results",
	PEEL_REDUCE +
		`
pub func main = () {
	var float[8] a = [1.5, -2.0, 0.5, 3.0, -0.25, 2.5, -1.0, 4.0]
	var float[8] b = [0.0, -3.0, 1.0, 2.0, -9.5, 0.0, 1.0, -20.0]
	// the lowest lane is -0.25 * -0.25 - 9.5 = -9.4375
	Console.write("\\{below(a, b, -9.4)} \\{below(a, b, -9.5)} ")
	var xs = Array.with(0, 40)
	var i = 0
	while i < 40; i += 1 {
		xs.set(i, i * 3 - 7)
	}
	// 5: scalar only; 8: the peel alone; 20: peel, counted loop and tail
	Console.write_line("\\{total(xs, 5)} \\{total(xs, 8)} \\{total(xs, 20)} \\{total(xs, 40)}")
}
`,
	"neon_peel_reductions",
	"true false 0 33 435 2065\n",
	{ raw: true },
);

// Five arrays and four shared temps, with two more expressions stored
// directly: |z|^2 kept beside z, as the reference mandelbrots write it.
const FIVE_ARRAYS = `
import System

func orbit = (float[8] cr, float ci, int rounds, out float) {
	var float[8] zr = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var float[8] zi = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var float[8] d = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var float[8] absz = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	for r of 0 .. rounds {
		var l = 0
		while l < 8; l += 1 {
			const zi1 = (zr.at(l) + zr.at(l)) * zi.at(l) + ci
			const zr1 = d.at(l) + cr.at(l)
			zi.set(l, zi1)
			zr.set(l, zr1)
			const tr = zr1 * zr1
			const ti = zi1 * zi1
			d.set(l, tr - ti)
			absz.set(l, tr + ti)
		}
	}
	var sum = 0.0
	for l of 0 .. 8 {
		sum = sum * 2.0 + absz.at(l)
	}
	return sum
}

func mix = (ref Array<int> a, ref Array<int> b, ref Array<int> c, ref Array<int> d, ref Array<int> e, int n) {
	if n <= a.length && n <= b.length && n <= c.length && n <= d.length && n <= e.length {
		var i = 0
		while i < n; i += 1 {
			const p = a.at(i) + b.at(i)
			const q = c.at(i) - d.at(i)
			const r = p + p + q
			const s = (q ^ p) - p
			const t = r + s
			a.set(i, p + t)
			b.set(i, q + s)
			c.set(i, r - t)
			d.set(i, s + p)
			e.set(i, t - q)
		}
	}
}

func five_shifted = (ref Array<int> a, ref Array<int> b, ref Array<int> c, ref Array<int> d, ref Array<int> e, int n) {
	if n + 1 <= a.length && n <= b.length && n <= c.length && n <= d.length && n <= e.length {
		var i = 0
		while i + 1 < a.length && i < n; i += 1 {
			e.set(i, a.at(i + 1) + b.at(i) + c.at(i) + d.at(i))
		}
	}
}
`;

test("five arrays with shared temps vectorize, and peel at a literal width", () => {
	const code = compile_aarch64(FIVE_ARRAYS + "pub func main = () {}\n");
	const orbit = func_body(code, "orbit");
	expect(orbit.match(/fmul v\d+\.2d/g)?.length).toBeGreaterThanOrEqual(12);
	expect(orbit).not.toContain(".Lneon_");
	expect(func_body(code, "mix")).toMatch(/\.Lneon_\d+:/);
});

batch.test(
	"behavioral: five-array loops print exact results at every trip count",
	FIVE_ARRAYS +
		`
func fold = (Array<int> a, out int) {
	var h = 7
	for i of 0 .. a.length {
		h = (h * 31 + a.at(i)) % 1000003
	}
	return h
}

pub func main = () {
	var float[8] cr = [-1.5, -1.0, -0.5, 0.0, 0.25, 0.5, -0.75, -1.25]
	Console.write_line("\\{orbit(cr, 0.25, 0)} \\{orbit(cr, 0.25, 1)} \\{orbit(cr, 0.25, 2)}")
	var all = 0
	for n of 0 .. 23 {
		var a = Array.with(1, 24)
		var b = Array.with(2, 24)
		var c = Array.with(3, 24)
		var d = Array.with(4, 24)
		var e = Array.with(5, 24)
		for i of 0 .. 24 {
			a.set(i, i * 7 - 11)
			b.set(i, 5 - i)
			c.set(i, i * i)
			d.set(i, 3 * i + 1)
		}
		mix(ref a, ref b, ref c, ref d, ref e, n)
		five_shifted(ref a, ref b, ref c, ref d, ref e, n)
		all = (all * 131 + fold(a) + fold(b) * 3 + fold(c) * 5 + fold(d) * 7 + fold(e) * 11) % 1000003
		if n % 11 == 0 {
			Console.write("\\{all} ")
		}
	}
	Console.write_line("")
}
`,
	"neon_five_arrays",
	"0.0 380.125 105.8125\n818670 620507 629513 \n",
	{ raw: true },
);

// `last` is assigned in the loop but read after it, further out than the
// loop's own block; the least of several zeros keeps the sign of the first.
batch.test(
	"behavioral: values read after a vector loop are the last iteration's",
	`
func last_of = (ref Array<int> a, int k, out int) {
	var last = k
	if k > 0 {
		var i = 0
		while i < a.length; i += 1 {
			a.set(i, a.at(i) + k)
			last = a.at(i)
		}
	}
	return last
}
func least = (float[] a) {
	var m = 1.0
	var i = 0
	while i < a.length; i += 1 {
		const x = a.at(i)
		if x < m {
			m = x
		}
	}
	Console.write_line("\\{m}")
}
for n of 1..9 {
	var a = Array.with(3, n)
	if n - 1 >= 0 && n - 1 < a.length {
		a.set(n - 1, n * 10)
	}
	Console.write("\\{last_of(ref a, 2)} ")
}
Console.write_line("")
const z = 0.0
least([z, 0.0 - z, z * -1.0, z, z, z, z * -1.0, z, 0.5, 0.25])
least([z * -1.0, z, z, z, z, z, z, z, 0.5, 0.25])
least([z, z, z, z * -1.0, z, z, z, z, 0.5, 0.25])
`,
	"neon_read_after",
	"12 22 32 42 52 62 72 82 \n0.0\n-0.0\n0.0\n",
);
