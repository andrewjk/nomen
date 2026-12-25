import add_error from "../add_error.ts";
import collect_allocations from "../build_common/collect_allocations.ts";
import BaseNode from "../nodes/BaseNode.ts";
import BranchNode from "../nodes/BranchNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import LetNode from "../nodes/LetNode.ts";
import SwitchNode from "../nodes/SwitchNode.ts";
import check_block_node from "./check_block_node.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import block_always_returns from "./utils/always_returns.ts";
import { merge_borrows } from "./utils/borrow_edges.ts";
import clone_status from "./utils/clone_status.ts";
import { apply_bounds, merge_path_bounds, merge_scalar_bounds } from "./utils/flow_bounds.ts";
import { merge_null_state } from "./utils/may_be_null.ts";
import {
	outer_scope_moved,
	record_loop_exit_moves,
	union_moved_variables,
} from "./utils/moved_variables.ts";
import { report_partially_ended } from "./utils/must_end.ts";
import narrow_condition from "./utils/narrow_condition.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import { bool_condition_error } from "./utils/type_name.ts";

export default function check_switch_node(switch_node: SwitchNode, status: CheckStatus) {
	status.stack.push(switch_node);

	// The enclosing scope's values length when the arm clones are taken:
	// moved names whose innermost declaration sits at or beyond this index
	// are arm-local and must not merge.
	const arms_base = status.values.length;

	let branch_statuses: CheckStatus[] = [];
	// The conditions known to be false when a later arm runs.
	let ruled_out: BaseNode[] = [];

	for (let switch_case of switch_node.cases) {
		check_node(switch_case.condition, status);
		// The case condition's parent is the switch (not a block), so
		// promote_allocations can't attach hoisted call-argument temps
		// (`const _param_N = <arg>`) — they would stay pending and leak into
		// the next checked statement, which the builders emit INSIDE the case
		// branch (after the `if` that reads them: an undeclared identifier /
		// undefined `_param_N` link error). Anchor them on the condition node
		// instead: build_switch_node builds the condition first, and its
		// top-level statement splitter hoists the emitted declarations ahead
		// of the `if`.
		if (status.allocations.length) {
			switch_case.condition.allocations ??= [];
			switch_case.condition.allocations.push(...status.allocations);
			status.allocations.length = 0;
		}
		const condition_type = type_from_value_node(switch_case.condition, status);
		const not_bool = bool_condition_error(condition_type, status.errors.length);
		if (not_bool !== undefined) {
			add_error(
				status,
				"switch_condition_not_bool",
				`Switch case condition must be a bool, not ${not_bool}`,
				switch_case.condition.start,
			);
		}

		// (A call may change what an earlier condition was about.)
		if (contains_call(switch_case.condition)) ruled_out = [];
		let case_status = clone_status(status);
		rule_out(ruled_out, case_status);
		// A switch case is effectively an `if (condition) { branch }` — apply
		// flow-sensitive bounds (e.g. `case order_len >= size` ⟹ `order_len >= size`
		// inside the branch) so constrained accesses in the branch can verify.
		apply_bounds(switch_case.condition, case_status);
		check_block_node(switch_case.branch, case_status);
		branch_statuses.push(case_status);
		ruled_out.push(switch_case.condition);
	}

	if (switch_node.else_branch) {
		let else_status = clone_status(status);
		rule_out(ruled_out, else_status);
		check_block_node(switch_node.else_branch, else_status);
		branch_statuses.push(else_status);
	}

	status.stack.pop();

	for (let [i, value] of status.values.entries()) {
		if (value.declaration === "const" && !value.is_set) {
			let set_count = branch_statuses.filter((bs) => bs.values[i]?.is_set).length;
			if (set_count === branch_statuses.length && branch_statuses.length > 0) {
				value.is_set = true;
			} else if (set_count > 0) {
				add_error(
					status,
					"const_not_fully_set",
					`Const set incompletely: ${value.name}`,
					switch_node.start,
				);
			}
		}

		if (value.declaration === "var" && !value.is_set) {
			let set_count = branch_statuses.filter((bs) => bs.values[i]?.is_set).length;
			if (set_count === branch_statuses.length && branch_statuses.length > 0) {
				value.is_set = true;
			}
		}
	}

	// Moved-variable reconciliation across the arms (same merge as if/else):
	// a name stays moved after the switch only when every arm that can fall
	// through ends with it moved (both-moved ⇒ moved); an arm that always
	// exits contributes nothing. A switch without else can skip every arm
	// (all conditions false) — that path leaves with the parent's state, so
	// the parent's own facts join the intersection.
	{
		const contributors: Array<Set<string> | undefined> = [];
		switch_node.cases.forEach((switch_case, i) => {
			if (!block_always_returns(switch_case.branch)) {
				contributors.push(outer_scope_moved(branch_statuses[i], arms_base));
			} else {
				record_loop_exit_moves(branch_statuses[i], switch_case.branch);
			}
		});
		if (switch_node.else_branch) {
			const else_bs = branch_statuses[switch_node.cases.length];
			if (else_bs && !block_always_returns(switch_node.else_branch)) {
				contributors.push(outer_scope_moved(else_bs, arms_base));
			} else if (else_bs) {
				record_loop_exit_moves(else_bs, switch_node.else_branch);
			}
		} else {
			contributors.push(status.moved_variables);
		}
		report_partially_ended(contributors, status, switch_node.start);
		if (contributors.length > 0) {
			status.moved_variables = union_moved_variables(contributors);
		}
	}

	// Bounds and path facts survive only where every arm that falls through keeps them;
	// without an else, a path skipping every arm keeps the parent's.
	{
		const arms: CheckStatus[] = [];
		switch_node.cases.forEach((switch_case, i) => {
			if (!block_always_returns(switch_case.branch)) arms.push(branch_statuses[i]);
		});
		if (switch_node.else_branch) {
			const else_bs = branch_statuses[switch_node.cases.length];
			if (else_bs && !block_always_returns(switch_node.else_branch)) arms.push(else_bs);
		} else {
			arms.push(status);
		}
		merge_borrows(status, arms);
		merge_scalar_bounds(status, arms);
		merge_path_bounds(status, arms);
		merge_null_state(status, arms);
	}

	if (!switch_node.else_branch) {
		const parent = status.stack.at(-1);
		if (parent && (parent.node_type === "declare" || parent.node_type === "assign")) {
			add_error(
				status,
				"switch_expression_case",
				"Switch expression must have a 'case _' arm",
				switch_node.start,
			);
		}
	}

	// Statement-position switch: `->` arms produce the switch's value, and a
	// switch used as a statement discards it. A void arm call is an effect,
	// not a value — no warning. `=>` arms return from the function, block
	// arms run statements, and value consumers (declare/assign/return) make
	// it an expression switch — none of those discard.
	if (switch_node.is_statement) {
		const arms: { value: BaseNode; branch: BranchNode }[] = [];
		for (const switch_case of switch_node.cases) {
			const producer = switch_case.branch.statements[0];
			if (producer?.node_type === "let") {
				arms.push({ value: (producer as LetNode).value, branch: switch_case.branch });
			}
		}
		if (switch_node.else_branch) {
			const producer = switch_node.else_branch.statements[0];
			if (producer?.node_type === "let") {
				arms.push({ value: (producer as LetNode).value, branch: switch_node.else_branch });
			}
		}
		for (const { value } of arms) {
			const arm_type = type_from_value_node(value, status);
			if (arm_type.name && arm_type.name !== "void") {
				if (!status.warnings) status.warnings = [];
				status.warnings.push({
					code: "switch_value_discarded",
					message: `Switch arm value is discarded — bind it ('var x = switch { ... }') or use a block arm`,
					start: value.start,
					line: 0,
					column: 0,
				});
			}
		}
	}

	nest_cases_with_temps(switch_node);
}

function rule_out(conditions: BaseNode[], status: CheckStatus): void {
	for (const condition of conditions) narrow_condition(condition, status, false, { refine: true });
}

function contains_call(node: BaseNode): boolean {
	if (node.node_type === "func_call" || node.node_type === "access_func") return true;
	return child_nodes(node, ["parent", "scope", "type", "resolved_function"]).some(contains_call);
}

/**
 * Cases are tested in order, so a later condition's temporaries (a call's
 * hoisted arguments, `case id(bump(ref u)) == 2`) must be built only once the
 * cases before it have failed. A statement's temporaries are all built ahead
 * of it, so such a case starts a nested switch in the `else`:
 * `switch { case a {…} case f(g()) {…} }` becomes
 * `switch { case a {…} } else { switch { case f(g()) {…} } }`.
 */
function nest_cases_with_temps(node: SwitchNode): void {
	const at = node.cases.findIndex(
		(c, i) => i > 0 && collect_allocations(c.condition, { let_values: true }).length > 0,
	);
	if (at === -1) return;
	const rest = new SwitchNode(node.cases[at].condition.start, node.cases.splice(at));
	rest.else_branch = node.else_branch;
	rest.return_type = node.return_type;
	rest.has_return = node.has_return;
	rest.is_statement = node.is_statement;
	// `->` arms make the switch a value, which the nested one hands on.
	const is_value =
		!node.is_statement && node.cases.some((c) => c.branch.statements[0]?.node_type === "let");
	node.else_branch = new BranchNode(rest.start, [is_value ? new LetNode(rest.start, rest) : rest]);
	nest_cases_with_temps(rest);
}
