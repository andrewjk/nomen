import { afterAll, beforeAll, expect, test } from "vite-plus/test";

import build from "../src/build";
import {
	loop_slot_promotion_enabled,
	set_loop_slot_promotion_enabled,
} from "../src/build_aarch64/asm_loop_promote";
import { set_loop_rotate_enabled } from "../src/build_aarch64/asm_loop_rotate";
import { set_loop_unrolling_enabled } from "../src/build_aarch64/unroll";
import {
	region_pool_enabled,
	set_region_pool_enabled,
} from "../src/build_aarch64/utils/nir_regalloc";
import { parse_raw } from "./parse_with_imports";

// These pin the rolled loop's shape; literal-bound loops would unroll.
beforeAll(() => set_loop_unrolling_enabled(false));
afterAll(() => set_loop_unrolling_enabled(true));

// These tests slice loops by their structured labels (`.while_N:` …
// `.end_while_N:`); loop rotation moves the header label to the bottom.
beforeAll(() => set_loop_rotate_enabled(false));
afterAll(() => set_loop_rotate_enabled(true));

/**
 * Region-scoped pool claims + loop-pinned receiver materialization
 * (ASM_PLAN_5 tranche 1): the allocator identifies callee-pool registers
 * whose function-wide occupants are dead throughout a loop's blocks; the
 * while-dispatch bracket borrows one (spilling/reloading the displaced
 * occupants through their frame slots), derives the loop's invariant
 * Buffer receiver data pointers into it BEFORE the loop header, and
 * pre-seeds `buffer_data_cache` — so in-loop accessor derivations emit
 * nothing and the receiver path is materialized once per LOOP instead of
 * once per iteration.
 */

function compile(source: string, force_region = false): string {
	const saved = region_pool_enabled();
	if (force_region) set_region_pool_enabled(true);
	try {
		const parsed = parse_raw(source, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		return result.code;
	} finally {
		set_region_pool_enabled(saved);
	}
}

// A function label: an identifier label that isn't an inlined if/else's
// `end_N` / `else_N` (an inlined library body, such as Buffer.alloc_int's
// size check, can put those inside main).
const NEXT_FN_LABEL = /^(?!(?:end|else)_\d+:)[A-Za-z_][A-Za-z0-9_]*:/m;

// Core library functions with Nomen bodies (BigInt, String.hash, …) emit
// their own `.while_N` loops before main's body, and loop labels are
// numbered globally — so main's loop labels must be discovered AFTER the
// `_main:` label rather than assumed to start at a fixed number. Returns
// main's loop numbers in order of first appearance (outermost first).
// A spliced inline body (call-bearing auto inline) can contribute its own
// `.while_N` labels inside main's text — callers that want one of MAIN's
// own loops must therefore anchor on the loop's BODY, not just its index.
function main_loops(code: string): number[] {
	// main's body ends where the next function label begins (deferred
	// emissions of referenced core functions can follow main's ret).
	const start = code.indexOf("_main:");
	const body_start = code.indexOf("\n", start) + 1;
	let end = code.length;
	const next_fn = code.slice(body_start).match(NEXT_FN_LABEL);
	if (next_fn && next_fn.index !== undefined) end = body_start + next_fn.index;
	const nums: number[] = [];
	for (const m of code.slice(start, end).matchAll(/^\.while_(\d+):/gm)) {
		const n = Number(m[1]);
		if (!nums.includes(n)) nums.push(n);
	}
	return nums;
}

// The `.while_N` label counter is global across the whole compilation, so
// adding a looping library file shifts every number — labels must always be
// resolved within main's body, never by whole-file indexOf. Returns main's
// body bounds (after the `_main:` label, before the next function label).
function main_bounds(code: string): [number, number] {
	const start = code.indexOf("_main:");
	const after_start = start + "_main:".length;
	const next_fn = code.slice(after_start).match(NEXT_FN_LABEL);
	const end = next_fn && next_fn.index !== undefined ? after_start + next_fn.index : code.length;
	return [after_start, end];
}

const PIN_SHAPE = `
import System

pub func main = () {
	var buf = Buffer<uint64>()
	buf.alloc_int(8)
	var i = 0
	while i < 6; i += 1 {
		buf.store_int(i, buf.load_int(i) + 1)
		i += 1
	}
	Console.write("\\{buf.load_int(0)} \\{buf.load_int(5)}")
}
`;

test("loop receiver derivation is hoisted above the loop header", () => {
	const code = compile(PIN_SHAPE, true);
	const [m0] = main_bounds(code);
	const [w] = main_loops(code);
	const loop = code.slice(code.indexOf(`.while_${w}:`, m0), code.indexOf(`.end_while_${w}:`, m0));
	const pre = code.slice(0, code.indexOf(`.while_${w}:`, m0));
	// The receiver derivation runs once, BEFORE the header (the hoisted
	// form: receiver struct address + data-pointer load + pin copy).
	// (copy propagation may read x9 itself in a call-free loop, and the
	// pin copy then goes)
	expect(pre).toMatch(/add x9, x\d+, #\d+\nldr x9, \[x9, #8\]\n(mov x2[0-8], x9\n)?$/m);
	// The in-loop accesses read the pinned register — no per-iteration
	// derivation, no x9 staging copies.
	expect(loop).not.toContain("add x9,");
	expect(loop).not.toContain("ldr x9, [x9, #8]");
	expect(loop).toMatch(/x(2[0-8]|9), x\d+, lsl #3/);
	// A loop with NO pool occupants borrows a register with nothing to
	// spill (main's locals are slot-resident) — displaced-occupant
	// spill/reload coverage rides the BigInt benches' corpus runs.
});

test("a receiver written inside the loop is not pinned", () => {
	// `buf` is reassigned inside the loop — the derivation cannot hoist.
	const code = compile(`
import System

pub func main = () {
	var buf = Buffer<uint64>()
	buf.alloc_int(8)
	buf.store_int(0, 3)
	var i = 0
	while i < 4; i += 1 {
		buf.store_int(i, buf.load_int(i) + 1)
		if i == 2 {
			buf = Buffer<uint64>()
			buf.alloc_int(8)
		}
		i += 1
	}
	Console.write("\\{buf.load_int(0)}")
}
`);
	// The derivation appears INSIDE the loop (no hoist) — soundness first.
	const [m0] = main_bounds(code);
	const [w] = main_loops(code);
	const loop = code.slice(code.indexOf(`.while_${w}:`, m0), code.indexOf(`.end_while_${w}:`, m0));
	expect(loop).toMatch(/ldr x9, \[x9, #8\]|mov x9, x\d+/);
});

test("kill-switch restores the pre-tranche shape", () => {
	const on = compile(PIN_SHAPE, true);
	const saved = region_pool_enabled();
	const saved_loop_promote = loop_slot_promotion_enabled();
	set_region_pool_enabled(false);
	// The asm-level derivation hoist (ASM_PLAN_6) is independent of the
	// region-pool switch — hold it off too so this arm shows the raw
	// per-iteration derivation the region pin eliminates.
	set_loop_slot_promotion_enabled(false);
	try {
		const parsed = parse_raw(PIN_SHAPE, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		const off = result.code;
		// Without the pass the derivation rides inside the loop (the
		// pre-tranche shape) — the switch is the A/B arm.
		const [o0] = main_bounds(off);
		const [w] = main_loops(off);
		const loop = off.slice(off.indexOf(`.while_${w}:`, o0), off.indexOf(`.end_while_${w}:`, o0));
		expect(loop.length).toBeGreaterThan(0);
		// (The in-loop fold may land the frame-resident receiver's pair as
		// one `ldr x9, [x29, #N]` — still a per-iteration derivation.)
		expect(loop).toMatch(/ldr x9, \[x9, #8\]|add x9,|ldr x9, \[x29, #\d+\]/);
		// The two arms differ (the hoist fires by default ON).
		expect(off).not.toEqual(on);
	} finally {
		set_region_pool_enabled(saved);
		set_loop_slot_promotion_enabled(saved_loop_promote);
	}
});

test("behavioral: pinned receiver loops print exact results on both backends", async () => {
	const { default: build_and_check_output } = await import("./build_and_check_output");
	await build_and_check_output(
		`
import System

pub func main = () {
	var buf = Buffer<uint64>()
	buf.alloc_int(8)
	var i = 0
	while i < 8; i += 1 {
		buf.store_int(i, i)
	}
	i = 0
	while i < 8; i += 1 {
		buf.store_int(i, buf.load_int(i) * 2)
	}
	var acc = 0
	i = 0
	while i < 8; i += 1 {
		acc += buf.load_int(i)
	}
	Console.write(acc.to_string())
}
`,
		"region_pool_receivers",
		"56",
		true,
	);
});

test("behavioral: nested pinned loops keep pin and induction registers apart on both backends", async () => {
	// The knucleotide count_seq receipt: an outer region pin shared its
	// register with an inner loop's induction (promotion's sharing path
	// could not see the pin) and the loop loaded `[x26, x26, lsl #3]` —
	// segfault. The lru receipt: an outer pin borrowed a register whose
	// occupant was live in a nested loop the block set missed. Both now
	// refuse; the nest still pins (3 brackets fire here) and prints exact.
	const { default: build_and_check_output } = await import("./build_and_check_output");
	await build_and_check_output(
		`
import System

func f = (ref Buffer<int> buf, out int) {
	var int total = 0
	var i = 0
	while i < 8; i += 1 {
		if i >= 0 && i < buf.cap {
			total += buf.load_int(i)
		}
		var j = 0
		while j < i; j += 1 {
			if j >= 0 && j < buf.cap {
				total += buf.load_int(j)
			}
		}
	}
	return total
}

pub func main = () {
	var Buffer<int> buf = Buffer<int>()
	buf.grow_int(8)
	var i = 0
	while i < 8; i += 1 {
		buf.store_int(i, i + 1)
	}
	Console.write("\\{f(ref buf)}")
}
`,
		"region_pool_nested",
		"120",
		true,
	);
});

const REGION_VAR_SHAPE = `
import System

pub func main = () {
	var buf = Buffer<int>()
	buf.grow_int(8)
	var i = 0
	while i < 4; i += 1 {
		buf.store_int(i, i)
	}
	var int sum = 0
	var k = 0
	while k < 4; k += 1 {
		var int t = 0
		var j = 0
		while j < 4; j += 1 {
			t += j
			buf.store_int(j, t)
		}
		sum += t
	}
	Console.write(sum.to_string())
}
`;

test("region-scoped source variable binds a loop-contained local to a borrowed register", () => {
	// `t` accumulates across the INNER loop and is read after it — live
	// into the inner header (blocking the function-wide allocator's
	// low-read extension) and loop-contained in the OUTER loop, so the
	// plan assigns it to one of the outer loop's region-free registers.
	// The bracket binds it: the inner-loop accumulator's declare writes
	// the register (`mov xR, x0` after the zero init) instead of its slot.
	const code = compile(REGION_VAR_SHAPE, true);
	// The region-var bracket rides the SECOND loop (the nest): the first
	// loop is the buffer fill. The nest's INNER loop is the LAST `.while`
	// label in main's body (a spliced grow at the top can contribute its
	// own while labels ahead of it, so positional indexing is brittle).
	const body_start = code.indexOf("_main:");
	const body_end = code.indexOf(".return_0:", body_start);
	const main_body = code.slice(body_start, body_end);
	// Line-anchored header (`.end_while_N`/`.while_update_N` also contain
	// `.while_N` as a substring): the inner loop is the LAST `\.while_N:`
	// header in main's body.
	const headers = [...main_body.matchAll(/\.while_(\d+):/g)];
	const inner = headers[headers.length - 1][1];
	const body = main_body.slice(
		main_body.indexOf(`.while_${inner}:`),
		main_body.indexOf(`.end_while_${inner}:`),
	);
	// The accumulator is register-resident in the loop body: the plan
	// binds `t` at its declare (post-unlock shape — `add x0, x25, x23;
	// mov x25, x0`, which the in-loop fold lands directly as
	// `add x25, x25, x23`: the accumulate in registers with zero
	// frame-slot traffic). The pre-tranche slot form would be
	// `str x0, [x29, #N]` round-trips inside the body.
	expect(body).toMatch(/add x(\d+), x\1, x\d+\n|add x\d+, x\d+, x\d+\nmov x\d+, x0\n/);
	expect(body).not.toMatch(/\[x29, #\d+\]/);
	// The var needs no promotion entry load (it is defined inside the
	// loop): every pre-loop promotion load targets a slot the function
	// already stored (k/sum inits precede their loads). The pre-tranche
	// shape ALSO loads the accumulator from a slot whose first reference
	// is the load itself — a garbage read.
	const main_code = code.slice(code.indexOf("_main:"), code.indexOf(".return_0:"));
	const garbage_load = (text: string): boolean =>
		[...text.matchAll(/ldr x(?:1[2-5]|2[0-8]), \[x29, #(\d+)\]\n/g)].some((m) => {
			const before = text.slice(0, m.index ?? 0);
			return !new RegExp(`str x\\d+, \\[x29, #${m[1]}\\]`).test(before);
		});
	expect(garbage_load(main_code)).toBe(false);
});

test("kill-switch keeps region vars off (slot-resident shape restored)", () => {
	const saved = region_pool_enabled();
	const saved_promote = loop_slot_promotion_enabled();
	set_region_pool_enabled(false);
	// The late read-only loop-slot round (asm_loop_promote) hoists the same
	// Buffer data reload once the pool is off, so it goes off too: this test
	// measures the pool on its own.
	set_loop_slot_promotion_enabled(false);
	try {
		const parsed = parse_raw(REGION_VAR_SHAPE, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		// Without the pass the loops lose their region-pinned Buffer data
		// pointer: each store_int re-derives it from the Buffer's slot
		// (`ldr x9, [x29, #8]` then the indexed store) instead of stepping
		// a pointer the bracket loaded once per loop. (The accumulator `t`
		// no longer shows the difference: the inner loop hosts no NEON
		// kernel, so the function-wide allocator gives it a caller-saved
		// register with or without the pass.)
		const main_code = result.code.slice(
			result.code.indexOf("_main:"),
			result.code.indexOf(".return_0:"),
		);
		expect(main_code).toMatch(/ldr x9, \[x29, #\d+\]\n+str x\d+, \[x9, x\d+, lsl #3\]/);
		set_region_pool_enabled(true);
		set_loop_slot_promotion_enabled(saved_promote);
		const on = build(parse_raw(REGION_VAR_SHAPE, { arch: "aarch64" }).root, { arch: "aarch64" });
		const on_main = on.code.slice(on.code.indexOf("_main:"), on.code.indexOf(".return_0:"));
		expect(on_main).not.toMatch(/ldr x9, \[x29, #\d+\]\n+str x\d+, \[x9, x\d+, lsl #3\]/);
	} finally {
		set_region_pool_enabled(saved);
		set_loop_slot_promotion_enabled(saved_promote);
	}
});

test("behavioral: region-scoped source variables print exact results on both backends", async () => {
	const { default: build_and_check_output } = await import("./build_and_check_output");
	// t = 0+1+2+3 = 6 per outer iteration; sum = 4 * 6 = 24.
	await build_and_check_output(REGION_VAR_SHAPE, "region_pool_vars", "24", true);
});

/** The rx_shift_and receipt (Regex.nm): two sibling loops each declare `s0`,
 *  so the plan keys them per site (`s0@N`). The first site holds a pool
 *  register and is dead in the second loop's inner loop, which borrows that
 *  register for a receiver pin. The emitter spills a displaced occupant by
 *  SOURCE name — and `s0`'s slot is the second site's home, live across the
 *  bracket — so the spill overwrote it with the first loop's stale value. */
const SITE_OCCUPANT_SHAPE = `
import System

func g = (int x, out int) {
	return x * 3 + 1
}

func bump = (ref int x) {
	x += 1
}

func f = (Buffer<int> a, int n, out int) {
	var total = 0
	var k = 0
	while k < n; k += 1 {
		var s0 = g(k)
		total += g(s0) + s0 * s0 + s0
	}
	k = 0
	while k < n; k += 1 {
		var s0 = k * 7 + n
		bump(ref s0)
		var j = 0
		while j < a.cap; j += 1 {
			total += a.load_int(j)
		}
		total += s0
	}
	return total
}

pub func main = () {
	var a = Buffer<int>()
	a.alloc_int(16)
	var i = 0
	while i < 16; i += 1 {
		a.store_int(i, i * i)
	}
	Console.write(f(a, 6).to_string())
}
`;

test("behavioral: a bracket borrowing a site-keyed register keeps the sibling's slot", async () => {
	const { default: build_and_check_output } = await import("./build_and_check_output");
	await build_and_check_output(SITE_OCCUPANT_SHAPE, "region_pool_site_occupant", "8388", true);
});

test("a base fold refuses a multi-declared base written inside the loop", () => {
	// `s0 + j` reaches the fold through its hoisted `_param` (AST names:
	// plain `s0`) while the loop's writes carry the site key (`s0@N`), so
	// the write went unseen and the bracket folded the ENTRY `s0` into the
	// pointer — every later access read `[fold, j]` from a stale base. User
	// code can't prove this index in bounds (library code isn't asked to),
	// so the build runs past that one check error and the asm is read.
	const source = `
import System

func f = (int n, out int) {
	var a = Buffer<int>()
	a.alloc_int(16)
	var total = 0
	if n > 100 {
		var s0 = n & 7
		total += s0
	}
	var s0 = n & 7
	var j = 0
	while j < n && j < 8; j += 1 {
		total += a.load_int(s0 + j)
		s0 = (s0 + 3) & 7
	}
	return total
}

pub func main = () {
	Console.write(f(5).to_string())
}
`;
	const parsed = parse_raw(source, { arch: "aarch64" });
	expect(parsed.errors.length).toBeGreaterThan(0);
	for (const e of parsed.errors) {
		expect(e.message).toMatch(/^Parameter constraint cannot be verified/);
	}
	const code = build(parsed.root, { arch: "aarch64", optimize: true }).code;
	const fn = code.slice(code.indexOf("\nf:"), code.indexOf("\n_main:"));
	// The fold preload: `add <fold>, <pin>, <base>, lsl #3` ahead of the
	// loop. Without it the access stages `s0 + j` from the live `s0`.
	expect(fn).not.toMatch(/add x[4-8], x\d+, x\d+, lsl #3\n/);
});
