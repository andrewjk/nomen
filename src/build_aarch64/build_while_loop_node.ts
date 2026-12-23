import type BuildStatus from "../build_c/BuildStatus.ts";
import collect_allocations from "../build_common/collect_allocations.ts";
import { struct_needs_destroy } from "../build_common/destroy_analysis.ts";
import discarded_owned_result_type from "../build_common/discarded_update_result.ts";
import type { NirStmt } from "../nir/nir.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import WhileLoopNode from "../nodes/WhileLoopNode.ts";
import build_node from "./build_node.ts";
import { emit_cond_branch } from "./build_operation_node.ts";
import { tree_is_call_free } from "./build_operation_node.ts";
import { build_block_with_cursor } from "./emit_nir.ts";
import { emit_neon_vector_loop } from "./neon_emit.ts";
import type { NeonPlan } from "./neon_plan.ts";
import type { UnrollPlan } from "./unroll.ts";
import { emit_free } from "./utils/audit.ts";
import {
	consume_anchor_slot,
	emit_destroy_for_anchor_slot,
	emit_destroy_for_scope,
	find_anchor_slot,
	emit_discarded_owned_result_free,
	enter_scope_frame,
	exit_scope_frame,
	is_struct_type,
	mark_local_moved_flag,
	resolve_struct_name,
} from "./utils/auto_destroy.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import emit_allocations from "./utils/emit_allocations.ts";
import { promote_loop_locals, type PromotedVar } from "./utils/loop_promotion.ts";
import { emit_promoted_store, emit_var_load, emit_var_store } from "./utils/stack_var.ts";

let label_counter = 0;

export function reset_label_counter() {
	label_counter = 0;
}

/** Allocate the next while-loop label number (shared with the NIR-driven
 *  emission path so both produce identical label numbering). */
export function next_while_label(): number {
	return label_counter++;
}

/** The induction name for this while (left leaf of the `<` condition). */
function node_condition_name(node: WhileLoopNode): string {
	const cond = node.condition as unknown as { left_value?: { value?: string }; value?: string };
	return (cond.left_value?.value as string) ?? (cond.value as string) ?? "";
}

function mov_immediate_x0_and_store(status: BuildStatus, name: string, value: number): void {
	emit_asm(status, `mov x0, #${value}\n`);
	emit_var_store(status, "x0", name, 8);
}

export default function build_while_loop_node(
	node: WhileLoopNode,
	status: BuildStatus,
	nir?: NirStmt & { kind: "while" },
	vector?: NeonPlan | null,
	unroll?: UnrollPlan | null,
) {
	const old_scoped_declarations = enter_scope_frame(status);

	const promoted: PromotedVar[] = [];
	const saved_reg_allocs = status.register_allocations
		? new Map(status.register_allocations)
		: undefined;
	// Declare-slot pre-allocation (tranche D addendum): promotion records
	// pre-allocated slots for the body's declares; the set lives exactly for
	// this loop's body build (the declare sites consume it) and is restored
	// after so a later declare of the same name can't alias this loop's slot.
	const saved_preallocated = status.preallocated_decl_slots;
	// Field-pair SLP state (ASM_PLAN_4): promotion stashes this loop's
	// planned lane pairs + reserved v-registers; visible to the body
	// (including nested loops) and restored at exit, like the register
	// claims.
	const saved_slp_hints = status.slp_pair_hints;
	const saved_slp_vregs = status.slp_pair_vregs;
	const saved_buffer_cache = status.buffer_data_cache;
	status.buffer_data_cache = undefined;
	// Base-fold registers (ASM_PLAN_6): installed from the region pre-seed
	// alongside the data cache — the snapshot/restore pairs so a fold entry
	// never outlives the bracket that owns the register.
	const saved_fold_cache = status.buffer_fold_cache;
	status.buffer_fold_cache = undefined;
	// Region-scoped pool claims (ASM_PLAN_5): apply this loop's receiver
	// pins AFTER the snapshot-clear, so in-loop accessor derivations hit
	// the pre-seeded cache (materialized once per loop, not per
	// iteration). Node identity — the pre-seed rides exactly one loop.
	const preseed = status.region_preseed;
	// Region-scoped source variables (ASM_PLAN_5 tranche 5): site-keyed
	// vars ride a bracket-private copy of the site table — snapshotted
	// here, restored at exit, so a region site entry never outlives the
	// loop.
	const saved_site_allocs = status.nir_site_allocs;
	if (preseed && preseed.node === node) {
		status.buffer_data_cache = new Map(preseed.entries.map((e) => [e.key, e.reg]));
		for (const e of preseed.entries) {
			if (!e.folds || e.folds.length === 0) continue;
			if (!status.buffer_fold_cache) status.buffer_fold_cache = new Map();
			for (const f of e.folds) {
				status.buffer_fold_cache.set(`${e.key}|${f.base}`, f.reg);
			}
		}
		// Bind the loop-contained locals into their borrowed registers
		// AFTER the register_allocations snapshot above — the exit restore
		// drops the bindings with the bracket, so a register-bound loop
		// local never leaks past the loop. The bindings also keep loop
		// promotion away (bound names are skipped, their registers show as
		// used; site entries join the site_regs avoidance set).
		if (preseed.vars?.length) {
			const region_sites = new Map(saved_site_allocs ?? []);
			for (const v of preseed.vars) {
				if (v.key) {
					region_sites.set(v.key, { name: v.name, reg: v.reg });
				} else {
					if (!status.register_allocations) status.register_allocations = new Map();
					status.register_allocations.set(v.name, v.reg);
				}
			}
			if (region_sites.size > 0) status.nir_site_allocs = region_sites;
		}
		// Loop inductions (ASM_PLAN_7 tranche 2): plain-name bindings into
		// the scratch registers the bracket entry-loaded — installed here
		// (after the snapshot above) so the exit restore drops them with
		// the bracket, and early enough that loop promotion's used-set
		// (below) steers around them. The exit store-back runs in
		// region_pool_exit, after this builder returns.
		if (preseed.inds?.length) {
			if (!status.register_allocations) status.register_allocations = new Map();
			for (const v of preseed.inds) {
				status.register_allocations.set(v.name, v.reg);
			}
		}
	}
	// Fixed-array pointer cache (ASM_PLAN_3 tranche A): the induction may
	// advance between iterations, so no pinned element address may cross a
	// loop boundary in either direction.
	const saved_array_cache = status.array_ptr_cache;
	status.array_ptr_cache = undefined;

	if (status.function_return_label && node.statements.length > 0) {
		// Caller-saved float extension pool is safe when the loop body is
		// call-free (nothing clobbers v24-v31 mid-loop). NIR body when
		// available; AST-declared vars fall back to the callee-only pool.
		// tree_is_call_free (tranche F) extends the scan to inline methods
		// whose raw aarch64 bodies contain no bl/blr, and gates the int
		// extension pool off when a NEON plan rides (the vector loop's
		// preheader/lanes clobber x12-x15). Both arms (AST walk and NIR
		// cursor) must reach the SAME verdict — promotion decisions drive
		// prologue saves and register traffic — so the AST arm scans the
		// AST statements when no NIR body rides.
		// The condition and update run every iteration too (receipt: `while
		// propagate(g, ref labels) > 0` kept a word of `g` in x12).
		const call_free =
			tree_is_call_free(node.condition, status, new Set()) &&
			(!node.update || tree_is_call_free(node.update, status, new Set())) &&
			(nir
				? nir.body.every((st) => tree_is_call_free(st.node, status, new Set()))
				: node.statements.every((st) => tree_is_call_free(st, status, new Set())));
		promoted.push(
			...promote_loop_locals(
				status,
				old_scoped_declarations,
				{
					condition: node.condition,
					statements: node.statements,
					update: node.update,
				},
				{
					call_free,
					// Enclosing-loop arms pass vector=null but their bodies
					// contain a vector kernel's x11-x15 pins — the published
					// clobber set gates their bracket pool off.
					int_ext: call_free && !vector && !(status.vector_scratch_loops?.has(node) ?? false),
				},
			),
		);
		// Field-pair SLP (ASM_PLAN_4): a pair hosting v8 (the NEON
		// accumulator) makes the vector plan unsafe for this loop — drop
		// it and emit the scalar loop.
		if (vector && status.slp_pair_vregs?.has("v8")) {
			vector = null;
		}
	}

	let pushed_labels = false;
	if (unroll) {
		// The loop fully unrolls (no per-iteration condition check), so the
		// checker-hoisted condition temporaries are evaluated exactly once —
		// emit them before the copies.
		emit_allocations(node, status);
		// Full unrolling (ASM_PLAN_2 tranche A): the plan guarantees the trip
		// count is exact (literal `<` bound, constant init, +1 step), the
		// body never assigns the induction, and no break/continue targets
		// this loop — so the body is emitted once per trip and the loop
		// machinery (counter, compare, branch, labels) disappears. Each copy
		// rides the NIR cursor; promotion above keeps body floats in
		// registers across copies. Computed only under an active NIR cursor
		// (see emit_stmt_from_nir), so the AST/byte-identity path never sees
		// it.
		// Index-substitution mode (tranche E): the body READS the
		// induction as an index — per copy, reads of the induction become
		// immediate constants (init + k).
		// Outer-first composition (tranche E addendum): the plan's init is
		// constant under the AMBIENT map (an enclosing copy holds its own
		// induction constant — `j = i + 1`), so the ambient entries are
		// preserved while this loop's constant rides on top, and restored
		// afterwards. A nested loop unrolling inside a copy re-enters this
		// branch and stacks its constant the same way; the post-loop store
		// leaves the induction at its exact had-run value (init + trip).
		const induction = node_condition_name(node);
		const saved_induction_const = status.induction_const;
		status.induction_const = new Map(saved_induction_const ?? []);
		// Reuse of a copy's released registers is scoped to this unroll's
		// copies (see the claims note below).
		const saved_reusable = status.callee_saved_reusable
			? new Set(status.callee_saved_reusable)
			: undefined;
		for (let k = 0; k < unroll.trip; k++) {
			status.induction_const.set(induction, unroll.init + k);
			// Not every read goes through the immediate substitution (a
			// method receiver like `i.to_string()` reads the home), so the
			// home carries the copy's value too; the dead-store passes drop
			// it when every read was substituted.
			mov_immediate_x0_and_store(status, induction, unroll.init + k);
			// Allocations (checker-hoisted `_param_N` call-arg temps,
			// interpolation temps, …) are deduped per BUILD via
			// `emitted_allocations`. The same alloc NODE recurs in every
			// copy, so without this snapshot the alloc emits only in copy 0
			// and copy 0's scope-exit cleanup frees the slot later copies
			// still read (observed as Regex.match going empty after the
			// first iteration). Restore per copy → each copy re-emits its
			// own slots.
			const saved_allocs = status.emitted_allocations
				? new Set(status.emitted_allocations)
				: undefined;
			// Fixed-array pointer cache (ASM_PLAN_3 tranche C): cache keys
			// ride the induction's NAME (`bodies@j`), and in index-constant
			// mode the update that would invalidate them is DELETED — so a
			// pin from copy k would survive into copy k+1 with copy k's
			// address. Give each copy a fresh map (seeded with the enclosing
			// scope's pins — an outer copy's `bodies@i` stays valid: its
			// constant is fixed for this whole copy) and release the
			// register claims this copy added for reuse: the pins die with the
			// copy, so the next copy re-fills into the SAME registers instead
			// of exhausting the pool into generic fallbacks.
			const saved_array_cache: Map<string, string> | undefined = status.array_ptr_cache;
			const saved_claims = status.callee_saved_regs_used
				? new Set(status.callee_saved_regs_used)
				: undefined;
			// A reusable register this copy takes is live until the copy
			// ends (the allocators drop it from the set): restore the set the
			// copy started with, plus the registers it claimed fresh.
			const copy_reusable = status.callee_saved_reusable
				? new Set(status.callee_saved_reusable)
				: undefined;
			status.array_ptr_cache = saved_array_cache ? new Map(saved_array_cache) : undefined;
			build_block_with_cursor(node, nir!.body, status);
			status.array_ptr_cache = saved_array_cache;
			// The claims stay (the prologue saves every register the
			// function wrote); the next copy may reuse them.
			status.callee_saved_reusable = copy_reusable;
			if (status.callee_saved_regs_used && saved_claims) {
				for (const r of status.callee_saved_regs_used) {
					if (!saved_claims.has(r)) {
						if (!status.callee_saved_reusable) status.callee_saved_reusable = new Set();
						status.callee_saved_reusable.add(r);
					}
				}
			}
			status.emitted_allocations = saved_allocs;
		}
		status.induction_const = saved_induction_const;
		status.callee_saved_reusable = saved_reusable;
		mov_immediate_x0_and_store(status, induction, unroll.init + unroll.trip);
	} else {
		const label = next_while_label();
		const start_label = `.while_${label}`;
		const end_label = `.end_while_${label}`;
		const continue_label = node.update ? `.while_update_${label}` : start_label;

		status.loop_labels = status.loop_labels || [];
		const cleanup_depth = status.heap_cleanup_stack?.length ?? 0;
		status.loop_labels.push({
			start: continue_label,
			end: end_label,
			cleanup_depth,
			nursery_depth: status.nursery_stack?.length ?? 0,
			frame_depth: status.outer_scope_declarations?.length ?? 0,
		});
		pushed_labels = true;

		// (String `.length` is a load of the fat string's len half — no
		// strlen hoisting is needed anymore.)

		// NEON vector loop (phase 4): when a plan rides in, emit the 2-lane
		// loop first; the scalar loop below then executes unchanged as the
		// tail. The plan is computed only under an active NIR cursor (see
		// emit_stmt_from_nir), so the AST path — and the byte-identity A/B
		// harness — never sees it.
		// A "complete" vector emission left no element for the scalar loop
		// (a literal bound the peel covers exactly), so it is skipped: the
		// induction already holds the bound.
		const complete = vector ? emit_neon_vector_loop(vector, status) === "complete" : false;

		if (complete) {
			emit_asm(status, `${end_label}:\n`);
		} else {
			emit_asm(status, `${start_label}:\n`);

			// Re-emit the checker-hoisted condition (and update) temporaries at
			// the loop head: the enclosing block no longer pre-emits them, and a
			// temp capturing a loop-mutated variable would otherwise be FROZEN at
			// its pre-loop value (infinite loop / early exit — e.g.
			// `while is_num(code_at(src, i))` never re-reads `i`). The slot
			// allocation is build-time state; the initializer stores emitted here
			// run on every iteration, so the condition reads fresh values. The
			// temp's scope-exit cleanup (registered by the declaration builder at
			// this scope depth) reclaims the last value after the loop.
			emit_allocations(node, status);

			const is_always_true =
				node.condition.node_type === "value" && (node.condition as any).value === "true";

			// Struct temps can't be nulled like the strings, so the check that
			// fails destroys them at a label of its own, which a `break` skips.
			const struct_temps = is_always_true
				? { values: [], boxes: [] }
				: condition_struct_temps(node, status);
			const fail_label =
				struct_temps.values.length || struct_temps.boxes.length
					? `.while_fail_${label}`
					: end_label;
			if (!is_always_true) {
				// Branch-aware condition lowering: comparisons branch directly off
				// the operand `cmp` instead of materializing a 0/1 into x0 first.
				emit_cond_branch(node.condition, fail_label, false, status);
				ensure_newline(status);
				free_condition_strings(node, status);
				free_condition_structs(struct_temps, status);
			}

			build_block_with_cursor(node, nir?.body, status);

			if (node.update) {
				emit_asm(status, `${continue_label}:\n`);
				// An owned (`mv out T`) update result is created and discarded in
				// the same expression — reclaim it in place, once per iteration
				// (the bare-statement `_disc_N` hoist cannot run here: the update
				// must re-evaluate every iteration, and hoisting it before the
				// loop would run the call before the first condition check).
				const owned_update = discarded_owned_result_type(node.update, status);
				build_node(node.update, status);
				if (owned_update) {
					ensure_newline(status);
					emit_discarded_owned_result_free(status, owned_update);
				}
				ensure_newline(status);
			}

			emit_asm(status, `b ${start_label}\n`);
			if (struct_temps.values.length || struct_temps.boxes.length) {
				emit_asm(status, `${fail_label}:\n`);
				free_condition_structs(struct_temps, status);
			}
			emit_asm(status, `${end_label}:\n`);
			// The check the loop exited on left its temps live (a `break`
			// arrives with them already freed and nulled).
			if (!is_always_true) free_condition_strings(node, status);
		}
	}

	for (const p of promoted) {
		// Store back with the slot's width — a full-width `str` into a
		// sub-word slot would clobber the adjacent stack bytes.
		emit_promoted_store(status, p.reg, p.offset, p.type_name);
	}

	if (saved_reg_allocs) {
		status.register_allocations = saved_reg_allocs;
	} else {
		status.register_allocations = undefined;
	}
	status.preallocated_decl_slots = saved_preallocated;
	status.nir_site_allocs = saved_site_allocs;
	status.slp_pair_hints = saved_slp_hints;
	status.slp_pair_vregs = saved_slp_vregs;

	status.buffer_data_cache = saved_buffer_cache;
	status.buffer_fold_cache = saved_fold_cache;
	status.array_ptr_cache = saved_array_cache;

	if (pushed_labels) status.loop_labels?.pop();
	exit_scope_frame(status, old_scoped_declarations);
}

interface ConditionTemps {
	/** Structs held by value (`nm(i).tag(2)`). */
	values: DeclarationNode[];
	/** Boxes (`boxed(i).tag(2)`): the frame slot anchoring each instance. */
	boxes: { decl: DeclarationNode; anchor: number }[];
}

/** The condition's temps that own a struct. */
function condition_struct_temps(node: WhileLoopNode, status: BuildStatus): ConditionTemps {
	const temps = new Set(collect_allocations(node));
	const found: ConditionTemps = { values: [], boxes: [] };
	for (const decl of status.scoped_declarations) {
		if (!temps.has(decl) || decl.is_ref_binding || decl.type.is_array) continue;
		const name = resolve_struct_name(decl.type.name, decl.type.type_args, status);
		const struct = is_struct_type(name, status);
		if (!struct) continue;
		if (struct.is_class) {
			const anchor = find_anchor_slot(status, decl.name);
			if (anchor !== undefined) found.boxes.push({ decl, anchor });
		} else if (struct_needs_destroy(struct, status)) {
			found.values.push(decl);
		}
	}
	return found;
}

/**
 * Destroy the condition's struct temps once the check is done with them, and
 * mark them gone: a `return` in the body must not destroy them again.
 */
function free_condition_structs(temps: ConditionTemps, status: BuildStatus): void {
	const decls = [...temps.values, ...temps.boxes.map((b) => b.decl)];
	if (!decls.length) return;
	status.moved ??= new Set();
	for (const temp of decls) status.moved.delete(temp.name);
	if (temps.values.length) {
		const scoped = status.scoped_declarations;
		const cleanup_stack = status.heap_cleanup_stack;
		status.scoped_declarations = temps.values;
		status.heap_cleanup_stack = undefined;
		emit_destroy_for_scope(status, 0);
		status.scoped_declarations = scoped;
		status.heap_cleanup_stack = cleanup_stack;
	}
	for (const { decl, anchor } of temps.boxes) {
		const { name, type_args, is_nullable } = decl.type;
		emit_destroy_for_anchor_slot(status, anchor, name, type_args, is_nullable);
		emit_asm(status, `ldr x0, [x29, #${anchor}]\n`);
		emit_free(status);
		consume_anchor_slot(status, decl.name);
	}
	for (const temp of decls) {
		status.moved.add(temp.name);
		mark_local_moved_flag(status, temp.name);
	}
	// Nor does the enclosing block own them: a `break` after this loop would
	// destroy them by name.
	const frame = status.heap_cleanup_stack?.at(-1);
	if (frame) {
		frame.struct_decls = frame.struct_decls.filter((d) => !decls.some((t) => t.name === d.name));
	}
}

/**
 * The condition's heap string temps (`while ok(self.piece(i))`) are re-stored
 * at the loop head on every check. Once the condition has passed they are
 * dead, so they are freed (and their slots nulled) on entry to the body, and
 * again at the loop's end label for the check that failed. A temp moved into
 * its callee left the heap set and is skipped.
 */
function free_condition_strings(node: WhileLoopNode, status: BuildStatus): void {
	const frame = status.heap_cleanup_stack?.at(-1);
	if (!frame) return;
	for (const alloc of collect_allocations(node)) {
		const decl = alloc as DeclarationNode;
		if (decl.node_type !== "declare" || !decl.name) continue;
		if (decl.type?.name !== "string" || decl.type.is_array) continue;
		if (!frame.heap_strings.has(decl.name) || !status.heap_strings?.has(decl.name)) continue;
		emit_var_load(status, "x0", decl.name, 8);
		emit_free(status);
		emit_asm(status, "mov x0, #0\n");
		emit_var_store(status, "x0", decl.name, 8);
	}
}
