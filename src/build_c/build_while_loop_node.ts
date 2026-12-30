import collect_allocations from "../build_common/collect_allocations.ts";
import discarded_owned_result_type from "../build_common/discarded_update_result.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import {
	is_borrow_accessor_carrier,
	is_string_borrow,
} from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import type { NirStmt } from "../nir/nir.ts";
import type AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import WhileLoopNode from "../nodes/WhileLoopNode.ts";
import build_auto_free, { emit_struct_destroys, is_unowned_alias } from "./build_auto_free.ts";
import build_node from "./build_node.ts";
import build_parameter_node from "./build_parameter_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { build_block_with_cursor } from "./emit_nir.ts";
import build_condition from "./utils/build_condition.ts";
import c_function_name from "./utils/c_function_name.ts";
import {
	enter_c_scope,
	leave_c_scope,
	pop_c_loop_frame,
	push_c_loop_frame,
} from "./utils/c_scope.ts";
import { emit_load_owned_copies_destroy } from "./utils/owning_buffer_specialize.ts";

/**
 * Whether a hoisted condition temporary can be RE-EVALUATED per iteration
 * with a plain C assignment (`name = value;`). Array/range literals carry
 * inline data (no C array assignment) and nullable structs use the paired
 * `_has` flag protocol — those keep the declare-once-before-the-loop shape.
 */
function is_reevaluatable(alloc: BaseNode): boolean {
	const decl = alloc as DeclarationNode;
	if (!decl.value) return false;
	if (decl.type?.is_array) return false;
	if (decl.type?.is_nullable) return false;
	if (decl.value.node_type === "array" || decl.value.node_type === "range") return false;
	if ((decl as unknown as { is_heap_array_literal?: boolean }).is_heap_array_literal) return false;
	if ((decl as unknown as { is_heap_array_copy?: boolean }).is_heap_array_copy) return false;
	return true;
}

/** The most iterations a counted loop may have to get the full-unroll hint. */
const MAX_UNROLL_TRIPS = 8;
/** The most AST nodes its body may hold (trips × nodes bounds the growth). */
const MAX_UNROLL_NODES = 1600;

function count_nodes(node: BaseNode | BaseNode[] | null | undefined, limit: number): number {
	if (!node || typeof node !== "object") return 0;
	if (Array.isArray(node)) {
		let n = 0;
		for (const item of node) {
			n += count_nodes(item, limit - n);
			if (n > limit) break;
		}
		return n;
	}
	let n = 1;
	for (const child of child_nodes(node)) {
		n += count_nodes(child as BaseNode, limit - n);
		if (n > limit) break;
	}
	return n;
}

/**
 * `while i < N; i += 1` with N a small integer literal (nbody's pair loop):
 * at most N trips, so a full unroll is bounded. Clang only unrolls when it
 * can prove the trip count; otherwise the hint is ignored.
 */
function is_small_counted_loop(node: WhileLoopNode): boolean {
	const cond = node.condition as OperationNode;
	if (cond?.node_type !== "op" || (cond.op !== "<" && cond.op !== "<=")) return false;
	const left = cond.left_value as ValueNode;
	const right = cond.right_value as ValueNode;
	if (left?.node_type !== "value" || right?.node_type !== "value") return false;
	if (!/^\d+$/.test(right.value)) return false;
	const trips = Number(right.value) + (cond.op === "<=" ? 1 : 0);
	if (trips < 2 || trips > MAX_UNROLL_TRIPS) return false;
	const update = node.update as AssignmentNode;
	if (update?.node_type !== "assign" || update.operator !== "+=") return false;
	const target = update.left_value as ValueNode;
	const step = update.right_value as ValueNode;
	if (target?.node_type !== "value" || target.value !== left.value) return false;
	if (step?.node_type !== "value" || step.value !== "1") return false;
	return count_nodes(node.statements, MAX_UNROLL_NODES / trips) * trips <= MAX_UNROLL_NODES;
}

/**
 * `while j < n; j += step` with a non-literal step (nsieve's sieve walk). Signed
 * induction lets clang compute the trip count, so it interleaves the store
 * loop 4x — and hoists the trip-count setup (a division) into the OUTER loop,
 * where it runs on every outer iteration. The walk is memory-bound, so the
 * interleave buys nothing; measured 12-20% slower than the plain loop. Loops
 * that update a scalar local keep interleaving: that is where it adds ILP.
 */
function is_variable_stride_loop(node: WhileLoopNode): boolean {
	const cond = node.condition as OperationNode;
	if (cond?.node_type !== "op") return false;
	const left = cond.left_value as ValueNode;
	if (left?.node_type !== "value") return false;
	const update = node.update as AssignmentNode;
	if (update?.node_type !== "assign") return false;
	if (update.operator !== "+=" && update.operator !== "-=") return false;
	const target = update.left_value as ValueNode;
	if (target?.node_type !== "value" || target.value !== left.value) return false;
	const step = update.right_value as ValueNode;
	if (step?.node_type === "value" && /^\d+$/.test(step.value)) return false;
	return !assigns_scalar_local(node.statements);
}

function assigns_scalar_local(node: BaseNode | BaseNode[] | undefined): boolean {
	if (!node) return false;
	if (Array.isArray(node)) return node.some((n) => assigns_scalar_local(n));
	if (node.node_type === "assign") {
		const target = (node as AssignmentNode).left_value as BaseNode;
		if (target?.node_type === "value") return true;
	}
	for (const child of child_nodes(node)) {
		if (assigns_scalar_local(child as BaseNode)) return true;
	}
	return false;
}

export default function build_while_loop_node(
	node: WhileLoopNode,
	status: BuildStatus,
	nir?: NirStmt & { kind: "while" },
) {
	const old_scoped_declarations = status.scoped_declarations;
	status.scoped_declarations = enter_c_scope(status);
	const old_deferred_frees = status.deferred_frees;
	status.deferred_frees = [];
	push_c_loop_frame(status);

	// (String `.length` is a field load on the fat nomen_string value —
	// no strlen hoisting is needed anymore.)

	// Hoisted condition temporaries: the declarations must sit before the
	// `while` (a C declaration cannot live inside the controlling expression),
	// but a temp capturing a loop-mutated variable would be FROZEN at its
	// pre-loop value — `while is_num(code_at(src, i))` never re-reads `i`
	// (infinite loop / early exit). Re-evaluatable temps therefore get a
	// bare (or null-initialized) declaration before the loop and an
	// ASSIGNMENT inside the condition's statement expression, so the value —
	// and every side effect feeding it — re-evaluates on every check.
	const reeval_allocs: DeclarationNode[] = [];
	/** The struct a temp holds by value (a slot alias holds a pointer). */
	const value_struct_of = (decl: DeclarationNode) => {
		if (!decl.type?.name || decl.type.is_ref || decl.type.is_view || decl.is_ref_binding) return;
		const name = mono_type_name(decl.type);
		return structs_named(status.structs, name).find(
			(s) => !s.is_class && !s.is_simple_type && !s.is_generic,
		);
	};
	{
		if (!status.emitted_allocations) status.emitted_allocations = new Set();
		// The checker promotes the loop's hoisted condition (and update)
		// temporaries onto the while statement itself; collecting from the
		// node picks them up in dependency order.
		const allocations = collect_allocations(node, { let_values: true });
		for (const alloc of allocations) {
			if (status.emitted_allocations.has(alloc)) continue;
			status.emitted_allocations.add(alloc);
			if (is_reevaluatable(alloc)) {
				const decl = alloc as DeclarationNode;
				reeval_allocs.push(decl);
				// Bare declaration; mv shapes null-initialize so the
				// per-iteration displaced free below is a no-op on entry.
				const value_struct = value_struct_of(decl);
				if (value_struct) {
					status.code += `struct ${value_struct.name} ${decl.name}; int ${decl.name}_set = 0`;
				} else {
					build_parameter_node(new ParameterNode(decl.start, decl.name, decl.type), status);
				}
				if (decl.type?.name === "string" && !decl.type?.is_view) {
					status.code += ` = (nomen_string){0, 0}`;
				} else if (
					structs_named(status.structs, decl.type?.name).find((s) => s.is_class) ||
					status.traits.find((t) => t.name === decl.type?.name)
				) {
					status.code += ` = 0`;
				}
				status.code += `;\n`;
				// Register for auto_free in the ENCLOSING scope, where the
				// declaration sits, so the LAST value of an mv temp is
				// reclaimed once after the loop. (In the loop's own scope it
				// was freed at the end of every pass without being cleared —
				// the next re-evaluation freed it again — and a loop leaving
				// through its condition leaked the final value.) A view's
				// ptr aliases its source's storage and is never registered.
				if (!decl.type?.is_view) {
					old_scoped_declarations.push(decl);
				}
			} else {
				build_node(alloc, status, true);
			}
		}
	}

	const emit_condition_reeval = (): boolean => {
		if (reeval_allocs.length === 0) return false;
		status.code += `({ `;
		for (const decl of reeval_allocs) {
			// Reclaim the displaced value before the re-store: a mv temp
			// (heap string / class / trait instance) would leak every
			// iteration otherwise. A temp that reads a field or an element
			// owns nothing: freeing it would free the owner's value.
			const carrier = is_borrow_accessor_carrier(decl) && value_struct_of(decl);
			if (carrier) {
				// The element's own copies are what a load makes, as in
				// build_auto_free.
				status.code += `if (${decl.name}_set) { `;
				emit_load_owned_copies_destroy(status, carrier, c_function_name(decl.name));
				status.code += `} ${decl.name}_set = 1; `;
			} else if (is_unowned_alias(decl, status) || is_string_borrow(decl.value)) {
				// Nothing to reclaim.
			} else if (decl.type?.name === "string" && !decl.type?.is_view) {
				status.code += `free(${c_function_name(decl.name)}.ptr); `;
			} else if (
				structs_named(status.structs, decl.type?.name).find((s) => s.is_class) ||
				status.traits.find((t) => t.name === decl.type?.name)
			) {
				status.code += `if (${decl.name}) { ${mono_type_name(decl.type!)}_destroy(${decl.name}); free(${decl.name}); } `;
			} else {
				const value_struct = value_struct_of(decl);
				if (value_struct) {
					status.code += `if (${decl.name}_set) { `;
					emit_struct_destroys(status, value_struct, c_function_name(decl.name));
					status.code += `} ${decl.name}_set = 1; `;
				}
			}
			status.code += `${c_function_name(decl.name)} = `;
			build_node(decl.value!, status);
			status.code += `; `;
		}
		return true;
	};

	// When there's an update clause (e.g. `while n <= 20; n += 1`), emit a
	// C `for` loop so that `continue` inside the body still runs the update
	// before re-checking the condition — matching the language's semantics.
	// An update whose result is an OWNED value (`mv out T` — a string from
	// `.pop()`/`to_string()`, a class instance, an owning struct) captures
	// the fresh result into a statement-expression temp and frees it in
	// place: the for-update position discards the value, and without the
	// free it leaked once per iteration (the bare-statement `_disc_N` hoist
	// cannot run here — the update must re-evaluate every iteration).
	const build_update_expr = (): void => {
		if (!node.update) return;
		if (node.update.node_type === "block") {
			status.code += `({ `;
			build_node(node.update, status);
			status.code += ` })`;
			return;
		}
		const owned = discarded_owned_result_type(node.update, status);
		if (!owned) {
			build_node(node.update, status);
			return;
		}
		const mono = mono_type_name(owned);
		const struct = structs_named(status.structs, mono).find((s) => !s.is_generic);
		const free_fn = status.audit ? "nomen_free_wrap" : "free";
		const id = (status.label_counter = (status.label_counter ?? 0) + 1);
		const tmp = `_upd_${id}`;
		status.code += `({ `;
		if (struct?.is_class) {
			status.code += `struct ${mono} *${tmp} = `;
			build_node(node.update, status);
			status.code += `; if (${tmp}) { ${mono}_destroy(${tmp}); ${free_fn}(${tmp}); }; `;
		} else if (mono === "string") {
			status.code += `nomen_string ${tmp} = `;
			build_node(node.update, status);
			status.code += `; ${free_fn}(${tmp}.ptr); `;
		} else if (struct) {
			status.code += `struct ${mono} ${tmp} = `;
			build_node(node.update, status);
			status.code += `; `;
			emit_struct_destroys(status, struct, tmp);
		}
		status.code += ` })`;
	};
	if (node.update) {
		if (is_small_counted_loop(node)) status.code += `NOMEN_UNROLL\n`;
		else if (is_variable_stride_loop(node)) status.code += `NOMEN_NO_INTERLEAVE\n`;
		status.code += `for (; `;
		const has_reeval = emit_condition_reeval();
		build_condition(node.condition, status, { is_loop: true });
		if (has_reeval) status.code += `; })`;
		status.code += `; `;
		build_update_expr();
		status.code += `) {\n`;
	} else {
		status.code += `while (`;
		const has_reeval = emit_condition_reeval();
		build_condition(node.condition, status, { is_loop: true });
		if (has_reeval) status.code += `; })`;
		status.code += `) {\n`;
	}

	(status.loop_updates ??= []).push(undefined);
	build_block_with_cursor(node, nir?.body, status);
	status.loop_updates.pop();

	build_auto_free(status);

	status.code += `}\n`;

	pop_c_loop_frame(status);
	leave_c_scope(status);
	status.scoped_declarations = old_scoped_declarations;
	status.deferred_frees = old_deferred_frees;
}
