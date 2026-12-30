import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import type IfElseNode from "../../nodes/IfElseNode.ts";
import type LetNode from "../../nodes/LetNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { apply_bounds, apply_negated_bounds, tighten_unequal } from "./flow_bounds.ts";
import get_null_check_var from "./get_null_check_var.ts";
import { forget_globals_in_condition } from "./global_facts.ts";

export interface NarrowOptions {
	/** The condition is a loop condition (re-checked each iteration). */
	is_loop?: boolean;
	/**
	 * The negation holds unconditionally on this path (an `else` body, or the
	 * code after a guard that always exits), so numeric ranges and zero
	 * equalities may be refined — see apply_negated_bounds.
	 */
	refine?: boolean;
}

/**
 * Apply every fact `condition` proves when it evaluates to `truth` onto
 * `status`: flow bounds (comparisons, zero-guards, length equalities) and
 * nullability (`x != null` / `x == null`). One walker for every place a
 * condition's outcome is known — the `if` body (true), the `else` body
 * (false), the code after an arm that always exits, a `while` body (true),
 * and the right operand of `&&` (left true) / `||` (left false).
 *
 * Shapes:
 *   - `(c)` is `c`; `!c` flips `truth`.
 *   - true `a && b` proves both; false `a || b` proves both negated (De
 *     Morgan). True `||` / false `&&` prove nothing (either side may hold).
 *   - a leaf comparison applies its bound (true) or its negation (false).
 *   - a null check narrows the path non-null on the side where it cannot be
 *     null, and marks it may-be-null on the other.
 */
export default function narrow_condition(
	condition: BaseNode,
	status: CheckStatus,
	truth: boolean,
	options: NarrowOptions = {},
) {
	if (condition.node_type === "grouped") {
		narrow_condition((condition as GroupedNode).value, status, truth, options);
		return;
	}
	if (condition.node_type === "if" && (condition as IfElseNode).short_circuit) {
		// `a && b` / `a || b` lowered to an `if` (check_operation_node).
		const iff = condition as IfElseNode;
		const is_and = iff.short_circuit === "&&";
		if (is_and === truth) {
			const arm = is_and ? iff.if_branch : iff.else_branch;
			const right = (arm?.statements[0] as LetNode | undefined)?.value;
			narrow_condition(iff.condition, status, truth, options);
			if (right) forget_globals_in_condition(right, status);
			if (right) narrow_condition(right, status, truth, options);
		}
		return;
	}
	if (condition.node_type === "op") {
		const op = condition as OperationNode;
		if (op.op === "!") {
			narrow_condition(op.right_value, status, !truth, options);
			return;
		}
		if (op.op === "&&" || op.op === "||") {
			// `&&` true / `||` false: each operand's outcome is known.
			if ((op.op === "&&") === truth) {
				narrow_condition(op.left_value, status, truth, options);
				forget_globals_in_condition(op.right_value, status);
				narrow_condition(op.right_value, status, truth, options);
				// `i != n && i <= n` says as much as the other way round.
				if (!has_call(op)) {
					for (const unequal of unequal_terms(op.left_value, truth)) {
						tighten_unequal(unequal, status);
					}
				}
			}
			return;
		}
	}

	const null_check = get_null_check_var(condition, status);
	if (null_check) {
		// `x != null` true, or `x == null` false: the path holds a value.
		const non_null = null_check.is_null_check !== truth;
		if (non_null) {
			// findLast: the innermost declaration wins (mirrors the read path).
			const decl = status.values.findLast((v) => v.name === null_check.name);
			if (decl) decl.is_null = false;
			if (status.null_paths?.has(null_check.name)) {
				status.null_paths = new Set(status.null_paths);
				status.null_paths.delete(null_check.name);
			}
		} else {
			status.null_paths = new Set(status.null_paths ?? []);
			status.null_paths.add(null_check.name);
		}
		return;
	}

	if (truth) {
		apply_bounds(condition, status, !!options.is_loop);
	} else {
		apply_negated_bounds(condition, status, !!options.refine);
	}
	forget_globals_in_condition(condition, status, condition);
}

/**
 * Snapshot every value's nullability (plus the may-be-null path set), for a
 * TRANSIENT narrowing — a short-circuit operand — that is restored after.
 */
export function snapshot_null_state(status: CheckStatus): {
	values: Map<object, boolean | undefined>;
	null_paths: Set<string> | undefined;
} {
	const values = new Map<object, boolean | undefined>();
	for (const v of status.values) values.set(v, v.is_null);
	return { values, null_paths: status.null_paths };
}

export function restore_null_state(
	status: CheckStatus,
	snap: ReturnType<typeof snapshot_null_state>,
) {
	for (const v of status.values) {
		if (snap.values.has(v)) v.is_null = snap.values.get(v);
	}
	status.null_paths = snap.null_paths;
}

/** The comparisons in `condition` that say, by its outcome, that two values differ. */
function unequal_terms(condition: BaseNode, truth: boolean): OperationNode[] {
	if (condition.node_type !== "op") return [];
	const { op, left_value, right_value } = condition as OperationNode;
	if (op === (truth ? "&&" : "||")) {
		return [...unequal_terms(left_value, truth), ...unequal_terms(right_value, truth)];
	}
	return op === (truth ? "!=" : "==") ? [condition as OperationNode] : [];
}

/** Whether `node` runs code that may change what an earlier operand compared. */
function has_call(node: BaseNode): boolean {
	return (
		node.node_type === "func_call" ||
		node.node_type === "access_func" ||
		child_nodes(node).some(has_call)
	);
}
