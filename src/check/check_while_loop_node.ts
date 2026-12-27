import add_error from "../add_error.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import WhileLoopNode from "../nodes/WhileLoopNode.ts";
import check_block_node from "./check_block_node.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import clone_status from "./utils/clone_status.ts";
import {
	apply_negated_bounds,
	exact_paths_before_loop,
	forget_loop_assigned_bounds,
	forget_loop_changed_paths,
	keep_loop_invariant_paths,
} from "./utils/flow_bounds.ts";
import { forget_globals_in_loop } from "./utils/global_facts.ts";
import { enter_loop_borrows, settle_loop_borrows } from "./utils/loop_borrows.ts";
import { mark_nullable_assigned, mark_nulled, widen_loop_entry } from "./utils/loop_facts.ts";
import {
	check_null_entry,
	keep_reset_paths,
	keep_stored_facts,
	note_stores,
	prepare_trial,
	settle_trial,
	snapshot_facts,
} from "./utils/loop_induction.ts";
import { exit_kind, reconcile_loop_moves } from "./utils/moved_variables.ts";
import narrow_condition from "./utils/narrow_condition.ts";
import scope_loop_condition from "./utils/scope_loop_condition.ts";
import scope_loop_update from "./utils/scope_loop_update.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import { bool_condition_error } from "./utils/type_name.ts";

export default function check_while_loop_node(while_loop: WhileLoopNode, status: CheckStatus) {
	// The enclosing scope's values length when the body clone is taken:
	// moved names whose innermost declaration sits at or beyond this index
	// are body-local (a fresh local or a shadow) and must not persist.
	const body_base = status.values.length;
	// Exact field-path values on entry, for the post-loop invariant check.
	const exact_before = exact_paths_before_loop(status);
	let while_status = clone_status(status);
	while_status.loop_exit_moves = { base: body_base, broke: new Set(), continued: new Set() };
	while_status.loop_continues = [];
	while_status.loop_breaks = undefined;
	while_status.loop_stores = [];
	const borrows = enter_loop_borrows(while_status, body_base);
	const facts_before = snapshot_facts(while_status);
	widen_loop_entry(while_loop, while_status);
	const trial = prepare_trial(while_loop, facts_before, while_status);
	if (!trial) mark_nullable_assigned(while_loop, while_status);

	check_node(while_loop.condition, while_status);
	// Temps hoisted while checking the condition that promote_allocations
	// didn't attach (a method call's arguments, `a && f(i + 1)`) belong to
	// the condition: left in the status they would land on the while
	// statement and be declared ONCE before the loop, freezing an argument
	// like `start + count` at its first value.
	if (while_status.allocations.length) {
		while_loop.condition.allocations ??= [];
		while_loop.condition.allocations.push(...while_status.allocations);
		while_status.allocations.length = 0;
	}
	const condition_type = type_from_value_node(while_loop.condition, while_status);
	const not_bool = bool_condition_error(condition_type, while_status.errors.length);
	if (not_bool !== undefined) {
		add_error(
			while_status,
			"while_condition_not_bool",
			`While loop condition must be a bool, not ${not_bool}`,
			while_loop.condition.start,
		);
	}

	// Narrow the body by the condition holding: null checks (`while thing
	// != null`, each `&&` conjunct, `!` negations) and flow-sensitive bounds
	// (`while j < list.length`).
	narrow_condition(while_loop.condition, while_status, true, { is_loop: true });

	check_block_node(while_loop, while_status);

	if (while_loop.update) {
		check_node(while_loop.update, while_status);
		while_loop.update = scope_loop_update(while_loop.update, while_status);
	}
	note_stores(trial, while_status, status);
	settle_trial(trial, while_status);
	check_null_entry(trial, while_status, status);

	// The body may have executed before the post-loop code, so invalidations
	// performed in it persist into the enclosing scope.
	const falls_through = exit_kind(while_loop) === undefined;
	settle_loop_borrows(borrows, while_status, status, falls_through);

	// Moved-variable reconciliation: a move inside the body survives the
	// loop — the body may run before the post-loop code, so a name still
	// moved at the body's end joins the enclosing scope's moved set (a use
	// after the loop is rejected unless the body re-initializes it on the
	// iterations that run). A body-local re-initialization cannot un-move a
	// name the parent had moved (zero iterations leave it moved), so this is
	// a one-way union, never a copy-back — and body-local declarations
	// (shadows or fresh locals) never persist their moves.
	reconcile_loop_moves(status, while_status, while_loop, body_base);

	// Variables the body (or update) assigns may hold any iteration's value
	// after the loop.
	forget_loop_assigned_bounds(while_loop, status, while_loop.condition);
	forget_loop_changed_paths(while_loop, status);
	forget_globals_in_loop(while_loop, status);
	mark_nulled(while_loop, while_status, status);
	keep_loop_invariant_paths(while_loop, exact_before, while_status, status);
	keep_reset_paths(trial, exact_before, status);
	keep_stored_facts(trial, status);

	// A loop that ends because its condition failed leaves the negation
	// true (e.g. `while idx >= cap` → after: idx < cap). A `break` leaves
	// while the condition still holds, so the negation is a fact only when
	// nothing in the body breaks out of THIS loop.
	if (!breaks_out(while_loop.statements)) {
		apply_negated_bounds(while_loop.condition, status);
	}

	// Last: the facts above are read off the condition as written.
	scope_loop_condition(while_loop, status);
}

/**
 * Whether a `break` in `nodes` leaves the loop they belong to: statement
 * breaks and expression ones (`x ?? break`, `y !! break`), but not a break
 * in a nested loop (it leaves that loop) or a nested function.
 */
function breaks_out(nodes: BaseNode[]): boolean {
	const stack = [...nodes];
	const seen = new Set<BaseNode>();
	while (stack.length) {
		const n = stack.pop()!;
		if (seen.has(n)) continue;
		seen.add(n);
		if (n.node_type === "break") return true;
		if (n.node_type === "for" || n.node_type === "while" || n.node_type === "func") continue;
		stack.push(...child_nodes(n));
	}
	return false;
}
