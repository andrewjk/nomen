import type BuildStatus from "../build_c/BuildStatus.ts";
import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import { SCALAR_TYPES } from "../built_in_types.ts";
import { is_identifier_like } from "../nir/from_ast.ts";
import type { NirExpr, NirStmt } from "../nir/nir.ts";
import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type GroupedNode from "../nodes/GroupedNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import type RangeNode from "../nodes/RangeNode.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import aarch64_size from "./utils/aarch64_size.ts";

/**
 * NEON loop-vectorization planning over the NIR (ASM_PLAN phase 4) — the
 * detection half of the vectorizer. `plan_vector_loop` (while-shaped) and
 * `plan_vector_for` (range-shaped) pattern-match the canonical count-up
 * elementwise Buffer loop and return an emission plan, or null when ANY
 * soundness condition fails (the caller then emits the plain scalar loop,
 * byte-identical to the pre-vectorizer output).
 *
 * Pattern (all parts verified structurally before a plan is returned):
 *
 *   var i = 0                         ┐
 *   while i < N; i += 1 {             │ while form (init verified by a
 *     buf.store_T(i, expr)            │ backward scan)…
 *   }                                 ┘
 *   for i of 0 .. n {                 ← range form: the builder itself
 *     buf.store_T(i, expr)              initializes i to the (zero) start
 *   }                                   and steps it by one
 *
 * Element kinds (tranche 2): the method pair determines the descriptor —
 * `load_float`/`store_float` (f64, `.2d`), `load_int`/`store_int` (8-byte
 * int, `.2d`), `load_u32`/`store_u32` (4-byte int, `.4s`),
 * `load_u8`/`store_u8` (byte, `.16b` — 16 lanes per group). All accesses in
 * one loop must agree on the descriptor; lanes per group follow the width.
 *
 * Soundness model (why this is legal):
 *
 * - ALIASING IS A NON-ISSUE BY CONSTRUCTION: every Buffer access in the
 *   loop (load or store, any buffer) uses EXACTLY the induction index, so
 *   a vector iteration touches the same element set the scalar iterations
 *   it replaces would. Lane k reads element base+k before lane k writes
 *   element base+k; no lane reads an element another lane writes, whatever
 *   buffers alias.
 * - SHIFTED READS (per-element event-order rule): `load_T(i + c)` with a
 *   LITERAL c >= 1 is admitted. Scalar iteration k reads base+k+c, which
 *   (c > 0) is written — if at all — at iteration k+c, AFTER the read; the
 *   vector group loads every lane before any lane stores, so the group
 *   sees exactly the scalar pre-group values (reads of elements the group
 *   itself writes land on their pre-group contents, matching scalar
 *   order). c <= 0 reads elements an EARLIER same-group lane wrote — the
 *   scalar loop would see the fresh value, the vector lanes would not —
 *   refused. STORES stay exact-induction. The trip limit shrinks by the
 *   max shift (max lane read = base+group-1+max_shift stays < bound);
 *   the scalar tail runs the original loop verbatim, so its own guard
 *   still covers the remainder.
 * - TRIP SEMANTICS: the vector loop runs whole 16-byte groups (unrolled to
 *   two groups per iteration); the limit is floor((N - max_shift) / group)
 *   rounded down to a multiple of the unroll — floor semantics keep every
 *   lane index (+ its read shift) < N for ANY signed bound (negative →
 *   loop skipped). The ORIGINAL
 *   scalar loop is emitted unchanged afterwards as the tail (the induction
 *   is synced to the vector loop's exit counter first), covering the
 *   remainder — including the sub-unroll and negative-N cases where the
 *   vector loop exits immediately.
 * - NO REASSOCIATION: float reductions (`a = a + … * buf.load_float(i)`)
 *   would change summation order and are REJECTED — a name that is defined
 *   anywhere in the loop may only be read AFTER its defining statement in
 *   the same iteration (straight-line single-assignment temps). Integer
 *   `+`/`*`/bitwise reductions would be wrap-exact, but the same shape
 *   guard keeps one rule for all kinds (they remain future work).
 * - INT OPS ARE WRAP-EXACT: `+`/`-`/`*` on two's-complement lanes
 *   reproduce scalar wrap-around bit-for-bit; `&`/`|`/`^` are lane-wise
 *   identical. Integer `/`/`%` have no NEON form and reject.
 * - TEMPS NEVER ESCAPE: per-lane temps live in v-registers inside the
 *   vector loop; the scalar tail re-declares them into their own slots. A
 *   temp read anywhere AFTER the loop in the enclosing statement list
 *   would observe the last tail iteration's value when the tail runs but
 *   stale bytes when it doesn't (zero tail iterations) — such reads reject
 *   the plan.
 * - NO OTHER EFFECTS: the body may contain only scalar temp declares /
 *   assigns and store evals — no calls, no control flow, no ref args, no
 *   swaps, no raw blocks — so there is nothing the vector loop could
 *   reorder, skip, or duplicate.
 * - The bound N is a leaf variable, an integer literal, or a loop-invariant
 *   PATH (`while i < a.cap` — the root must not be defined in the loop; with
 *   no calls in the lanes a Buffer's cap cannot change mid-loop). Literal
 *   bounds below MIN_TRIP stay scalar. Path bounds let elementwise loops
 *   drop their `n <= a.cap` guard dances entirely: the loop condition
 *   itself verifies the access constraints.
 *
 * Straight-line lane-group peel (the fixed-trip lane-compute residual):
 * when the plan's lane values fit the straight-line register file, the
 * emitter additionally runs the plan ONCE over PEEL_GROUPS whole groups
 * (4 × `.2d` = the references' 8-lane f64 width) BEFORE the counted loop,
 * with no loop machinery at all — the shape the Zig/Rust `@Vector(8, f64)`
 * mandelbrot kernels lower to. The peel is a guarded prefix, not a
 * replacement: `bound < groups*G + max_shift` skips it, the counted vector
 * loop resumes at group `peel` (so big-N loops keep their full vector
 * coverage — no element is computed twice), and the scalar tail is
 * unchanged. Soundness: statement-major × group-minor emission keeps every
 * load ahead of every store (peel plans refuse load-after-store bodies),
 * so the event-order rule transfers verbatim; the guard keeps every peel
 * access — shifted reads included — inside the bound.
 */

/** Max distinct Buffers per plan — the preheader pins each data pointer in
 *  a dedicated scratch register (x11..x13 + x15; x14 is the unroll-by-2
 *  second-group index). */
const MAX_BUFFERS = 4;
/** Adjusted read-pointer registers the emitter can materialize (one per
 *  distinct (buffer, shift > 0) pair -- x16/x17, call-free bodies). */
const MAX_SHIFTED_PTRS = 2;
/** Max per-lane temps (v4..v7). */
const MAX_TEMPS = 4;
/** Max binary-op nesting depth in lane expressions (spill regs v14→v11). */
const MAX_OP_DEPTH = 4;
/** Max vector accumulators per plan (v2/v3). */
const MAX_REDUCTIONS = 2;
/** Literal bounds below this stay scalar (unrolled-vector overhead swamps
 *  a handful of iterations). Runtime bounds always vectorize. */
const MIN_TRIP = 8;

/** Straight-line lane-group peel: whole groups the emitter runs ONCE with
 *  zero loop machinery before the counted vector loop. 4 groups = the
 *  references' 4×`.2d` = 8 f64 lanes (16 u32 / 64 u8) — the fixed-trip
 *  lane-compute width. 0 disables the peel. */
const PEEL_GROUPS = 4;
/** Peel cell budget: each lane temp occupies `peel` v-registers (one per
 *  group), all inside v0–v7 — the loop's v4–v7 temp regs are dead by the
 *  time the counted loop runs, so the peel claims the whole bank. */
const PEEL_MAX_CELLS = 8;
/** Max lane-op nesting in a peel: operand slots index the v15→v11 scratch
 *  bank by depth; a deeper tree would spill into the v9/v10 splat regs. */
const PEEL_MAX_DEPTH = 3;

/** Lane-op nesting depth of a peel expression tree. */
function lane_depth(e: NeonLaneExpr): number {
	if (e.k !== "op") return 0;
	return 1 + Math.max(lane_depth(e.left), lane_depth(e.right));
}

/** `temp` references to `name` inside a lane expression tree. */
function count_temp_refs(e: NeonLaneExpr | undefined, name: string): number {
	if (!e) return 0;
	if (e.k === "temp") return e.name === name ? 1 : 0;
	if (e.k === "op") return count_temp_refs(e.left, name) + count_temp_refs(e.right, name);
	return 0;
}

/**
 * Element descriptor — derived from the Buffer method pair. The 16-byte Q
 * access covers `group_elems` elements; `shift` = log2(group_elems) drives
 * both the limit computation and the induction sync.
 */
export interface ElemDesc {
	readonly load: "load_float" | "load_int" | "load_u32" | "load_u8";
	readonly store: "store_float" | "store_int" | "store_u32" | "store_u8";
	readonly float: boolean;
	/** Arrangement for add/sub/mul lanes. */
	readonly arr: "2d" | "4s" | "16b";
	/** Elements per 16-byte group. */
	readonly group_elems: 2 | 4 | 16;
	/** log2(group_elems). */
	readonly shift: 1 | 2 | 4;
}

const ELEM_DESCS: readonly ElemDesc[] = [
	{ load: "load_float", store: "store_float", float: true, arr: "2d", group_elems: 2, shift: 1 },
	{ load: "load_int", store: "store_int", float: false, arr: "2d", group_elems: 2, shift: 1 },
	{ load: "load_u32", store: "store_u32", float: false, arr: "4s", group_elems: 4, shift: 2 },
	{ load: "load_u8", store: "store_u8", float: false, arr: "16b", group_elems: 16, shift: 4 },
];

/** Name-derived element class of a scalar temp/invariant, for consistency
 *  with the plan's descriptor (float vs 8-byte int vs 4-byte int). */
type ElemClass = "float" | "e8" | "e4" | "e1";

function class_of_elem(elem: ElemDesc): ElemClass {
	return elem.float
		? "float"
		: elem.group_elems === 2
			? "e8"
			: elem.group_elems === 4
				? "e4"
				: "e1";
}

function class_of_type_name(name: string | null | undefined): ElemClass | null {
	if (!name) return null;
	if (name === "float") return "float";
	try {
		const size = aarch64_size(name);
		if (size === 8) return "e8";
		if (size === 4) return "e4";
		if (size === 1) return "e1";
	} catch {
		// unknown type name — fall through
	}
	return null;
}

/** Operators legal on lanes per element kind. AArch64 NEON has NO 64-bit
 *  integer multiply (`mul` vector is 8/16/32-bit only), so `*` is restricted
 *  to the `.4s` kind; `/`/`%` have no NEON int form at all. */
function op_allowed(op: string, elem: ElemDesc): boolean {
	if (elem.float) return op === "+" || op === "-" || op === "*" || op === "/";
	if (op === "*") return elem.arr === "4s";
	return ["+", "-", "&", "|", "^"].includes(op);
}

export type NeonLaneExpr =
	/** `buf.load_float(i)` — `node` is the receiver (Buffer value) node.
	 *  `shift` is the read offset in ELEMENTS (`load_T(i + c)` -> c): 0 for
	 *  the exact-induction form, >= 1 for shifted reads (event-order rule:
	 *  scalar iteration k reads base+k+c BEFORE iteration k+c writes it,
	 *  and the vector group's loads-all-then-stores sees the same
	 *  pre-group values; c <= 0 would read same-group fresh writes). */
	| {
			readonly k: "load";
			readonly buffer: string;
			readonly node: BaseNode;
			readonly shift: number;
	  }
	/** Float/int literal — emitted via the scalar float-operand path + dup. */
	| { readonly k: "lit"; readonly node: BaseNode }
	/** Loop-invariant float scalar (local/param never defined in the loop). */
	| { readonly k: "scalar"; readonly name: string; readonly node: BaseNode }
	/** Per-lane temp defined by an earlier statement of the same iteration. */
	| { readonly k: "temp"; readonly name: string }
	| {
			readonly k: "op";
			readonly op: "+" | "-" | "*" | "/" | "&" | "|" | "^";
			readonly left: NeonLaneExpr;
			readonly right: NeonLaneExpr;
	  };

export type NeonLaneStmt =
	| {
			readonly kind: "temp_def";
			readonly name: string;
			readonly value: NeonLaneExpr;
	  }
	| {
			readonly kind: "store";
			/** Buffer receiver name (plan dedupe key, buffer-reg selection). */
			readonly buffer: string;
			/** Buffer receiver node (data-pointer resolution at emission). */
			readonly buffer_node: BaseNode;
			readonly value: NeonLaneExpr;
	  }
	| {
			readonly kind: "reduction";
			/** The accumulator (a float local defined before the loop). */
			readonly name: string;
			readonly op: "+" | "*" | "min" | "max";
			readonly operand: NeonLaneExpr;
	  };

/** A vector accumulator: `acc = acc + expr` (or `+=`, `*`, `*=`) riding the
 *  loop. REASSOCIATION: the vector accumulator sums pairs and the tail
 *  continues sequentially, so the result may differ in the last ulp from
 *  the pure scalar loop — this shape is only planned under the explicit
 *  `fast_math` opt-in. */
export interface NeonReduction {
	readonly name: string;
	readonly op: "+" | "*" | "min" | "max";
	readonly operand: NeonLaneExpr;
	/** The accumulator's init expression (loaded + splatted at vector entry). */
	readonly init_node: BaseNode;
}

export interface NeonPlan {
	readonly induction: string;
	/** Leaf/literal bound of the `i < bound` condition. */
	readonly bound_node: BaseNode;
	readonly lanes: readonly NeonLaneStmt[];
	/** Distinct Buffer receivers in first-appearance order (≤ MAX_BUFFERS). */
	readonly buffers: readonly { readonly name: string; readonly node: BaseNode }[];
	/** Element kind — every access in the loop agreed on this descriptor. */
	readonly elem: ElemDesc;
	/** Vector accumulators (≤ MAX_REDUCTIONS; fast_math opt-in only). */
	readonly reductions: readonly NeonReduction[];
	/** FMA contraction in lane bodies (fast_math opt-in): `+` with a mul
	 *  operand emits `fmla`, `-` with a right mul emits `fmls`. */
	readonly fma_contract: boolean;
	/** Largest read shift (ELEMENTS) across the load lanes -- 0 when every
	 *  access uses the exact induction. The vector trip limit shrinks by
	 *  this many elements so every shifted read stays inside the bound;
	 *  the scalar tail covers the rest. */
	readonly max_shift: number;
	/** Whole groups the emitter runs straight-line (no loop machinery)
	 *  before the counted vector loop: the fixed-trip lane-group shape.
	 *  0 = peel off; the counted loop alone covers every trip. The
	 *  straight-line block is guarded: `bound < peel*G + max_shift` skips
	 *  it (one compare + branch) and the counted loop starts at group 0
	 *  instead of `peel`. */
	readonly peel: number;
	/** Lane temps the peel inlines into their single consumer's tree
	 *  (their temp_defs are skipped; their cells are freed for the temps
	 *  that are actually shared). */
	readonly peel_inline: readonly string[];
	/** Resident-kernel mode (value-level lane allocator, tranche 1): set
	 *  only when `plan_resident_kernel` wraps this plan inside a fixed-shape
	 *  enclosing loop over a LITERAL bound equal to the peel's width. The
	 *  carried buffers' values then live in the listed v-registers across
	 *  every enclosing-loop iteration — the peel's loads of them read the
	 *  registers, its stores move cells into them, and the wrapper emits
	 *  one load-group in the preheader and one store-group after the loop
	 *  (memory is coherent only at the enclosing loop's boundary). */
	readonly resident?: readonly NeonResidentCarried[];
	/** Resident mode: the plan's scalar operands are never written in the
	 *  enclosing loop, so their splats (and the literal splats) are
	 *  materialized once in the resident preheader, not per iteration. */
	readonly resident_splats?: boolean;
}

/** One loop-carried buffer of a resident kernel: 4 v-registers (one per
 *  peel group) holding the buffer's whole 8-lane state. */
export interface NeonResidentCarried {
	readonly buffer: string;
	readonly vregs: readonly [string, string, string, string];
	/** Loaded but never stored by the kernel (mandelbrot's cr): the
	 *  preheader loads it and the epilogue has nothing to write back. */
	readonly read_only?: boolean;
}

/**
 * Resident-kernel planning (value-level lane allocator, tranche 1) — the
 * mandelbrot update kernel's shape: an enclosing loop whose body is scalar
 * statements plus exactly ONE lane loop that (a) vectorizes with the peel
 * covering its full literal width, (b) has no reductions and no shifted
 * reads, and (c) both loads and stores the same Buffers (zr/zi/d) at the
 * bare induction. Those buffers' state is then held in v-registers across
 * every enclosing-loop iteration — the peel stops reading and writing
 * memory for them entirely, and memory is resynced once at the enclosing
 * loop's boundary (for its scalar consumers: the escape check).
 *
 * The literal-width requirement is what makes this sound without a
 * fallback: the peel covers every element, so the register state IS the
 * state — there is no memory-based tail racing the registers. Sources
 * provide the literal via `#if META.arch` (the C backend keeps its
 * runtime-bound loop, which clang vectorizes only un-literal).
 */
export function plan_resident_kernel(
	jstmt: NirStmt & { kind: "while" },
	index: number,
	list: readonly NirStmt[],
	status: BuildStatus,
): { plan: NeonPlan; inner_node: BaseNode } | null {
	// The enclosing loop's body: scalar statements (no Buffer method calls —
	// their loads/stores would race the register state) plus exactly ONE
	// while — the lane kernel.
	let inner: (NirStmt & { kind: "while" }) | null = null;
	let inner_index = -1;
	for (let i = 0; i < jstmt.body.length; i++) {
		const s = jstmt.body[i];
		if (s.kind === "while") {
			if (inner !== null) return null; // two nested loops: not this shape
			inner = s;
			inner_index = i;
			continue;
		}
		if (s.kind !== "assign" && s.kind !== "declare" && s.kind !== "eval") return null;
		if (expr_has_method_call(s)) return null;
	}
	if (inner === null) return null;

	const inner_plan = plan_vector_loop(inner, inner_index, jstmt.body, status);
	if (!inner_plan) return null;
	if (inner_plan.peel <= 0) return null;
	if (inner_plan.max_shift !== 0) return null;
	if (inner_plan.reductions.length !== 0) return null;

	// The bound must be the LITERAL equal to the peel's full width — the
	// soundness anchor: the peel computes every element, so the registers
	// hold the complete state and no memory tail races them.
	const groups = inner_plan.peel;
	const width = groups * inner_plan.elem.group_elems;
	const v = (inner_plan.bound_node as ValueNode | undefined)?.value;
	if (typeof v !== "string" || !INT_LIT_RE.test(v) || BigInt(v) !== BigInt(width)) {
		return null;
	}

	// Carried buffers: stored exactly once each and loaded at the bare
	// induction. Read-only buffers (cr) stay memory-loaded; write-only
	// buffers would be fine but have no kernel use — require both.
	const store_counts = new Map<string, number>();
	for (const lane of inner_plan.lanes) {
		if (lane.kind === "store") {
			store_counts.set(lane.buffer, (store_counts.get(lane.buffer) ?? 0) + 1);
		}
	}
	const loaded = new Set<string>();
	const visit = (e: NeonLaneExpr): void => {
		if (e.k === "load") loaded.add(e.buffer);
		else if (e.k === "op") {
			visit(e.left);
			visit(e.right);
		}
	};
	for (const lane of inner_plan.lanes) {
		if (lane.kind === "store") visit(lane.value);
		else if (lane.kind === "temp_def") visit(lane.value);
	}
	const carried: NeonResidentCarried[] = [];
	let slot = 16;
	for (const [buffer, count] of store_counts) {
		if (count !== 1) return null; // multi-store: the group mapping is ambiguous
		if (!loaded.has(buffer)) continue; // not carried (read-only or write-only)
		if (slot + 4 > 32) return null; // v-pool exhausted
		carried.push({
			buffer,
			vregs: [`v${slot}`, `v${slot + 1}`, `v${slot + 2}`, `v${slot + 3}`],
		});
		slot += 4;
	}
	if (carried.length === 0) return null;
	// Read-only buffers ride the leftover v-registers too: the enclosing
	// body has no method calls (checked above), so nothing stores to them
	// across its iterations.
	for (const buffer of loaded) {
		if (store_counts.has(buffer)) continue;
		if (slot + 4 > 32) break;
		carried.push({
			buffer,
			vregs: [`v${slot}`, `v${slot + 1}`, `v${slot + 2}`, `v${slot + 3}`],
			read_only: true,
		});
		slot += 4;
	}
	// Splat hoisting: the splat registers (v9/v10) must hold across the
	// whole enclosing loop, so its other statements may only step integer
	// counters — the kernel's induction reset and the loop's own update.
	// Anything else (a float statement, a declare, an eval) could reuse
	// v9/v10 or rewrite a scalar operand mid-loop.
	let splats_ok = true;
	const int_lit = (e: NirExpr): boolean => {
		if (e.kind !== "leaf" || e.name !== null) return false;
		const v = node_value(e);
		return v !== null && INT_LIT_RE.test(v);
	};
	const counter = (s: NirStmt | null): string | null =>
		s && s.kind === "assign" && s.target.kind === "leaf" && s.target.name && int_lit(s.rhs)
			? s.target.name
			: null;
	const step = counter(jstmt.update);
	for (const s of jstmt.body) {
		if (s === inner) continue;
		const name = counter(s);
		if (name === null || (name !== inner_plan.induction && name !== step)) splats_ok = false;
	}
	if (step === null && jstmt.update !== null) splats_ok = false;
	// The loop condition: the counter against a literal (`j < 5`).
	const c = jstmt.cond;
	if (c.kind !== "binary" || c.left.kind !== "leaf" || c.left.name !== step || !int_lit(c.right)) {
		splats_ok = false;
	}
	const scalars = new Set<string>();
	const scan = (e: NeonLaneExpr): void => {
		if (e.k === "scalar") scalars.add(e.name);
		else if (e.k === "op") {
			scan(e.left);
			scan(e.right);
		}
	};
	for (const lane of inner_plan.lanes) {
		if (lane.kind === "store" || lane.kind === "temp_def") scan(lane.value);
	}
	if (scalars.has(inner_plan.induction) || (step !== null && scalars.has(step))) splats_ok = false;
	return {
		plan: { ...inner_plan, resident: carried, resident_splats: splats_ok },
		inner_node: inner.node,
	};
}

let resident_nest_on = true;

/** Kill switch for the two-level resident nest (plan_resident_nest). Off
 *  restores the one-level resident kernel (memory resync per enclosing
 *  iteration, memory-based reductions). */
export function set_resident_nest_enabled(enabled: boolean): void {
	resident_nest_on = enabled;
}

export function resident_nest_enabled(): boolean {
	return resident_nest_on;
}

/** A two-level resident nest (see plan_resident_nest). */
export interface ResidentNest {
	/** The resident kernel planned for the nest's middle loop. */
	readonly kernel: NeonPlan;
	/** The middle (resident-kernel) loop's and the lane loop's AST nodes. */
	readonly mid_node: BaseNode;
	readonly inner_node: BaseNode;
	/** Lane-reduction loops of the outer body, keyed by AST node; each plan
	 *  carries `resident` so its loads read the carried registers. */
	readonly reductions: ReadonlyMap<BaseNode, NeonPlan>;
}

/**
 * Two-level resident nest — the mandelbrot block loop: an OUTER loop whose
 * body is
 *
 *   - exactly one loop that plan_resident_kernel accepts (the j-loop around
 *     the lane kernel),
 *   - lane-reduction loops over the carried buffers (the escape check's
 *     min-reduction): every load at the bare induction of a carried buffer,
 *     no stores, a literal bound equal to the carried width,
 *   - literal-initialized scalar declares/assigns (counter resets, the
 *     reduction seed), and
 *   - `if <leaf> <cmp> <leaf> { return [literal] }` exits.
 *
 * The carried state then stays in v16-v31 across the WHOLE outer loop: the
 * preheader loads it once before the outer loop, the reductions read the
 * registers, and the store group runs on every exit edge (after the loop
 * and before each `return` — the buffers are caller-visible `ref`s).
 *
 * Register soundness: nothing in the outer body may touch v16-v31. The
 * j-loop is the resident kernel itself; the reductions use v0-v2 and the
 * v11-v15 operand slots (depth-capped, no scalar/literal splats); the
 * scalar statements are literal moves and leaf compares, which never take
 * the float tree temps (d16-d23); calls are impossible (no call-shaped
 * statement is admitted), so nothing caller-saved is clobbered.
 */
export function plan_resident_nest(
	outer: NirStmt & { kind: "while" },
	status: BuildStatus,
): ResidentNest | null {
	if (!resident_nest_on) return null;
	const dbg = (why: string): null => {
		if (process.env.NOMEN_DBG_NEON) console.error(`NEST: refuse ${why}`);
		return null;
	};
	const lit = (e: NirExpr | null | undefined): boolean => {
		if (!e || e.kind !== "leaf" || e.name !== null) return false;
		const v = node_value(e);
		return v !== null && (INT_LIT_RE.test(v) || FLOAT_LIT_RE.test(v));
	};
	const int_lit = (e: NirExpr | null | undefined): boolean => {
		if (!e || e.kind !== "leaf" || e.name !== null) return false;
		const v = node_value(e);
		return v !== null && INT_LIT_RE.test(v);
	};
	// Compared names must be plain scalars: an `==` on a string (or any
	// other non-register type) lowers to a call, which clobbers v16-v31.
	const outer_decls = new Map<string, string>();
	for (const s of outer.body) {
		if (s.kind === "declare" && s.decl.type?.name) outer_decls.set(s.decl.name, s.decl.type.name);
	}
	const scalar_name = (e: NirExpr & { kind: "leaf" }): boolean => {
		const name = e.name!;
		const t =
			type_from_value_node(e.node)?.name ??
			outer_decls.get(name) ??
			status.scoped_declarations?.findLast((d) => d.name === name)?.type?.name ??
			status.variable_types?.get(name)?.name;
		return t !== undefined && SCALAR_TYPES.includes(t);
	};
	const leaf = (e: NirExpr): boolean =>
		e.kind === "leaf" && (e.name !== null ? scalar_name(e) : lit(e));
	const COMPARE = new Set(["<", "<=", ">", ">=", "==", "!="]);
	const leaf_compare = (e: NirExpr): boolean =>
		e.kind === "binary" &&
		COMPARE.has((e.node as OperationNode).op) &&
		leaf(e.left) &&
		leaf(e.right);

	// The outer loop's own condition and update: leaf compare, literal step.
	if (!leaf_compare(outer.cond)) return null;
	if (outer.update !== null) {
		const u = outer.update;
		if (u.kind !== "assign" || u.target.kind !== "leaf" || !u.target.name) return null;
		if (u.swap || !int_lit(u.rhs)) return null;
	}

	let kernel: { plan: NeonPlan; inner_node: BaseNode; mid_node: BaseNode } | null = null;
	const loops: number[] = [];
	for (let i = 0; i < outer.body.length; i++) {
		const s = outer.body[i];
		switch (s.kind) {
			case "while":
				if (kernel === null) {
					const k = plan_resident_kernel(s, i, outer.body, status);
					if (!k) return null; // the kernel loop comes first
					kernel = { ...k, mid_node: s.node };
					continue;
				}
				loops.push(i);
				continue;
			// Ahead of the kernel loop only integer counter resets: a float
			// written (or compared) there would be live across the kernel,
			// whose per-iteration splats write v9/v10 — the d9/d10 a float
			// local may be allocated to.
			case "declare":
				if (!s.decl.name || s.decl.swap) return null;
				if (!(kernel === null ? int_lit(s.decl.init) : lit(s.decl.init))) return null;
				continue;
			case "assign":
				if (s.target.kind !== "leaf" || !s.target.name) return null;
				if (s.operator !== null || s.swap) return null;
				if (!(kernel === null ? int_lit(s.rhs) : lit(s.rhs))) return null;
				continue;
			case "if": {
				if (kernel === null) return null;
				if (s.else_branch.length !== 0 || s.then_branch.length !== 1) return null;
				if (!leaf_compare(s.cond)) return null;
				const r = s.then_branch[0];
				if (r.kind !== "return") return null;
				if (r.value !== null && !int_lit(r.value)) return null;
				continue;
			}
			default:
				return null;
		}
	}
	if (kernel === null || loops.length === 0) return null;
	const carried = kernel.plan.resident ?? [];

	const reductions = new Map<BaseNode, NeonPlan>();
	for (const i of loops) {
		const s = outer.body[i] as NirStmt & { kind: "while" };
		// The outer body's own declares (the reduction seed) are not in
		// scope yet at plan time — the outer loop has not been emitted.
		const scope = new Map<string, string>();
		for (let k = 0; k < i; k++) {
			const d = outer.body[k];
			if (d.kind === "declare" && d.decl.type?.name) scope.set(d.decl.name, d.decl.type.name);
		}
		nest_decl_types = scope;
		let p: NeonPlan | null;
		try {
			p = plan_vector_loop(s, i, outer.body, status);
		} finally {
			nest_decl_types = null;
		}
		if (!p || p.reductions.length === 0 || p.max_shift !== 0 || p.fma_contract)
			return dbg("reduction loop does not plan");
		// Only bit-exact reassociable reductions: the emitter folds the
		// groups as a tree.
		for (const r of p.reductions) {
			const exact = r.op === "min" || r.op === "max" || (r.op === "+" && !p.elem.float);
			if (!exact) return null;
		}
		if (p.elem.arr !== kernel.plan.elem.arr || p.elem.float !== kernel.plan.elem.float) {
			return null;
		}
		// The literal bound equals the carried width: the four carried
		// registers ARE the elements the loop visits, and the counted loop
		// this replaces would leave no scalar tail.
		const v = (p.bound_node as ValueNode | undefined)?.value;
		if (typeof v !== "string" || !INT_LIT_RE.test(v)) return null;
		if (BigInt(v) !== BigInt(4 * p.elem.group_elems)) return null;
		const defs = new Map<string, NeonLaneExpr>();
		let ok = true;
		// Leaves: carried loads only (no scalar/literal splats, which would
		// take the v9/v10 splat registers), with every temp inlined; the
		// inlined depth stays within the v15→v11 operand slots.
		const inline_depth = (e: NeonLaneExpr): number => {
			switch (e.k) {
				case "load":
					if (e.shift !== 0 || !carried.some((c) => c.buffer === e.buffer)) ok = false;
					return 0;
				case "temp": {
					const def = defs.get(e.name);
					if (!def) {
						ok = false;
						return 0;
					}
					return inline_depth(def);
				}
				case "op":
					return 1 + Math.max(inline_depth(e.left), inline_depth(e.right));
				default:
					ok = false;
					return 0;
			}
		};
		for (const lane of p.lanes) {
			if (lane.kind === "store") return null;
			if (lane.kind === "temp_def") {
				if (defs.has(lane.name)) return null;
				defs.set(lane.name, lane.value);
				continue;
			}
			if (inline_depth(lane.operand) > PEEL_MAX_DEPTH + 1 || !ok) return null;
		}
		if (!ok) return null;
		reductions.set(s.node, {
			...p,
			resident: carried,
			peel_inline: [...defs.keys()],
		});
	}
	return {
		kernel: kernel.plan,
		mid_node: kernel.mid_node,
		inner_node: kernel.inner_node,
		reductions,
	};
}

/** Whether ANY while loop in the body resident-plans (see
 *  plan_resident_kernel). The allocator consults this to exclude the ext
 *  pool: the kernel's pin registers (x12-x15) are live across the whole
 *  enclosing loop, where ext-pool share proofs are vacuous. */
export function has_resident_kernel(body: readonly NirStmt[], status: BuildStatus): boolean {
	let found = false;
	const walk = (list: readonly NirStmt[]): void => {
		for (let i = 0; i < list.length; i++) {
			const s = list[i];
			if (s.kind === "while" && !found) {
				if (plan_resident_kernel(s, i, list, status) !== null) {
					found = true;
					return;
				}
				walk(s.body);
			} else if (s.kind === "if") {
				walk(s.then_branch);
				walk(s.else_branch);
			} else if (s.kind === "block" || s.kind === "nested_func" || s.kind === "async_block") {
				walk(s.body);
			}
		}
	};
	walk(body);
	return found;
}

/**
 * Loops whose bodies (transitively) contain a vector-plannable loop. The
 * NEON emission pins buffer pointers in x11-x15 and counters in x9/x10/x14
 * for the whole body, so THESE loops' bracket promotions must not claim the
 * int caller-saved pool (x12-x15) — the pins would clobber the bracketed
 * registers mid-iteration (the mandelbrot receipt: the j-loop's induction
 * bracketed into x13, the resident kernel's d-pointer pin clobbered it
 * every iteration, and the kernel exited after one iteration). Published
 * for build_while_loop_node's promotion decision, which happens BEFORE the
 * body builds — decision-time-available where the per-loop plan is not.
 */
export function collect_vector_scratch_loops(
	body: readonly NirStmt[],
	status: BuildStatus,
): Set<BaseNode> {
	const out = new Set<BaseNode>();
	const walk = (list: readonly NirStmt[]): boolean => {
		let any = false;
		for (let i = 0; i < list.length; i++) {
			const s = list[i];
			if (s.kind === "while") {
				if (plan_vector_loop(s, i, list, status) !== null) {
					out.add(s.node);
					any = true;
				}
				if (walk(s.body)) any = true;
			} else if (s.kind === "for") {
				if (
					s.list?.kind === "binary" &&
					(s.list.node as RangeNode).node_type === "range" &&
					plan_vector_for(s, i, list, status) !== null
				) {
					out.add(s.node);
					any = true;
				}
				if (walk(s.body)) any = true;
			} else if (s.kind === "if") {
				if (walk(s.then_branch)) any = true;
				if (walk(s.else_branch)) any = true;
			} else if (s.kind === "switch_match") {
				for (const a of s.arms) if (walk(a.branch)) any = true;
				if (s.otherwise && walk(s.otherwise)) any = true;
			} else if (s.kind === "block" || s.kind === "async_block" || s.kind === "nested_func") {
				if (walk(s.body)) any = true;
			}
		}
		return any;
	};
	walk(body);
	return out;
}

/** Any Buffer method call inside a statement's expressions (conservative:
 *  ANY method or plain call at all — the resident shape's surrounding
 *  statements are scalar initialization like `l = 0`). */
function expr_has_method_call(s: NirStmt): boolean {
	const hit = (e: NirExpr | null | undefined): boolean => {
		if (!e) return false;
		switch (e.kind) {
			case "method_call":
			case "call":
			case "spawn":
				return true;
			case "binary":
				return hit(e.left) || hit(e.right);
			case "wrap":
				return hit(e.inner);
			case "path":
				return hit(e.receiver);
			case "flow":
				return (
					(e.scrutinee ? hit(e.scrutinee) : false) ||
					e.arms.some((a) => a.branch.some(expr_has_method_call)) ||
					(e.otherwise?.some(expr_has_method_call) ?? false)
				);
			default:
				return false;
		}
	};
	if (s.kind === "assign") {
		return hit(s.target) || hit(s.rhs) || (s.swap ? hit(s.swap) : false);
	}
	if (s.kind === "eval") return hit(s.expr);
	if (s.kind === "declare") {
		return hit(s.decl.init) || (s.decl.swap ? hit(s.decl.swap) : false);
	}
	return false;
}

// Literal shapes — mirrored exactly from build_float_operand's accepted
// forms (anything else would take a different emission path).
const FLOAT_LIT_RE = /^(\+|-)*\d+\.\d+$/;
const INT_LIT_RE = /^(\+|-)*\d+$/;

function is_buffer_type_name(name: string): boolean {
	return name === "Buffer" || name.startsWith("Buffer_");
}

function node_value(e: NirExpr): string | null {
	if (e.kind !== "leaf") return null;
	const n = e.node as ValueNode | undefined;
	return n && typeof n.value === "string" ? n.value : null;
}

/** Declares of a resident nest's outer body that precede the loop being
 *  planned (plan_resident_nest plans before the outer body is emitted, so
 *  they are not in status.scoped_declarations yet). */
let nest_decl_types: Map<string, string> | null = null;

function float_type_of_name(name: string, status: BuildStatus): boolean {
	const nested = nest_decl_types?.get(name);
	if (nested !== undefined) return nested === "float";
	const decl = status.scoped_declarations?.findLast((d) => d.name === name);
	if (decl?.type?.name) return decl.type.name === "float";
	const stamped = status.variable_types?.get(name)?.name;
	return stamped === "float";
}

/** Identifier reads of one NIR expression (recursively). */
function expr_reads(e: NirExpr | null | undefined, out: Set<string>): void {
	if (!e) return;
	switch (e.kind) {
		case "leaf":
			if (e.name) out.add(e.name);
			return;
		case "binary":
			expr_reads(e.left, out);
			expr_reads(e.right, out);
			return;
		case "wrap":
			expr_reads(e.inner, out);
			return;
		case "call":
			for (const a of e.facts.args) expr_reads(a, out);
			for (const s of e.facts.swap_exprs) expr_reads(s, out);
			return;
		case "method_call":
			expr_reads(e.receiver, out);
			for (const a of e.facts.args) expr_reads(a, out);
			for (const s of e.facts.swap_exprs) expr_reads(s, out);
			return;
		case "path":
			expr_reads(e.receiver, out);
			return;
		case "spawn":
			expr_reads(e.call, out);
			return;
		case "flow":
			if (e.scrutinee) expr_reads(e.scrutinee, out);
			for (const arm of e.arms) {
				if (arm.condition) expr_reads(arm.condition, out);
				for (const inner of arm.branch) stmt_reads(inner, out);
			}
			if (e.otherwise) for (const inner of e.otherwise) stmt_reads(inner, out);
			return;
		case "other":
			return;
		default: {
			const _exhaustive: never = e;
			void _exhaustive;
			return;
		}
	}
}

/** Identifier reads of one NIR statement (recursively, bodies included). */
export function stmt_reads(s: NirStmt, out: Set<string>): void {
	switch (s.kind) {
		case "declare":
			if (s.decl.init) expr_reads(s.decl.init, out);
			if (s.decl.swap) expr_reads(s.decl.swap, out);
			return;
		case "assign":
			expr_reads(s.target, out);
			expr_reads(s.rhs, out);
			if (s.swap) expr_reads(s.swap, out);
			return;
		case "eval":
			expr_reads(s.expr, out);
			return;
		case "spawn":
			expr_reads(s.call, out);
			return;
		case "return":
			expr_reads(s.value, out);
			return;
		case "if":
			expr_reads(s.cond, out);
			for (const inner of s.then_branch) stmt_reads(inner, out);
			for (const inner of s.else_branch) stmt_reads(inner, out);
			return;
		case "while":
			expr_reads(s.cond, out);
			for (const inner of s.body) stmt_reads(inner, out);
			if (s.update) stmt_reads(s.update, out);
			return;
		case "for":
			if (s.list) expr_reads(s.list, out);
			for (const inner of s.body) stmt_reads(inner, out);
			if (s.update) stmt_reads(s.update, out);
			return;
		case "switch_match":
			if (s.scrutinee) expr_reads(s.scrutinee, out);
			for (const arm of s.arms) {
				if (arm.condition) expr_reads(arm.condition, out);
				for (const inner of arm.branch) stmt_reads(inner, out);
			}
			if (s.otherwise) for (const inner of s.otherwise) stmt_reads(inner, out);
			return;
		case "async_block":
			for (const inner of s.body) stmt_reads(inner, out);
			return;
		case "nested_func":
			for (const inner of s.body) stmt_reads(inner, out);
			return;
		case "anon_struct":
			for (const f of s.fields) expr_reads(f.expr, out);
			return;
		default:
			return;
	}
}

interface PlanWalk {
	lanes: NeonLaneStmt[];
	buffers: { name: string; node: BaseNode }[];
	buffer_index: Map<string, number>;
	/** Distinct (buffer, shift > 0) read groups, insertion-ordered. */
	shifted: Map<string, { buffer: string; node: BaseNode; shift: number }>;
	/** Hoisted call-arg temps whose value is `induction + c` (c >= 1) --
	 *  the shifted load's index rides a temp after arg hoisting; the vector
	 *  form consumes it symbolically (group counter + adjusted pointer),
	 *  never as a lane value. */
	induction_alias: Map<string, number>;
	/** The loop induction (for the alloc_temps_of index-temp exemption). */
	induction: string;
	temps: string[];
	/** Names defined anywhere in the loop (temps + induction). */
	defs: Set<string>;
	/** Defs already emitted by earlier lane statements (in order). */
	defed_so_far: Set<string>;
	max_depth: number;
	/** Element descriptor, discovered from the first Buffer access. */
	elem: ElemDesc | null;
	/** Name-derived element class per temp (consistency-checked at the end). */
	temp_classes: Map<string, ElemClass>;
	/** Registered accumulator names — reads outside their own reduction
	 *  reject (the vector form must not observe partial sums). */
	reductions: Set<string>;
}

function discover_load_desc(name: string, walk: PlanWalk): ElemDesc | null {
	const desc = ELEM_DESCS.find((d) => d.load === name);
	if (!desc) return null;
	if (walk.elem && walk.elem !== desc) return null;
	walk.elem = desc;
	return desc;
}

function discover_store_desc(name: string, walk: PlanWalk): ElemDesc | null {
	const desc = ELEM_DESCS.find((d) => d.store === name);
	if (!desc) return null;
	if (walk.elem && walk.elem !== desc) return null;
	walk.elem = desc;
	return desc;
}

function buffer_index_of(walk: PlanWalk, name: string, node: BaseNode): number | null {
	const found = walk.buffer_index.get(name);
	if (found !== undefined) return found;
	if (walk.buffers.length >= MAX_BUFFERS) return null;
	const idx = walk.buffers.length;
	walk.buffers.push({ name, node });
	walk.buffer_index.set(name, idx);
	return idx;
}

// --- Checker-hoisted call-argument temps -----------------------------------

/**
 * The checker rewrites non-trivial call arguments (`b.store_float(i, x + 1.0)`)
 * into references to hoisted `_param_N` (or `_recv_N`) temp declarations
 * attached to the statement node as `node.allocations`; the temp's initializer
 * is the ORIGINAL user expression. In the scalar path the temp's slot is
 * written per iteration; in the vector loop those slots are never written, so
 * a naive "invariant scalar" read would observe stale bytes. The planner
 * therefore converts each hoisted temp into a per-lane temp_def (and rejects
 * any allocation shape it cannot model exactly).
 */

/** True when any node in the subtree carries attached allocations. */
function has_allocations(node: BaseNode | null | undefined): boolean {
	if (!node || typeof node !== "object") return false;
	const allocs = (node as unknown as { allocations?: BaseNode[] }).allocations;
	if (allocs && allocs.length > 0) return true;
	for (const child of child_nodes(node, ["parent", "scope", "allocations"])) {
		if (has_allocations(child)) return true;
	}
	return false;
}

/** Shallow AST → NIR expression mirror (only the lane-relevant shapes). */
function ast_to_nir_shallow(n: BaseNode): NirExpr | null {
	switch (n.node_type) {
		case "value": {
			const v = (n as ValueNode).value;
			return { kind: "leaf", node: n, name: is_identifier_like(v) ? v : null };
		}
		case "op": {
			const op = n as OperationNode;
			if (op.left_value === undefined || op.left_value === null) return null; // unary
			const left = ast_to_nir_shallow(op.left_value);
			const right = op.right_value ? ast_to_nir_shallow(op.right_value) : null;
			if (!left || !right) return null;
			return { kind: "binary", node: n, left, right };
		}
		case "grouped": {
			const inner = ast_to_nir_shallow((n as GroupedNode).value);
			return inner ? { kind: "wrap", node: n, inner } : null;
		}
		case "access": {
			const acc = n as AccessNode;
			if (!acc.access || acc.access.node_type !== "access_func") return null; // field path
			const af = acc.access as AccessFunctionCallNode;
			const receiver = ast_to_nir_shallow(acc.target);
			if (!receiver) return null;
			const args: NirExpr[] = [];
			for (const p of af.params ?? []) {
				const a = ast_to_nir_shallow(p);
				if (!a) return null;
				args.push(a);
			}
			return {
				kind: "method_call",
				node: n,
				receiver,
				name: af.name,
				facts: {
					args,
					ref_arg_indices: [...((af.ref_param_indices as number[]) ?? [])],
					swap_exprs: [],
				},
			};
		}
		default:
			return null;
	}
}

interface AllocTemp {
	readonly name: string;
	readonly value: BaseNode;
}

/**
 * Hoisted temps attached to a lane statement (eval stores only in practice).
 * Returns null when an allocation cannot be modeled as a simple lane temp.
 */
function alloc_temps_of(s: NirStmt, walk: PlanWalk): AllocTemp[] | null {
	if (s.kind !== "eval") return [];
	const allocs = (s.node as unknown as { allocations?: BaseNode[] }).allocations;
	if (!allocs || allocs.length === 0) return [];
	const out: AllocTemp[] = [];
	for (const a of allocs) {
		const d = a as DeclarationNode;
		if (!d.name || !d.value) return null;
		if (has_allocations(d.value)) return null; // nested hoists: too complex
		const cls = class_of_type_name(d.type?.name);
		if (!cls) return null;
		if (walk.elem && cls !== class_of_elem(walk.elem)) {
			// An `i + c` index temp is ADDRESS MATERIALIZATION for the
			// shifted-load resolution, not lane data: its width need not
			// match the element class (a byte loop's shifted index rides an
			// int temp). The lanes walk consumes it into `induction_alias`
			// -- never as a lane -- so any other use still refuses there.
			const nir = ast_to_nir_shallow(d.value);
			if (!nir || shifted_index_of(nir, walk.induction) === null) return null;
			out.push({ name: d.name, value: d.value });
			continue;
		}
		walk.temp_classes.set(d.name, cls);
		out.push({ name: d.name, value: d.value });
	}
	return out;
}

/** `i + c` with i the induction and c an int literal >= 1 -- the shifted
 *  read index (event-order rule: scalar iteration k reads base+k+c before
 *  iteration k+c writes it; the vector group loads all lanes before any
 *  stores, so the group sees exactly the scalar pre-group values). */
function shifted_index_of(e: NirExpr, induction: string): number | null {
	if (e.kind !== "binary") return null;
	if ((e.node as OperationNode).op !== "+") return null;
	const lit_of = (x: NirExpr): number | null => {
		if (x.kind !== "leaf" || x.name) return null;
		const v = node_value(x);
		if (v === null || !/^\d+$/.test(v)) return null;
		return Number(v);
	};
	const base_of = (x: NirExpr): boolean => x.kind === "leaf" && x.name === induction;
	const c = base_of(e.left) ? lit_of(e.right) : base_of(e.right) ? lit_of(e.left) : null;
	if (c === null || c < 1) return null;
	return c;
}

function lane_expr(
	e: NirExpr,
	walk: PlanWalk,
	induction: string,
	status: BuildStatus,
	depth: number,
): NeonLaneExpr | null {
	if (depth > walk.max_depth) walk.max_depth = depth;
	if (depth > MAX_OP_DEPTH) return null;
	switch (e.kind) {
		case "method_call": {
			// `buf.load_T(i)` — the only call shape allowed; the method name
			// picks (and pins) the element descriptor.
			if (!discover_load_desc(e.name, walk)) return null;
			if (e.facts.ref_arg_indices.length > 0 || e.facts.swap_exprs.length > 0) return null;
			if (e.receiver.kind !== "leaf" || !e.receiver.name) return null;
			if (e.facts.args.length !== 1) return null;
			const idx = e.facts.args[0];
			let shift = 0;
			if (idx.kind === "leaf") {
				if (idx.name === null) return null;
				if (idx.name !== induction) {
					// Arg hoisting may have parked a shifted index in a
					// call-arg temp (`_param_N = i + c`): resolve it.
					const aliased = walk.induction_alias.get(idx.name);
					if (aliased === undefined) return null;
					shift = aliased;
				}
			} else if (idx.kind === "binary") {
				const c = shifted_index_of(idx, induction);
				if (c === null) return null;
				shift = c;
			} else {
				return null;
			}
			const tname = type_from_value_node(e.receiver.node)?.name ?? "";
			if (!is_buffer_type_name(tname)) return null;
			const bi = buffer_index_of(walk, e.receiver.name, e.receiver.node);
			if (bi === null) return null;
			if (shift > 0) {
				const key = `${e.receiver.name} ${shift}`;
				if (!walk.shifted.has(key)) {
					walk.shifted.set(key, { buffer: e.receiver.name, node: e.receiver.node, shift });
				}
				if (walk.shifted.size > MAX_SHIFTED_PTRS) return null;
			}
			return { k: "load", buffer: e.receiver.name, node: e.receiver.node, shift };
		}
		case "leaf": {
			if (!e.name) {
				// Literal — float literals for the float kind, int literals
				// otherwise (the emitter materializes per kind).
				const v = node_value(e);
				if (v === null) return null;
				if (walk.elem) {
					if (walk.elem.float ? !FLOAT_LIT_RE.test(v) : !INT_LIT_RE.test(v)) return null;
				} else if (!(FLOAT_LIT_RE.test(v) || INT_LIT_RE.test(v))) {
					return null;
				}
				return { k: "lit", node: e.node };
			}
			if (e.name === induction) return null; // induction in value position
			if (walk.reductions.has(e.name)) return null; // accumulator outside its own reduction
			if (walk.defs.has(e.name)) {
				// Temp: must be defined by an EARLIER statement of this
				// iteration — a same-statement or later-first def is a
				// loop-carried dependency.
				if (!walk.defed_so_far.has(e.name)) return null;
				return { k: "temp", name: e.name };
			}
			// Loop-invariant scalar — element class must match the plan's
			// descriptor (float lanes take float scalars, int lanes take
			// same-width ints).
			const tname = type_from_value_node(e.node)?.name;
			const cls = tname
				? class_of_type_name(tname)
				: float_type_of_name(e.name, status)
					? "float"
					: class_of_type_name(status.variable_types?.get(e.name)?.name);
			if (!cls) return null;
			if (walk.elem && cls !== class_of_elem(walk.elem)) return null;
			return { k: "scalar", name: e.name, node: e.node };
		}
		case "binary": {
			// Unary minus lowers to a binary with no left operand — reject.
			const op_node = e.node as OperationNode;
			if (op_node.left_value === undefined || op_node.left_value === null) return null;
			const op = op_node.op;
			if (walk.elem && !op_allowed(op, walk.elem)) return null;
			if (!["+", "-", "*", "/", "&", "|", "^"].includes(op)) return null;
			const left = lane_expr(e.left, walk, induction, status, depth + 1);
			if (!left) return null;
			const right = lane_expr(e.right, walk, induction, status, depth + 1);
			if (!right) return null;
			if (walk.elem && !op_allowed(op, walk.elem)) return null;
			return { k: "op", op: op as "+" | "-" | "*" | "/" | "&" | "|" | "^", left, right };
		}
		case "wrap": {
			// Grouped parens are a pure pass-through; anything else (casts)
			// stays on the scalar path.
			if (e.node.node_type !== "grouped" || !e.inner) return null;
			return lane_expr(e.inner, walk, induction, status, depth);
		}
		default:
			return null;
	}
}

/** Does this statement define `name` (for the init scan)? */
function defs_name(s: NirStmt, name: string): boolean {
	if (s.kind === "declare") return s.decl.name === name;
	if (s.kind === "assign") return s.target.kind === "leaf" && s.target.name === name;
	return false;
}

function is_zero_leaf(e: NirExpr | null): boolean {
	if (!e || e.kind !== "leaf" || e.name !== null) return false;
	return node_value(e)?.replace(/^\+/, "") === "0";
}

/** Literal-zero check on an AST value node (init-scan result). */
function is_zero_ast_node(node: BaseNode | null): boolean {
	const v = (node as ValueNode | undefined)?.value;
	return typeof v === "string" && v.replace(/^\+/, "") === "0";
}

function is_one_leaf(e: NirExpr | null): boolean {
	if (!e || e.kind !== "leaf" || e.name !== null) return false;
	return node_value(e)?.replace(/^\+/, "") === "1";
}

/** `i += 1` or `i = i + 1` — the one sanctioned induction increment. */
export function is_increment(s: NirStmt, induction: string): boolean {
	if (s.kind !== "assign") return false;
	if (s.target.kind !== "leaf" || s.target.name !== induction) return false;
	// The parser stamps the RAW token on AssignmentNode.operator: "+=" for
	// compound assignment, undefined for a plain `=`.
	if (s.operator === "+" || s.operator === "+=") return is_one_leaf(s.rhs);
	if (s.operator !== null) return false;
	// `i = i + 1`
	if (s.rhs.kind !== "binary") return false;
	const op_node = s.rhs.node as OperationNode;
	if (op_node.op !== "+") return false;
	if (s.rhs.left.kind !== "leaf" || s.rhs.left.name !== induction) return false;
	return is_one_leaf(s.rhs.right);
}

interface InitScan {
	ok: boolean;
	/** The init value's AST node (declare initializer / assign RHS). */
	init_node: BaseNode | null;
}

/**
 * Backward scan from `index`: the nearest statement defining `name` must be
 * a plain declare or assign (its value is the stable loop-entry value);
 * barriers and constructs that may redefine arbitrary names abort. Callers
 * add shape requirements (the induction additionally needs a literal 0).
 */
export function scan_init(list: readonly NirStmt[], index: number, name: string): InitScan {
	for (let k = index - 1; k >= 0; k--) {
		const s = list[k];
		if (defs_name(s, name)) {
			if (s.kind === "declare" && !s.decl.swap) {
				return { ok: s.decl.init !== null, init_node: s.decl.init?.node ?? null };
			}
			if (
				s.kind === "assign" &&
				s.operator === null &&
				!s.swap &&
				s.target.kind === "leaf" &&
				s.target.name === name
			) {
				return { ok: true, init_node: s.rhs.node };
			}
			return { ok: false, init_node: null };
		}
		// Statements that may redefine arbitrary names stop the scan.
		if (s.kind !== "declare" && s.kind !== "assign" && s.kind !== "eval" && s.kind !== "return") {
			return { ok: false, init_node: null };
		}
		if (s.kind === "eval") {
			// A call may define the name only through ref args / swapees /
			// receivers.
			const e = s.expr;
			const roots: NirExpr[] = [];
			if (e.kind === "call" || e.kind === "method_call") {
				roots.push(...e.facts.swap_exprs);
				if (e.facts.ref_arg_indices.length > 0) roots.push(...e.facts.args);
				if (e.kind === "method_call") roots.push(e.receiver);
			} else {
				continue;
			}
			for (const r of roots) {
				if (r.kind === "leaf" && r.name === name) return { ok: false, init_node: null };
			}
		}
	}
	return { ok: false, init_node: null };
}

/**
 * Reduction candidacy for an `assign` lane statement: `acc = acc ±operand`,
 * `acc = operand ±acc`, or the compound `acc += operand` / `acc *= operand`
 * with op `+` or `*`. Returns the split (op, operand expr) or null. Only
 * `+`/`*` — the two operations whose reassociated vector accumulation is
 * well-defined (and only under the fast_math opt-in).
 */
function reduction_candidate(s: NirStmt): { name: string; op: "+" | "*"; operand: NirExpr } | null {
	if (s.kind !== "assign") return null;
	if (s.target.kind !== "leaf" || !s.target.name) return null;
	if (s.swap) return null;
	const name = s.target.name;
	if (s.operator === "+=" || s.operator === "*=") {
		return { name, op: s.operator === "+=" ? "+" : "*", operand: s.rhs };
	}
	if (s.operator !== null) return null;
	if (s.rhs.kind !== "binary") return null;
	const op_node = s.rhs.node as OperationNode;
	if (op_node.op !== "+" && op_node.op !== "*") return null;
	const left_is_acc = s.rhs.left.kind === "leaf" && s.rhs.left.name === name;
	const right_is_acc = s.rhs.right.kind === "leaf" && s.rhs.right.name === name;
	if (left_is_acc === right_is_acc) return null; // neither (or both) sides
	return {
		name,
		op: op_node.op,
		operand: left_is_acc ? s.rhs.right : s.rhs.left,
	};
}

/**
 * Bound extraction shared by both loop forms: a leaf variable or integer
 * literal that is not the induction; literal bounds below MIN_TRIP stay
 * scalar.
 */
function extract_bound(
	bound: NirExpr,
	induction: string,
): { node: BaseNode; name: string | null } | null {
	if (bound.kind === "leaf") {
		if (bound.name) {
			if (bound.name === induction) return null;
			return { node: bound.node, name: bound.name };
		}
		const v = node_value(bound);
		if (v === null || !INT_LIT_RE.test(v)) return null;
		try {
			if (BigInt(v) < BigInt(MIN_TRIP)) return null;
		} catch {
			return null;
		}
		return { node: bound.node, name: null };
	}
	// Path bound (`while i < a.cap`): the ROOT must be a named variable that
	// is loop-invariant (the defs check in plan_common enforces it — lanes
	// never define Buffers, so a Buffer's cap is stable across the loop: no
	// calls means no resize). The whole path's AST node rides as the bound —
	// the preheader evaluates it once via the ordinary access path. This is
	// what lets elementwise loops drop their `n <= a.cap` guard dances:
	// `while i < a.cap` verifies the access constraints directly.
	if (bound.kind === "binary") {
		// Shifted bound (`while i < a.cap - 1` or `while i < n - 1`): the
		// preheader evaluates the WHOLE expression once via the AST node;
		// the defs check keys on the base name (path root or scalar leaf).
		// `base + const` (either association) and `base - const`.
		const op_node = bound.node as OperationNode;
		if (op_node.op !== "+" && op_node.op !== "-") return null;
		const lit_of = (x: NirExpr): boolean =>
			x.kind === "leaf" &&
			!x.name &&
			node_value(x) !== null &&
			INT_LIT_RE.test(node_value(x) as string);
		const base_name_of = (x: NirExpr): string | null => {
			if (x.kind === "path") {
				return x.receiver.kind === "leaf" && x.receiver.name
					? (x.receiver as { name: string }).name
					: null;
			}
			if (x.kind === "leaf") return x.name ?? null;
			return null;
		};
		let base: string | null = null;
		if (op_node.op === "+") {
			if (lit_of(bound.left)) base = base_name_of(bound.right);
			else if (lit_of(bound.right)) base = base_name_of(bound.left);
		} else if (lit_of(bound.right)) base = base_name_of(bound.left);
		if (base === null || base === induction) return null;
		return { node: bound.node, name: base };
	}
	if (bound.kind !== "path") return null;
	const root = bound.receiver;
	if (root.kind !== "leaf" || !root.name || root.name === induction) return null;
	return { node: bound.node, name: root.name };
}

/**
 * Shared plan tail: def pre-pass over `lanes_raw`, lane walk, invariance and
 * escape checks. `bound_name` (when the bound is a leaf) must come out of
 * the pre-pass loop-invariant; `elem` must have been pinned by some access.
 */

/** Min/max reduction shape: `if (e < acc) { acc = e }` (or one of its
 *  mirrored spellings) with both sides plain float leaves and an empty else
 *  arm — the scalar min/max chain the references' `absz.iter().all(...)`
 *  compiles to. The accumulator is the then-branch's target, and the
 *  direction follows from which side of the compare it sits on:
 *  `e < acc` / `acc > e` keep the smaller value (min), `e > acc` /
 *  `acc < e` the larger (max). */
function min_max_candidate(
	s: NirStmt & { kind: "if" },
): { name: string; op: "min" | "max"; operand: NirExpr } | null {
	if (s.kind !== "if" || s.else_branch.length !== 0) return null;
	if (s.cond.kind !== "binary") return null;
	const cond = s.cond.node as OperationNode;
	if (cond.op !== "<" && cond.op !== ">") return null;
	if (s.then_branch.length !== 1) return null;
	const only = s.then_branch[0];
	if (only.kind !== "assign" || only.operator !== null || only.swap) return null;
	if (only.target.kind !== "leaf" || !only.target.name) return null;
	if (only.rhs.kind !== "leaf" || !only.rhs.name) return null;
	const { left, right } = s.cond;
	if (left.kind !== "leaf" || !left.name || right.kind !== "leaf" || !right.name) return null;
	const acc = only.target.name;
	const e = only.rhs.name;
	if (acc === e) return null;
	let acc_left: boolean;
	if (left.name === acc && right.name === e) acc_left = true;
	else if (right.name === acc && left.name === e) acc_left = false;
	else return null;
	const keeps_smaller = (cond.op === "<") !== acc_left;
	return { name: acc, op: keeps_smaller ? "min" : "max", operand: acc_left ? right : left };
}

/** Exactness gate for min/max reductions: every post-loop read of the
 *  accumulator must sit inside a comparison expression (IEEE compares treat
 *  ±0 as equal, so the vector form's possible zero-sign difference is
 *  unobservable; NaN operands are skipped identically by both forms). */
function post_loop_uses_comparisons_only(
	list: readonly NirStmt[],
	index: number,
	name: string,
): boolean {
	const COMPARE = new Set(["<", "<=", ">", ">=", "==", "!="]);
	let ok = true;
	const reads = (e: NirExpr | null | undefined, in_cmp: boolean): void => {
		if (!ok || !e) return;
		switch (e.kind) {
			case "leaf":
				if (e.name === name && !in_cmp) ok = false;
				return;
			case "binary": {
				const inner = COMPARE.has((e.node as OperationNode).op) ? true : in_cmp;
				reads(e.left, inner);
				reads(e.right, inner);
				return;
			}
			case "wrap":
				reads(e.inner, in_cmp);
				return;
			case "call":
				for (const a of e.facts.args) reads(a, false);
				return;
			case "method_call":
				reads(e.receiver, in_cmp);
				for (const a of e.facts.args) reads(a, false);
				return;
			case "path":
				reads(e.receiver, in_cmp);
				return;
			case "flow":
				if (e.scrutinee) reads(e.scrutinee, false);
				for (const arm of e.arms) {
					if (arm.condition) reads(arm.condition, false);
					stmts(arm.branch);
				}
				if (e.otherwise) stmts(e.otherwise);
				return;
			case "spawn":
				reads(e.call, false);
				return;
			default:
				return;
		}
	};
	const stmts = (body: readonly NirStmt[]): void => {
		for (const s of body) {
			if (!ok) return;
			switch (s.kind) {
				case "declare":
					reads(s.decl.init, false);
					if (s.decl.swap) reads(s.decl.swap, false);
					break;
				case "assign":
					reads(s.target, false);
					reads(s.rhs, false);
					if (s.swap) reads(s.swap, false);
					break;
				case "eval":
					reads(s.expr, false);
					break;
				case "if":
					reads(s.cond, false);
					stmts(s.then_branch);
					stmts(s.else_branch);
					break;
				case "while":
					reads(s.cond, false);
					stmts(s.body);
					if (s.update) stmts([s.update]);
					break;
				case "for":
					if (s.list) reads(s.list, false);
					stmts(s.body);
					if (s.update) stmts([s.update]);
					break;
				case "switch_match":
					if (s.scrutinee) reads(s.scrutinee, false);
					for (const a of s.arms) {
						if (a.condition) reads(a.condition, false);
						stmts(a.branch);
					}
					if (s.otherwise) stmts(s.otherwise);
					break;
				case "return":
					reads(s.value, false);
					break;
				case "block":
				case "async_block":
				case "nested_func":
					stmts(s.body);
					break;
				default:
					break;
			}
		}
	};
	stmts(list.slice(index + 1));
	return ok;
}

function plan_common(
	lanes_raw: readonly NirStmt[],
	bound_node: BaseNode,
	bound_name: string | null,
	induction: string,
	index: number,
	list: readonly NirStmt[],
	status: BuildStatus,
	allow_reductions: boolean,
): NeonPlan | null {
	// Reduction candidates (fast_math only): `acc = acc + e` / `acc += e` /
	// `acc = e * acc` shapes whose accumulator is a float LOCAL. Registered
	// before the general def rules — the accumulator's self-read is exactly
	// the carried dependency the vector-accumulate form exists for.
	const reduction_candidates = new Map<
		string,
		{ op: "+" | "*"; operand: NirExpr; cls: ElemClass | null }
	>();
	/** Min/max accumulators (`if e < acc { acc = e }`) — exact without
	 *  fast_math under the comparison-only-use gate (see the pre-pass). */
	const minmax_candidates = new Map<
		string,
		{ name: string; op: "min" | "max"; operand: NirExpr }
	>();
	// Def pre-pass: every lane statement shape + def name. Hoisted call-arg
	// temps attached to an eval store count as defs (they become lane temps).
	const defs = new Set<string>([induction]);
	for (const s of lanes_raw) {
		if (s.kind === "declare") {
			if (!s.decl.name || defs.has(s.decl.name)) return null;
			if (has_allocations(s.node)) return null;
			defs.add(s.decl.name);
			continue;
		}
		if (s.kind === "assign") {
			if (s.target.kind !== "leaf" || !s.target.name) return null;
			const cand = reduction_candidate(s);
			if (cand) {
				// Class-gated soundness: float accumulators REASSOCIATE the
				// sum (fast_math opt-in only); integer `+` is wrap-exact
				// under any association (no opt-in); integer `*` would need
				// a multi-step horizontal combine — not planned.
				const cls =
					class_of_type_name(type_from_value_node(s.target.node)?.name) ??
					(float_type_of_name(cand.name, status)
						? "float"
						: class_of_type_name(status.variable_types?.get(cand.name)?.name));
				const gate_ok =
					cls === "float" ? allow_reductions : (cls === "e8" || cls === "e4") && cand.op === "+";
				if (cls && gate_ok) {
					if (reduction_candidates.has(cand.name)) return null; // one def only
					if (status.function_param_regs?.has(cand.name)) return null; // local only
					if (defs.has(cand.name)) return null;
					defs.add(cand.name);
					reduction_candidates.set(cand.name, { op: cand.op, operand: cand.operand, cls });
					continue;
				}
			}
			if (s.operator !== null || s.swap) return null;
			if (has_allocations(s.node)) return null;
			if (defs.has(s.target.name)) return null;
			defs.add(s.target.name);
			continue;
		}
		if (s.kind === "if") {
			// Min/max reduction shape: `if (e < acc) { acc = e }` (or `>`),
			// e a float lane leaf, acc a float local defined before the
			// loop. The scalar chain keeps the first operand on equal
			// (±0) compares and skips NaN operands; the vector form's
			// FMINNM/FMAXNM matches on values and NaN, and can differ only
			// in the SIGN OF A ZERO result — unobservable when every
			// post-loop use of the accumulator is a comparison (IEEE
			// compares treat ±0 as equal). That gate makes this shape
			// bit-exact WITHOUT the fast_math opt-in.
			const mm = min_max_candidate(s);
			if (mm) {
				if (!float_type_of_name(mm.name, status)) return null;
				if (status.function_param_regs?.has(mm.name)) return null; // local only
				if (defs.has(mm.name)) return null; // one def only
				if (reduction_candidates.has(mm.name) || minmax_candidates.has(mm.name)) {
					return null;
				}
				if (!post_loop_uses_comparisons_only(list, index, mm.name)) return null;
				defs.add(mm.name);
				minmax_candidates.set(mm.name, mm);
				continue;
			}
			return null;
		}
		if (s.kind === "eval") {
			const e = s.expr;
			if (e.kind !== "method_call") {
				return null;
			}
			const probe: PlanWalk = {
				lanes: [],
				buffers: [],
				buffer_index: new Map(),
				shifted: new Map(),
				induction_alias: new Map(),
				induction,
				temps: [],
				defs,
				defed_so_far: new Set(),
				max_depth: 0,
				elem: null,
				temp_classes: new Map(),
				reductions: new Set(),
			};
			const temps = alloc_temps_of(s, probe);
			if (!temps) {
				return null;
			}
			for (const t of temps) {
				if (defs.has(t.name)) return null;
				defs.add(t.name);
			}
			continue;
		}
		if (process.env.NOMEN_DBG_NEON) {
			console.error(
				`NEON: [${status.current_function_name}] loop@${index} refuse: stmt kind ${(s as { kind: string }).kind}`,
			);
		}
		return null; // any other statement kind: no vectorization
	}
	if (bound_name !== null && defs.has(bound_name)) {
		if (process.env.NOMEN_DBG_NEON)
			console.error(
				`NEON: [${status.current_function_name}] loop@${index} refuse: bound ${bound_name} defined in loop`,
			);
		return null;
	}
	// Accumulators must be stable from their nearest def to loop entry; keep
	// the init expression (splat at vector entry).
	const reduction_inits = new Map<string, BaseNode>();
	for (const name of [...reduction_candidates.keys(), ...minmax_candidates.keys()]) {
		const scan = scan_init(list, index, name);
		if (!scan.ok || !scan.init_node) return null;
		reduction_inits.set(name, scan.init_node);
	}

	const walk: PlanWalk = {
		lanes: [],
		buffers: [],
		buffer_index: new Map(),
		shifted: new Map(),
		induction_alias: new Map(),
		induction,
		temps: [],
		defs,
		defed_so_far: new Set(),
		max_depth: 0,
		elem: null,
		temp_classes: new Map(),
		reductions: new Set([...reduction_candidates.keys(), ...minmax_candidates.keys()]),
	};
	const reductions: NeonReduction[] = [];
	for (const s of lanes_raw) {
		if (s.kind === "declare") {
			const cls = class_of_type_name(s.decl.type?.name);
			if (!cls) return null;
			if (walk.elem && cls !== class_of_elem(walk.elem)) return null;
			if (s.decl.swap) return null;
			const value = s.decl.init ? lane_expr(s.decl.init, walk, induction, status, 0) : null;
			if (!value) return null;
			walk.temp_classes.set(s.decl.name, cls);
			walk.defed_so_far.add(s.decl.name);
			walk.temps.push(s.decl.name);
			walk.lanes.push({ kind: "temp_def", name: s.decl.name, value });
			continue;
		}
		if (s.kind === "if") {
			const mm = min_max_candidate(s);
			if (!mm || !minmax_candidates.has(mm.name)) return null;
			const operand = lane_expr(mm.operand, walk, induction, status, 0);
			if (!operand) return null;
			walk.temp_classes.set(mm.name, "float");
			walk.defed_so_far.add(mm.name);
			reductions.push({
				name: mm.name,
				op: mm.op,
				operand,
				init_node: reduction_inits.get(mm.name)!,
			});
			walk.lanes.push({ kind: "reduction", name: mm.name, op: mm.op, operand });
			continue;
		}
		if (s.kind === "assign") {
			const name = (s.target as { kind: "leaf"; name: string }).name;
			const cand = reduction_candidates.get(name);
			if (cand) {
				// Vector-accumulate the operand; the accumulator never enters
				// lane_expr (its self-read is the carried dependency).
				const operand = lane_expr(cand.operand, walk, induction, status, 0);
				if (!operand) return null;
				walk.temp_classes.set(name, cand.cls ?? "float");
				walk.defed_so_far.add(name);
				reductions.push({
					name,
					op: cand.op,
					operand,
					init_node: reduction_inits.get(name)!,
				});
				walk.lanes.push({ kind: "reduction", name, op: cand.op, operand });
				continue;
			}
			const tname = type_from_value_node(s.target.node)?.name;
			const cls = tname
				? class_of_type_name(tname)
				: float_type_of_name(name, status)
					? "float"
					: class_of_type_name(status.variable_types?.get(name)?.name);
			if (!cls) return null;
			if (walk.elem && cls !== class_of_elem(walk.elem)) return null;
			const value = lane_expr(s.rhs, walk, induction, status, 0);
			if (!value) return null;
			walk.temp_classes.set(name, cls);
			walk.defed_so_far.add(name);
			walk.temps.push(name);
			walk.lanes.push({ kind: "temp_def", name, value });
			continue;
		}
		// eval: store_T only. Hoisted arg temps become per-lane temp_defs
		// first (the NIR value arg references the temp name).
		const e = (s as { kind: "eval"; expr: NirExpr }).expr;
		if (e.kind !== "method_call" || !discover_store_desc(e.name, walk)) {
			return null;
		}
		if (e.facts.ref_arg_indices.length > 0 || e.facts.swap_exprs.length > 0) return null;
		if (e.receiver.kind !== "leaf" || !e.receiver.name) return null;
		if (e.facts.args.length !== 2) return null;
		const idx = e.facts.args[0];
		if (idx.kind !== "leaf" || idx.name !== induction) return null;
		const tname = type_from_value_node(e.receiver.node)?.name ?? "";
		if (!is_buffer_type_name(tname)) return null;
		if (buffer_index_of(walk, e.receiver.name, e.receiver.node) === null) return null;
		const temps = alloc_temps_of(s, walk);
		if (!temps) {
			return null;
		}
		for (const t of temps) {
			const nir = ast_to_nir_shallow(t.value);
			if (!nir) return null;
			// An `i + c` temp is the shifted load's index -- consumed
			// symbolically, never as a lane. Any OTHER consumer of the
			// temp then refuses the plan (it was never defined as a lane).
			const add = shifted_index_of(nir, induction);
			if (add !== null) {
				walk.induction_alias.set(t.name, add);
				continue;
			}
			const tvalue = lane_expr(nir, walk, induction, status, 0);
			if (!tvalue) {
				if (process.env.NOMEN_DBG_NEON) {
					const dump = (x: any, d: number): string => {
						if (!x || d > 3) return "?";
						const nt = x.node?.node_type ?? "?";
						const op = x.node?.op ?? (x.node as any)?.operator ?? "";
						const val = x.node?.node_type === "value" ? `=${(x.node as any).value}` : "";
						const name = x.name ? `@${x.name}` : "";
						const kids =
							x.left || x.right
								? `(${dump(x.left, d + 1)} ${dump(x.right, d + 1)})`
								: x.inner !== undefined
									? `(${dump(x.inner, d + 1)})`
									: x.facts
										? `(${x.args?.map((a: any) => dump(a, d + 1)).join(",")})`
										: "";
						return `<${x.kind} ${nt}${op ? ":" + op : ""}${val}${name}${kids}>`;
					};
					console.error(`NEON: temp refused t=${t.name} ${dump(nir, 0)}`);
				}
				return null;
			}
			walk.defed_so_far.add(t.name);
			walk.temps.push(t.name);
			walk.lanes.push({ kind: "temp_def", name: t.name, value: tvalue });
		}
		const value = lane_expr(e.facts.args[1], walk, induction, status, 0);
		if (!value) {
			return null;
		}
		walk.lanes.push({
			kind: "store",
			buffer: e.receiver.name,
			buffer_node: e.receiver.node,
			value,
		});
	}
	if (walk.temps.length > MAX_TEMPS) {
		if (process.env.NOMEN_DBG_NEON)
			console.error(
				`NEON: [${status.current_function_name}] loop@${index} refuse: too many temps (${walk.temps.length})`,
			);
		return null;
	}
	if (!walk.lanes.some((l) => l.kind === "store") && reductions.length === 0) {
		if (process.env.NOMEN_DBG_NEON)
			console.error(`NEON: [${status.current_function_name}] loop@${index} refuse: no store lane`);
		return null;
	}
	if (!walk.elem) return null; // no Buffer access — nothing to vectorize
	// Every temp's element class must agree with the discovered descriptor
	// (accumulators register as float, so this also pins elem to f64).
	const want = class_of_elem(walk.elem);
	for (const cls of walk.temp_classes.values()) {
		if (cls !== want) {
			if (process.env.NOMEN_DBG_NEON)
				console.error(
					`NEON: [${status.current_function_name}] loop@${index} refuse: temp class ${cls} != ${want}`,
				);
			return null;
		}
	}
	if (reductions.length > MAX_REDUCTIONS) return null;

	// Per-lane temps must not be read after the loop in the enclosing list —
	// accumulators are the loop's OUTPUT and are exempt.
	if (walk.temps.length > 0) {
		const after = new Set<string>();
		for (let k = index + 1; k < list.length; k++) stmt_reads(list[k], after);
		for (const t of walk.temps) {
			if (after.has(t)) {
				if (process.env.NOMEN_DBG_NEON)
					console.error(
						`NEON: [${status.current_function_name}] loop@${index} refuse: temp ${t} read after loop`,
					);
				return null;
			}
		}
	}

	let max_shift = 0;
	const scan_shift = (e: NeonLaneExpr | undefined): void => {
		if (!e) return;
		if (e.k === "load" && e.shift > max_shift) max_shift = e.shift;
		if (e.k === "op") {
			scan_shift(e.left);
			scan_shift(e.right);
		}
	};
	for (const lane of walk.lanes) {
		if (lane.kind === "store") scan_shift(lane.value);
		else if (lane.kind === "temp_def") scan_shift(lane.value);
		else if (lane.kind === "reduction") scan_shift(lane.operand);
	}
	const peel = plan_peel(walk, reductions, allow_reductions, bound_node, max_shift, index, status);
	return {
		induction,
		bound_node,
		lanes: walk.lanes,
		buffers: walk.buffers,
		elem: walk.elem,
		reductions,
		fma_contract: allow_reductions,
		max_shift,
		peel: peel.groups,
		peel_inline: peel.inline,
	};
}

/**
 * Straight-line lane-group peel decision (the fixed-trip lane-compute
 * shape). The peel is a soundness-preserving PREFIX of the plan — the
 * counted vector loop resumes at group `peel` — so eligibility is about
 * register fit and event order, not trip counts:
 *
 * - no reductions (the horizontal-combine machinery is loop-shaped) and no
 *   fast_math contraction (the fmla addend-preload dance stays on the
 *   counted loop for now);
 * - every lane temp × `peel` groups fits the v0–v7 cell bank;
 * - lane-op nesting stays within the v15→v11 operand-slot bank;
 * - NO load follows a store to the same buffer in statement order —
 *   statement-major × group-minor emission runs every statement for all
 *   groups before the next statement, so a load after a store would see
 *   fresh peel stores where the scalar order sees pre-iteration values.
 *
 * Guard: the emitter always guards the straight-line block with the
 * `bound >= peel*G + max_shift` compare (the peel's widest shifted read
 * touches element peel*G - 1 + max_shift). A literal bound SMALLER than
 * that drops the peel entirely (the counted loop's own
 * shrink-by-max_shift limit keeps it scalar-safe); larger literals ride
 * the same guard as runtime bounds.
 */
function plan_peel(
	walk: PlanWalk,
	reductions: readonly NeonReduction[],
	fma_contract: boolean,
	bound_node: BaseNode,
	max_shift: number,
	index: number,
	status: BuildStatus,
): { groups: number; inline: string[] } {
	const refuse = (why: string): { groups: number; inline: string[] } => {
		if (process.env.NOMEN_DBG_NEON) {
			console.error(`NEON: [${status.current_function_name}] loop@${index} peel off: ${why}`);
		}
		return { groups: 0, inline: [] };
	};
	if (reductions.length > 0) return refuse("reductions ride the counted loop");
	if (fma_contract) return refuse("fma contraction stays on the counted loop");
	// Single-consumer temps inline into their consumer's tree: a hoisted
	// store arg (`d.store_float(l, zr1*zr1 - zi1*zi1)` arrives as one) is
	// an ordinary lane temp in the loop form, but straight-line code wants
	// it fused into the store's evaluation — cells (temps × groups ≤ 8)
	// are the peel's scarce resource, and the loop's per-statement temp
	// traffic is exactly what the peel exists to remove.
	const def_depth = new Map<string, number>();
	for (const lane of walk.lanes) {
		if (lane.kind === "temp_def") def_depth.set(lane.name, lane_depth(lane.value));
	}
	const inline = new Set<string>();
	// Chained tree depth of an inlined temp: its own depth plus the depths
	// of any inlined temps it references (defs only reference earlier
	// temps, so one pass in statement order closes the chains).
	const inline_tree_depth = new Map<string, number>();
	for (const lane of walk.lanes) {
		if (lane.kind !== "temp_def" || inline.has(lane.name)) continue;
		let consumers = 0;
		let consumer_depth = 0;
		for (const other of walk.lanes) {
			if (other.kind !== "store" && other.kind !== "temp_def") continue;
			const n = count_temp_refs(other.value, lane.name);
			consumers += n;
			if (n > 0) consumer_depth = Math.max(consumer_depth, lane_depth(other.value));
		}
		let chained = def_depth.get(lane.name)!;
		const walk_refs = (e: NeonLaneExpr): void => {
			if (e.k === "temp") {
				if (inline.has(e.name)) {
					chained = Math.max(
						chained,
						def_depth.get(lane.name)! + (inline_tree_depth.get(e.name) ?? 0),
					);
				}
			} else if (e.k === "op") {
				walk_refs(e.left);
				walk_refs(e.right);
			}
		};
		walk_refs(lane.value);
		inline_tree_depth.set(lane.name, chained);
		// Substituted worst path: the consumer's own tree depth plus the
		// temp's chained tree depth (the temp may sit at the consumer's
		// root — the exact position is never deeper than consumer_depth).
		if (consumers === 1 && consumer_depth + chained <= PEEL_MAX_DEPTH) {
			inline.add(lane.name);
		}
	}
	const cell_temps = walk.temps.filter((t) => !inline.has(t)).length;
	if (cell_temps * PEEL_GROUPS > PEEL_MAX_CELLS) {
		return refuse(`cells ${cell_temps * PEEL_GROUPS} > ${PEEL_MAX_CELLS}`);
	}
	// Post-inline lane depth: a lane referencing an inlined temp grows by
	// the substituted tree's depth.
	let max_d = 0;
	for (const lane of walk.lanes) {
		if (lane.kind !== "store" && lane.kind !== "temp_def") continue;
		let d = lane_depth(lane.value);
		for (const name of inline) {
			if (count_temp_refs(lane.value, name) > 0) {
				d = Math.max(d, lane_depth(lane.value) + (inline_tree_depth.get(name) ?? 0));
			}
		}
		max_d = Math.max(max_d, d);
	}
	if (max_d > PEEL_MAX_DEPTH) {
		return refuse(`lane depth ${max_d} > ${PEEL_MAX_DEPTH}`);
	}
	// Loads must precede every store to their buffer (statement order).
	const stored = new Set<string>();
	const scan_loads = (e: NeonLaneExpr | undefined): string | null => {
		if (!e) return null;
		if (e.k === "load") return stored.has(e.buffer) ? e.buffer : null;
		if (e.k === "op") return scan_loads(e.left) ?? scan_loads(e.right);
		return null;
	};
	for (const lane of walk.lanes) {
		if (lane.kind === "store") {
			const hit = scan_loads(lane.value);
			if (hit) return refuse(`load of ${hit} follows its store`);
			stored.add(lane.buffer);
			continue;
		}
		if (lane.kind === "temp_def") {
			const hit = scan_loads(lane.value);
			if (hit) return refuse(`load of ${hit} follows its store`);
		}
	}
	const need = PEEL_GROUPS * walk.elem!.group_elems;
	// Literal bounds: the peel only when the literal provably covers it
	// (the emitter always guards runtime bounds; a literal below the peel's
	// widest shifted read must drop the peel entirely — the counted loop's
	// shrink-by-max_shift limit keeps it scalar-safe).
	const v = (bound_node as ValueNode | undefined)?.value;
	if (typeof v === "string" && INT_LIT_RE.test(v)) {
		try {
			if (BigInt(v) < BigInt(need + max_shift)) return refuse("literal bound below the peel");
		} catch {
			return refuse("literal bound below the peel");
		}
	}
	return { groups: PEEL_GROUPS, inline: [...inline] };
}

/**
 * Attempt to plan a NEON vector loop for `nstmt` (the lowered `while` at
 * `index` of `list`). Returns null unless EVERY soundness condition holds —
 * the caller must then emit the scalar loop unchanged as the tail.
 */
export function plan_vector_loop(
	nstmt: NirStmt & { kind: "while" },
	index: number,
	list: readonly NirStmt[],
	status: BuildStatus,
): NeonPlan | null {
	const cond = nstmt.cond;
	if (cond.kind !== "binary") return null;
	const cond_op = cond.node as OperationNode;
	if (cond_op.op !== "<") return null;
	if (cond.left.kind !== "leaf" || !cond.left.name) return null;
	const induction = cond.left.name;
	const bound = extract_bound(cond.right, induction);
	if (!bound) return null;

	// The increment lives in the update slot or as the last body statement.
	let lanes_raw: readonly NirStmt[];
	if (nstmt.update) {
		if (!is_increment(nstmt.update, induction)) return null;
		lanes_raw = nstmt.body;
	} else {
		if (nstmt.body.length === 0) return null;
		const last = nstmt.body[nstmt.body.length - 1];
		if (!is_increment(last, induction)) return null;
		lanes_raw = nstmt.body.slice(0, -1);
	}

	// Init: scanning backwards, the FIRST statement defining the induction
	// must establish literal 0; barriers and anything that might redefine it
	// abort.
	const init = scan_init(list, index, induction);
	if (!init.ok || !init.init_node || !is_zero_ast_node(init.init_node)) return null;
	if (process.env.NOMEN_DBG_NEON) {
		console.error(`NEON: [${status.current_function_name}] loop@${index} reaching plan_common`);
	}

	return plan_common(
		lanes_raw,
		bound.node,
		bound.name,
		induction,
		index,
		list,
		status,
		status.fast_math === true,
	);
}

/**
 * Range-form plans: `for i of 0 .. n` — the builder itself initializes the
 * induction to the range start (which must be absent or literal 0) and
 * steps it by one, so no init scan is needed; everything else is the
 * shared elementwise pattern.
 */
export function plan_vector_for(
	nstmt: NirStmt & { kind: "for" },
	index: number,
	list: readonly NirStmt[],
	status: BuildStatus,
): NeonPlan | null {
	const l = nstmt.list;
	if (!l || l.kind !== "binary") return null;
	if (l.node.node_type !== "range") return null; // array/enumerable fors: no
	const range = l.node as RangeNode;
	if (range.left_value !== undefined && range.left_value !== null && !is_zero_leaf(l.left)) {
		return null;
	}
	if (!range.right_value) return null;
	const bound = extract_bound(l.right, nstmt.item_name);
	if (!bound) return null;
	return plan_common(
		nstmt.body,
		bound.node,
		bound.name,
		nstmt.item_name,
		index,
		list,
		status,
		status.fast_math === true,
	);
}
