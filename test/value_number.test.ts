import { afterAll, beforeAll, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_cycle_dead_moves_enabled } from "../src/build_aarch64/asm_cycle_dead_moves";
import { set_linear_sums_enabled } from "../src/build_aarch64/asm_linear_sums";
import { set_loop_unrolling_enabled } from "../src/build_aarch64/unroll";
import { set_value_numbering_enabled, value_number_loops } from "../src/build_aarch64/value_number";
import type BuildStatus from "../src/build_c/BuildStatus";
import { lower_function } from "../src/nir/from_ast";
import type FunctionNode from "../src/nodes/FunctionNode";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("value_number");

// These pin the rolled loop's shape; literal-bound loops would unroll, and
// linear_sums would hoist the same summands with value numbering off.
beforeAll(() => {
	set_loop_unrolling_enabled(false);
	set_linear_sums_enabled(false);
});
afterAll(() => {
	set_loop_unrolling_enabled(true);
	set_linear_sums_enabled(true);
});

/**
 * Loop value numbering (ASM_PLAN_3 tranche M): the invariant summands of a
 * pure `+` chain are hoisted into a `const _vn_N` declared BEFORE the loop —
 * a real statement in both the NIR spine and the AST list, so the register
 * allocator sees its traffic and may promote it — and each occurrence in the
 * loop reads the temp plus its variant (induction-dependent) leaves. This is
 * the cross-block / cross-iteration reuse the K and L surveys scoped: the
 * staging pins die at every label and back-edge, so the Knuth-D index
 * chains' invariant prefixes (`wd_off + u_len + 1`) were re-derived every
 * iteration; the hoisted temp is computed once and survives the boundary.
 */

function compile(source: string): string {
	const parsed = parse_raw(source, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	expect(result.errors ?? []).toEqual([]);
	return result.code;
}

function preheader(code: string, fn: string): string {
	const in_fn = code.slice(code.indexOf(`\n${fn}:`), code.indexOf("\n_main:"));
	const start = in_fn.indexOf("\n.while_");
	expect(start).toBeGreaterThan(0);
	return in_fn.slice(0, start);
}

function first_loop_body(code: string, fn: string): string {
	const in_fn = code.slice(code.indexOf(`\n${fn}:`), code.indexOf("\n_main:"));
	const start = in_fn.indexOf("\n.while_");
	// The loop-END label (line-anchored): the back-branch targets it by
	// name, so a plain indexOf would cut the slice inside `b.ge .end_…`.
	const end = in_fn.indexOf("\n.end_while_", start);
	expect(start).toBeGreaterThan(0);
	return in_fn.slice(start, end);
}

const HOIST_LOOP = `
import System

func f = (int base, int off, out int) {
	var int total = 0
	var int i = 0
	while i < 4 {
		total = total + (base + off + i) + (base + off + i + 1)
		i += 1
	}
	return total
}

pub func main = () {
	Console.write("\\{f(1, 0)}")
}
`;

test("invariant index summands hoist to the preheader", () => {
	const code = compile(HOIST_LOOP);
	const pre = preheader(code, "f");
	// The hoisted temp inits (`base + off`, `base + off + 1`) are computed
	// BEFORE the loop label; the pre-tranche preheader holds only prologue
	// spills and promotion entry loads — no adds.
	expect(pre).toMatch(/add x\d+, x\d+, x\d+\n/);
	// The loop body no longer re-derives the invariant pairs: with VN on,
	// the body contains strictly fewer register-register adds than the off
	// build (the temps replaced the per-iteration re-derivation). The
	// in-loop dead-def pruning stays off for both builds so the count
	// measures VN alone.
	set_cycle_dead_moves_enabled(false);
	try {
		const on_code = compile(HOIST_LOOP);
		set_value_numbering_enabled(false);
		const off_code = compile(HOIST_LOOP);
		const off_body = first_loop_body(off_code, "f");
		const on_body = first_loop_body(on_code, "f");
		const adds = (s: string) => (s.match(/add x\d+, x\d+, x\d+\n/g) ?? []).length;
		expect(adds(on_body)).toBeLessThan(adds(off_body));
	} finally {
		set_value_numbering_enabled(true);
		set_cycle_dead_moves_enabled(true);
	}
});

test("kill-switch restores the exact pre-tranche code", () => {
	const on = compile(HOIST_LOOP);
	set_value_numbering_enabled(false);
	try {
		const off = compile(HOIST_LOOP);
		const off_pre = preheader(off, "f");
		// The pre-tranche preheader holds no hoisted computation...
		expect(off_pre).not.toMatch(/add x\d+, x\d+, x\d+\n/);
		// ...and differs from the tranche's.
		expect(off_pre).not.toEqual(preheader(on, "f"));
		expect(off).not.toEqual(on);
	} finally {
		set_value_numbering_enabled(true);
	}
});

test("a loop-written name is not treated as invariant", () => {
	const source = `
import System

func f = (int off, out int) {
	var int base = 0
	var int total = 0
	var int i = 0
	while i < 4 {
		base = i
		total = total + (base + i) + (base + i + 1)
		i += 1
	}
	return total
}

pub func main = () {
	Console.write("\\{f(3)}")
}
`;
	const on = compile(source);
	set_value_numbering_enabled(false);
	try {
		const off = compile(source);
		// Every chain here reads a loop-written name (the only invariant
		// part is a lone literal) — the pass must leave the loop
		// byte-identical.
		expect(on).toEqual(off);
	} finally {
		set_value_numbering_enabled(true);
	}
});

test("occurrences inside if arms hoist (cross-block reuse)", () => {
	const code = compile(`
import System

func f = (int base, int off, out int) {
	var int total = 0
	var int i = 0
	while i < 4 {
		if total > 100 {
			total = total + (base + off + i)
		} else {
			total = total + (base + off + i + 1)
		}
		i += 1
	}
	return total
}

pub func main = () {
	Console.write("\\{f(1, 0)}")
}
`);
	// Both occurrences live in DIFFERENT arms; the hoist still extracts the
	// shared invariant pair to the preheader.
	expect(preheader(code, "f")).toMatch(/add x\d+, x\d+, x\d+\n/);
});

// base=1, off=0: the loop sums (1+0+i) + (1+0+i+1) for i in 0..3 →
// 1+2 + 2+3 + 3+4 + 4+5 = 24. The hoisted temps must hold the same
// values across every iteration (cross-iteration reuse), including the
// wrapping regrouping of the invariant prefix.
batch.test(
	"behavioral: hoisted loops produce exact results on both backends",
	HOIST_LOOP,
	"value_number_basic",
	"24",
	{ raw: true },
);

/** The rx_sa_take receipt (Regex.nm): `best_end = i + 1` sits under nested
 *  `if`s. The occurrence collector walks arm lists and the AST splice
 *  rewrites the store to read `_vn_1` at emission, but the NIR spine only
 *  rewrote top-level statements — the register plan saw the temp dead after
 *  its declare, so loop promotion shared its register with `alen` (live in
 *  the loop) and the store wrote `alen` through `best_end`. */
const NESTED_ARM_TAKE = `
import System

func take = (Buffer<int> t, int d, int i, int e1, ref int best, ref int best_alt, ref int best_end) {
	var na = 0
	if t.cap > 0 {
		na = t.load_int(0)
	}
	var a = 0
	while a < na; a += 1 {
		var off = 0
		var alen = 0
		const k = 1 + 2 * a
		if k >= 0 && k + 1 < t.cap {
			off = t.load_int(k)
			alen = t.load_int(k + 1)
		}
		if ((d >> (off + alen - e1)) & 1) == 1 {
			const s = i + 1 - alen
			if best < 0 || s < best || (s == best && a < best_alt) {
				best = s
				best_alt = a
				best_end = i + 1
			}
		}
	}
}

pub func main = () {
	var t = Buffer<int>()
	t.alloc_int(9)
	t.store_int(0, 4)
	t.store_int(1, 0)
	t.store_int(2, 3)
	t.store_int(3, 3)
	t.store_int(4, 3)
	t.store_int(5, 6)
	t.store_int(6, 3)
	t.store_int(7, 9)
	t.store_int(8, 3)
	var best = -1
	var best_alt = 0
	var best_end = 0
	take(t, 36, 7, 1, ref best, ref best_alt, ref best_end)
	Console.write("\\{best} \\{best_alt} \\{best_end}")
}
`;

test("the spine rewrite reaches occurrences inside if arms", () => {
	const parsed = parse_raw(NESTED_ARM_TAKE, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const fn = parsed.root.statements.find(
		(s) => s.node_type === "func" && (s as FunctionNode).name === "take",
	) as FunctionNode;
	const vn = value_number_loops(lower_function(fn).body, fn.statements, {} as BuildStatus, false);
	expect([...vn.temp_names].length).toBeGreaterThan(0);
	// Every hoisted temp must be READ somewhere in the spine the register
	// plan sees — here, only inside the nested arms.
	const reads = new Set<string>();
	const walk = (v: unknown): void => {
		if (!v || typeof v !== "object") return;
		if (Array.isArray(v)) {
			for (const x of v) walk(x);
			return;
		}
		const o = v as Record<string, unknown>;
		if (o.kind === "leaf" && typeof o.name === "string") reads.add(o.name);
		for (const [k, x] of Object.entries(o)) {
			if (k !== "node" && k !== "decl") walk(x);
		}
		if (o.kind === "declare") walk((o.decl as { init?: unknown }).init);
	};
	walk(vn.stmts);
	for (const name of vn.temp_names) expect(reads.has(name)).toBe(true);
});

// Alternatives (0,3) (3,3) (6,3) (9,3); bits 2 and 5 of d complete the
// first two at i = 7, both starting at 5 — the first wins, ending at 8.
batch.test(
	"behavioral: a temp read only inside if arms keeps its own register",
	NESTED_ARM_TAKE,
	"value_number_nested_arm",
	"5 0 8",
	{ raw: true },
);
