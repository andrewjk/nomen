import type BuildStatus from "../build_c/BuildStatus.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import { emit_array_elems_addr, emit_buffer_struct_addr } from "./build_access_node.ts";
import build_node from "./build_node.ts";
import { build_float_operand } from "./build_operation_node.ts";
import type { ElemDesc, NeonLaneExpr, NeonLaneStmt, NeonPlan } from "./neon_plan.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import { emit_var_load, emit_var_store } from "./utils/stack_var.ts";

/**
 * NEON lowering for planned elementwise Buffer loops (ASM_PLAN phase 4).
 *
 * Given a soundness-checked `NeonPlan`, emits a vector loop that runs
 * BEFORE the loop's ordinary scalar emission — the scalar loop then
 * executes unchanged as the tail, covering the remainder the vector loop
 * leaves. Per-element results are bit-identical to the scalar loop: the
 * same operations per element in the same order, just a group at a time.
 *
 * Element kinds (descriptor from the Buffer method pair): f64 via
 * load_float/store_float (`.2d`), 8-byte int via load_int/store_int
 * (`.2d`, wrap-exact + - * and lane-wise & | ^), 4-byte int via load/store
 * (`.4s`).
 *
 * Shape (L = fresh `.Lneon_N` label, G = group elements = 2 or 4):
 *
 *     // preheader
 *     ldr x11, [u_slot+8]        ← one data-pointer load per Buffer
 *     build_node(bound) → x0     ← N (leaf var or literal)
 *     mov x9, x0
 *     asr x9, x9, #log2(G)       ← lim = floor(N / G) groups
 *     bic x9, x9, #1             ← rounded to whole unrolled double-groups
 *     mov x10, #0                ← counter (GROUP units)
 *     L:
 *     cmp x10, x9
 *     b.hs L_end
 *       <lanes at [xK, x10, lsl #4]>     ← first group
 *     add x14, x10, #1
 *       <lanes at [xK, x14, lsl #4]>     ← second group (unroll-by-2)
 *     add x10, x10, #2
 *     b L
 *     L_end:
 *     lsl x0, x10, #log2(G)      ← i = groups × G
 *     emit_var_store(i ← x0)     ← scalar tail continues where the vector
 *                                  loop stopped
 *
 * (Q-register register-offset addressing only encodes scale #0/#4, so the
 * counter runs in 16-byte group units and the scaled index addresses the
 * group directly — element i is groups*G.)
 *
 * Straight-line lane-group peel (plan.peel > 0): before the counted loop,
 * the plan runs ONCE over `peel` whole groups with ZERO loop machinery —
 * the fixed-trip lane-compute shape (4 × `.2d` = the references' 8-lane
 * f64 vectors). A value-level allocation gives every lane temp one cell
 * register per group (v0–v7, v16–v23), ops read cells/splats directly (no staging
 * movs), and loads/stores address the group by immediate offset
 * (`ldr q0, [x11, #16]`). A runtime bound guards the block with one
 * compare+branch (`bound < peel*G + max_shift` skips it, x10 starts at 0
 * instead of `peel`); the counted loop resumes at group `peel` either way,
 * so big-N loops keep full vector coverage and no element is computed
 * twice. The scalar tail is unchanged. A reduction computes its operand
 * per group into partial cells, folds them as a tree and then into its
 * accumulator, which the counted loop (if any) keeps accumulating into.
 *
 * Register discipline: the vector loop contains NO calls, so the
 * scratches x9–x17 and v0–v15 are stable across iterations (the prologue
 * saves the d8–d15 a function names, and one that holds a float of the
 * function's own is swapped for a free v24–v31: see claim_scratch);
 * the loop never touches callee-saved registers, promoted-variable
 * registers (x19-x28 / d8-d11 pools), or the frame-slot machinery — the
 * only frame access is the standard `emit_var_store` for the induction
 * sync. Per-lane temps live in v4–v7, then v16–v19; nested binary operands spill to
 * v14→v11 by depth (max depth 4, enforced by the planner). Everything is
 * reg or reg+scaled-index addressing, so the phase-1 validator and the
 * phase-2 frame-slot optimizer see only shapes already in their contracts.
 *
 * The kill-switch exists for the NIR byte-identity A/B harness: the
 * vectorizer intentionally changes output, so the harness holds it off
 * while proving the emission seam itself is a pure re-encoding.
 */

let neon_vectorization_on = true;
let neon_counter = 0;

export function neon_vectorization_enabled(): boolean {
	return neon_vectorization_on;
}

export function set_neon_vectorization_enabled(enabled: boolean): void {
	neon_vectorization_on = enabled;
}

export function reset_neon_counter(): void {
	neon_counter = 0;
}

/** Buffer data pointers are pinned here (x11..x13, x15, then x16 when no
 *  shifted pointer wants it); x9 = limit, x10 = index, x14 = second unrolled
 *  group index. */
const BUFFER_PTR_REGS = ["x11", "x12", "x13", "x15", "x16"];
/** Vector accumulator registers (planner caps at 2 reductions). */
const REDUCTION_REGS = ["v2", "v3"];
/** Per-lane temp result registers (planner caps at 8 temps). */
const TEMP_REGS = ["v4", "v5", "v6", "v7", "v16", "v17", "v18", "v19"];
/** The register each of v8–v15 stands for in the loop being emitted. */
let scratch_regs: string[] = [];
const scratch_reg = (n: number): string => scratch_regs[n - 8] ?? `v${n}`;

/**
 * Choose the loop's v8–v15 scratch. A float the function keeps in d8–d15 can
 * live across the loop, so its register is left alone and a v24–v31 that holds
 * nothing takes its place. Whatever is live here was written earlier in the
 * function's text or is bound to a register, so those are the ones in use.
 * False when there aren't enough: the loop stays scalar.
 */
function claim_scratch(plan: NeonPlan, status: BuildStatus): boolean {
	const taken = new Set<number>();
	// An earlier loop's splat (a load of dN, then `dup vN.2d, vN.d[0]`) is done
	// with its register.
	const text = status.code.replace(/[^\n]*\n+dup v(\d+)\.2d, v\1\.d\[0\]/g, "");
	for (const m of text.matchAll(/\bd(\d+)\b/g)) taken.add(Number(m[1]));
	const bound = [
		...(status.register_allocations?.values() ?? []),
		...[...(status.nir_site_allocs?.values() ?? [])].map((a) => a.reg),
		...(status.slp_pair_vregs ?? []),
	];
	for (const reg of bound) if (/^[dv]/.test(reg)) taken.add(Number(reg.slice(1)));
	const spare = [31, 30, 29, 28, 27, 26, 25, 24].filter((n) => !taken.has(n));
	const regs: string[] = [];
	// v8 only parks a fused multiply-add's sum.
	for (let n = 8; n <= 15; n++) {
		const own = !taken.has(n) || (n === 8 && !plan.fma_contract);
		const reg = own ? n : spare.shift();
		if (reg === undefined) return false;
		regs.push(`v${reg}`);
	}
	scratch_regs = regs;
	return true;
}

/** Nested binary spill registers by depth (depth 1 → v14 … depth 4 → v11). */
function spill_reg(depth: number): string {
	return scratch_reg(15 - depth);
}

function lane_reg_of(name: string, plan: NeonPlan): string {
	// Planner assigns temp registers in def order.
	const temps: string[] = [];
	for (const l of plan.lanes) {
		if (l.kind === "temp_def") {
			if (!temps.includes(l.name)) temps.push(l.name);
		}
	}
	const idx = temps.indexOf(name);
	return TEMP_REGS[idx] ?? "v4";
}

/** Low-half d-register of a v-register (dN aliases vN.d[0]). */
function d_of(vreg: string): string {
	return `d${vreg.slice(1)}`;
}

// --- Straight-line lane-group peel ------------------------------------------
//
// The peel runs the plan once over `peel` whole groups before the counted
// loop, straight-line. Register file:
//
// - v0–v7, then v16–v23: value CELLS — lane temp t (def order) × group g, then each
//   reduction's per-group partials, take the bank's registers in order,
//   skipping the live accumulators (v2, and v3 with two reductions). The
//   counted loop's own temp regs (v4–v7) are dead by the time it resumes
//   at group `peel`, so the peel may claim the rest of the bank.
// - v15→v11: operand slots, indexed by lane-op depth (depth d writes the
//   subtree's slot v{15-d}); the planner caps peel depth at 3 so slots
//   never reach the splat regs below.
// - v9/v10: shared preheader splats (scalars, and literals on peel plans).
// - v8: untouched (the counted loop's FMA park).
//
// The evaluator RETURNS the register holding the value, so leaf operands
// (loads materialize into their slot, temps/splats are their own cells)
// reach an op with no staging mov, and a store whose value is already a
// cell or splat stores straight from it.

const PEEL_CELL_REGS = [0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23].map((n) => `v${n}`);

/** Cell registers for the peel, one per group: each lane temp's (temps
 *  the plan inlines into their single consumer get none), then each
 *  reduction's partials (keyed `%name`). The accumulators stay out. */
function peel_cells(plan: NeonPlan, acc_regs: Map<string, string>): Map<string, string[]> {
	const live = new Set(acc_regs.values());
	const bank = PEEL_CELL_REGS.filter((r) => !live.has(r));
	const cells = new Map<string, string[]>();
	let next = 0;
	const take = (key: string): void => {
		cells.set(key, bank.slice(next, next + plan.peel));
		next += plan.peel;
	};
	for (const l of plan.lanes) {
		if (l.kind !== "temp_def" || cells.has(l.name)) continue;
		if (plan.peel_inline.includes(l.name)) continue;
		take(l.name);
	}
	for (const l of plan.lanes) {
		if (l.kind === "reduction") take(`%${l.name}`);
	}
	return cells;
}

/** Operand slot for lane-op depth `depth` (0 → v15 … 4 → v11). */
function peel_slot(depth: number): string {
	return scratch_reg(15 - depth);
}

/**
 * Per-plan preheader splats of loop-invariant scalar operands. plan_common
 * classifies every local/param never defined in the loop as a "scalar" leaf,
 * so each distinct one materializes ONCE into a dedicated v register (v9,
 * v10) and references inside the loop become a single mov — instead of
 * rebuilding the scalar (slot load / promoted d-reg / bit-pattern param
 * move) plus a dup per reference per group.
 */
const MAX_SPLATS = 2;
const splat_reg = (n: number): string => scratch_reg(9 + n);

function scalar_splat_reg(
	e: Extract<NeonLaneExpr, { k: "scalar" }>,
	splats: Map<string, string>,
): string | null {
	const held = splats.get(e.name);
	if (held) return held;
	if (splats.size >= MAX_SPLATS) return null;
	const reg = splat_reg(splats.size);
	splats.set(e.name, reg);
	return reg;
}

function emit_lane_expr(
	e: NeonLaneExpr,
	status: BuildStatus,
	plan: NeonPlan,
	buffer_regs: Map<string, string>,
	shifted_regs: Map<string, string>,
	idx: string,
	depth: number,
	target: string,
	splats: Map<string, string>,
): void {
	switch (e.k) {
		case "load": {
			const key = `${e.buffer} ${e.shift}`;
			const shifted = shifted_regs.get(key);
			if (shifted) {
				emit_asm(status, `ldr q${target.slice(1)}, [${shifted}, ${idx}, lsl #4]\n`);
			} else {
				const reg = buffer_regs.get(e.buffer) ?? "x11";
				emit_asm(status, `ldr q${target.slice(1)}, [${reg}, ${idx}, lsl #4]\n`);
			}
			return;
		}
		case "lit":
		case "scalar": {
			// Loop-invariant scalars ride their preheader splat: one mov per
			// reference instead of rebuild + dup. (Literals stay per-reference
			// — fmov is as cheap as the mov and hoisting every distinct
			// constant would exhaust the two splat registers.)
			if (e.k === "scalar") {
				const splat = scalar_splat_reg(e, splats);
				if (splat) {
					emit_asm(status, `mov ${target}.16b, ${splat}.16b\n`);
					return;
				}
			}
			// Materialize the scalar value, then splat it across the group's
			// lanes. Floats ride the scalar float-operand path (slots,
			// promoted d-regs, bit-pattern param regs) into the target's
			// low half; ints ride the ordinary value path into x0.
			if (plan.elem.float) {
				build_float_operand(e.node, d_of(target), status);
				emit_asm(status, `dup ${target}.2d, ${target}.d[0]\n`);
			} else {
				build_node(e.node, status);
				ensure_newline(status);
				emit_asm(
					status,
					`dup ${target}.${plan.elem.arr}, ${plan.elem.arr === "2d" ? "x0" : "w0"}\n`,
				);
			}
			return;
		}
		case "temp": {
			emit_asm(status, `mov ${target}.16b, ${lane_reg_of(e.name, plan)}.16b\n`);
			return;
		}
		case "op": {
			// FMA contraction (fast_math): fuse `c ± n*m` into fmla/fmls.
			// fmla vd, vn, vm → vd += vn*vm; fmls → vd -= vn*vm — so `+`
			// contracts with the mul on either side, `-` only with the mul
			// on the right (left-mul `-` = n*m - c has no accumulate form).
			// c parks in v8 — dedicated (v2/v3 reductions, v4–v7 temps,
			// v11–v14 op spills), so reduction operands stay conflict-free.
			if (plan.fma_contract && plan.elem.float && (e.op === "+" || e.op === "-")) {
				type OpExpr = Extract<NeonLaneExpr, { k: "op" }>;
				const mul_of = (x: NeonLaneExpr): OpExpr | null =>
					x.k === "op" && x.op === "*" ? x : null;
				const left_mul = mul_of(e.left);
				const right_mul = left_mul ? null : mul_of(e.right);
				const mul = left_mul ?? right_mul;
				if (mul && (e.op === "+" || !left_mul)) {
					emit_lane_expr(
						left_mul ? e.right : e.left,
						status,
						plan,
						buffer_regs,
						shifted_regs,
						idx,
						depth + 1,
						"v0",
						splats,
					);
					emit_asm(status, `mov ${scratch_reg(8)}.16b, v0.16b\n`);
					emit_lane_expr(
						mul.left,
						status,
						plan,
						buffer_regs,
						shifted_regs,
						idx,
						depth + 1,
						"v0",
						splats,
					);
					emit_asm(status, `mov ${spill_reg(depth + 1)}.16b, v0.16b\n`);
					emit_lane_expr(
						mul.right,
						status,
						plan,
						buffer_regs,
						shifted_regs,
						idx,
						depth + 1,
						"v0",
						splats,
					);
					emit_asm(status, `mov v1.16b, v0.16b\n`);
					emit_asm(status, `mov v0.16b, ${spill_reg(depth + 1)}.16b\n`);
					emit_asm(
						status,
						`${e.op === "+" ? "fmla" : "fmls"} ${scratch_reg(8)}.2d, v0.2d, v1.2d\n`,
					);
					emit_asm(status, `mov ${target}.16b, ${scratch_reg(8)}.16b\n`);
					return;
				}
			}
			// Leaf operands load/materialize directly into their operand
			// register, so a leaf side costs no staging mov. When the RIGHT
			// side is a leaf, evaluate the (possibly compound) left into v0,
			// the leaf straight into v1, and operate — no spill/restore. The
			// compound-left recursion may itself use v1, but it has finished
			// by the time the leaf lands there. Every other shape keeps the
			// classic dance: left → spill, right → v1, restore, operate.
			const right_is_leaf = e.right.k !== "op";
			if (right_is_leaf) {
				emit_lane_expr(
					e.left,
					status,
					plan,
					buffer_regs,
					shifted_regs,
					idx,
					depth + 1,
					"v0",
					splats,
				);
				emit_lane_expr(e.right, status, plan, buffer_regs, shifted_regs, idx, depth, "v1", splats);
			} else {
				emit_lane_expr(
					e.left,
					status,
					plan,
					buffer_regs,
					shifted_regs,
					idx,
					depth + 1,
					"v0",
					splats,
				);
				emit_asm(status, `mov ${spill_reg(depth)}.16b, v0.16b\n`);
				emit_lane_expr(
					e.right,
					status,
					plan,
					buffer_regs,
					shifted_regs,
					idx,
					depth + 1,
					"v0",
					splats,
				);
				emit_asm(status, `mov v1.16b, v0.16b\n`);
				emit_asm(status, `mov v0.16b, ${spill_reg(depth)}.16b\n`);
			}
			const { mnemonic, arr } = lane_op(e.op, plan.elem);
			emit_asm(status, `${mnemonic} v0.${arr}, v0.${arr}, v1.${arr}\n`);
			if (target !== "v0") emit_asm(status, `mov ${target}.16b, v0.16b\n`);
			return;
		}
	}
	const _exhaustive: never = e;
	_exhaustive;
}

function lane_op(op: string, elem: ElemDesc): { mnemonic: string; arr: "2d" | "4s" | "16b" } {
	if (elem.float) {
		switch (op) {
			case "+":
				return { mnemonic: "fadd", arr: elem.arr };
			case "-":
				return { mnemonic: "fsub", arr: elem.arr };
			case "*":
				return { mnemonic: "fmul", arr: elem.arr };
			default:
				return { mnemonic: "fdiv", arr: elem.arr };
		}
	}
	switch (op) {
		case "+":
			return { mnemonic: "add", arr: elem.arr };
		case "-":
			return { mnemonic: "sub", arr: elem.arr };
		case "*":
			return { mnemonic: "mul", arr: elem.arr };
		case "&":
			return { mnemonic: "and", arr: "16b" };
		case "|":
			return { mnemonic: "orr", arr: "16b" };
		default:
			return { mnemonic: "eor", arr: "16b" };
	}
}

/**
 * Peel expression evaluation (straight-line lane-group shape). Returns the
 * register holding the group-`group` value of `e`, writing it to `target`
 * only when materialization is needed — temps are their own cell registers,
 * pooled scalars/literals are returned as-is, and loads land in the target
 * slot, so an op's operands usually need no staging mov at all.
 *
 * `cse` is the caller-op's load cache: an op creates one map shared by its
 * two children, so `(zr.load + zr.load)` issues one load. Nested ops make
 * their own (a sibling's slots may be overwritten; cross-subtree reuse
 * would be stale).
 */
function emit_peel_expr(
	e: NeonLaneExpr,
	status: BuildStatus,
	plan: NeonPlan,
	buffer_regs: Map<string, string>,
	shifted_regs: Map<string, string>,
	group: number,
	target: string,
	depth: number,
	splats: Map<string, string>,
	cells: Map<string, string[]>,
	defs: Map<string, NeonLaneExpr>,
	cse: Map<string, string>,
): string {
	switch (e.k) {
		case "load": {
			const key = `${e.buffer} ${e.shift} ${group}`;
			const hit = cse.get(key);
			if (hit) return hit;
			const base = shifted_regs.get(`${e.buffer} ${e.shift}`) ?? buffer_regs.get(e.buffer) ?? "x11";
			emit_asm(status, `ldr q${target.slice(1)}, [${base}, #${group * 16}]\n`);
			cse.set(key, target);
			return target;
		}
		case "lit":
		case "scalar": {
			const key = e.k === "scalar" ? e.name : `#${(e.node as ValueNode).value}`;
			const splat = splats.get(key);
			if (splat) return splat;
			// Unpooled fallback: materialize into the target slot per group.
			if (plan.elem.float) {
				build_float_operand(e.node, d_of(target), status);
				emit_asm(status, `dup ${target}.2d, ${target}.d[0]\n`);
			} else {
				build_node(e.node, status);
				ensure_newline(status);
				emit_asm(
					status,
					`dup ${target}.${plan.elem.arr}, ${plan.elem.arr === "2d" ? "x0" : "w0"}\n`,
				);
			}
			return target;
		}
		case "temp": {
			// An inlined single-consumer temp evaluates its def's tree right
			// here (fresh CSE cache — the substituted subtree owns its own
			// loads; all loads within one statement see pre-store state, so
			// sharing the caller's cache would still be value-correct, but a
			// fresh one keeps each op's cache self-contained).
			if (plan.peel_inline.includes(e.name)) {
				const def = defs.get(e.name)!;
				return emit_peel_expr(
					def,
					status,
					plan,
					buffer_regs,
					shifted_regs,
					group,
					target,
					depth,
					splats,
					cells,
					defs,
					new Map(),
				);
			}
			return cells.get(e.name)?.[group] ?? "v0";
		}
		case "op": {
			const cache = new Map<string, string>();
			const r_l = emit_peel_expr(
				e.left,
				status,
				plan,
				buffer_regs,
				shifted_regs,
				group,
				peel_slot(depth),
				depth + 1,
				splats,
				cells,
				defs,
				cache,
			);
			const r_r = emit_peel_expr(
				e.right,
				status,
				plan,
				buffer_regs,
				shifted_regs,
				group,
				peel_slot(depth + 1),
				depth + 1,
				splats,
				cells,
				defs,
				cache,
			);
			const { mnemonic, arr } = lane_op(e.op, plan.elem);
			emit_asm(status, `${mnemonic} ${target}.${arr}, ${r_l}.${arr}, ${r_r}.${arr}\n`);
			return target;
		}
	}
	const _exhaustive: never = e;
	_exhaustive;
	return target;
}

/** The straight-line peel body: every lane statement, per group, in
 *  statement-major × group-minor order — all loads (statement order is
 *  store-free ahead of them, verified by the planner) run ahead of every
 *  store, matching the scalar event order. Zero branches. A reduction
 *  computes its operand per group into partial cells, folds them pairwise
 *  (a tree, so the groups don't wait on one another) and then into its
 *  accumulator; the peel's reductions are min/max or integer `+` (the
 *  planner keeps fast_math plans off the peel), exact in any order. */
function emit_neon_peel(
	plan: NeonPlan,
	status: BuildStatus,
	buffer_regs: Map<string, string>,
	shifted_regs: Map<string, string>,
	splats: Map<string, string>,
	acc_regs: Map<string, string>,
): void {
	const cells = peel_cells(plan, acc_regs);
	const defs = new Map<string, NeonLaneExpr>();
	for (const lane of plan.lanes) {
		if (lane.kind === "temp_def") defs.set(lane.name, lane.value);
	}
	for (const lane of plan.lanes) {
		if (lane.kind === "reduction") {
			const parts = cells.get(`%${lane.name}`)!;
			for (let g = 0; g < plan.peel; g++) {
				const r = emit_peel_expr(
					lane.operand,
					status,
					plan,
					buffer_regs,
					shifted_regs,
					g,
					parts[g],
					0,
					splats,
					cells,
					defs,
					new Map(),
				);
				if (r !== parts[g]) emit_asm(status, `mov ${parts[g]}.16b, ${r}.16b\n`);
			}
			const mn = reduction_mnemonic(lane, plan);
			const a = plan.elem.arr;
			for (let step = 1; step < plan.peel; step *= 2) {
				for (let g = 0; g + step < plan.peel; g += step * 2) {
					emit_asm(status, `${mn} ${parts[g]}.${a}, ${parts[g]}.${a}, ${parts[g + step]}.${a}\n`);
				}
			}
			const acc = acc_regs.get(lane.name) ?? "v2";
			emit_asm(status, `${mn} ${acc}.${a}, ${acc}.${a}, ${parts[0]}.${a}\n`);
			continue;
		}
		if (lane.kind === "temp_def") {
			if (plan.peel_inline.includes(lane.name)) continue; // fused into its consumer
			const regs = cells.get(lane.name)!;
			for (let g = 0; g < plan.peel; g++) {
				const r = emit_peel_expr(
					lane.value,
					status,
					plan,
					buffer_regs,
					shifted_regs,
					g,
					regs[g],
					0,
					splats,
					cells,
					defs,
					new Map(),
				);
				if (r !== regs[g]) emit_asm(status, `mov ${regs[g]}.16b, ${r}.16b\n`);
			}
			continue;
		}
		const reg = buffer_regs.get(lane.buffer) ?? "x11";
		for (let g = 0; g < plan.peel; g++) {
			const r = emit_peel_expr(
				lane.value,
				status,
				plan,
				buffer_regs,
				shifted_regs,
				g,
				peel_slot(0),
				0,
				splats,
				cells,
				defs,
				new Map(),
			);
			emit_asm(status, `str q${r.slice(1)}, [${reg}, #${g * 16}]\n`);
		}
	}
}

function emit_lane_stmt(
	lane: NeonLaneStmt,
	status: BuildStatus,
	plan: NeonPlan,
	buffer_regs: Map<string, string>,
	shifted_regs: Map<string, string>,
	idx: string,
	acc_regs: Map<string, string>,
	splats: Map<string, string>,
): void {
	if (lane.kind === "temp_def") {
		emit_lane_expr(lane.value, status, plan, buffer_regs, shifted_regs, idx, 0, "v0", splats);
		emit_asm(status, `mov ${lane_reg_of(lane.name, plan)}.16b, v0.16b\n`);
		return;
	}
	if (lane.kind === "reduction") {
		// Vector-accumulate: vACC ∘= operand (the accumulator never enters
		// lane_expr — its self-read is the carried dependency). Floats use
		// fadd/fmul; integer `+` rides `add` (wrap-exact).
		emit_lane_expr(lane.operand, status, plan, buffer_regs, shifted_regs, idx, 0, "v0", splats);
		const acc = acc_regs.get(lane.name) ?? "v2";
		const mn = reduction_mnemonic(lane, plan);
		emit_asm(
			status,
			`${mn} ${acc}.${plan.elem.arr}, ${acc}.${plan.elem.arr}, v0.${plan.elem.arr}\n`,
		);
		return;
	}
	emit_lane_expr(lane.value, status, plan, buffer_regs, shifted_regs, idx, 0, "v0", splats);
	const reg = buffer_regs.get(lane.buffer) ?? "x11";
	emit_asm(status, `str q0, [${reg}, ${idx}, lsl #4]\n`);
}

// Preheader: materialize each distinct loop-invariant scalar operand
// once (v9, v10) so in-loop references are a single mov. Collected in
// first-use order; overflow falls back to per-reference materialization.
// Peel plans pool their literals beside the scalars — a peel references
// each literal once per group, so the splat pays for itself immediately.
function materialize_splats(plan: NeonPlan, status: BuildStatus): Map<string, string> {
	const splats = new Map<string, string>();
	const scalars: Extract<NeonLaneExpr, { k: "scalar" }>[] = [];
	const lits: Extract<NeonLaneExpr, { k: "lit" }>[] = [];
	const visit = (e: NeonLaneExpr | undefined): void => {
		if (!e) return;
		if (e.k === "scalar") {
			if (!scalars.some((s) => s.name === e.name)) scalars.push(e);
		} else if (e.k === "lit") {
			const key = `#${(e.node as ValueNode).value}`;
			if (plan.peel > 0 && !lits.some((l) => `#${(l.node as ValueNode).value}` === key)) {
				lits.push(e);
			}
		} else if (e.k === "op") {
			visit(e.left);
			visit(e.right);
		}
	};
	for (const lane of plan.lanes) {
		if (lane.kind === "store") visit(lane.value);
		else if (lane.kind === "temp_def") visit(lane.value);
		else if (lane.kind === "reduction") visit(lane.operand);
	}
	for (const e of scalars) scalar_splat_reg(e, splats);
	for (const e of lits) {
		if (splats.size >= MAX_SPLATS) break;
		splats.set(`#${(e.node as ValueNode).value}`, splat_reg(splats.size));
	}
	for (const [key, reg] of splats) {
		const e = key.startsWith("#")
			? lits.find((l) => `#${(l.node as ValueNode).value}` === key)!
			: scalars.find((s) => s.name === key)!;
		if (plan.elem.float) {
			build_float_operand(e.node, d_of(reg), status);
			emit_asm(status, `dup ${reg}.2d, ${reg}.d[0]\n`);
		} else {
			build_node(e.node, status);
			ensure_newline(status);
			emit_asm(status, `dup ${reg}.${plan.elem.arr}, ${plan.elem.arr === "2d" ? "x0" : "w0"}\n`);
		}
	}
	return splats;
}

/**
 * Seed each accumulator in v2/v3. The start value is read from the variable
 * itself (its last definition may be an expression that reads it, like
 * `m = m + k`, so re-evaluating that would count `k` twice), and a sum or
 * product must count it once, not once per lane:
 * - integer sums put it in lane 0: `fmov` into the d/s view zeroes the
 *   other lanes;
 * - float sums and products seed every lane with the identity (-0.0, which
 *   keeps an all -0.0 sum exact, or 1.0) and fold the start value in after
 *   the horizontal combine (`emit_reduction_combines`), still unread-from
 *   in the variable;
 * - min/max splat it (idempotent).
 */
function emit_reduction_inits(plan: NeonPlan, status: BuildStatus): Map<string, string> {
	const acc_regs = new Map<string, string>();
	plan.reductions.forEach((r, i) => {
		const reg = REDUCTION_REGS[i] ?? "v2";
		const n = reg.slice(1);
		const spread = r.op === "min" || r.op === "max";
		if (plan.elem.float) {
			if (spread) {
				emit_var_load(status, "d0", r.name, 8);
				emit_asm(status, `dup ${reg}.2d, v0.d[0]\n`);
			} else if (r.op === "*") {
				emit_asm(status, `fmov d${n}, #1.0\n`);
				emit_asm(status, `dup ${reg}.2d, ${reg}.d[0]\n`);
			} else {
				emit_asm(status, `eor ${reg}.16b, ${reg}.16b, ${reg}.16b\n`);
				emit_asm(status, `fneg ${reg}.2d, ${reg}.2d\n`);
			}
		} else {
			const wide = plan.elem.arr === "2d";
			emit_var_load(status, "x0", r.name, wide ? 8 : 4);
			const src = wide ? "x0" : "w0";
			if (spread) {
				emit_asm(status, `dup ${reg}.${plan.elem.arr}, ${src}\n`);
			} else {
				emit_asm(status, `fmov ${wide ? "d" : "s"}${n}, ${src}\n`);
			}
		}
		acc_regs.set(r.name, reg);
	});
	return acc_regs;
}

function emit_reduction_combines(
	plan: NeonPlan,
	acc_regs: Map<string, string>,
	status: BuildStatus,
): void {
	// Horizontal-combine each accumulator into its scalar and store — the
	// scalar tail continues from the combined value. Floats: FADDP (pair) or
	// the scalar FMUL element form. Integer `+` is wrap-exact under any
	// association, so no opt-in is needed: `.2d` combines with ADDP
	// (scalar), `.4s` with ADDV (add-across). The combined bits route
	// through x0 so `emit_var_store` can resolve slots, promoted x-regs or
	// promoted d-regs (float accumulators store directly from d0 — they can
	// only be slots or d-promoted).
	for (const r of plan.reductions) {
		const reg = acc_regs.get(r.name) ?? "v2";
		if (plan.elem.float) {
			if (r.op === "+") {
				emit_asm(status, `faddp d0, ${reg}.2d\n`);
				emit_var_load(status, "d1", r.name, 8);
				emit_asm(status, `fadd d0, d1, d0\n`);
			} else if (r.op === "min" || r.op === "max") {
				// Scalar minNum/maxNum across the two lanes — one rounding-free
				// combine (no accumulation order to preserve). The scalar
				// two-source form takes scalar registers, so the high lane
				// moves into a scratch d first.
				const mn = r.op === "min" ? "fminnm" : "fmaxnm";
				emit_asm(status, `mov d1, ${reg}.d[1]\n`);
				emit_asm(status, `${mn} d0, d${reg.slice(1)}, d1\n`);
			} else {
				emit_asm(status, `fmul d0, ${reg}.d[0], ${reg}.d[1]\n`);
				emit_var_load(status, "d1", r.name, 8);
				emit_asm(status, `fmul d0, d1, d0\n`);
			}
			emit_var_store(status, "d0", r.name, 8);
		} else if (plan.elem.arr === "2d") {
			emit_asm(status, `addp d0, ${reg}.2d\n`);
			emit_asm(status, `fmov x0, d0\n`);
			emit_var_store(status, "x0", r.name, 8);
		} else {
			emit_asm(status, `addv s0, ${reg}.4s\n`);
			emit_asm(status, `fmov w0, s0\n`);
			emit_var_store(status, "x0", r.name, 4);
		}
	}
}

/** The vector accumulate mnemonic for a reduction op. */
function reduction_mnemonic(op: NeonLaneStmt & { kind: "reduction" }, plan: NeonPlan): string {
	// Min/max ride FMINNM/FMAXNM (minNum semantics: NaN operands are
	// suppressed exactly like the scalar `<`/`>` compare skips them);
	// the ±0-sign difference is unobservable under the planner's
	// comparison-only-use gate.
	return op.op === "min"
		? "fminnm"
		: op.op === "max"
			? "fmaxnm"
			: op.op === "+"
				? plan.elem.float
					? "fadd"
					: "add"
				: "fmul";
}

/**
 * Emit the vector loop for `plan` into `status.code`. Returns true (the
 * caller then emits the scalar loop as the tail). Assumes the planner
 * returned non-null — every structural condition was verified there.
 *
 * Unroll-by-2: each iteration processes TWO 16-byte groups (4 f64/i64
 * elements, or 8 u32 elements) — the second group rides x14 = x10 + 1, and
 * the counter steps 2 in group units. The limit is floor(N / group_elems)
 * rounded down to a multiple of 2 (`asr` then `bic #1`), so only complete
 * double-groups vectorize; the scalar tail mops up the rest.
 *
 * Reductions (fast_math opt-in): each accumulator splats its loop-entry
 * value into v2/v3 before the loop, accumulates both unrolled groups per
 * iteration, and is horizontally combined into its scalar at the end —
 * the scalar tail then continues from the combined value. Reassociation:
 * the pair-wise accumulation order differs from the sequential scalar
 * loop (last-ulp differences are the documented fast_math contract).
 */
export function emit_neon_vector_loop(plan: NeonPlan, status: BuildStatus): boolean | "complete" {
	if (!claim_scratch(plan, status)) return false;
	const saved_d0 = status.float_result_in_d0;
	status.float_result_in_d0 = false;
	const shift = plan.elem.shift;

	ensure_newline(status);

	// Preheader: pin one data pointer per Buffer or array (both helpers
	// target x9, so these come before the limit lands there).
	const buffer_regs = new Map<string, string>();
	plan.buffers.forEach((b, i) => {
		const reg = BUFFER_PTR_REGS[i] ?? "x11";
		if (b.array) {
			emit_array_elems_addr(b.name, status);
			emit_asm(status, `mov ${reg}, x9\n`);
		} else {
			emit_buffer_struct_addr(b.node, status);
			emit_asm(status, `ldr ${reg}, [x9, #8]\n`);
		}
		buffer_regs.set(b.name, reg);
	});

	// Preheader: materialize one ADJUSTED data pointer per distinct
	// (buffer, shift > 0) read group — `buf + shift * elem_size` — so a
	// shifted load reuses the group-indexed `[reg, idx, lsl #4]` form with
	// zero per-iteration cost. x16–x17 are caller-saved scratch (x15 can be
	// a 4th buffer pointer, and no plan with a 5th, in x16, has shifts); the loop bodies are call-free by construction
	// (plan_common refuses calls).
	const SHIFT_PTR_REGS = ["x16", "x17"];
	const shifted_regs = new Map<string, string>();
	{
		const elem_size = 16 / plan.elem.group_elems;
		let spi = 0;
		const seen = new Set<string>();
		const visit = (e: NeonLaneExpr | undefined): void => {
			if (!e) return;
			if (e.k === "load" && e.shift > 0) {
				const key = `${e.buffer} ${e.shift}`;
				if (!seen.has(key)) {
					seen.add(key);
					if (spi >= SHIFT_PTR_REGS.length) return;
					const base = buffer_regs.get(e.buffer) ?? "x11";
					const reg = SHIFT_PTR_REGS[spi++];
					emit_asm(status, `add ${reg}, ${base}, #${e.shift * elem_size}\n`);
					shifted_regs.set(key, reg);
				}
			} else if (e.k === "op") {
				visit(e.left);
				visit(e.right);
			}
		};
		for (const lane of plan.lanes) {
			if (lane.kind === "store") visit(lane.value);
			else if (lane.kind === "temp_def") visit(lane.value);
			else if (lane.kind === "reduction") visit(lane.operand);
		}
	}

	// Preheader: splat each accumulator's loop-entry value into v2/v3.
	const acc_regs = emit_reduction_inits(plan, status);

	const splats = materialize_splats(plan, status);

	// lim = floor((bound - max_shift) / group_elems) double-groups. The
	// subtraction keeps every shifted read (last lane reads element
	// base + group - 1 + max_shift) inside the bound; negative bounds go
	// more negative (floor via asr) and the vector loop exits immediately.
	const label = `.Lneon_${neon_counter++}`;
	// A literal bound the peel covers with less than a double group left
	// over: the peel is the whole vector part. No guard, no counted loop —
	// the induction resumes right after the peel (an 8-lane loop would pay
	// the dead loop's setup on every run).
	const lit = (plan.bound_node as ValueNode | undefined)?.value;
	if (
		plan.peel > 0 &&
		typeof lit === "string" &&
		/^\d+$/.test(lit) &&
		Number(lit) - plan.max_shift >= plan.peel * plan.elem.group_elems &&
		(Math.floor((Number(lit) - plan.max_shift) / plan.elem.group_elems) & ~1) <= plan.peel
	) {
		emit_neon_peel(plan, status, buffer_regs, shifted_regs, splats, acc_regs);
		emit_reduction_combines(plan, acc_regs, status);
		emit_asm(status, `mov x0, #${plan.peel * plan.elem.group_elems}\n`);
		emit_var_store(status, "x0", plan.induction, 8);
		status.float_result_in_d0 = saved_d0;
		// No element left for the scalar loop: the caller skips it.
		return Number(lit) === plan.peel * plan.elem.group_elems ? "complete" : true;
	}
	build_node(plan.bound_node, status);
	ensure_newline(status);
	if (plan.max_shift > 0) emit_asm(status, `sub x0, x0, #${plan.max_shift}\n`);
	emit_asm(status, `mov x9, x0\n`);
	emit_asm(status, `asr x9, x9, #${shift}\n`);
	emit_asm(status, `bic x9, x9, #1\n`);
	emit_asm(status, `mov x10, #0\n`);

	// Straight-line lane-group peel (plan.peel > 0): one guarded pass over
	// the first `peel` groups with zero loop machinery; the counted loop
	// below resumes at group `peel` when the guard passes (x10 starts at 0
	// otherwise), so no element is ever computed twice and big-N trips
	// keep their full vector coverage. x0 still holds bound - max_shift
	// here (mov/asr/bic are flag-neutral), so the guard is one compare +
	// branch; it also covers the negative-bound case (b.lt taken).
	if (plan.peel > 0) {
		const need = plan.peel * plan.elem.group_elems;
		const skip_label = `${label}_np`;
		emit_asm(status, `cmp x0, #${need}\n`);
		emit_asm(status, `b.lt ${skip_label}\n`);
		emit_neon_peel(plan, status, buffer_regs, shifted_regs, splats, acc_regs);
		emit_asm(status, `mov x10, #${plan.peel}\n`);
		emit_asm(status, `${skip_label}:\n`);
	}

	emit_asm(status, `${label}:\n`);
	emit_asm(status, `cmp x10, x9\n`);
	emit_asm(status, `b.hs ${label}_end\n`);
	for (const lane of plan.lanes)
		emit_lane_stmt(lane, status, plan, buffer_regs, shifted_regs, "x10", acc_regs, splats);
	emit_asm(status, `add x14, x10, #1\n`);
	for (const lane of plan.lanes)
		emit_lane_stmt(lane, status, plan, buffer_regs, shifted_regs, "x14", acc_regs, splats);
	emit_asm(status, `add x10, x10, #2\n`);
	emit_asm(status, `b ${label}\n`);
	emit_asm(status, `${label}_end:\n`);

	emit_reduction_combines(plan, acc_regs, status);

	// Sync the induction: the scalar tail resumes at the vector loop's exit
	// counter (group units → element index). (int = 8-byte slot / x-reg.)
	emit_asm(status, `lsl x0, x10, #${shift}\n`);
	emit_var_store(status, "x0", plan.induction, 8);

	status.float_result_in_d0 = saved_d0;
	return true;
}
