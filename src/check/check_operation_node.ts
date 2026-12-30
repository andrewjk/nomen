import add_error from "../add_error.ts";
import { is_branch_expression } from "../build_common/branching_join.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { has_null_chain } from "../build_common/null_chain.ts";
import { is_nullable_flagged_type } from "../build_common/nullable_scalar.ts";
import { is_call_expression } from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import {
	get_built_in_type,
	is_float_type,
	is_int_type,
	is_negatable_type,
	UINT_TYPES,
} from "../built_in_types.ts";
import { is_int_literal, parse_int_literal, parse_int_literal_bigint } from "../int_literal.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import type ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import BranchNode from "../nodes/BranchNode.ts";
import CastNode from "../nodes/CastNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import clone_node from "../nodes/clone_node.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import { expression_to_source } from "../nodes/expression_to_source.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import GroupedNode from "../nodes/GroupedNode.ts";
import IfElseNode from "../nodes/IfElseNode.ts";
import LetNode from "../nodes/LetNode.ts";
import MatchNode from "../nodes/MatchNode.ts";
import NullAccessNode from "../nodes/NullAccessNode.ts";
import OperationNode, { type Operator } from "../nodes/OperationNode.ts";
import { set_resolved_function } from "../nodes/set_resolved_function.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { is_early_exit_op } from "../parse/utils/lower_early_exits.ts";
import { can_implicit_cast } from "./check_cast_node.ts";
import { is_inside_core_method } from "./check_function_call.ts";
import { monomorphize } from "./check_function_call_node.ts";
import check_if_else_node from "./check_if_else_node.ts";
import check_node from "./check_node.ts";
import { hoist_compared_chain } from "./check_null_access_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import check_type_and_value_match from "./utils/check_type_and_value_match.ts";
import { with_checked_operands } from "./utils/checked_operands.ts";
import { enum_method_name } from "./utils/enum_methods.ts";
import { find_mono_enum } from "./utils/enum_mono.ts";
import { member_case_name, shown_errors } from "./utils/error_member.ts";
import { keep_left_first } from "./utils/eval_order.ts";
import evaluate_const_condition from "./utils/evaluate_const_condition.ts";
import flatten_string_concat from "./utils/flatten_string_concat.ts";
import {
	expr_to_string,
	is_never_zero,
	restore_all_bounds,
	snapshot_all_bounds,
	substitute_constraint,
} from "./utils/flow_bounds.ts";
import fold_int_constant, {
	coercion_value,
	fits_int_type,
	is_folded_constant_expression,
} from "./utils/fold_int_constant.ts";
import {
	find_function_by_params,
	is_overloaded,
	mangled_label,
} from "./utils/function_overload.ts";
import { functions_named } from "./utils/functions_named.ts";
import { wrapped_type_arg } from "./utils/generic_arg_wrap.ts";
import { hoist_array_temp, is_owned_array_call, ungroup } from "./utils/hoist_array_temp.ts";
import hoist_struct_params from "./utils/hoist_struct_params.ts";
import is_whole_value from "./utils/is_whole_value.ts";
import { move_variable } from "./utils/moved_variables.ts";
import narrow_condition, {
	restore_null_state,
	snapshot_null_state,
} from "./utils/narrow_condition.ts";
import { is_owning_struct_type, type_owns_heap } from "./utils/ownership.ts";
import { park_allocations, restore_allocations } from "./utils/park_allocations.ts";
import proof_note from "./utils/proof_note.ts";
import { find_result_enum, result_display_name } from "./utils/result_display.ts";
import scope_lazy_value, { lazy_arm, take_allocations } from "./utils/scope_lazy_value.ts";
import { maybe_mark_borrow_to_string_operand } from "./utils/string_mutation_scan.ts";
import {
	is_move_only,
	is_move_only_variable,
	hoist_viewed_struct,
	reject_borrowed_unwrap,
	reject_borrowed_coalesce,
	take_moved_operand,
	take_moved_side,
} from "./utils/take_owned.ts";
import { clone_type, get_or_create_tuple_struct, tuple_struct_name } from "./utils/tuple_struct.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import type_name from "./utils/type_name.ts";
import value_from_value_node from "./utils/value_from_value_node.ts";

/**
 * Report an operand that may be null where the operator needs a value
 * (anything but `==`, `!=`, `??` and `!!`): a nullable chain (`a?.b + 1`)
 * or a call returning a nullable (`find(k) > 1`). A nullable local or field
 * is reported by its own read (its null state narrows, so its type alone
 * can't decide); these shapes can't narrow, so their type decides.
 */
function reject_maybe_null_operand(
	op: OperationNode,
	operand: BaseNode,
	type: Type | undefined,
	status: CheckStatus,
): boolean {
	let node = operand;
	while (node.node_type === "grouped") node = (node as GroupedNode).value;
	const is_chain = has_null_chain(node);
	const nullable = !!type && ((!!type.is_nullable && !type.is_array) || !!type.is_nullable_array);
	const joins = is_branch_expression(node);
	if (!is_chain && !(nullable && (joins || is_call_expression(node)))) return false;
	const what = is_chain ? "the chain" : joins ? `the '${node.node_type}'` : "the call";
	const name = op.op === "u-" ? "-" : op.op;
	add_error(
		status,
		"nullable_value_needs_coalesce",
		`'${name}' needs a value, but ${what} may be null --> coalesce it first with '??'`,
		operand.start,
	);
	return true;
}

/** `&&` / `||`: both operands must be values (see reject_maybe_null_operand). */
function reject_maybe_null_logic_operands(op: OperationNode, status: CheckStatus): boolean {
	return (
		reject_maybe_null_operand(
			op,
			op.left_value,
			type_from_value_node(op.left_value, status),
			status,
		) ||
		reject_maybe_null_operand(
			op,
			op.right_value,
			type_from_value_node(op.right_value, status),
			status,
		)
	);
}

/** An `if` / `match` / `switch` node: an operand holding one is a value. */
function is_flow_node(node: BaseNode | undefined): node is BaseNode {
	return node?.node_type === "if" || node?.node_type === "match" || node?.node_type === "switch";
}

export default function check_operation_node(op: OperationNode, status: CheckStatus): boolean {
	// An early-exit coalesce the post-parse lowering could not hoist ahead
	// of its statement (lower_early_exits.ts): it needs a binding of its own.
	if (is_early_exit_op(op)) {
		const exit = (op.right_value as BranchNode).statements[0]?.node_type ?? "return";
		const why = op.early_exit_refusal ? ` (${op.early_exit_refusal})` : "";
		add_error(
			status,
			"cannot_hoist_expression",
			`'${op.op} ${exit}' can't be hoisted here${why} — bind it first: 'const v = x ${op.op} ${exit}'`,
			op.start,
		);
		return false;
	}
	// An unparenthesised `if`/`match`/`switch` operand (`1 + match w { … }`)
	// is a value exactly as its parenthesised form is: group it, so the
	// backends build it as one (C has no statement in expression position).
	if (is_flow_node(op.left_value))
		op.left_value = new GroupedNode(op.left_value.start, op.left_value);
	if (is_flow_node(op.right_value))
		op.right_value = new GroupedNode(op.right_value.start, op.right_value);
	if (op.op === "!") {
		if (!check_node(op.right_value, status)) {
			return false;
		}
		const operand_type = type_from_value_node(op.right_value, status);
		if (reject_maybe_null_operand(op, op.right_value, operand_type, status)) return false;
		op.type = new Type("bool");
		return true;
	}

	// ERRORS_PLAN: postfix `!` — propagate. `expr!` must be a `Result<T, E>`
	// value; on the fail case the ENCLOSING function returns the error, so
	// that function must itself be `!`-declared with the same error enum
	// (error-set widening is composition machinery, staged). The ok case
	// yields T into the enclosing expression.
	if (op.op === "p!") {
		op.left_value = op.right_value = take_moved_operand(op.left_value, status);
		if (!check_node(op.left_value, status)) {
			return false;
		}
		const left_type = type_from_value_node(op.left_value, status);
		const result_enum = find_mono_enum(left_type.name, status);
		const ok_case = result_enum?.cases.find((c) => c.name === "ok");
		const fail_case = result_enum?.cases.find((c) => c.name === "fail");
		const left_is_result_like =
			result_enum?.template_name === "Result" || result_enum?.template_name === "UnitResult";
		if (!left_is_result_like || !fail_case?.params[0]) {
			add_error(
				status,
				"propagate_not_result",
				`'!' propagates a 'T ! E' result — '${left_type.name || "value"}' is not a result type`,
				op.start,
			);
			return false;
		}
		const ok_type = ok_case?.params[0]?.type;
		const owned = is_move_only(ok_type, status) ? ok_type : fail_case.params[0].type;
		reject_borrowed_unwrap(op.left_value, owned, status);
		// A value-less result (`UnitResult`, the `out ! E` type): `close()!`
		// propagates and yields nothing, in any fallible function — the
		// failure becomes the enclosing result's `fail`, whatever its ok type.
		let enclosing: FunctionNode | null = null;
		for (let i = status.stack.length - 1; i >= 0; i--) {
			if (status.stack[i].node_type === "func") {
				enclosing = status.stack[i] as FunctionNode;
				break;
			}
		}
		if (!enclosing?.returns_result) {
			add_error(
				status,
				"propagate_needs_result_return",
				`'!' propagates to the caller — the enclosing function must declare a '!' result type`,
				op.start,
			);
			return false;
		}
		const enclosing_enum = status.enums.findLast((e) => e.name === enclosing.return_type.name);
		const enclosing_fail = enclosing_enum?.cases.find((c) => c.name === "fail");
		const enclosing_is_result_like =
			enclosing_enum?.template_name === "Result" || enclosing_enum?.template_name === "UnitResult";
		if (enclosing_fail && enclosing_is_result_like) {
			const declared_err = enclosing_fail.params[0].type;
			const operand_err = fail_case.params[0].type;
			if (mono_type_name(operand_err) !== mono_type_name(declared_err)) {
				// Composition widening: the operand's error enum must be one
				// of the enclosing set's members — the fail value wraps
				// through that member's origin tag (stamped for the
				// backends). Exact matches above ride the plain move/copy.
				const members = enclosing.result_error_types ?? [];
				const member =
					members.length > 1
						? members.find((m) => mono_type_name(m) === mono_type_name(operand_err))
						: undefined;
				const declared_enum = status.enums.findLast((e) => e.name === declared_err.name);
				const member_case = member
					? declared_enum?.cases.find((c) => c.name === member_case_name(member, status))
					: undefined;
				if (member && declared_enum && member_case?.params[0]) {
					op.propagate_into = {
						mono: declared_enum.name,
						case: member_case.name,
						field: member_case.params[0].name,
						outer_mono: enclosing_enum.name,
						outer_field: enclosing_fail.params[0].name,
					};
				} else if (widen_error_set(op, operand_err, declared_err, status)) {
					op.propagate_set!.outer_mono = enclosing_enum.name;
					op.propagate_set!.outer_field = enclosing_fail.params[0].name;
				} else {
					const shown = (members.length ? members : [declared_err])
						.map((m) => shown_errors(m, status))
						.join(", ");
					const expected =
						members.length > 1 ? `one of the set's error enums (${shown})` : `'${shown}'`;
					add_error(
						status,
						"propagate_error_mismatch",
						`'!' propagates '${shown_errors(operand_err, status)}' but the enclosing function expects ${expected}`,
						op.start,
					);
					return false;
				}
			}
		}
		const propagated = new Type(
			ok_case?.params[0]?.type.name ?? "void",
			ok_case?.params[0]?.type.is_static,
			ok_case?.params[0]?.type.is_array,
			ok_case?.params[0]?.type.length,
		);
		propagated.type_args = ok_case?.params[0]?.type.type_args;
		propagated.is_ref = ok_case?.params[0]?.type.is_ref;
		propagated.is_nullable = ok_case?.params[0]?.type.is_nullable;
		op.type = propagated;
		op.coalesce_ok_field = ok_case?.params[0]?.name;
		op.propagate_fail_field = fail_case.params[0].name;
		return true;
	}

	// Unary minus on a variable/access/call (integer literals fold their sign
	// into one token, so this is only the non-literal path). The result type is
	// the operand's type; ints/floats negate to themselves.
	if (op.op === "u-") {
		if (!check_node(op.right_value, status)) {
			return false;
		}
		op.type = type_from_value_node(op.right_value, status);
		if (reject_maybe_null_operand(op, op.right_value, op.type, status)) return false;
		const t = op.type.name;
		if (!is_negatable_type(t)) {
			add_error(status, "cannot_negate_type", `Cannot negate type ${t}`, op.start);
			return false;
		}
		return true;
	}

	// `a && f(g(x))`: the checker hoists a call argument into a temp ahead
	// of the whole statement, which would run it even when `a` is false.
	// Lowered to an `if` expression, the right operand's temps live in its
	// arm and run only when it does.
	if ((op.op === "&&" || op.op === "||") && hoists_call_args(op.right_value)) {
		const iff = short_circuit_if(op);
		replace_node(op, iff);
		check_if_else_node(op as unknown as IfElseNode, status);
		return true;
	}

	// So would a variable the fallback hands over (`!! mv d`): it moves only
	// when the fallback runs.
	// `r !! fallback()`: the fallback's call (and any argument the checker
	// hoists out of it, or the wrapper ctor around an array/nullable
	// success) would be built ahead of the statement and run even when `r`
	// is ok. Lowered to `try r catch { case _ -> fallback() }`, the
	// fallback lives in its arm and runs only on the fail path.
	if (op.op === "!!" && !op.unchecked_ok) {
		op.left_value = take_moved_operand(op.left_value, status);
	}
	const lazy_fallback =
		contains_call(op.right_value) || is_move_only_variable(op.right_value, status);
	if (op.op === "!!" && !op.unchecked_ok && lazy_fallback) {
		const arm = new BranchNode(op.right_value.start);
		arm.statements.push(new LetNode(op.right_value.start, op.right_value));
		const lowered = new MatchNode(op.start, op.left_value);
		lowered.from_try = true;
		lowered.from_coalesce = true;
		lowered.else_branch = arm;
		replace_node(op, lowered);
		const errors_before = status.errors.length;
		check_node(op, status);
		// The fallback arm's type mismatch, in the operator's words.
		for (const error of status.errors.slice(errors_before)) {
			const m = error.message.match(/^Type mismatch in return: (.+) \(expected (.+)\)$/);
			if (m) {
				error.message = `the '!!' fallback must be the result's success type ('${m[2]}') — got '${m[1]}'`;
			}
		}
		return !(op as unknown as MatchNode).coalesce_failed;
	}

	if (op.op === ("&&" as const)) {
		if (!check_node(op.left_value, status)) return false;

		// Short-circuit: when the right operand is evaluated, the left
		// operand was TRUE, so its facts — null checks (`thing != null &&
		// thing.x`) and bounds (`i < x_end && xs.at(i) == ys.at(j)`) — hold
		// for the right operand's check. Transient: they don't hold after the
		// whole expression, so the flow bounds and null state are restored.
		const saved_bounds = snapshot_all_bounds(status);
		const saved_null = snapshot_null_state(status);
		narrow_condition(op.left_value, status, true);
		const [right_ok, temps_at] = check_right_operand(op, status);
		restore_all_bounds(status, saved_bounds);
		restore_null_state(status, saved_null);
		if (!right_ok) return false;
		if (reject_maybe_null_logic_operands(op, status)) return false;

		op.type = new Type("bool");
		scope_right_operand(op, temps_at, status);
		return true;
	}

	if (op.op === ("||" as const)) {
		if (!check_node(op.left_value, status)) return false;

		// Short-circuit bounds: when the right operand of `||` is evaluated,
		// the left operand was FALSE, so its NEGATION holds (De Morgan per
		// comparison — see apply_negated_bounds). Transient, like the `&&`
		// case: restored after the right operand's check.
		const saved_bounds = snapshot_all_bounds(status);
		const saved_null = snapshot_null_state(status);
		narrow_condition(op.left_value, status, false, { refine: true });
		const [right_ok, temps_at] = check_right_operand(op, status);
		restore_all_bounds(status, saved_bounds);
		restore_null_state(status, saved_null);
		if (!right_ok) return false;
		if (reject_maybe_null_logic_operands(op, status)) return false;

		op.type = new Type("bool");
		scope_right_operand(op, temps_at, status);
		return true;
	}

	const is_equality = op.op === "==" || op.op === "!=";
	const is_null_coalesce = op.op === "??";
	const old_allow_null = status.allow_null_value;
	// `!!` joins the allow-null set: a nullable left read must reach the
	// `!!` arm below so its own diagnostic (with the `??` hint) fires —
	// without it, the bare read rejects first ("Variable 'x' may be null")
	// and the operator never explains itself.
	if (is_equality || is_null_coalesce || op.op === "!!") {
		status.allow_null_value = true;
	}
	if (is_null_coalesce) op.left_value = take_moved_side(op.left_value, !!op.moves_left, status);

	// Tuple concatenation under a tuple-typed context (`var [int, string, int]
	// t = [1, "a"] + [2]`): the operands compose their own shapes — the left
	// is checked free of the expected type, and the expected type's TAIL (the
	// elements after the left's arity) becomes the right operand's
	// expectation, so a bare `[2]` infers a 1-tuple there.
	const concat_tuple_context = op.op === "+" && !!status.expected_type?.tuple_types?.length;
	const concat_expected = concat_tuple_context ? status.expected_type : undefined;
	if (concat_tuple_context) {
		const saved = status.expected_type;
		status.expected_type = undefined;
		const left_ok = check_node(op.left_value, status);
		status.expected_type = saved;
		if (!left_ok) {
			status.allow_null_value = old_allow_null;
			return false;
		}
	} else if (!check_node(op.left_value, status)) {
		status.allow_null_value = old_allow_null;
		return false;
	}

	// ERRORS_PLAN (`??` corner): `y.v ?? fb` — a field access whose BASE is a
	// flagged nullable (a `T?` struct/scalar local or param) types as the
	// FIELD type, so the coalesce would test the raw field bytes and hand
	// back garbage when the base is null (the base's own `_has` flag never
	// consulted; audit receipt: `var y = val_of(0); y.v ?? 0` on aarch64
	// prints field garbage, and the C build emits the struct value as the
	// condition). Rewrite the operand to the chain spelling's node shape
	// (`y?.v`) so both backends lower it through the chain `??` path — the
	// exact lowering the explicit spelling gets. Only pure field reads
	// rewrite (a call base would be re-read by the chain's hop tests; the
	// `?.` spelling hoists those into a temp instead, so spell those as
	// chains).
	if (is_null_coalesce) {
		rewrite_flagged_nullable_field_coalesce(op, status);
	}

	let left_type = type_from_value_node(op.left_value, status);

	// ERRORS_PLAN: `result !! fallback` — the result coalesce. The left must
	// be a `Result<T, E>` value (the `T ! E` mono or an explicit Result);
	// the right must be T (and becomes its expected type), and the result
	// is T. Consuming the Result discharges the checked rule by
	// construction.
	if (op.op === "!!") {
		const result_enum = find_mono_enum(left_type.name, status);
		const ok_case = result_enum?.cases.find((c) => c.name === "ok");
		// The lowered `!! return` unwrap over a non-result: its guard match
		// already reported the coalesce's diagnostic. Type the binding as the
		// left (no cascade of unknown-value errors downstream).
		if (op.unchecked_ok && (result_enum?.template_name !== "Result" || !ok_case?.params[0])) {
			op.type = clone_type(left_type);
			op.type.is_nullable = false;
			status.allow_null_value = old_allow_null;
			return true;
		}
		if (result_enum?.template_name === "UnitResult") {
			// `out ! E` results have no success VALUE — there is nothing to
			// coalesce or fall back to.
			add_error(
				status,
				"unit_result_no_success",
				`a '!' unit result has no success value — discard it with 'var _ =' or propagate with '!'`,
				op.start,
			);
			status.allow_null_value = old_allow_null;
			return false;
		}
		if (result_enum?.template_name !== "Result" || !ok_case?.params[0]) {
			if (left_type.is_nullable) {
				// The sibling-operator hint: `!!` is the RESULT coalesce —
				// a nullable left wanted `??` (the review's §1.3 trap).
				add_error(
					status,
					"result_coalesce_on_nullable",
					`'!!' coalesces results — use '??' for a nullable ('${type_name(left_type)}')`,
					op.start,
				);
			} else {
				add_error(
					status,
					"result_coalesce_not_result",
					`'!!' needs a 'T ! E' result on the left — '${left_type.name || "value"}' is not a result type`,
					op.start,
				);
			}
			status.allow_null_value = old_allow_null;
			return false;
		}
		const success_type = ok_case.params[0].type;
		if (!op.unchecked_ok) reject_borrowed_unwrap(op.left_value, success_type, status);
		// A nullable or array type argument (`Channel<int?>`) instantiates the
		// generic on a wrapper struct, so the Result's success payload is the
		// wrapper: the fallback is wrapped going in (`_Wrap_int_opt(null)`)
		// and the coalesced value unwrapped coming out (`<temp>.value`).
		const unwrap_inner =
			success_type.is_array || success_type.is_nullable || success_type.is_nullable_array
				? undefined
				: wrapped_type_arg(success_type.name);
		const already_wrapped =
			op.right_value.node_type === "func_call" &&
			(op.right_value as FunctionCallNode).name === success_type.name;
		if (unwrap_inner && !already_wrapped && !op.unchecked_ok) {
			op.right_value = new FunctionCallNode(op.right_value.start, success_type.name, undefined, [
				op.right_value,
			]);
		}
		// The lowered `!! return` unwrap: the guard proved the ok case, so
		// the placeholder fallback is never checked (nor built).
		const fallback_ok = op.unchecked_ok || check_fallback();
		if (!fallback_ok) {
			status.allow_null_value = old_allow_null;
			return false;
		}
		function check_fallback(): boolean {
			const saved_expected = status.expected_type;
			status.expected_type = success_type;
			const allocations_before = status.allocations.length;
			const right_ok = check_node(op.right_value, status);
			status.expected_type = saved_expected;
			// A heap array hoisted out of the fallback (`!! [0]`, whose literal
			// becomes the wrapper ctor's `_param_N`) is built before the
			// statement, but only the fail path hands it to its owner. Keep
			// its scope-exit free: the backends clear the temp where the
			// fallback consumes it, so the ok path still reclaims it.
			for (const hoisted of status.allocations.slice(allocations_before)) {
				if (hoisted.moved_to_owner && !process.env.NOMEN_PROBE_OFF) hoisted.moved_to_owner = false;
			}
			if (!right_ok) {
				status.allow_null_value = old_allow_null;
				return false;
			}
			// A tuple fallback holding a heap array (`!! [[], 0]`) moves it
			// into the tuple, which only the fail path keeps: its temps are
			// built in a scope of their own, only when the fallback runs.
			if (
				success_type.name?.startsWith("_Tuple_") &&
				status.allocations.slice(allocations_before).some((d) => d.is_heap_array_literal)
			) {
				op.right_value = scope_lazy_value(
					op.right_value,
					take_allocations(op.right_value, allocations_before, status),
					clone_type(success_type),
				);
				return true;
			}
			// A bare numeric literal takes the success type, as it would in a
			// typed declaration: `ch.receive() !! 0` on a `uint64` result.
			const fallback_literal =
				op.right_value.node_type === "value" ? (op.right_value as ValueNode).value : undefined;
			const literal_fits =
				!!fallback_literal &&
				!success_type.is_array &&
				!success_type.is_nullable &&
				((is_int_type(success_type.name) && is_int_literal(fallback_literal)) ||
					(is_float_type(success_type.name) && /^[+-]?\d[\d_]*\.\d[\d_]*$/.test(fallback_literal)));
			const fallback_type = type_from_value_node(op.right_value, status);
			if (mono_type_name(fallback_type) !== mono_type_name(success_type) && literal_fits) {
				(op.right_value as ValueNode).type = new Type(success_type.name, true);
				return true;
			}
			if (mono_type_name(fallback_type) !== mono_type_name(success_type)) {
				add_error(
					status,
					"result_fallback_type",
					`the '!!' fallback must be the result's success type ('${success_type.name}') — got '${fallback_type.name || "value"}'`,
					op.right_value.start,
				);
				return false;
			}
			return true;
		}
		const coalesced = new Type(
			success_type.name,
			success_type.is_static,
			success_type.is_array,
			success_type.length,
		);
		coalesced.type_args = success_type.type_args;
		coalesced.is_ref = success_type.is_ref;
		coalesced.is_nullable = success_type.is_nullable;
		op.type = coalesced;
		op.coalesce_ok_field = ok_case.params[0].name;
		// The lowered `!! return` unwrap reads its hidden result binding's ok
		// payload once, as the binding's last use: an owning payload (an mv
		// struct, a List…) moves out, or the binding and the unwrapped value
		// would both free it. A string payload is dup'd by the backends instead.
		if (
			op.unchecked_ok &&
			op.left_value.node_type === "value" &&
			success_type.name !== "string" &&
			type_owns_heap(success_type, status)
		) {
			(op.left_value as ValueNode).is_moved = true;
			move_variable((op.left_value as ValueNode).value, status);
		}
		status.allow_null_value = old_allow_null;
		if (unwrap_inner) {
			unwrap_coalesce(op, unwrap_inner, status);
		}
		return true;
	}

	const old_expected_type = status.expected_type;
	// Tuple concatenation: the right operand keeps its own shape — a tuple
	// literal RHS must infer its own element types, not be validated against
	// the left tuple's shape (`[1, "a"] + [2, true]` widens, not mismatches).
	// Under the tuple context above, the expected elements after the left's
	// arity are the right operand's expectation.
	// `xs * n` repeats an array: the count is an int.
	// A shift count (`x << n`) types itself: it may be any integer type.
	const is_shift = op.op === "<<" || op.op === ">>";
	let right_expected: Type | undefined =
		left_type.is_array && op.op === "*" ? new Type("int") : is_shift ? undefined : left_type;
	const left_elems = op.op === "+" ? tuple_element_types(left_type, status) : undefined;
	if (left_elems) {
		right_expected = undefined;
		if (concat_expected) {
			const tail = concat_expected.tuple_types!.slice(left_elems.length);
			if (tail.length) {
				right_expected = new Type("tuple");
				right_expected.tuple_types = tail;
			}
		}
	}
	status.expected_type = right_expected;
	const hoisted_before_right = status.allocations.length;
	if (is_null_coalesce) op.right_value = take_moved_side(op.right_value, false, status);
	const right_result = check_node(op.right_value, status);
	status.expected_type = old_expected_type;
	status.allow_null_value = old_allow_null;
	if (!right_result) {
		return false;
	}
	// (`??` runs the right side only when the left is null.)
	if (op.op !== "??") {
		op.left_value = keep_left_first(
			op.left_value,
			left_type,
			op.right_value,
			hoisted_before_right,
			status,
		);
	}

	if (is_equality && is_null_literal(op)) {
		op.left_value = hoist_compared_chain(op.left_value, status);
		op.right_value = hoist_compared_chain(op.right_value, status);
		left_type = type_from_value_node(op.left_value, status);
		op.left_value = hoist_viewed_struct(op.left_value, left_type, status);
		op.right_value = hoist_viewed_struct(
			op.right_value,
			type_from_value_node(op.right_value, status),
			status,
		);
	}

	const right_type = type_from_value_node(op.right_value, status);
	if (gives_nothing(op.left_value)) {
		check_type_and_value_match(
			right_type,
			new Type(""),
			"?",
			status,
			op.left_value.start,
			"operation",
		);
		return false;
	}
	// The fallback's temporaries are built only when it runs. (An array or a
	// view fallback is borrowed past the operator, so its temps must outlive it.)
	if (op.op === "??" && !right_type.is_array && !right_type.is_view) {
		op.right_value = scope_lazy_value(
			op.right_value,
			take_allocations(op.right_value, hoisted_before_right, status),
			clone_type(right_type),
		);
	}

	// An int literal on the left adapts to a sized int on the right, as one
	// on the right already does (`3 * x` with `x` an `int64` is `int64`, like
	// `x * 3`). The literal is range-checked against that type. So does a
	// constant expression of literals (`(1 << 40) & x`). Not for a shift: its
	// result takes the left operand's own type, whatever the count's. A
	// constant expression that does not fit stays an `int` (like a right
	// operand's, see coercion_value).
	const left_constant = is_folded_constant_expression(op.left_value, status)
		? fold_int_constant(op.left_value, status)
		: undefined;
	const left_literal =
		op.left_value.node_type === "value" &&
		!Number.isNaN(parse_int_literal((op.left_value as ValueNode).value))
			? (op.left_value as ValueNode).value
			: left_constant !== undefined && fits_int_type(left_constant, right_type.name)
				? left_constant.toString()
				: undefined;
	if (
		!is_shift &&
		left_literal !== undefined &&
		left_type.name === "int" &&
		right_type.name !== "int" &&
		is_int_type(right_type.name) &&
		!right_type.is_array &&
		!right_type.is_nullable &&
		!right_type.is_ref
	) {
		check_type_and_value_match(
			right_type,
			left_type,
			left_literal,
			status,
			op.left_value.start,
			"operation",
		);
		left_type = clone_type(right_type);
	}

	if (!is_equality && !is_null_coalesce) {
		if (
			reject_maybe_null_operand(op, op.left_value, left_type, status) ||
			reject_maybe_null_operand(op, op.right_value, right_type, status)
		) {
			return false;
		}
	}

	// Tuple concatenation: `t1 + t2` builds a fresh tuple whose elements are
	// t1's followed by t2's (`[1, "a"] + [2, true]` is `[1, "a", 2, true]`, a
	// `[int, string, int, bool]`). Rewritten into the generated tuple struct
	// constructor over field reads, so construction, ownership, and codegen
	// reuse the ordinary tuple-literal pipeline unchanged.
	if (op.op === "+" && left_elems) {
		const right_elems = tuple_element_types(right_type, status);
		if (right_elems) {
			return rewrite_tuple_concat(op, left_elems, right_elems, status);
		}
	}

	// `xs ?? fallback` on a nullable heap array (`Array<int>?`).
	if (op.op === "??" && left_type.is_nullable_array) {
		return check_null_array_coalesce(op, left_type, right_type, hoisted_before_right, status);
	}

	// `xs == null` / `xs != null` on a nullable heap array (`Array<int>?`):
	// a null-pointer test (the array is a `struct Array_<T>*`).
	if (
		(op.op === "==" || op.op === "!=") &&
		((left_type.is_nullable_array && right_type.name === "null") ||
			(right_type.is_nullable_array && left_type.name === "null"))
	) {
		// `find(n) != null` makes an array just to test it: name it, so it is freed.
		if (is_owned_array_call(op.left_value)) {
			op.left_value = hoist_array_temp(op.left_value, left_type, status);
		} else if (is_owned_array_call(op.right_value)) {
			op.right_value = hoist_array_temp(op.right_value, right_type, status);
		}
		op.type = new Type("bool");
		op.null_array_compare = true;
		return true;
	}

	// `xs + ys` / `xs * n` on arrays: the library `Array.add` / `Array.mul`
	// as an ordinary method call on heap operands (a fresh, owning result).
	if (left_type.is_array && (op.op === "+" || op.op === "*")) {
		return rewrite_array_operator(op, left_type, right_type, status);
	}

	// Ordering on a struct with `#op_cmp`: `a < b` is `a.cmp(b) < 0`.
	if (op.op === "<" || op.op === "<=" || op.op === ">" || op.op === ">=") {
		const ordered = rewrite_ordering_operator(op, left_type, right_type, status);
		if (ordered !== undefined) return ordered;
	}

	// Check for custom operator on struct (including arrays, which use the Array struct)
	const custom_op = find_custom_operator(op, left_type, right_type, status);
	if (custom_op) {
		const func = custom_op.func;
		const returned = func.return_type;
		if (
			!left_type.is_array &&
			!returned.is_array &&
			!returned.is_nullable &&
			returned.name !== "string" &&
			type_owns_heap(returned, status)
		) {
			return rewrite_owning_operator(op, func.name, status);
		}
		// For array types, preserve the element type in the result
		if (left_type.is_array && func.return_type.name === "Array") {
			op.type = new Type(left_type.name);
			op.type.is_array = true;
		} else {
			op.type = func.return_type;
		}
		// A string-valued operator (String's `+`/`*`, or any user operator
		// returning string) is a CALL result — the backends hand every string
		// return a FRESH heap buffer (C strdup's it; aarch64 normalizes at
		// the call/return boundary). `func.return_type` is a SHARED signature
		// Type, and its `is_static` can be inherited from the callee body's
		// literals — carrying it made ownership decisions order-dependent (a
		// concat initializer that read `static` lost its scope-exit free
		// depending on what else had been checked). Clone with the static bit
		// cleared.
		if (op.type.name === "string") {
			const operator_result = new Type(op.type.name, false, op.type.is_array, op.type.length);
			operator_result.type_args = op.type.type_args;
			operator_result.is_ref = op.type.is_ref;
			op.type = operator_result;
		}
		const struct_name =
			custom_op.mono_struct_name || (left_type.is_array ? "Array" : left_type.name);
		const func_name = operator_to_func_name(op.op) || func.name;
		const struct_node = structs_named(status.structs, struct_name).at(0);
		op.operator_func = {
			struct_name,
			func_name: func.name,
			mangled_name:
				struct_node && is_overloaded(struct_node, func_name)
					? mangled_label(func, struct_name)
					: undefined,
			invert: custom_op.invert,
		};
		hoist_owning_operator_operands(op, status);

		// USER-DECLARED OPERATOR CONTRACTS: a constraint on the operator
		// function's parameter (`#op_mod = (self, int other: other != 0, out
		// int)`) verifies at the operation site — the same machinery a call
		// site runs for `fn = (int i: i < self.length)`. Previously the
		// constraint was silently ignored at `a % b` shapes. Provable-only:
		// an unverifiable argument is the author's documented precondition.
		// The declared constraint still does its main work INSIDE the body:
		// its facts apply_bounds onto the parameter, discharging the body's
		// own operator obligations (`#op_div = (self, Vec2 other: other.x !=
		// 0, …)` makes `self.x / other.x` verify).
		verify_operator_param_constraint(func, op, left_type, right_type, status, false);

		// String concat is a read-only consumer of both operands (it copies
		// them into a fresh buffer), so a borrow-position `to_string()` operand
		// needs no owned copy (STRING_PLAN tranche 3). No mutation scan is
		// required here — concat never writes through its operands.
		if (op.op === "+" && op.type.name === "string") {
			maybe_mark_borrow_to_string_operand(op.left_value, status);
			maybe_mark_borrow_to_string_operand(op.right_value, status);
			flatten_string_concat(op, status);
		}

		return true;
	}

	// A string has `+` and `*` (String's operators, found above) and the
	// comparisons; arithmetic and bitwise operators have no lowering for it
	// (the backends would emit them on the fat string struct).
	if (
		left_type.name === "string" &&
		!left_type.is_array &&
		["-", "/", "%", "&", "|", "^", "<<", ">>"].includes(op.op as string)
	) {
		add_error(
			status,
			"no_operator_for_string",
			`No operator ${op.op as string} defined for type string`,
			op.start,
		);
		return false;
	}

	// If left operand is a non-simple struct and no custom operator was found, it's an error
	// But ref and nullable types can use == and != (comparing pointers or checking null)
	const struct_name = left_type.is_array ? "Array" : left_type.name;
	if (
		structs_named(status.structs, struct_name).find((s) => !s.is_simple_type) &&
		!(left_type.is_ref || left_type.is_nullable || left_type.is_nullable_array)
	) {
		const ordering = op.op === "<" || op.op === "<=" || op.op === ">" || op.op === ">=";
		add_error(
			status,
			"no_operator_for_type",
			`No operator ${op.op as string} defined for type ${struct_name}${
				ordering ? " — declare '#op_cmp' (a negative, zero or positive int) to order it" : ""
			}`,
			op.start,
		);
		return false;
	}

	const mixed = rewrite_mixed_sign_comparison(op, left_type, right_type, status);
	if (mixed !== undefined) return mixed;

	if (is_shift && is_int_type(left_type.name) && !left_type.is_array) {
		// A shift count may be any integer type, signed or unsigned: it is
		// taken modulo 64 (SPEC, Integer Overflow), and the result has the
		// left operand's type.
		if (
			!is_int_type(right_type.name) &&
			(get_built_in_type(right_type.name) ||
				structs_named(status.structs, right_type.name).length > 0 ||
				right_type.is_array)
		) {
			add_error(
				status,
				"shift_count_not_integer",
				`A shift count must be an integer — got ${type_name(right_type)}`,
				op.right_value.start,
			);
			return false;
		}
		mask_shift_count(op, left_type, right_type);
	} else {
		check_type_and_value_match(
			left_type,
			right_type,
			coercion_value(op.right_value, status, left_type),
			status,
			op.right_value.start,
			"operation",
		);
	}

	// BUILT-IN SCALAR OPERATOR CONTRACTS: a simple (built-in) type's operator
	// function declaration carries the contract for the native operator
	// (`int`'s `#op_div = (self, int divisor: divisor != 0, out int)` in the
	// System library). find_custom_operator never dispatches simple types —
	// the backends lower scalar arithmetic natively, so the declaration's
	// body is never called by the operator — but its parameter contract is
	// verified here, STRICTLY: the language's own types have total contracts
	// (user operator functions are checked only when provable). This is the
	// same machinery, not a per-operator rule: any contract declared on a
	// built-in type's operator function applies.
	const left_is_simple =
		!left_type.is_array &&
		!left_type.is_ref &&
		!left_type.is_nullable &&
		get_built_in_type(left_type.name)?.kind !== "string"
			? structs_named(status.structs, left_type.name).find((s) => s.is_simple_type)
			: undefined;
	if (left_is_simple) {
		const op_func_name = operator_to_func_name(op.op);
		const builtin_decl = op_func_name
			? left_is_simple.functions.find((f) => f.name === op_func_name)
			: undefined;
		if (builtin_decl?.params.some((p) => !p.is_self_param && p.constraint)) {
			verify_operator_param_constraint(builtin_decl, op, left_type, right_type, status, true);
		}
	}

	// `==` / `!=` on an enum with payloads compares the payloads too: route
	// it to the enum's derived (or own) `eq` / `ne` (utils/enum_methods.ts).
	if (
		(op.op === "==" || op.op === "!=") &&
		left_type.name &&
		!left_type.is_array &&
		!left_type.is_nullable &&
		status.enums.some((e) => e.name === left_type.name)
	) {
		const fname = enum_method_name(left_type.name, op.op === "==" ? "eq" : "ne");
		if (functions_named(status, fname).length > 0) {
			const call = new FunctionCallNode(op.start, fname, undefined, [
				op.left_value,
				op.right_value,
			]);
			replace_node(op, call);
			return check_node(op, status);
		}
	}

	// `==`/`!=` on type-parameter-typed operands inside a generic body (e.g.
	// `load_T(idx) == key` in `Map<TK, TV>`). The concrete type isn't known
	// until monomorphization, so we can't resolve the custom operator now.
	// Mark it deferred — the build backends resolve it against the concrete
	// type (custom `eq`/`ne` call if the struct defines one, else builtin).
	if ((op.op === "==" || op.op === "!=") && left_type.name) {
		const left_is_unresolved = !structs_named(status.structs, left_type.name).at(0);
		if (left_is_unresolved) {
			op.operator_func = {
				struct_name: left_type.name,
				func_name: op.op === "==" ? "eq" : "ne",
				deferred: true,
			};
		}
	}

	// HACK: this needs to come from operator funcs for each operator and type combination
	switch (op.op) {
		case "+":
		case "-":
		case "*":
		case "/":
		case "%":
		case "<<":
		case ">>":
		case "&":
		case "|":
		case "^": {
			op.type = left_type;
			// `i + 1` with `ref int i` is a fresh int, not a reference: a
			// `ref` on the shared operand type made a hoisted temp of it a
			// pointer (`long *_param_0 = &(*i + 1L)` on C).
			if (left_type?.is_ref) {
				op.type = clone_type(left_type);
				op.type.is_ref = false;
			}
			// A string concat/repeat (`"a" + b`, `s * n`) allocates a FRESH
			// heap buffer — never static storage. The shared left_type above
			// would carry a literal operand's `is_static` (and later checks
			// mutate that SHARED Type instance), making ownership decisions
			// order-dependent: a concat initializer that inherited `static`
			// from a literal lost its scope-exit free (a leak) when nothing
			// later cleared the flag. Clone instead of mutating the operand's
			// type, and clear the static bit.
			if (op.type.name === "string") {
				const concat_type = new Type(op.type.name, false, op.type.is_array, op.type.length);
				concat_type.type_args = op.type.type_args;
				concat_type.is_ref = op.type.is_ref;
				op.type = concat_type;
			}
			break;
		}
		case "==":
		case "!=":
		case ">":
		case ">=":
		case "<":
		case "<=": {
			op.type = new Type("bool");
			break;
		}
		case "??": {
			// `??` coalesces NULL: a non-nullable left has no null to replace,
			// so the fallback is dead code — and the generic lowering tests
			// the left's raw bytes as the condition (a struct left is a C
			// compile error; a string left reads past its meaning). Every
			// accepted left carries nullness: the in-band fat zero (a
			// `string?`), the `_has` companion (scalars, inline structs,
			// simple enums/bitsets), the in-band pointer (func/class), or a
			// nullable chain (whose hop tests consume the nullness here).
			// Mirrors the `?.` rule ("needs a nullable target"); a plain
			// field read on a nullable base is rewritten to the chain shape
			// above, so it arrives here nullable too. A chain whose final
			// steps are plain `.` reads stamps the WRAPPER as the member
			// type (`mk(7)?.inner.value` types `int`), so the chain test is
			// structural, not type-driven.
			if (!left_type.is_nullable && !has_null_chain(op.left_value)) {
				// A result left is the sibling-operator trap (`x ?? 4` on a
				// `T ! E` result): point at `!!`, and render composed sets
				// readably instead of leaking the generated mono name.
				const display = result_display_name(left_type.name, status) ?? type_name(left_type);
				const hint = find_result_enum(left_type.name, status) ? " (use '!!' for results)" : "";
				add_error(
					status,
					"coalesce_not_nullable",
					`'??' needs a nullable left — '${display}' is not nullable; the fallback could never run${hint}`,
					op.start,
				);
				return false;
			}
			// A nullable CHAIN as the fallback needs the (value, flag) carrier
			// the fallback slot does not have: the coalesce would drop the
			// chain's nullness on the taken path. Spell the coalesce on the
			// chain itself (`x ?? (b?.c ?? fb)`).
			if (has_null_chain(op.right_value)) {
				add_error(
					status,
					"nullable_chain_cannot_fallback",
					`a nullable chain cannot be a '??' fallback — coalesce the chain first ('x ?? (b?.c ?? fb)')`,
					op.start,
				);
				return false;
			}
			// The result is the left's type made non-null, so the fallback
			// must not be null either: a nullable fallback would hand back an
			// unchecked null (a garbage `int`, an empty `string`). `??` groups
			// to the right, so a chain ends in its last fallback
			// (`a ?? b ?? "c"` is `a ?? (b ?? "c")`).
			if (fallback_may_be_null(op.right_value, right_type, status)) {
				add_error(
					status,
					"coalesce_fallback_nullable",
					`the '??' fallback may be null — end the chain with a non-null fallback ('a ?? b ?? default')`,
					op.right_value.start,
				);
				return false;
			}
			const result_type = new Type(
				left_type.name,
				left_type.is_static,
				left_type.is_array,
				left_type.length,
			);
			result_type.type_args = left_type.type_args;
			result_type.is_ref = left_type.is_ref;
			op.type = result_type;
			if (is_whole_value(op, status) && reject_borrowed_coalesce(op, status)) return false;
			break;
		}
		default: {
			add_error(status, "unknown_operator", `Unknown operator: ${op.op as string}`, op.start);
			return false;
		}
	}

	return true;
}

function find_custom_operator(
	op: OperationNode,
	left_type: Type,
	right_type: Type,
	status: CheckStatus,
): { func: FunctionNode; mono_struct_name?: string; invert?: boolean } | undefined {
	// `x == null` / `x != null` is a null test, never user-defined equality.
	// Routing it through `#op_eq` would type-check the `null` literal against
	// the operand type (`string.#op_eq(string other)`) and reject it, so a
	// `string?` could never be compared to null. Fall through to the built-in
	// nullable comparison instead.
	if ((op.op === "==" || op.op === "!=") && is_null_literal(op)) {
		return undefined;
	}

	// For array types, look up operators on the Array struct
	const struct_name = left_type.is_array ? "Array" : left_type.name;
	if (!struct_name) {
		return undefined;
	}

	let struct = structs_named(status.structs, struct_name).at(0);
	if (!struct) {
		return undefined;
	}
	// Natively-lowered built-in scalars (everything but `string`, whose
	// operators are real library functions) carry their operator
	// declarations as CONTRACT SIGNATURES (`int`'s `#op_div = (self, int
	// divisor: divisor != 0, …)`): the backends lower scalar arithmetic
	// natively, so an operator on such a type must never dispatch as a
	// function call. check_operation_node verifies the declaration's
	// constraint separately.
	const builtin_info = get_built_in_type(struct.name);
	if (struct.is_simple_type && builtin_info?.kind !== "string") {
		return undefined;
	}

	const func_name = operator_to_func_name(op.op);
	if (!func_name) {
		return undefined;
	}

	// For generic Array struct with arrays, monomorphize for the element type
	let mono_struct_name: string | undefined;
	if (struct.type_params.length > 0 && left_type.is_array) {
		const elem_type = new Type(left_type.name);
		const mono = monomorphize(struct, [elem_type], status);
		if (mono) {
			mono_struct_name = mono.name;
			struct = mono;
		}
	}

	let func = find_function_by_params(struct.functions, func_name, [right_type]);
	let invert = false;
	// Equality operators are duals: if the struct defines `eq` but not `ne`
	// (or vice versa), the missing one is derived as the logical negation of
	// the present one. So writing only `#op_eq` gives you both `==` and `!=`.
	if (!func && (op.op === "==" || op.op === "!=")) {
		const dual_name = op.op === "==" ? "ne" : "eq";
		const dual = find_function_by_params(struct.functions, dual_name, [right_type]);
		if (dual) {
			func = dual;
			invert = true;
		}
	}
	if (!func) {
		return undefined;
	}

	// Validate that the function has a non-self parameter matching the right operand type
	const non_self_params = func.params.filter((p) => !p.is_self_param);
	if (non_self_params.length !== 1) {
		add_error(
			status,
			"operator_parameter_count",
			`Operator function ${func_name} must take exactly one parameter (plus self)`,
			op.start,
		);
		return undefined;
	}

	const other_param = non_self_params[0];
	// For array operators, Array struct parameters accept any array type
	const param_type = other_param.type;
	if (param_type.name === "Array" && !param_type.is_array && right_type.is_array) {
		// Array struct parameter matches any array type
	} else {
		check_type_and_value_match(
			param_type,
			right_type,
			coercion_value(op.right_value, status, param_type),
			status,
			op.right_value.start,
			"param",
		);
	}

	return { func, mono_struct_name, invert };
}

/**
 * `a < b` (and `<=`, `>`, `>=`) where `a`'s struct declares `#op_cmp` — a
 * three-way compare returning a negative, zero or positive `int`. The
 * operation is rewritten in place to `a.cmp(b) < 0` and re-checked, so the
 * comparison is an ordinary method call compared with zero on every
 * backend. Returns undefined when the operands have no `#op_cmp` (the
 * caller then reports the missing operator), else the check's result.
 */
function rewrite_ordering_operator(
	op: OperationNode,
	left_type: Type,
	right_type: Type,
	status: CheckStatus,
): boolean | undefined {
	if (left_type.is_array || left_type.is_nullable || !left_type.name) return undefined;
	let struct = structs_named(status.structs, left_type.name).at(0);
	if (left_type.type_args?.length && struct?.is_generic) {
		struct = monomorphize(struct, left_type.type_args, status) ?? undefined;
	}
	// `string` is a simple type with a library `#op_cmp` (byte-wise order).
	if (!struct || (struct.is_simple_type && struct.name !== "string")) return undefined;
	const cmp = find_function_by_params(struct.functions, "cmp", [right_type]);
	if (!cmp) return undefined;
	if (cmp.return_type.name !== "int") {
		add_error(
			status,
			"op_cmp_return_int",
			`'#op_cmp' must return int (negative, zero or positive) — '${struct.name}.#op_cmp' returns ${type_name(cmp.return_type) || "nothing"}`,
			op.start,
		);
		return false;
	}
	const call = new AccessFunctionCallNode(op.start, "cmp", undefined, [op.right_value]);
	const operands = [op.left_value, op.right_value];
	op.left_value = new AccessNode(op.left_value.start, op.left_value, call);
	op.right_value = new ValueNode(op.start, "0");
	return with_checked_operands(operands, () => check_operation_node(op, status));
}

/**
 * `a + b` whose result owns memory (a `BigInt`) is the method call
 * `a.add(b)`: a call's result and operands are named, freed and moved in every
 * position one can appear. The node becomes the call in place.
 */
function rewrite_owning_operator(op: OperationNode, method: string, status: CheckStatus): boolean {
	const bare = (node: BaseNode): BaseNode =>
		node.node_type === "grouped" ? bare((node as GroupedNode).value) : node;
	const call = new AccessFunctionCallNode(op.start, method, undefined, [bare(op.right_value)]);
	const access = new AccessNode(op.start, bare(op.left_value), call);
	const operands = [op.left_value, op.right_value];
	for (const key of Object.keys(op)) delete (op as unknown as Record<string, unknown>)[key];
	Object.assign(op, access);
	Object.setPrototypeOf(op, Object.getPrototypeOf(access));
	return with_checked_operands(operands, () => check_node(op, status));
}

/** Is either side of `op` the literal `null`? */
/**
 * Whether a `??` fallback may be null: the `null` literal, a binding that may
 * be null in this flow (a nullable parameter or call result not yet tested),
 * or a call / `?.` chain that yields a nullable.
 */
function fallback_may_be_null(node: BaseNode, type: Type, status: CheckStatus): boolean {
	if (node.node_type === "grouped") {
		return fallback_may_be_null((node as GroupedNode).value, type, status);
	}
	if (node.node_type === "value") {
		const name = (node as ValueNode).value;
		if (name === "null") return true;
		return !!status.values.findLast((v) => v.name === name)?.is_null;
	}
	if (!type.is_nullable || type.is_array) return false;
	return (
		node.node_type === "func_call" ||
		node.node_type === "null_access" ||
		(node.node_type === "access" && (node as AccessNode).access.node_type === "access_func")
	);
}

function is_null_literal(op: OperationNode): boolean {
	const left = op.left_value;
	const right = op.right_value;
	if (right.node_type === "value" && (right as ValueNode).value === "null") return true;
	if (left.node_type === "value" && (left as ValueNode).value === "null") return true;
	return false;
}

function operator_to_func_name(op: string): string | undefined {
	switch (op) {
		case "+":
			return "add";
		case "-":
			return "sub";
		case "*":
			return "mul";
		case "/":
			return "div";
		case "%":
			return "mod";
		case "==":
			return "eq";
		case "!=":
			return "ne";
		default:
			return undefined;
	}
}

/** The value under any parentheses and casts that keep it (`n as int` of an `int32`). */
function uncast(node: BaseNode, status: CheckStatus): BaseNode {
	node = ungroup(node);
	if (node.node_type !== "cast") return node;
	const { value, target_type } = node as CastNode;
	const from = type_from_value_node(value, status);
	const to = target_type.name;
	const is_wider = can_implicit_cast(from.name, to);
	// A negative number doesn't survive becoming unsigned, whatever the width.
	const loses_sign = UINT_TYPES.includes(to) && !UINT_TYPES.includes(from.name);
	return from.name === to || (is_wider && !loses_sign) ? uncast(value, status) : node;
}

/**
 * Verify the declared parameter contract of an operator function against the
 * operation's right operand (`a OP b`): the non-self parameter is bound to
 * `b` — carrying its declaration facts (const value, ranges, bounds, non-zero
 * guards) — and `self` to the left operand, so a constraint like
 * `divisor != 0` or `other.x != 0` evaluates with the usual machinery.
 *
 * `strict` decides what an UNVERIFIABLE constraint means: `true` (built-in
 * scalar operator functions — the language's own total contracts) reports
 * `Parameter constraint cannot be verified` unless inside a System-library
 * method (the `.at` carve-out); `false` (user operator functions) treats the
 * constraint as a documented precondition and only reports PROVABLE
 * violations. A provable violation always errors.
 */
function verify_operator_param_constraint(
	func: FunctionNode,
	op: OperationNode,
	left_type: Type,
	right_type: Type,
	status: CheckStatus,
	strict: boolean,
): void {
	const other_param = func.params.find((p) => !p.is_self_param && p.constraint);
	if (!other_param?.constraint) return;
	const saved_values_length = status.values.length;
	const right = uncast(op.right_value, status);
	const root_name = right.node_type === "access" ? value_from_value_node(right) : undefined;
	const path = root_name ? expr_to_string(right, status) : undefined;
	const root = path ? status.values.findLast((v) => v.name === root_name) : undefined;
	// What is known of `r.n` is kept by its path: the lists on `r` don't say which
	// field they are about.
	const facts = path ? root?.path_bounds?.get(path) : undefined;
	const arg_decl =
		right.node_type === "value"
			? status.values.findLast((v) => v.name === (right as ValueNode).value)
			: undefined;
	const is_nonzero = path
		? !!root?.nonzero_exprs?.includes(path) || is_never_zero(path, status)
		: !!arg_decl?.nonzero_exprs?.length;
	status.values.push({
		declaration: "const",
		name: other_param.name,
		type: right_type,
		is_set: true,
		const_value:
			arg_decl?.const_value ??
			(right.node_type === "value" && /^[+-]?\d+$/.test((right as ValueNode).value)
				? parseInt((right as ValueNode).value, 10)
				: undefined),
		range_lower: arg_decl?.range_lower ?? facts?.range_lower,
		range_upper: arg_decl?.range_upper ?? facts?.range_upper,
		upper_bound_exprs: arg_decl?.upper_bound_exprs ?? facts?.upper,
		lower_bound_exprs: arg_decl?.lower_bound_exprs ?? facts?.lower,
		upper_bound_inclusive_exprs: arg_decl?.upper_bound_inclusive_exprs ?? facts?.upper_inclusive,
		lower_bound_inclusive_exprs: arg_decl?.lower_bound_inclusive_exprs ?? facts?.lower_inclusive,
		nonzero_exprs: is_nonzero ? [other_param.name] : undefined,
		alias_of: path,
	});
	// Push self so the constraint can reference self fields.
	const self_path = expr_to_string(op.left_value, status);
	if (self_path) {
		// A field-path receiver (`f.ships`): the base's path facts are keyed
		// by the caller-side path (`f.ships.length`); the substituted
		// constraint asks for `self.length`, so the synthetic self must see
		// them under its OWN path — same rename as check_function_call's
		// synthetic self. Without it, `f.ships.at(0)` can never discharge
		// its contract against the guard facts.
		const self_base = status.values.findLast((v) => v.name === self_path.split(".")[0]);
		let synthetic_path_bounds = self_base?.path_bounds;
		if (synthetic_path_bounds && self_path.includes(".")) {
			const prefix = `${self_path}.`;
			const renamed = new Map<string, import("./StackValue.ts").PathBounds>();
			for (const [key, entry] of synthetic_path_bounds) {
				if (key === self_path) renamed.set("self", entry);
				else if (key.startsWith(prefix)) renamed.set(`self.${key.slice(prefix.length)}`, entry);
			}
			synthetic_path_bounds = renamed.size > 0 ? renamed : undefined;
		}
		status.values.push({
			declaration: "const",
			name: "self",
			type: left_type,
			is_set: true,
			alias_of: self_path,
			path_bounds: synthetic_path_bounds,
		});
	}
	const satisfied = evaluate_const_condition(other_param.constraint, status);
	status.values.length = saved_values_length;
	const constraint_source = expression_to_source(other_param.constraint);
	const names = new Map([
		[other_param.name, op.right_value],
		["self", op.left_value],
	]);
	const in_words = substitute_constraint(other_param.constraint, "out", names);
	const suffix =
		(constraint_source ? `\n  ${constraint_source}` : "") +
		(satisfied === true ? "" : proof_note([in_words], other_param.constraint, status));
	if (satisfied === false || satisfied === "unsafe") {
		add_error(
			status,
			"parameter_constraint_not_satisfied",
			`Parameter constraint not satisfied: ${other_param.name}${suffix}`,
			op.start,
		);
	} else if (strict && satisfied === undefined && !is_inside_core_method(status)) {
		add_error(
			status,
			"parameter_constraint_not_verified",
			`Parameter constraint cannot be verified: ${other_param.name}${suffix}`,
			op.start,
		);
	}
}

/**
 * The element types of a tuple-typed value: either the tuple shape carried on
 * the type, or the fields of the materialized generated tuple struct.
 * Undefined for non-tuple types.
 */
function tuple_element_types(t: Type, status: CheckStatus): Type[] | undefined {
	if (t.tuple_types?.length) return t.tuple_types;
	if (t.name?.startsWith("_Tuple_")) {
		const struct = structs_named(status.structs, t.name).findLast((s) => !s.is_simple_type);
		if (struct) return struct.fields.map((f) => f.type);
	}
	return undefined;
}

/**
 * Whether a tuple-concat element must be `.copy()`'d out of its source field:
 * anything whose byte-copy would alias heap the source still owns (mv
 * strings, owning structs/containers). Mirrors the ownership gates of the
 * tuple-literal element pass (check_tuple_element_ownership).
 */
function element_needs_copy(t: Type, status: CheckStatus): boolean {
	if (t.name === "string" && !t.is_view && !t.is_array) return true;
	return is_owning_struct_type(t, status);
}

/**
 * Rewrite `t1 + t2` in place into a constructor call over field reads:
 * `_Tuple_(t1 fields + t2 fields)(t1._0, ..., t2._0, ...)`. Non-variable
 * operands (tuple literals, call results) are hoisted to temps first so
 * every field read targets an lvalue; struct-typed field reads are hoisted
 * again by the final pass, exactly as tuple-literal elements are.
 */
function rewrite_tuple_concat(
	op: OperationNode,
	left_elems: Type[],
	right_elems: Type[],
	status: CheckStatus,
): boolean {
	const elem_types = [...left_elems, ...right_elems];
	const struct_name = tuple_struct_name(elem_types);
	get_or_create_tuple_struct(elem_types, status);

	const constructor = new FunctionCallNode(op.start, struct_name);
	constructor.params = [op.left_value, op.right_value];
	hoist_struct_params(constructor, status);
	const [left_target, right_target] = constructor.params;

	const params: BaseNode[] = [];
	let result = true;
	const old_expected = status.expected_type;
	const operands: [BaseNode, Type[]][] = [
		[left_target, left_elems],
		[right_target, right_elems],
	];
	for (const [target, elems] of operands) {
		for (let i = 0; i < elems.length; i++) {
			let arg: BaseNode = new AccessNode(
				op.start,
				target,
				new AccessFieldNode(op.start, `_${i}`, elems[i]),
			);
			if (element_needs_copy(elems[i], status)) {
				const copy_call = new AccessNode(
					op.start,
					arg,
					new AccessFunctionCallNode(op.start, "copy", elems[i]),
				);
				status.expected_type = elems[i];
				if (!check_node(copy_call, status)) result = false;
				// The copy result is hoisted to a named const (not re-checked —
				// the build reads it like any variable): a call-result string
				// marshalled straight into an `#init` argument list loses its
				// hidden length half (the args shift after it — the
				// pre-existing rvalue-arg gap hoist_struct_params exists for).
				// A named local carries both halves and marshals correctly.
				const decl_name = `_param_${status.var_name_counter.value++}`;
				status.allocations.push(
					new DeclarationNode(op.start, "private", "const", decl_name, elems[i], copy_call),
				);
				arg = new ValueNode(op.start, decl_name, elems[i]);
				params.push(arg);
				continue;
			}
			status.expected_type = elems[i];
			if (!check_node(arg, status)) result = false;
			params.push(arg);
		}
	}
	status.expected_type = old_expected;

	constructor.params = params;
	hoist_struct_params(constructor, status);
	const new_type = new Type(struct_name);
	new_type.tuple_types = elem_types;
	constructor.type = new_type;
	replace_with_call(op, constructor);
	return result;
}

/**
 * `xs + ys` → `xs.add(ys)` and `xs * n` → `xs.mul(n)`: the library methods
 * build a fresh heap array and copy each element (strings get their own
 * bytes, structs go through their `copy()`), like `xs.copy()`. The library
 * bodies read the heap header, so a stack-array operand is first copied to
 * a heap temp (`_param_N`, freed at scope exit).
 */
function rewrite_array_operator(
	op: OperationNode,
	left_type: Type,
	right_type: Type,
	status: CheckStatus,
): boolean {
	const name = op.op === "+" ? "add" : "mul";
	if (op.op === "+" && !right_type.is_array) {
		add_error(
			status,
			"type_mismatch_param_expected_array",
			`Type mismatch in param: ${right_type.name} (expected Array<${left_type.name}>)`,
			op.right_value.start,
		);
		return false;
	}
	if (left_type.elem) return rewrite_nested_array_operator(op, left_type, right_type, status);
	const left = heap_array_operand(op.left_value, left_type, status);
	const right =
		op.op === "+" ? heap_array_operand(op.right_value, right_type, status) : op.right_value;
	const call = new AccessFunctionCallNode(op.start, name);
	call.params = [right];
	const access = new AccessNode(op.start, left, call);
	const result = check_node(access, status);
	replace_node(op, access);
	return result;
}

/**
 * `xs + ys` / `xs * n` on a nested array: an `add` / `mul` call marked
 * `nested_op` that the backends lower inline (each row deep-copied, like
 * nested `with`). The result is a nested heap array whose cleanup walks the
 * rows.
 */
function rewrite_nested_array_operator(
	op: OperationNode,
	left_type: Type,
	right_type: Type,
	status: CheckStatus,
): boolean {
	const name = op.op === "+" ? "add" : "mul";
	// A literal right operand is checked against the left's type, so its
	// own type always matches; its items must still be rows.
	const literal_items =
		op.right_value.node_type === "array" ? (op.right_value as ArrayValuesNode).values : [];
	// (A scalar literal item is stamped with the expected row type, so look
	// at its spelling: a number, string, char or bool literal.)
	// A scalar item may already sit in a hoisted temp; read through it.
	const item_source = (v: BaseNode): BaseNode => {
		if (v.node_type !== "value") return v;
		const name = (v as ValueNode).value;
		return status.allocations.find((d) => d.name === name)?.value ?? v;
	};
	const flat_literal = literal_items.some((item) => {
		const v = item_source(item);
		return (
			v.node_type === "value" && /^([-+]?[\d.]|["'`]|true$|false$)/.test((v as ValueNode).value)
		);
	});
	if (op.op === "+" && (flat_literal || !same_nesting(left_type, right_type))) {
		add_error(
			status,
			"type_mismatch_param_expected_same",
			`Type mismatch in param: ${right_type.name} (expected the same nesting of ${left_type.name})`,
			op.right_value.start,
		);
		return false;
	}
	if (op.op === "*" && !/^u?int(8|16|32|64)?$/.test(right_type.name ?? "")) {
		add_error(
			status,
			"type_mismatch_param_expected_int",
			`Type mismatch in param: ${right_type.name} (expected int)`,
			op.right_value.start,
		);
		return false;
	}
	const left = nested_array_operand(op.left_value, left_type, status);
	const right =
		op.op === "+" ? nested_array_operand(op.right_value, right_type, status) : op.right_value;
	const call = new AccessFunctionCallNode(op.start, name);
	call.params = [right];
	const result = heap_nested_type(left_type);
	call.type = result;
	call.nested_op = name;
	call.owned_return = true;
	const access = new AccessNode(op.start, left, call);
	replace_node(op, access);
	return true;
}

/** Same leaf and the same number of row levels. */
function same_nesting(a: Type, b: Type): boolean {
	if (!b.is_array || a.name !== b.name) return false;
	if (!a.elem || !b.elem) return !a.elem && !b.elem;
	return same_nesting(a.elem, b.elem);
}

/** A heap copy of a nested array type at every level, with no lengths. */
function heap_nested_type(type: Type): Type {
	const out = new Type(type.name);
	out.storage_kind = "heap_array";
	out.type_args = type.type_args;
	if (type.elem) out.elem = heap_nested_type(type.elem);
	return out;
}

/** A nested operand the inline lowering can read: a literal (heap-built at
 *  every level) or an owned call result is bound to a `_param_N` const;
 *  anything else is read in place. */
function nested_array_operand(value: BaseNode, type: Type, status: CheckStatus): BaseNode {
	if (value.node_type === "array" || is_owned_array_call(value)) {
		return hoist_array_temp(value, type, status);
	}
	return value;
}

/** A heap-array spelling of the array operand `value`: heap values pass
 *  through; a stack array (variable, field or literal — told apart by its
 *  compile-time `length`, like a call argument bound to an `Array<T>`
 *  param) becomes a heap `_param_N` temp. */
function heap_array_operand(value: BaseNode, type: Type, status: CheckStatus): BaseNode {
	// A chained operator (`(xs * 2) + ys`) or other owned call result:
	// name it so it is freed after use.
	if (is_owned_array_call(value)) return hoist_array_temp(value, type, status);
	if (type.storage_kind === "heap_array" || !type.length || type.elem) return value;
	const heap_type = new Type(type.name);
	heap_type.storage_kind = "heap_array";
	heap_type.type_args = type.type_args;
	const name = `_param_${status.var_name_counter.value++}`;
	if (value.node_type === "access") {
		// A fixed-size array FIELD (`h.xs + ys`): copy it through `.copy()`,
		// which reads the inline field on every backend.
		const copy = new AccessNode(
			value.start,
			value,
			new AccessFunctionCallNode(value.start, "copy"),
		);
		if (!check_node(copy, status)) return value;
		const decl = new DeclarationNode(value.start, "private", "const", name, heap_type, copy);
		status.allocations.push(decl);
		return new ValueNode(value.start, name, heap_type);
	}
	const decl = new DeclarationNode(value.start, "private", "const", name, heap_type, value);
	if (value.node_type === "array") {
		decl.is_heap_array_literal = true;
	} else {
		decl.is_heap_array_copy = true;
	}
	status.allocations.push(decl);
	return new ValueNode(value.start, name, heap_type);
}

/** `find(n) ?? …`: name the left, which is tested and then read (and freed, if
 *  a call made it). It goes in at `at`, ahead of what the fallback hoisted. */
function hoist_array_left(op: OperationNode, type: Type, at: number, status: CheckStatus): void {
	const name = `_param_${status.var_name_counter.value++}`;
	const left = ungroup(op.left_value);
	const decl = new DeclarationNode(op.start, "private", "const", name, type, left);
	if (!is_owned_array_call(left)) decl.transferred_to_outer = true;
	status.allocations.splice(at, 0, decl);
	op.left_value = new ValueNode(op.start, name, type);
}

/**
 * `xs ?? make(n)`: the array `make` returns is owned, but the operator's
 * result is a borrow of whichever side is live. Bind it first, as
 * `_param_N = xs is null ? make(n) : null`, so it is built only when needed
 * and freed (null-guarded) at scope exit.
 */
function hoist_array_fallback(
	op: OperationNode,
	right: BaseNode,
	type: Type,
	hoisted_before_right: number,
	status: CheckStatus,
): BaseNode {
	const temps = take_allocations(right, hoisted_before_right, status);
	const nullable = clone_type(type);
	nullable.is_nullable_array = true;
	if (op.left_value.node_type !== "value") {
		hoist_array_left(op, nullable, hoisted_before_right, status);
	}
	const fallback = new OperationNode(
		right.start,
		"??",
		new ValueNode(op.start, (op.left_value as ValueNode).value, nullable),
		scope_lazy_value(ungroup(right), temps, type),
	);
	fallback.type = nullable;
	fallback.null_array_coalesce = true;
	fallback.null_array_fallback = true;
	const name = `_param_${status.var_name_counter.value++}`;
	status.allocations.push(
		new DeclarationNode(right.start, "private", "const", name, nullable, fallback),
	);
	return new ValueNode(right.start, name, type);
}

/**
 * `xs ?? fallback` where `xs` is an `Array<T>?`. The result BORROWS
 * whichever buffer is live, so it is bound to a borrowed `_param_N` temp
 * (never freed — `xs` and the fallback keep their owners) and the operation
 * becomes a read of it; the backends then only lower the coalesce as a
 * declaration initializer. A literal or fixed-size fallback is built as a
 * heap temp first.
 */
function check_null_array_coalesce(
	op: OperationNode,
	left_type: Type,
	right_type: Type,
	hoisted_before_right: number,
	status: CheckStatus,
): boolean {
	const result_type = clone_type(left_type);
	result_type.is_nullable_array = undefined;
	result_type.storage_kind = "heap_array";
	result_type.length = undefined;
	if (
		!right_type.is_array ||
		right_type.name !== result_type.name ||
		!!right_type.elem !== !!result_type.elem
	) {
		add_error(
			status,
			"type_mismatch_fallback",
			`Type mismatch in '??' fallback: ${type_name(right_type)} (expected ${type_name(result_type)})`,
			op.right_value.start,
		);
		return false;
	}
	// A literal or fixed-size fallback (a file-scope `const Array<int>` table
	// is static storage) is copied to a heap temp, freed after use: the
	// result is a heap-array pointer whichever side is live.
	if (is_owned_array_call(op.left_value)) {
		hoist_array_left(op, clone_type(left_type), hoisted_before_right, status);
		hoisted_before_right += 1;
	}
	let right = op.right_value;
	if (right.node_type === "array" && contains_call(right)) {
		// Its elements run only when it is needed: an owned copy of it.
		const copy = new AccessNode(
			right.start,
			right,
			new AccessFunctionCallNode(right.start, "copy"),
		);
		if (!check_node(copy, status)) return false;
		right = copy;
	}
	if (is_owned_array_call(right)) {
		right = hoist_array_fallback(op, right, result_type, hoisted_before_right, status);
	} else if (right.node_type === "array" || right_type.storage_kind === "stack_array") {
		right = heap_array_operand(right, right_type, status);
	}
	// A declaration initializer (`const t = xs ?? fb`) IS the borrowed
	// binding — no second temp.
	const owner = status.stack.at(-1);
	if (owner?.node_type === "declare" && (owner as DeclarationNode).value === op) {
		op.right_value = right;
		op.type = result_type;
		op.null_array_coalesce = true;
		(owner as DeclarationNode).transferred_to_outer = true;
		return true;
	}
	const coalesce = new OperationNode(op.start, "??", op.left_value, right);
	coalesce.type = result_type;
	coalesce.null_array_coalesce = true;
	const name = `_param_${status.var_name_counter.value++}`;
	const decl = new DeclarationNode(op.start, "private", "const", name, result_type, coalesce);
	decl.transferred_to_outer = true;
	status.allocations.push(decl);
	const read = new ValueNode(op.start, name, result_type);
	read.is_borrowed_coalesce = true;
	replace_node(op, read);
	return true;
}

/** Turn `target` into `source` in place (every field), so parents holding
 *  `target` see the new node. */
export function replace_node(target: BaseNode, source: BaseNode): void {
	for (const key of Object.keys(target)) delete (target as any)[key];
	Object.assign(target, source);
	Object.setPrototypeOf(target, Object.getPrototypeOf(source));
}

/**
 * Replace `target` (an OperationNode) with `source` (a FunctionCallNode) in
 * place, so any references held by parents observe the new node type.
 */
function replace_with_call(target: OperationNode, source: FunctionCallNode): void {
	(target as any).node_type = source.node_type;
	(target as any).name = source.name;
	(target as any).type = source.type;
	(target as any).params = source.params;
	(target as any).is_static = source.is_static;
	(target as any).type_args = source.type_args;
	(target as any).ref_param_indices = source.ref_param_indices;
	(target as any).move_param_indices = source.move_param_indices;
	(target as any).swap_params = source.swap_params;
	(target as any).variadic_param_name = source.variadic_param_name;
	(target as any).variadic_param_index = source.variadic_param_index;
	set_resolved_function(target as any, source.resolved_function);
}

/**
 * Rewrite `y.f1.f2 ?? fb` — a pure field chain rooted at a FLAGGED nullable
 * base (a `T?` struct/scalar binding; string/func null is in-band and reads
 * its zero, so those keep the plain form) — into the chain spelling's node
 * shape (`y?.f1.f2`), reusing the checked access nodes so every stamp rides.
 * The backends then take the chain `??` path: hop tests consult the base's
 * own `_has` flag instead of testing the raw field bytes, which is the
 * documented sound spelling. No-ops on every other shape (a non-nullable or
 * in-band base, a method-call step, a call base — the chain's hop tests
 * re-read the base, and a call would run twice; spell those `f()?.v`, whose
 * checker hoists the call into a temp).
 */
function rewrite_flagged_nullable_field_coalesce(op: OperationNode, status: CheckStatus): void {
	let cursor: BaseNode = op.left_value;
	while (cursor.node_type === "grouped") {
		cursor = (cursor as unknown as { value: BaseNode }).value;
	}
	const steps: AccessFieldNode[] = [];
	while (
		cursor.node_type === "access" &&
		(cursor as AccessNode).access.node_type === "access_field"
	) {
		const an = cursor as AccessNode;
		steps.unshift(an.access as AccessFieldNode);
		cursor = an.target;
	}
	while (cursor.node_type === "grouped") {
		cursor = (cursor as unknown as { value: BaseNode }).value;
	}
	if (!steps.length) return;
	// The base must be a re-readable path (the flatten's hop tests re-read
	// it): a value binding, or a pure field chain onto one.
	const readable = (n: BaseNode): boolean =>
		n.node_type === "value" ||
		(n.node_type === "access" &&
			(n as AccessNode).access.node_type === "access_field" &&
			readable((n as AccessNode).target));
	if (!readable(cursor)) return;
	const base_type = type_from_value_node(cursor, status);
	if (!is_nullable_flagged_type(base_type, status)) return;
	// The chain result is the final member's type made nullable — the shape
	// check_null_access_node stamps for the explicit `?.` spelling, so the
	// coalesce's typing (`??` yields the member type, null stripped) is
	// unchanged.
	const na = new NullAccessNode(op.left_value.start, cursor, steps[0]);
	let value: BaseNode = na;
	for (let i = 1; i < steps.length; i++) {
		value = new AccessNode(steps[i].start, value, steps[i]);
	}
	const final_field = steps[steps.length - 1];
	if (!final_field.type?.name) return;
	const chain_t = new Type(
		final_field.type.name,
		final_field.type.is_static,
		final_field.type.is_array,
		final_field.type.length,
	);
	chain_t.type_args = final_field.type.type_args;
	chain_t.is_ref = final_field.type.is_ref;
	chain_t.is_nullable = true;
	na.type = chain_t;
	op.left_value = value;
}

/**
 * A custom operator borrows its operands, so an owning struct RVALUE operand
 * (`a == K("a")`, `a == make()`) would never be freed: bind it to a
 * `_param_N` temp first — an ordinary owning local the scope exit destroys.
 */
function hoist_owning_operator_operands(op: OperationNode, status: CheckStatus): void {
	for (const side of ["left_value", "right_value"] as const) {
		const operand = op[side];
		const is_call =
			operand.node_type === "func_call" ||
			(operand.node_type === "access" &&
				(operand as AccessNode).access?.node_type === "access_func");
		if (!is_call) continue;
		const type = type_from_value_node(operand, status);
		if (!type.name || type.is_array || type.is_nullable || type.name === "string") continue;
		const struct = structs_named(status.structs, type.name).at(0);
		if (!struct || struct.is_class || !type_owns_heap(type, status)) continue;
		const name = `_param_${status.var_name_counter.value++}`;
		status.allocations.push(new DeclarationNode(op.start, "private", "const", name, type, operand));
		op[side] = new ValueNode(operand.start, name, type);
	}
}

/**
 * `result !! fallback` over a wrapped success payload (see
 * generic_arg_wrap.ts): the coalesce is bound to a temp and the node becomes
 * `<temp>.value` in place, so the expression reads the real type.
 */
function unwrap_coalesce(op: OperationNode, inner: Type, status: CheckStatus): void {
	const type = clone_type(op.type!);
	const coalesce = Object.assign(Object.create(Object.getPrototypeOf(op)), op) as OperationNode;
	const decl = new DeclarationNode(
		op.start,
		"private",
		"const",
		`_unwrap_${status.var_name_counter.value++}`,
		clone_type(type),
		coalesce,
	);
	status.allocations.push(decl);
	const field = new AccessFieldNode(op.start, "value", clone_type(inner));
	field.generic_unwrap = true;
	const read = new AccessNode(
		op.start,
		new ValueNode(op.start, decl.name, clone_type(type)),
		field,
	);
	for (const key of Object.keys(op)) delete (op as unknown as Record<string, unknown>)[key];
	Object.assign(op, read);
	Object.setPrototypeOf(op, Object.getPrototypeOf(read));
}

/**
 * `a && b` as `if a -> b else -> false`, `a || b` as `if a -> true else -> b`.
 */
function short_circuit_if(op: OperationNode): IfElseNode {
	const arm = (value: BaseNode): BranchNode => {
		const branch = new BranchNode(value.start);
		branch.statements.push(new LetNode(value.start, value));
		return branch;
	};
	const constant = (value: boolean): BaseNode =>
		new ValueNode(op.start, value ? "true" : "false", new Type("bool"));
	const is_and = op.op === "&&";
	const iff = new IfElseNode(
		op.start,
		op.left_value,
		arm(is_and ? op.right_value : constant(true)),
		arm(is_and ? constant(false) : op.right_value),
		new Type("bool"),
	);
	iff.short_circuit = is_and ? "&&" : "||";
	return iff;
}

/**
 * Check the right operand of `a && b` / `a || b` with the temps still pending
 * (the left's) parked, as an `if` parks its condition's: a nested `switch`
 * would otherwise take them into one of its cases. Returns where its own
 * temps start.
 */
function check_right_operand(op: OperationNode, status: CheckStatus): [boolean, number] {
	const pending = park_allocations(status);
	let ok: boolean;
	try {
		ok = check_node(op.right_value, status);
	} finally {
		restore_allocations(status, pending);
	}
	return [ok, pending.length];
}

/**
 * A checked `a && b` / `a || b` whose `b` hoisted temporaries since `at` (a
 * receiver, `kl(i).get()`): the `if` form, with them in the arm of `b`.
 */
function scope_right_operand(op: OperationNode, at: number, status: CheckStatus): void {
	const temps = take_allocations(op.right_value, at, status);
	if (!temps.length) return;
	const right = op.right_value;
	const iff = short_circuit_if(op);
	const arm = lazy_arm(right, temps, new Type("bool"));
	if (iff.short_circuit === "&&") iff.if_branch = arm;
	else iff.else_branch = arm;
	replace_node(op, iff);
}

/** Whether `node` makes a call (outside any lambda it holds). */
function contains_call(node: BaseNode | undefined): boolean {
	if (!node || typeof node !== "object") return false;
	if (node.node_type === "func") return false;
	if (node.node_type === "func_call" || node.node_type === "access_func") return true;
	return child_nodes(node).some(contains_call);
}

/**
 * Whether checking `node` hoists a call argument into a statement-level temp:
 * a call (free or method) with an argument that isn't a plain name or literal
 * (`f(g(x))`, `f(i + 1)`, `f(p.x)`). Lambdas are their own scope.
 */
function hoists_call_args(node: BaseNode | undefined): boolean {
	if (!node || typeof node !== "object") return false;
	if (node.node_type === "func") return false;
	if (node.node_type === "if" || node.node_type === "switch" || node.node_type === "match") {
		// Arms already keep their own temps.
		return hoists_call_args((node as IfElseNode).condition);
	}
	const params: BaseNode[] | undefined =
		node.node_type === "func_call" || node.node_type === "access_func"
			? (node as FunctionCallNode).params
			: undefined;
	if (params?.some((p) => p && p.node_type !== "value" && p.node_type !== "func")) return true;
	for (const value of Object.values(node)) {
		if (Array.isArray(value)) {
			for (const item of value) {
				if (item && typeof item === "object" && "node_type" in item && hoists_call_args(item)) {
					return true;
				}
			}
		} else if (value && typeof value === "object" && "node_type" in value) {
			if (hoists_call_args(value as BaseNode)) return true;
		}
	}
	return false;
}

/**
 * A shift count is taken modulo the shifted value's width (SPEC, Integer
 * Overflow): `int32 << 33` shifts by 1, `uint8 << 9` by 1. Every backend
 * already masks a count to 6 bits, which is that rule for the 64-bit types;
 * for a narrower left operand, mask the count here, once for all backends —
 * a literal count in place, any other count as `count & (width - 1)`.
 */
function mask_shift_count(op: OperationNode, left_type: Type, right_type: Type): void {
	const bits = get_built_in_type(left_type.name)?.bits ?? 64;
	if (bits >= 64 || left_type.is_nullable || left_type.is_ref) return;
	const mask = BigInt(bits - 1);
	let count = op.right_value;
	while (count.node_type === "grouped") count = (count as GroupedNode).value;
	if (count.node_type === "value") {
		const literal = parse_int_literal_bigint((count as ValueNode).value);
		if (literal !== null) {
			if (literal < 0n || literal > mask) (count as ValueNode).value = String(literal & mask);
			return;
		}
	}
	// Already masked (a re-check of the same tree, or a clone of one).
	if (
		count.node_type === "op" &&
		(count as OperationNode).op === "&" &&
		(count as OperationNode).right_value.node_type === "value" &&
		parse_int_literal_bigint(((count as OperationNode).right_value as ValueNode).value) === mask
	) {
		return;
	}
	const count_type = clone_type(right_type);
	count_type.is_ref = false;
	op.right_value = new OperationNode(
		op.right_value.start,
		"&",
		op.right_value,
		new ValueNode(op.right_value.start, String(mask)),
		count_type,
	);
}

/**
 * A comparison between a signed and an unsigned integer compares the VALUES
 * (SPEC, Mixed-Sign Comparisons): `-1 < size` is true, where C's conversion
 * makes it false. Rewritten here, once for every backend, into comparisons
 * that each backend already lowers exactly:
 *
 * - An 8-, 16- or 32-bit unsigned operand fits in `int`: both sides compare
 *   as `int`.
 * - Against `uint`/`uint64`, a side-effect-free signed operand S compares as
 *   the unsigned type, and a sign test settles the negative case:
 *   `S < u` is `(S as uint64) < u || S < 0`.
 * - Otherwise a side-effect-free unsigned operand U is clamped to `int`
 *   (`e = min(U, int max)`, computed branch-free) and the comparison is
 *   signed, with a range test for the U above `int`'s range:
 *   `s < U` is `s < e || U > int max`.
 *
 * Each operand is evaluated in its written order, and the one that is read
 * twice has no side effects. Returns undefined when the operands aren't a
 * mixed-sign integer pair (or a constant decides it the ordinary way).
 */
function rewrite_mixed_sign_comparison(
	op: OperationNode,
	left_type: Type,
	right_type: Type,
	status: CheckStatus,
): boolean | undefined {
	if (!["<", "<=", ">", ">=", "==", "!="].includes(op.op)) return undefined;
	const plain = (t: Type) => !t.is_array && !t.is_nullable && is_int_type(t.name);
	if (!plain(left_type) || !plain(right_type)) return undefined;
	const left_info = get_built_in_type(left_type.name)!;
	const right_info = get_built_in_type(right_type.name)!;
	if ((left_info.signed === false) === (right_info.signed === false)) return undefined;
	// A literal or constant converts (or fails to) by the coercion rules.
	const constant = (n: BaseNode) => {
		let inner = n;
		while (inner.node_type === "grouped") inner = (inner as GroupedNode).value;
		return (
			(inner.node_type === "value" && is_int_literal((inner as ValueNode).value)) ||
			is_folded_constant_expression(n, status)
		);
	};
	if (constant(op.left_value) || constant(op.right_value)) return undefined;

	const signed_left = left_info.signed !== false;
	const unsigned_info = signed_left ? right_info : left_info;
	const unsigned_type = signed_left ? right_type : left_type;
	const at = op.start;
	const cast = (n: BaseNode, name: string) => new CastNode(at, n, new Type(name));
	const lit = (v: string) => new ValueNode(at, v);
	const bin = (o: Operator, a: BaseNode, b: BaseNode) => new OperationNode(at, o, a, b);

	let rewritten: BaseNode;
	if ((unsigned_info.bits ?? 64) < 64) {
		rewritten = bin(op.op, cast(op.left_value, "int"), cast(op.right_value, "int"));
	} else {
		const s = signed_left ? op.left_value : op.right_value;
		const u = signed_left ? op.right_value : op.left_value;
		// Whether the comparison holds when the signed operand is negative
		// (it is then below every unsigned value).
		const holds_when_negative =
			op.op === "!=" ||
			(signed_left ? op.op === "<" || op.op === "<=" : op.op === ">" || op.op === ">=");
		if (is_pure_operand(s)) {
			const as_unsigned = cast(s, unsigned_type.name);
			const cmp = signed_left ? bin(op.op, as_unsigned, u) : bin(op.op, u, as_unsigned);
			rewritten = holds_when_negative
				? bin("||", cmp, bin("<", clone_node(s), lit("0")))
				: bin("&&", cmp, bin(">=", clone_node(s), lit("0")));
		} else if (is_pure_operand(u)) {
			const MAX = "9223372036854775807";
			const y = () => cast(clone_node(u), "int");
			// e = U clamped to int max: y if y >= 0, else MAX (y ^ ((y ^ MAX) & (y >> 63))).
			const e = bin(
				"^",
				cast(u, "int"),
				bin("&", bin("^", y(), lit(MAX)), bin(">>", y(), lit("63"))),
			);
			const cmp = signed_left ? bin(op.op, s, e) : bin(op.op, e, s);
			// Above int's range, U is greater than every signed value: the clamped
			// comparison is right except where e == s, which only `==` and the
			// strict "U greater" tests can see.
			const u_greater = signed_left
				? op.op === "<" || op.op === "!="
				: op.op === ">" || op.op === "!=";
			const u_not_greater = signed_left
				? op.op === ">=" || op.op === "=="
				: op.op === "<=" || op.op === "==";
			const above = () => cast(clone_node(u), unsigned_type.name);
			rewritten = u_greater
				? bin("||", cmp, bin(">", above(), lit(MAX)))
				: u_not_greater
					? bin("&&", cmp, bin("<=", above(), lit(MAX)))
					: cmp;
		} else {
			add_error(
				status,
				"signed_unsigned_comparison",
				`Comparing a signed ${type_name(signed_left ? left_type : right_type)} with an unsigned ${type_name(unsigned_type)}: bind one side to a variable first, or use 'as'`,
				op.start,
			);
			return false;
		}
	}
	replace_node(op, rewritten);
	return check_node(op, status);
}

/** An operand that can be read twice: no calls, no side effects. */
function is_pure_operand(node: BaseNode): boolean {
	switch (node.node_type) {
		case "grouped":
			return is_pure_operand((node as GroupedNode).value);
		case "value":
			return true;
		case "access": {
			const access = node as AccessNode;
			return access.access.node_type === "access_field" && is_pure_operand(access.target);
		}
		case "cast": {
			const cast = node as CastNode;
			return !cast.operator_func && is_pure_operand(cast.value);
		}
		case "op": {
			const o = node as OperationNode;
			if (o.operator_func) return false;
			if (o.op === "u-" || o.op === "!") return is_pure_operand(o.left_value);
			return (
				["+", "-", "*", "/", "%", "<<", ">>", "&", "|", "^"].includes(o.op) &&
				is_pure_operand(o.left_value) &&
				is_pure_operand(o.right_value)
			);
		}
	}
	return false;
}

/** A call to a function that returns nothing. (What an unannotated `=>` function
 * further on returns isn't known yet.) */
function gives_nothing(node: BaseNode): boolean {
	const call = node.node_type === "access" ? (node as AccessNode).access : node;
	if (call.node_type !== "func_call" && call.node_type !== "access_func") return false;
	const func = (call as FunctionCallNode | AccessFunctionCallNode).resolved_function;
	if (!func || func.is_arrow_body) return false;
	return !func.return_type.name || func.return_type.name === "void";
}

/**
 * `load()!` where `load` fails with a set (`! A, B`) and the enclosing function
 * with a larger one (`! A, B, C`): stamp how each member moves across. False
 * when the operand's error isn't a set, or has a member the other lacks.
 */
function widen_error_set(
	op: OperationNode,
	operand_err: Type,
	declared_err: Type,
	status: CheckStatus,
): boolean {
	const from = status.enums.findLast((e) => e.name === operand_err.name);
	const into = status.enums.findLast((e) => e.name === declared_err.name);
	if (!from?.is_composed_error_set || !into?.is_composed_error_set) return false;
	const cases: NonNullable<OperationNode["propagate_set"]>["cases"] = [];
	for (const c of from.cases) {
		const member = mono_type_name(c.params[0].type);
		const target = into.cases.find((t) => mono_type_name(t.params[0].type) === member);
		if (!target) return false;
		cases.push({
			from: c.name,
			from_field: c.params[0].name,
			to: target.name,
			to_field: target.params[0].name,
			member,
		});
	}
	op.propagate_set = {
		mono: from.name,
		into: into.name,
		outer_mono: "",
		outer_field: "",
		cases,
	};
	return true;
}
