import add_error from "../add_error.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import IfElseNode from "../nodes/IfElseNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import check_block_node from "./check_block_node.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import block_always_returns from "./utils/always_returns.ts";
import clone_status from "./utils/clone_status.ts";
import evaluate_const_condition from "./utils/evaluate_const_condition.ts";
import {
	apply_negated_bounds,
	intersect_strs,
	merge_path_bounds,
	union_max,
	union_min,
} from "./utils/flow_bounds.ts";
import {
	outer_scope_moved,
	record_loop_exit_moves,
	union_moved_variables,
} from "./utils/moved_variables.ts";
import narrow_condition from "./utils/narrow_condition.ts";
import { find_result_enum, result_display_name } from "./utils/result_display.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import type_name, { bool_condition_error } from "./utils/type_name.ts";

export default function check_if_else_node(if_else: IfElseNode, status: CheckStatus) {
	// A per-instantiation representation constant guards this if
	// (`if T_NEEDS_STRDUP { … } else { … }` in generic core bodies): the
	// concrete value is only known at monomorphization, which folds away the
	// dead arm. Neither branch can type-check generically (the string arm
	// touches representation fields), so both are skipped here.
	if (is_unchecked_constant_condition(if_else.condition, status)) {
		return;
	}

	if (if_else.early_exit_binding !== undefined) {
		const decl = status.values.findLast((v) => v.name === if_else.early_exit_binding);
		const t = decl?.type;
		const nullable = t ? (t.is_array ? !!t.is_nullable_array : !!t.is_nullable) : true;
		if (t && !nullable) {
			const display = result_display_name(t.name, status) ?? type_name(t);
			const hint = find_result_enum(t.name, status) ? " (use '!!' for results)" : "";
			add_error(
				status,
				`'??' needs a nullable left — '${display}' is not nullable; the exit could never run${hint}`,
				if_else.start,
			);
			return;
		}
	}

	check_node(if_else.condition, status);
	const condition_type = type_from_value_node(if_else.condition, status);
	const not_bool = bool_condition_error(condition_type, status.errors.length);
	if (not_bool !== undefined) {
		add_error(status, `If/else condition must be a bool, not ${not_bool}`, if_else.condition.start);
	}

	status.stack.push(if_else);
	// The enclosing scope's values length when the arm clones were taken:
	// moved names whose innermost declaration sits at or beyond this index
	// are arm-local (a shadow or a fresh local) and must not merge.
	const arms_base = status.values.length;
	// The condition's pending hoisted temps belong to the statement this
	// if/else sits in (nested if-expressions: `const w = if a -> x else ->
	// if b -> y`) — they must emit before the condition, which references
	// them. The arm clones copy status.allocations, and promote_allocations
	// would then attach them inside an arm while the condition still
	// references the temp. Park for the arms; restore after both check.
	const condition_allocations = status.allocations;
	status.allocations = [];
	let if_status = clone_status(status);
	let else_status = clone_status(status);

	// Narrow each arm by the condition's outcome: the if body sees it true
	// (each `&&` conjunct, `x != null`), the else body sees it false (each
	// `||` disjunct negated, `x == null` non-null) — the negation holds
	// unconditionally inside the else body, so numeric ranges refine.
	narrow_condition(if_else.condition, if_status, true);
	narrow_condition(if_else.condition, else_status, false, { refine: true });

	if (if_else.if_branch) {
		check_block_node(if_else.if_branch, if_status);
	}
	if (if_else.else_branch) {
		check_block_node(if_else.else_branch, else_status);
	}
	status.stack.pop();

	// Restore the condition's pending temps (plus anything the arms parked
	// here): the enclosing statement's promote attaches them ahead of
	// itself, before the condition that references them.
	status.allocations = condition_allocations.concat(status.allocations);

	// Evaluate the condition at compile time if possible
	const const_cond = evaluate_const_condition(if_else.condition, status);
	const if_reachable = const_cond !== false;
	const else_reachable = const_cond !== true;
	const has_else = !!if_else.else_branch;

	// Check which branches always exit (e.g. guard clause with return)
	const if_returns = if_else.if_branch && block_always_returns(if_else.if_branch);
	const else_returns = if_else.else_branch && block_always_returns(if_else.else_branch);

	// A branch "falls through" if it's reachable AND doesn't always exit.
	// The implicit else (no else branch) always falls through.
	const if_falls_through = if_reachable && !if_returns;
	const else_falls_through = else_reachable && (!has_else || !else_returns);

	// For a no-else `if cond { ... }` where the implicit else is reachable,
	// code after the if can also be reached when cond was FALSE — so the
	// negation of cond holds for that path. Apply the negated bounds to the
	// parent directly so the post-if state carries them. This runs alongside
	// the reconciliation (which copies the if-branch's state) — both paths'
	// facts are recorded; verification succeeds if either path's bound
	// discharges the constraint. The previous code only did this for guard
	// clauses (if_returns); extending it to the no-else fall-through case is
	// what makes a clamp pattern like `if e > text.length { e = text.length }`
	// establish `e <= text.length` afterwards.
	//
	// Guard clauses (if_returns) are EXCLUDED here and handled after the
	// reconciliation loop instead: the loop's else-path copy for `var` locals
	// would otherwise clobber these bounds (assignment in an earlier clamp
	// cleared them, and the copy restores the cleared pre-if state), which is
	// exactly why a guard after a clamp used to lose its facts.
	if (!has_else && else_reachable && !if_returns) {
		apply_negated_bounds(if_else.condition, status);
	}

	for (let [i, value] of status.values.entries()) {
		// is_set reconciliation: only branches that fall through contribute to post-if state
		const contributing_sets: boolean[] = [];
		if (if_falls_through) contributing_sets.push(!!if_status.values[i].is_set);
		if (else_falls_through)
			contributing_sets.push(has_else ? !!else_status.values[i].is_set : false);

		const contributing_count = contributing_sets.length;
		const set_count = contributing_sets.filter((s) => s).length;

		if (value.declaration === "const" && !value.is_set) {
			if (contributing_count > 0 && set_count === contributing_count) {
				value.is_set = true;
			} else if (set_count > 0 && set_count < contributing_count) {
				add_error(status, `Const set incompletely: ${value.name}`, if_else.start);
			}
		}

		if (value.declaration === "var" && !value.is_set) {
			if (contributing_count > 0 && set_count === contributing_count) {
				value.is_set = true;
			}
		}

		// is_null propagation: if only one branch falls through, inherit its null state.
		// This handles guard clauses like: if thing == null { return } — after this,
		// thing is known to be non-null.
		if (if_falls_through && !else_falls_through) {
			value.is_null = if_status.values[i].is_null;
		} else if (else_falls_through && !if_falls_through) {
			value.is_null = else_status.values[i].is_null;
		}
		// If both fall through, keep original is_null (conservative)

		// Borrow invalidation: a borrow invalidated in any branch that can fall
		// through is invalidated afterwards (either path may have executed).
		if (if_falls_through && if_status.values[i]?.borrow_invalidated) {
			value.borrow_invalidated = true;
		}
		if (else_falls_through && else_status.values[i]?.borrow_invalidated) {
			value.borrow_invalidated = true;
		}

		// Bounds/range reconciliation: a `var` reassigned in any fall-through
		// branch must not keep its pre-if bounds in the parent — otherwise
		// `if c { i = 100 } arr.at(i)` would wrongly prove `i < arr.length`
		// using the stale pre-if range. The sound merge is:
		//   - ranges: union (MIN lower, MAX upper); undefined if EITHER side is
		//     undefined (i.e. the branch cleared it via reassignment).
		//   - bound exprs: intersection (only keep exprs that hold in BOTH
		//     branches); undefined if either side is undefined.
		// When only one branch falls through, copy its bounds verbatim.
		const if_v = if_status.values[i];
		const else_v = else_status.values[i];
		if (value.declaration === "var") {
			if (if_falls_through && else_falls_through && has_else) {
				value.range_lower = union_min(if_v?.range_lower, else_v?.range_lower);
				value.range_upper = union_max(if_v?.range_upper, else_v?.range_upper);
				value.upper_bound_exprs = intersect_strs(
					if_v?.upper_bound_exprs,
					else_v?.upper_bound_exprs,
				);
				value.lower_bound_exprs = intersect_strs(
					if_v?.lower_bound_exprs,
					else_v?.lower_bound_exprs,
				);
				value.upper_bound_inclusive_exprs = intersect_strs(
					if_v?.upper_bound_inclusive_exprs,
					else_v?.upper_bound_inclusive_exprs,
				);
				value.lower_bound_inclusive_exprs = intersect_strs(
					if_v?.lower_bound_inclusive_exprs,
					else_v?.lower_bound_inclusive_exprs,
				);
				value.nonzero_exprs = intersect_strs(if_v?.nonzero_exprs, else_v?.nonzero_exprs);
				value.known_length = union_known(if_v?.known_length, else_v?.known_length);
			} else if (if_falls_through) {
				value.range_lower = if_v?.range_lower;
				value.range_upper = if_v?.range_upper;
				value.upper_bound_exprs = if_v?.upper_bound_exprs?.slice();
				value.lower_bound_exprs = if_v?.lower_bound_exprs?.slice();
				value.upper_bound_inclusive_exprs = if_v?.upper_bound_inclusive_exprs?.slice();
				value.lower_bound_inclusive_exprs = if_v?.lower_bound_inclusive_exprs?.slice();
				value.nonzero_exprs = if_v?.nonzero_exprs?.slice();
				value.upper_bound_expr = if_v?.upper_bound_expr;
				value.lower_bound_expr = if_v?.lower_bound_expr;
				value.known_length = if_v?.known_length;
				value.alias_of = if_v?.alias_of;
			} else if (else_falls_through) {
				value.range_lower = else_v?.range_lower;
				value.range_upper = else_v?.range_upper;
				value.upper_bound_exprs = else_v?.upper_bound_exprs?.slice();
				value.lower_bound_exprs = else_v?.lower_bound_exprs?.slice();
				value.upper_bound_inclusive_exprs = else_v?.upper_bound_inclusive_exprs?.slice();
				value.lower_bound_inclusive_exprs = else_v?.lower_bound_inclusive_exprs?.slice();
				value.nonzero_exprs = else_v?.nonzero_exprs?.slice();
				value.upper_bound_expr = else_v?.upper_bound_expr;
				value.lower_bound_expr = else_v?.lower_bound_expr;
				value.known_length = else_v?.known_length;
				value.alias_of = else_v?.alias_of;
			}
		}
	}

	// Path facts (`b.items.length > 2`) hold after the if only where every
	// arm that falls through keeps them (the implicit else is its own arm,
	// carrying the negated condition).
	merge_path_bounds(status, [
		...(if_falls_through ? [if_status] : []),
		...(else_falls_through ? [else_status] : []),
	]);

	// May-be-null path reconciliation: a path stays "may be null" after the if
	// if ANY reachable fall-through branch has it (the branch clones start
	// from the parent's set, so untouched paths survive; this is the
	// conservative union). Guard clauses fall out naturally: for
	// `if x == null { return }`, only the else path reaches the code after,
	// and its set has `x` cleared.
	{
		const if_nn = if_status.null_paths;
		const else_nn = else_status.null_paths;
		let merged: Set<string> | undefined;
		if (if_falls_through && else_falls_through) {
			merged = new Set<string>();
			for (const p of if_nn ?? []) merged.add(p);
			for (const p of else_nn ?? []) merged.add(p);
		} else if (if_falls_through) {
			merged = if_nn ? new Set(if_nn) : undefined;
		} else if (else_falls_through) {
			merged = else_nn ? new Set(else_nn) : undefined;
		} else {
			merged = status.null_paths;
		}
		status.null_paths = merged;
	}

	// Moved-variable reconciliation (the dual of the null_paths merge): the
	// arm clones start from the parent's moved set — parent facts stay
	// visible inside each arm (a use-after-mv in a branch is caught), and at
	// merge a name stays moved only when EVERY fall-through arm ends with it
	// moved (both-moved ⇒ moved). A move on one path only stays branch-local,
	// and a re-initialization on every path un-moves in the parent (the
	// assignment deleted the name from each arm's set). Guard clauses fall
	// out naturally: for `if c { mv t = s; return }`, only the implicit-else
	// path reaches the code after, and its set is the parent's.
	{
		const contributors: Array<Set<string> | undefined> = [];
		if (if_falls_through) contributors.push(outer_scope_moved(if_status, arms_base));
		else record_loop_exit_moves(if_status, if_else.if_branch);
		if (else_falls_through) contributors.push(outer_scope_moved(else_status, arms_base));
		else record_loop_exit_moves(else_status, if_else.else_branch);
		if (contributors.length > 0) {
			status.moved_variables = union_moved_variables(contributors);
		}
	}

	// Guard-clause: an `if cond { ...always exits... }` with no else
	// means only the implicit-else path reaches code after the if, so the
	// NEGATION of cond holds unconditionally there — e.g.
	//   if i < 0 || i >= list.length { return }
	//   return list.at(i)        // now provably i >= 0 && i < list.length
	// This runs AFTER the reconciliation loop (unlike the fall-through case
	// above): the loop's else-path copy for `var` locals restores the pre-if
	// state — which an earlier clamp's assignment cleared the bounds on — so
	// applying the negation first would have it clobbered. Applying it here
	// re-seeds the bounds on top of the copied state, which is what makes the
	// natural clamp-then-guard style verify:
	//   var int s = start
	//   if s < 0 { s = 0 }
	//   if s < 0 || s > text.length { return }
	//   text.slice(s, ...)
	if (!has_else && if_returns && else_reachable) {
		narrow_condition(if_else.condition, status, false, { refine: true });
	}
	// The same with an explicit else: when exactly one arm falls through,
	// the condition's outcome on that arm holds for the code after —
	//   if n <= 0 { return } else { … }   → n > 0 afterwards
	//   if n > 0 { … } else { return }    → n > 0 afterwards
	if (has_else && if_falls_through && !else_falls_through) {
		narrow_condition(if_else.condition, status, true);
	} else if (has_else && else_falls_through && !if_falls_through) {
		narrow_condition(if_else.condition, status, false, { refine: true });
	}

	if (if_else.if_branch && !if_else.else_branch) {
		const parent = status.stack.at(-1);
		if (parent && (parent.node_type === "declare" || parent.node_type === "assign")) {
			add_error(status, "If expression must have an else branch", if_else.start);
		}
	}
}

/**
 * Merge two `known_length` flow facts: a value survives only if BOTH branches
 * agree on the same length. undefined if either side is undefined (the branch
 * re-assigned the array, or didn't establish the fact).
 */
function union_known(a: number | undefined, b: number | undefined): number | undefined {
	if (a === undefined || b === undefined) return undefined;
	return a === b ? a : undefined;
}

/**
 * True for a condition that is a per-instantiation constant marker
 * (`T_NEEDS_STRDUP` / `T_FAT`, T a type param in scope) — substituted with a
 * literal by the monomorphizer, which then folds the dead arm (see
 * fold_substituted_constant_ifs).
 */
function is_unchecked_constant_condition(cond: BaseNode | undefined, status: CheckStatus): boolean {
	if (!cond || cond.node_type !== "value") return false;
	const value = (cond as ValueNode).value;
	for (const tp of status.type_params) {
		if (
			value === `${tp}_NEEDS_STRDUP` ||
			value === `${tp}_FAT` ||
			value === `${tp}_IS_VALUE_STRUCT` ||
			value === `${tp}_IS_NUMBER` ||
			value === `${tp}_TAKES_OWNERSHIP` ||
			value === `${tp}_ENUM_OWNS` ||
			value === `${tp}_BOX_OWNS` ||
			value === `${tp}_HAS_COPY` ||
			value === `${tp}_HAS_EQ`
		)
			return true;
	}
	return false;
}
