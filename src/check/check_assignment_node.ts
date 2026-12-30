import add_error from "../add_error.ts";
import { is_branch_expression } from "../build_common/branching_join.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import string_literal_length from "../build_common/string_literal_length.ts";
import {
	call_returns_borrow,
	collect_expression_branch_values,
} from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { ALL_FLOAT_TYPES, ALL_INT_TYPES } from "../built_in_types.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import type ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type BlockNode from "../nodes/BlockNode.ts";
import clone_node, { clone_type } from "../nodes/clone_node.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import NestedBlockNode from "../nodes/NestedBlockNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import type { Operator } from "../nodes/OperationNode.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import { set_resolved_function } from "../nodes/set_resolved_function.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import WhileLoopNode from "../nodes/WhileLoopNode.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import type StackValue from "./StackValue.ts";
import {
	check_assigned_constraints,
	check_swapped_in,
	watch_assigned_arms,
} from "./utils/assigned_constraint.ts";
import { holds_async_scoped, mark_holds_async_scoped } from "./utils/async_scoped_escape.ts";
import {
	downgrade_place_stamps,
	invalidate_borrows_of_store,
	invalidate_element_borrows_of,
	invalidate_view_borrows_of,
	lends_temporary,
	revert_hoisted_element_borrows,
} from "./utils/borrow.ts";
import { deepest, edges_of, set_edges } from "./utils/borrow_edges.ts";
import { is_box_type } from "./utils/box.ts";
import { borrowed_edges, lends_result, value_borrow_depth } from "./utils/call_borrows.ts";
import { borrows_closure, value_owns_closure } from "./utils/captures.ts";
import { case_base_conversion_direction } from "./utils/case_enum.ts";
import check_func_argument_signature from "./utils/check_func_argument_signature.ts";
import check_merged_missing_return from "./utils/check_merged_missing_return.ts";
import check_type_and_value_match from "./utils/check_type_and_value_match.ts";
import { record_constructed_facts } from "./utils/constructed.ts";
import copy_borrowed_coalesce from "./utils/copy_borrowed_coalesce.ts";
import { copy_early_exit_operand, mark_early_exit_transfer } from "./utils/early_exit_operand.ts";
import {
	container_accessor_call,
	element_copy_accessor,
	element_copy_advice,
	matching_set_method,
} from "./utils/element_copy.ts";
import { element_read_owner_error } from "./utils/element_read_copy.ts";
import { writes_place } from "./utils/eval_order.ts";
import {
	field_can_displace,
	root_and_path_of,
	verify_field_effects_at_assignment,
} from "./utils/field_effects.ts";
import {
	snapshot_bounds,
	track_assignment_bounds,
	apply_return_bounds_to_var,
	call_return_bounds,
	expr_to_string,
	is_writable_binding,
	record_fresh_list_length,
} from "./utils/flow_bounds.ts";
import { coercion_value } from "./utils/fold_int_constant.ts";
import {
	hoist_heap_array_literal,
	is_owned_array_call,
	ungroup,
} from "./utils/hoist_array_temp.ts";
import is_place from "./utils/is_place.ts";
import { lift_literal_arms } from "./utils/lift_literals.ts";
import { lock_escape_message, lock_root_of } from "./utils/lock_borrow.ts";
import { note_retaken } from "./utils/loop_borrows.ts";
import { record_loop_store } from "./utils/loop_induction.ts";
import { value_may_be_null } from "./utils/may_be_null.ts";
import { forget_move, is_moved, move_variable } from "./utils/moved_variables.ts";
import { report_overwritten } from "./utils/must_end.ts";
import { mv_type_error } from "./utils/mv_rule.ts";
import null_chain_field_copy_error from "./utils/null_chain_field_copy.ts";
import {
	borrowed_param_transfer_error,
	deref_value_struct,
	enclosing_function_param,
	is_class_type,
	is_owning_struct_type,
	is_owning_struct_type_requiring_move,
} from "./utils/ownership.ts";
import { check_partial_move } from "./utils/partial_moves.ts";
import { reject_read_only_change } from "./utils/read_only.ts";
import {
	inside_declaring_type,
	readonly_field_on_path,
	reject_swapped_field,
} from "./utils/readonly_path.ts";
import { replaces_ref_array } from "./utils/replaces_ref_array.ts";
import { enforce_root_not_frozen } from "./utils/spawn_region.ts";
import synthesize_lambda_name from "./utils/synthesize_lambda_name.ts";
import {
	boxable_branch_trait_name,
	boxing_owns_error,
	is_trait_type,
	is_value_struct_conformer,
} from "./utils/trait_slot.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import { check_unset_field_write } from "./utils/unset_values.ts";
import {
	forget_written_place,
	record_field_facts,
	sibling_field_facts,
} from "./utils/value_facts.ts";
import value_from_value_node from "./utils/value_from_value_node.ts";
import {
	type BorrowInfo,
	held_view_fields,
	held_views,
	merge_view_borrows_into_var,
	refresh_view_field,
	root_var_of,
	set_stale_views,
	store_held_views,
	struct_has_view_fields,
	type_can_carry_view_borrow,
	view_source_borrows,
	views_outlived_by,
} from "./utils/view_fields.ts";

/** The most elements a fixed-size array assignment from another array
 *  copies with one store each; a longer one copies in a loop. */
const MAX_ELEMENTWISE = 256;

/**
 * `b = a` (or `b = [1, 2, 3]`, `h.xs = a`) where `b` is a fixed-size array:
 * the backends can't assign one array's storage to another (aarch64 left
 * `b` unchanged, C rejects `b = h.xs`, and an inline field took garbage), so
 * the statement becomes a block of element stores — `b.set(i, a.at(i))`, or
 * `b.set(i, <literal element i>)` — which every backend builds (an array
 * source longer than MAX_ELEMENTWISE copies in a `while` loop), and which
 * leaves `b`'s length (and its index proofs) as they were. Returns false
 * (the ordinary assignment) for any other shape: nested arrays keep their
 * own rules, and a source of a different length is left to the type check.
 * A `string` array rides the same stores: `set` copies each element in and
 * frees the one it displaces.
 */
function copy_fixed_array_assignment(assign: AssignmentNode, status: CheckStatus): boolean {
	const parent = status.stack.at(-1) as BlockNode | undefined;
	if (!parent || !Array.isArray(parent.statements)) return false;
	const index = parent.statements.indexOf(assign);
	if (index === -1) return false;
	const left = assign.left_value;
	const right = assign.right_value;
	if (!is_place(left) || right.is_moved) return false;
	// A `const` target keeps the ordinary assignment's one error.
	let root = left;
	while (root.node_type === "access") root = (root as AccessNode).target;
	const root_name = (root as ValueNode).value;
	if (status.values.findLast((v) => v.name === root_name)?.declaration === "const") return false;
	const lt = type_from_value_node(left, status);
	if (!is_fixed_array(lt)) return false;
	const length = static_length(lt);
	if (!(length > 0)) return false;

	const start = assign.start;
	const wrong_length = (got: number): true => {
		add_error(
			status,
			"type_mismatch_assignment",
			`Type mismatch in assignment: ${lt.name}[${got}] (expected ${lt.name}[${length}])`,
			right.start,
		);
		return true;
	};
	let elements: BaseNode[];
	let unproven_source: string | undefined;
	if (right.node_type === "array") {
		elements = (right as ArrayValuesNode).values;
		if (elements.length !== length) return wrong_length(elements.length);
	} else if (is_place(right)) {
		const probe = clone_node(right);
		if (!check_node(probe, status)) return false;
		const rt = type_from_value_node(probe, status);
		if (
			!rt?.is_array ||
			rt.elem ||
			rt.is_view ||
			rt.is_ref ||
			rt.is_nullable_array ||
			rt.name !== lt.name
		) {
			return false;
		}
		// A fixed-size source of a known length must match. A source whose
		// length isn't static (an `int[]` param, an `Array<int>`) is copied
		// too: its `.at(i)` reads must then be provable, which is reported
		// as one error below.
		const right_length = is_fixed_array(rt) ? static_length(rt) : NaN;
		if (!isNaN(right_length) && right_length !== length) return wrong_length(right_length);
		unproven_source = isNaN(right_length) ? expr_to_string(right, status) : undefined;
		elements = [];
		if (length > MAX_ELEMENTWISE) {
			// `var _copy_i = 0; while _copy_i < N; _copy_i += 1 { b.set(_copy_i, a.at(_copy_i)) }`
			const index = `_copy_i_${status.var_name_counter.value++}`;
			const index_value = (): ValueNode => new ValueNode(start, index, new Type("int"));
			const store = new AccessNode(
				start,
				clone_node(left),
				new AccessFunctionCallNode(start, "set", undefined, [
					index_value(),
					new AccessNode(
						start,
						clone_node(right),
						new AccessFunctionCallNode(start, "at", undefined, [index_value()]),
					),
				]),
			);
			const loop = new WhileLoopNode(
				start,
				new OperationNode(start, "<", index_value(), new ValueNode(start, `${length}`)),
				[store],
				new AssignmentNode(start, index_value(), new ValueNode(start, "1", new Type("int")), "+="),
			);
			const declaration = new DeclarationNode(
				start,
				"private",
				"var",
				index,
				new Type("int"),
				new ValueNode(start, "0", new Type("int")),
			);
			elements = [declaration, loop];
		}
		for (let i = 0; i < length && length <= MAX_ELEMENTWISE; i++) {
			elements.push(
				new AccessNode(
					start,
					clone_node(right),
					new AccessFunctionCallNode(start, "at", undefined, [new ValueNode(start, `${i}`)]),
				),
			);
		}
	} else {
		return false;
	}

	const stores =
		is_place(right) && length > MAX_ELEMENTWISE
			? elements
			: elements.map(
					(element, i) =>
						new AccessNode(
							start,
							clone_node(left),
							new AccessFunctionCallNode(start, "set", undefined, [
								new ValueNode(start, `${i}`),
								element,
							]),
						),
				);
	const block = new NestedBlockNode(start, stores);
	parent.statements[index] = block;
	const errors_before = status.errors.length;
	const ok = check_node(block, status);
	if (unproven_source !== undefined) {
		const added = status.errors.splice(errors_before);
		const unproven = added.filter((e) =>
			e.message.startsWith("Parameter constraint cannot be verified"),
		);
		status.errors.push(...added.filter((e) => !unproven.includes(e)));
		if (unproven.length > 0) {
			add_error(
				status,
				"array_assign_length_unproven",
				`Assigning to ${lt.name}[${length}] copies ${length} elements, but '${unproven_source}' ` +
					`isn't known to hold ${length} --> constrain its length (\`${unproven_source}.length == ${length}\`)`,
				right.start,
			);
			return false;
		}
	}
	return ok;
}

/**
 * `xs.at(i) = v` (or `xs.at(i) += v`) where `xs` is a fixed-size array —
 * including a `ref T[N]` parameter. Arrays are modified via `.set()` (SPEC,
 * Arrays); the call-shaped target has no store lowering on aarch64, which
 * dropped the write. The statement becomes `xs.set(i, v)` (compound:
 * `xs.set(i, xs.at(i) op v)`), which every backend builds. A compound form
 * whose index is not a plain name or literal keeps the ordinary path, since
 * the rewrite would evaluate the index twice. Element-member stores
 * (`xs.at(i).x = v`) are a different shape and are not touched.
 */
function element_set_assignment(assign: AssignmentNode, status: CheckStatus): boolean {
	if (assign.swap) return false;
	const parent = status.stack.at(-1) as BlockNode | undefined;
	if (!parent || !Array.isArray(parent.statements)) return false;
	const index = parent.statements.indexOf(assign);
	if (index === -1) return false;
	const left = assign.left_value;
	if (left.node_type !== "access") return false;
	const access = (left as AccessNode).access;
	if (access.node_type !== "access_func") return false;
	const call = access as AccessFunctionCallNode;
	if (call.name !== "at" || call.params.length !== 1) return false;
	const target = (left as AccessNode).target;
	const target_type = type_from_value_node(target, status);
	if (
		!target_type?.is_array ||
		target_type.storage_kind !== "stack_array" ||
		target_type.elem ||
		target_type.is_view ||
		target_type.is_nullable_array
	) {
		return false;
	}
	const elem_index = call.params[0];
	let value = assign.right_value;
	if (assign.operator) {
		if (elem_index.node_type !== "value") return false;
		value = new OperationNode(
			left.start,
			assign.operator.slice(0, -1) as Operator,
			clone_node(left),
			value,
		);
	}
	const store = new AccessNode(
		left.start,
		clone_node(target),
		new AccessFunctionCallNode(left.start, "set", undefined, [clone_node(elem_index), value]),
	);
	parent.statements[index] = store;
	return check_node(store, status);
}

/**
 * `xs.at(i) = v` / `buf.load(i) += v` on a struct container: the accessor
 * hands the element back by value, so the store goes through the
 * container's `set` (`xs.set(i, v)`, `buf.set(i, buf.load(i) + v)`), as an
 * array's `at` store does above. A container without a matching `set` is an
 * error: the write would change a copy.
 */
function accessor_set_assignment(assign: AssignmentNode, status: CheckStatus): boolean | undefined {
	if (assign.swap) return undefined;
	const left = assign.left_value;
	const found = container_accessor_call(left, status);
	if (!found) return undefined;
	const { call, struct } = found;
	const set = matching_set_method(call, struct);
	const parent = status.stack.at(-1) as BlockNode | undefined;
	const index = parent && Array.isArray(parent.statements) ? parent.statements.indexOf(assign) : -1;
	// A compound store reads the element again, so its arguments must be
	// plain values (the checker hoists anything else into a temp first).
	const args_simple = call.params.every((p) => p.node_type === "value");
	if (!set || index === -1 || (assign.operator && !args_simple)) {
		add_error(
			status,
			"cannot_assign_returns",
			`Cannot assign to '.${call.name}(...)': it returns a copy of the element; store the new value with '.set(...)'`,
			left.start,
		);
		return false;
	}
	let value = assign.right_value;
	if (assign.operator) {
		value = new OperationNode(
			left.start,
			assign.operator.slice(0, -1) as Operator,
			clone_node(left),
			value,
		);
	}
	const target = (left as AccessNode).target;
	const store = new AccessNode(
		left.start,
		clone_node(target),
		new AccessFunctionCallNode(left.start, "set", undefined, [
			...call.params.map((p) => clone_node(p)),
			value,
		]),
	);
	parent!.statements[index] = store;
	return check_node(store, status);
}

/**
 * The call whose result `left` would change (`p.count() = 4`, `make().n = 4`), when it hands back a value rather than
 * a place: a pointer, a borrow and an array's own `at` can all be written through.
 */
function lost_call_result(left: BaseNode, status: CheckStatus): string | undefined {
	let base = left;
	while (base.node_type === "access" && (base as AccessNode).access.node_type === "access_field") {
		base = (base as AccessNode).target;
	}
	let name: string;
	if (base.node_type === "func_call") {
		name = (base as FunctionCallNode).name;
	} else if (
		base.node_type === "access" &&
		(base as AccessNode).access.node_type === "access_func"
	) {
		const container = type_from_value_node((base as AccessNode).target, status);
		if (!container?.name || container.is_array || container.is_view) return undefined;
		if (container.is_pointer) return undefined;
		name = `.${((base as AccessNode).access as AccessFunctionCallNode).name}`;
	} else return undefined;
	if (call_returns_borrow(base)) return undefined;
	const type = type_from_value_node(base, status);
	if (!type?.name || type.is_array || type.is_ref || type.is_pointer || type.is_view) {
		return undefined;
	}
	if (base === left) return name;
	const struct = structs_named(status.structs, type.name).find(
		(s) => !s.is_simple_type && !s.is_generic,
	);
	return struct && !struct.is_class ? name : undefined;
}

function is_fixed_array(t: Type | undefined): t is Type {
	return (
		!!t?.is_array &&
		t.storage_kind === "stack_array" &&
		!t.elem &&
		!t.is_view &&
		!t.is_ref &&
		!t.is_nullable_array
	);
}

function static_length(t: Type): number {
	return t.length?.node_type === "value" ? parseInt((t.length as ValueNode).value) : NaN;
}

export default function check_assignment_node(
	assign: AssignmentNode,
	status: CheckStatus,
): boolean {
	assign.right_value = copy_early_exit_operand(assign.right_value, status);
	// `x = f() ?? return` reads the hidden binding the exit was hoisted into
	// (lower_early_exits.ts): an owner transfers out of it, as the original
	// rvalue would have, instead of tripping the copy rule.
	mark_early_exit_transfer(assign.right_value, status);
	// For compound assignment (x += 1), the left value is read, so check is_set.
	// For regular assignment (x = 5), the left value is only written.
	const is_compound = !!assign.operator;
	if (!is_compound) {
		status.is_assignment_target = true;
	}
	// Reassigning a whole moved variable (`a = ...`, not `a.field = ...`)
	// revalidates it: drop it from the moved set before the left value is
	// checked, so the read of the target here is not itself flagged. A field
	// assignment (`a.field = ...`) does NOT revalidate `a` and is left to error.
	let reinit_after_move = false;
	if (
		!is_compound &&
		assign.left_value.node_type === "value" &&
		is_moved((assign.left_value as ValueNode).value, status)
	) {
		forget_move((assign.left_value as ValueNode).value, status);
		reinit_after_move = true;
		const donor_node = status.move_donor_nodes?.get((assign.left_value as ValueNode).value);
		if (donor_node) donor_node.donor_reinit = true;
	}
	for (let n = assign.left_value; n?.node_type === "access"; n = (n as AccessNode).target) {
		(n as AccessNode).is_assign_lhs = true;
	}
	const was_set =
		assign.left_value.node_type !== "value" ||
		!!status.values.findLast((v) => v.name === (assign.left_value as ValueNode).value)?.is_set;
	if (!check_node(assign.left_value, status)) {
		status.is_assignment_target = false;
		return false;
	}
	status.is_assignment_target = false;
	if (!is_compound && !reinit_after_move && was_set) {
		report_overwritten(assign.left_value, type_from_value_node(assign.left_value, status), status);
	}

	// A field store through a container's element accessor (`l.at(0).x += 1`
	// on a `List<Point>`) would write a copy of the element.
	{
		let base = assign.left_value;
		while (
			base.node_type === "access" &&
			(base as AccessNode).access.node_type === "access_field"
		) {
			base = (base as AccessNode).target;
		}
		const copied_by = base !== assign.left_value ? element_copy_accessor(base, status) : undefined;
		if (copied_by) {
			add_error(
				status,
				"cannot_assign_field",
				`Cannot assign to a field here: ${element_copy_advice(type_from_value_node(base, status).name, copied_by)}`,
				assign.left_value.start,
			);
			return false;
		}
	}

	if (!is_compound && replaces_ref_array(assign.left_value, status)) return false;
	if (!is_compound && copy_fixed_array_assignment(assign, status)) return true;
	if (element_set_assignment(assign, status)) return true;
	const accessor_set = accessor_set_assignment(assign, status);
	if (accessor_set !== undefined) return accessor_set;
	const lost_in = lost_call_result(assign.left_value, status);
	if (lost_in) {
		add_error(
			status,
			"cannot_assign_returns",
			`Cannot assign to the result of '${lost_in}(...)': it is a new value, so the change would be lost`,
			assign.left_value.start,
		);
		return false;
	}

	// Declared field effects (FIELD_EFFECTS.md) rule 1: a write through a
	// clause-bound `ref` parameter (`item.name = …`) must target a declared
	// field; un-annotated parameters pass but are recorded for the lint.
	verify_field_effects_at_assignment(assign.left_value, status, assign.left_value.start);

	// COMPOUND ASSIGNMENT OPERATOR DISPATCH (SPEC, Operator Functions):
	// `x op= y` routes to the same operator functions as `x op y` when the
	// left operand is a struct with the matching `#op_*` defined — and the
	// scalar `/=`/`%=` forms have no raw store lowering on either backend
	// (the aarch64 compound store only has add/sub/mul arms; C `%=` is
	// int-only). Rather than teach both assignment builders the
	// compound-operator store, REWRITE the node into the explicit spelling
	// `x = x op y` — the exact AST the hand-written form parses into — so
	// the operation check (operand match, `#op_*` discovery, the
	// no-operator error) and both backends' tested binary lowerings do the
	// work with zero assignment-side changes. Scalars keep the compound
	// node for `+=`/`-=`/`*=` (the raw store the loop/NEON machinery
	// specializes on), and pointers keep it for every op (raw pointer
	// arithmetic). A `swap` suffix stays on the compound path.
	if (is_compound && !assign.swap) {
		const lhs_type = type_from_value_node(assign.left_value, status);
		const lhs_name = lhs_type?.name;
		const arith = assign.operator!.slice(0, -1) as Operator;
		const is_primitive =
			!!lhs_name &&
			!lhs_type.is_nullable &&
			!lhs_type.is_pointer &&
			!lhs_type.is_array &&
			(ALL_INT_TYPES.includes(lhs_name) ||
				ALL_FLOAT_TYPES.includes(lhs_name) ||
				lhs_name === "bool" ||
				lhs_name === "char");
		const lhs_struct =
			!!lhs_name &&
			structs_named(status.structs, lhs_name).find((s) => !s.is_simple_type) !== undefined;
		const scalar_divmod = is_primitive && (arith === "/" || arith === "%");
		// `s += t` on a string has no compound store on either backend (C
		// would emit `+=` on two structs): rewrite it to `s = s + t`, which
		// frees the displaced string (other operators get the binary form's
		// checking).
		const string_concat = lhs_name === "string" && !lhs_type.is_array && !lhs_type.is_pointer;
		if (
			((lhs_struct || lhs_type.is_array) && !lhs_type.is_pointer) ||
			scalar_divmod ||
			string_concat ||
			// `t += bump(ref t)` reads `t` before the call: the raw store
			// reads it after.
			(is_primitive && writes_place(assign.right_value, assign.left_value, status))
		) {
			// The rewritten op starts at the LEFT operand — the same position
			// the binary spelling's op node carries — so operator errors
			// ("No operator % defined for type …") point where the
			// hand-written form's would.
			assign.right_value = new OperationNode(
				assign.left_value.start,
				arith,
				assign.left_value,
				assign.right_value,
				lhs_type,
			);
			assign.operator = undefined;
		}
	}

	// May-be-null path tracking for a dotted field assignment (`o.inner = null`
	// marks the path may-be-null; `o.inner = Inner(…)` clears it), mirroring
	// the per-variable `is_null` update below.
	if (assign.left_value.node_type === "access") {
		const lhs_path = expr_to_string(assign.left_value);
		if (lhs_path) {
			const rhs_is_null = value_may_be_null(assign.right_value, status);
			if (!status.null_paths) status.null_paths = new Set();
			if (rhs_is_null) status.null_paths.add(lhs_path);
			else status.null_paths.delete(lhs_path);
		}
	}

	// If the RHS is a lambda and the LHS is a function-typed variable, infer the
	// lambda's parameter and return types from the declared function signature.
	// A func-typed FIELD target (`r.f = (x) => …`) infers from the field's
	// func_params/func_return_type the same way.
	const lhs_value_name = value_from_value_node(assign.left_value);
	const lhs_value = status.values.findLast((v) => v.name === lhs_value_name);
	let lambda_signature: {
		params?: ParameterNode[] | { name: string; type: Type; is_moved?: boolean }[];
		return_type?: Type;
	} = {};
	if (assign.left_value.node_type === "access") {
		const field = (assign.left_value as AccessNode).access;
		if (field.node_type === "access_field") {
			// The field's Type carries only the "func" name — the signature
			// lives on the struct's field declaration.
			const target_type = type_from_value_node((assign.left_value as AccessNode).target, status);
			const struct = structs_named(status.structs, target_type.name).at(0);
			const fd = struct?.fields.find((f) => f.name === (field as AccessFieldNode).name);
			lambda_signature = {
				params: fd?.func_params,
				return_type: fd?.func_return_type,
			};
		}
	} else if (lhs_value?.func_params !== undefined) {
		lambda_signature = {
			params: lhs_value.func_params,
			return_type: lhs_value.func_return_type,
		};
	}
	// A ZERO-PARAMETER signature (`var func (out int) f`) carries func_params
	// === []: the gate is "the target declares a func signature", not "it has
	// parameters". Gating on .length left zero-param lambda assignments
	// unnamed, and the backends then emitted an empty descriptor label.
	if (assign.right_value.node_type === "func" && Array.isArray(lambda_signature.params)) {
		// A capture-free declaration-lambda binding (`var func f = () => …`)
		// pushes no values entry — the binding IS the emitted function, with
		// no reassignable storage. A lambda (or any descriptor) assignment to
		// it cannot lower; say so instead of emitting a nameless descriptor.
		if (!lhs_value && assign.left_value.node_type === "value") {
			add_error(
				status,
				"cannot_assign_lambda",
				`cannot assign a lambda to '${lhs_value_name}' — the binding was initialized with a capture-free lambda and has no reassignable slot; declare it with '= null' (or from a named function) to reassign`,
				assign.right_value.start,
			);
			return false;
		}
		const rhs_func = assign.right_value as FunctionNode;
		if (!rhs_func.name || assign.left_value.node_type === "value") {
			// The lambda needs a program-unique EMISSION name. A bare variable
			// target used to borrow the variable's name, but the variable is a
			// SLOT here (the capture-free declaration-lambda shape — where the
			// binding IS the function — has no values entry and errors above):
			// calls resolve through the slot's descriptor, never through the
			// lambda's name, and two assignments to one variable would
			// otherwise emit two same-named functions ("symbol already
			// defined"). Field targets have always synthesized.
			synthesize_lambda_name(rhs_func, status);
		}
		if (rhs_func.params.length === lambda_signature.params.length) {
			for (let i = 0; i < rhs_func.params.length; i++) {
				if (!rhs_func.params[i].type.name && lambda_signature.params[i].type.name) {
					rhs_func.params[i].type = lambda_signature.params[i].type;
					rhs_func.params[i].is_moved ||= lambda_signature.params[i].is_moved;
				}
			}
		}
		if (lambda_signature.return_type && !rhs_func.return_type.name) {
			rhs_func.return_type = lambda_signature.return_type;
			check_merged_missing_return(rhs_func, status);
		}
	}

	const old_expected_type = status.expected_type;
	status.expected_type = type_from_value_node(assign.left_value, status);
	// Assigning a may-be-null value to a nullable target is safe — the
	// target's own null-ness tracks the RHS (`x = y` where both are `T?`).
	// Without this, `field = nullableParam` errors "Variable '…' may be null"
	// even though the value is merely being stored.
	const old_allow_null = status.allow_null_value;
	if (status.expected_type?.is_nullable || status.expected_type?.is_nullable_array) {
		status.allow_null_value = true;
	}
	// The assignment is on the stack while its value is checked (like a
	// declaration's): a temp hoisted out of the value (a chain's call base)
	// then joins this statement's allocations, declared before it, instead
	// of attaching to a node inside the value.
	watch_assigned_arms(assign, status);
	status.stack.push(assign);
	let result: boolean;
	try {
		result = check_node(assign.right_value, status);
		if (result) assign.right_value = copy_borrowed_coalesce(assign.right_value, status);
	} finally {
		status.stack.pop();
	}
	status.allow_null_value = old_allow_null;
	status.expected_type = old_expected_type;
	if (!result) {
		return false;
	}
	check_heap_array_store(assign, status);
	// `s = a.at(1)` of a `mv` struct array element: the read aliases the
	// slot, so the copy must be spelled.
	if (!assign.operator && !assign.swap) {
		const message = element_read_owner_error(
			assign.right_value,
			type_from_value_node(assign.right_value, status),
			status,
		);
		if (message) add_error(status, "element_read_needs_copy", message, assign.right_value.start);
	}

	// The mv rule (mv_rule.ts — the same predicate parameters, fields, and
	// bindings enforce): `x = mv y` where y's type owns nothing transfers
	// nothing, so the marker is rejected. Runs BEFORE the trait-boxing
	// block below, which stamps implicit `is_moved` on boxing donors (its
	// shape must not read as a written mv). The one-shot flag keeps a
	// re-dispatched check from seeing a LATER synthetic stamp as a written
	// mv. A func-typed local's slot types carry its RETURN type and the mv
	// marker there transfers the closure descriptor — exempt. A
	// monomorphized clone's re-check stands down (the substituted `mv T`
	// shape degrades to a no-op against a non-owning concrete type).
	// An owned `Array<T>` field (`self.xs = …`, mv structs only): its
	// struct frees the buffer, so the stored value must be one the field
	// can own — a fresh array or an explicit `mv` transfer. A plain
	// variable or field read would share its buffer (double free).
	const lhs_field_type =
		assign.left_value.node_type === "access" &&
		(assign.left_value as AccessNode).access.node_type === "access_field"
			? type_from_value_node(assign.left_value, status)
			: undefined;
	const stores_owned_array_field =
		!assign.operator &&
		!assign.swap &&
		lhs_field_type?.storage_kind === "heap_array" &&
		!lhs_field_type.is_ref;
	if (stores_owned_array_field) {
		const rhs = assign.right_value;
		const rhs_is_named =
			(rhs.node_type === "value" &&
				!(rhs as ValueNode).is_moved &&
				/^[A-Za-z_]\w*$/.test((rhs as ValueNode).value) &&
				!["null", "true", "false"].includes((rhs as ValueNode).value)) ||
			(rhs.node_type === "access" && (rhs as AccessNode).access.node_type === "access_field");
		if (rhs_is_named && type_from_value_node(rhs, status)?.storage_kind === "heap_array") {
			const path_text = (n: BaseNode): string =>
				n.node_type === "access" && (n as AccessNode).access.node_type === "access_field"
					? `${path_text((n as AccessNode).target)}.${((n as AccessNode).access as AccessFieldNode).name}`
					: value_from_value_node(n);
			const src = path_text(rhs);
			const fix =
				rhs.node_type === "value"
					? `transfer it with \`mv ${src}\``
					: "store a fresh array (e.g. `Array.with(…)`)";
			add_error(
				status,
				"array_store_shares_buffer",
				`Storing '${src}' in the Array<T> field '${path_text(assign.left_value)}' would share its buffer --> ${fix}`,
				rhs.start,
			);
		}
	}
	if (
		!status.is_mono_body_recheck &&
		assign.right_value.node_type === "value" &&
		(assign.right_value as ValueNode).is_moved &&
		!(assign.right_value as unknown as { mv_type_checked?: boolean }).mv_type_checked
	) {
		(assign.right_value as unknown as { mv_type_checked?: boolean }).mv_type_checked = true;
		const src_sv = status.values.findLast(
			(v) => v.name === (assign.right_value as ValueNode).value,
		);
		const src_type = type_from_value_node(assign.right_value, status);
		// `field = mv arr` / `local = mv arr` hands an `Array<T>` buffer to
		// an owned slot.
		const lhs_heap = type_from_value_node(assign.left_value, status);
		const array_transfer =
			(stores_owned_array_field ||
				(assign.left_value.node_type === "value" &&
					lhs_heap?.storage_kind === "heap_array" &&
					!lhs_heap.is_ref)) &&
			src_type?.storage_kind === "heap_array";
		if (src_sv?.func_params === undefined && !array_transfer) {
			const mv_error = mv_type_error(src_type, status);
			if (mv_error) {
				add_error(status, "mv_not_allowed_for_type", mv_error, assign.right_value.start);
			}
		}
	}

	// STRUCT_PLAN_3 N3: a WeakHandle binds ONCE, at its declaration (the
	// creation is the marker — the same const-pointer discipline as §A3.2).
	// The aarch64 packer only implements the declaration context; rather
	// than emit a half-supported re-point, the assignment form is rejected
	// outright. (Get a fresh handle instead — handles are cheap.) Runs AFTER
	// the RHS check: the gate reads the is_weak_ctor stamp the check sets.
	if (
		assign.right_value.node_type === "func_call" &&
		(assign.right_value as unknown as { is_weak_ctor?: boolean }).is_weak_ctor
	) {
		add_error(
			status,
			"weakhandle_bind_declaration",
			`'${value_from_value_node(assign.left_value)}' is a WeakHandle — bind it at the declaration; a handle is not re-pointed`,
			assign.right_value.start,
		);
		status.is_assignment_target = false;
		return false;
	}

	// Make sure the left value exists and can be assigned to
	// * If this is a variable, it's the variable itself e.g. for `x = 5` we would
	//   check that `x` exists and can be assigned to
	// * If this is an access, it's the root target e.g. for `person.address.zip =
	//   1234` we would check that `person` exists and can be assigned to
	const left_value_name = value_from_value_node(assign.left_value);
	// Innermost (last-pushed) declaration wins: core library bodies are checked
	// through clones of the ambient status, so their locals share the values
	// array with caller/global values of the same name. First-match resolution
	// would let an outer same-named const shadow the function's own local
	// here ("Assignment to const" for code the user never wrote). This mirrors
	// the read path, which resolves through findLast everywhere.
	const left_value = status.values.findLast((v) => v.name === left_value_name);
	// A write to a match payload is one to the matched value (mark_lent_payloads).
	if (left_value?.case_binding_of) status.mutated_local_names?.add(left_value_name);
	// A view declared outside a `with` block can't take a borrow of the locked
	// value: it would still point into it after the block unlocks.
	const lock_root = left_value && lock_root_of(assign.right_value, status);
	if (
		left_value &&
		lock_root &&
		assign.left_value?.node_type === "value" &&
		(left_value.type?.is_view || left_value.type?.is_ref) &&
		(left_value.decl_depth ?? 0) < lock_root.lock_depth!
	) {
		add_error(
			status,
			"lock_borrow_escapes",
			lock_escape_message(lock_root.name, `be kept in '${left_value.name}'`),
			assign.right_value.start,
		);
		status.is_assignment_target = false;
		return false;
	}
	if (!left_value) {
		add_error(
			status,
			"unknown_variable",
			`Unknown variable: ${left_value_name}`,
			assign.left_value!.start,
		);
		return false;
	} else if (
		left_value.is_slot_borrow &&
		!left_value.read_only_borrow &&
		assign.left_value!.node_type === "value" &&
		!assign.operator
	) {
		// A slot borrow (`ref v = xs.at(i)`, a `with` binding) names storage
		// its container or lock owns: the store replaces the value IN the
		// slot (the backends destroy the displaced value and write the new
		// one through the alias), so the binding stays an alias of that slot
		// — unlike a plain `ref` re-point below. The ordinary assignment
		// path still checks the right side (a bare variable needs 'mv' or
		// '.copy()').
	} else if (left_value.is_loop_item && assign.left_value!.node_type === "value") {
		// A plain loop item is const for every element type. A string or struct
		// one borrows its slot, so a store would replace the element (or a
		// map's key); `for ref` is how to ask for that.
		const hint = left_value.is_slot_walk_item
			? ""
			: ` — write 'for ref ${left_value_name} of …' to change the element`;
		add_error(
			status,
			"assign_to_const",
			`Assignment to const: ${left_value_name}${hint}`,
			assign.left_value!.start,
		);
		return false;
	} else if (left_value.is_ref_binding && assign.left_value!.node_type === "value") {
		// Re-pointing a `ref` alias adopts the assignment into the alias's
		// OWN slot. The alias model is instance-alias, not variable-alias:
		// the owner reassigning (`bk = I2`) already leaves `q` pointing at
		// the old instance (the deferred-free semantics), so the divergence
		// is established in the other direction too. `q = I3` therefore
		// writes only q's slot — the previously-aliased instance stays owned
		// by its owner (nothing displaced, nothing to route across frames),
		// and the fresh RHS is anchored into q's slot as an OWNING value
		// freed at scope exit. Clear the alias link and re-pointability:
		// after adoption q is an ordinary var slot (subsequent `q.v = …`
		// mutates its own instance — no var-source requirement — and a
		// second re-point is a plain var assignment). Falls through to the
		// ordinary assignment path, which enforces the class-copy gates
		// (a bare variable RHS is still "use 'ref' to share, 'mv' to
		// transfer, or '.copy()'") and does the anchoring.
		left_value.class_alias_of = undefined;
		left_value.ref_source = undefined;
		left_value.is_ref_binding = undefined;
		left_value.declaration = "var";
	} else if (
		// A field write through a `ref` alias mutates the owner through the
		// alias (STRUCT_PLAN_3 §A3.1): it requires the source binding to be
		// `var` — a mutable borrow needs a mutable value. Runs BEFORE the
		// const branch because a ref binding is normalized to `const`.
		assign.left_value!.node_type === "access" &&
		left_value.is_ref_binding &&
		// The for-of element borrow is a READ alias — the loop variable is
		// const-deep exactly like the owning copy it replaces.
		!left_value.read_only_borrow
	) {
		if (left_value.ref_source) {
			// R3: mutating through an alias whose SOURCE is frozen (borrowed
			// by a spawned task until the `async` block exits) writes the
			// task's shared instance — block it at the alias too.
			// (`for ref x of xs` writes the slot it visits, which the loop's
			// freeze on `xs` allows.)
			enforce_root_not_frozen(
				left_value.ref_source,
				status,
				assign.left_value!.start,
				undefined,
				!!left_value.is_writable_loop_borrow,
			);
			// The write lands in the SOURCE binding's instance, so the
			// source must stay `var` — record it for the warning pass, which
			// would otherwise recommend `const` for a binding this write
			// (and every later one through the alias) mutates.
			status.mutated_local_names?.add(left_value.ref_source);
		}
		if (!(left_value.ref_source && is_var_binding(left_value.ref_source, status))) {
			add_error(
				status,
				"cannot_mutate_through",
				`cannot mutate through '${left_value_name}' — source '${left_value.ref_source ?? "?"}' is not var`,
				assign.left_value!.start,
			);
			return false;
		}
	} else if (
		// R3: any direct write through the LHS root (`m = ...`, `m.field = ...`)
		// mutates a variable a spawned task may still be reading — the freeze
		// (N1a R3) keeps borrowed roots const until the `async` block exits.
		enforce_root_not_frozen(
			left_value_name,
			status,
			assign.left_value!.start,
			root_and_path_of(assign.left_value!)?.path,
		)
	) {
		return false;
	} else if (
		left_value.declaration !== "var" &&
		!left_value.type.is_ref &&
		left_value_name === "self"
	) {
		// A bare `self` (not `var self` / `ref self`) is an immutable borrow;
		// mutating one of its fields must be rejected. Methods that need to
		// write must declare `var self` (owned) or `ref self` (mutable borrow).
		// But `var self` is pretty pointless, so let's just advise `ref self`
		add_error(
			status,
			"cannot_mutate_self",
			`Cannot mutate 'self' — it is immutable; declare as 'ref self' to allow mutation`,
			assign.left_value!.start,
		);
	} else if (
		left_value.declaration !== "var" &&
		!left_value.type.is_ref &&
		left_value_name !== "self"
	) {
		if (left_value.is_set) {
			add_error(
				status,
				"assign_to_const",
				`Assignment to const: ${left_value_name}`,
				assign.left_value!.start,
			);
			return false;
		} else {
			left_value.is_set = true;
		}
	} else if (
		// Deep-const: a field write through a const_ref (a read-only class
		// reference extracted from a const source, e.g. `const_list.at(0).f = x`)
		// must be rejected — the whole point of extracting from a const
		// collection is that the element is not mutable through the result.
		// Only fires for field writes (AccessNode LHS), not bare rebinding.
		// (A match payload binding is the matched value's own storage, so
		// replacing it whole is a field write too.)
		(assign.left_value!.node_type === "access" || left_value.case_binding_of) &&
		left_value.type.is_const_ref
	) {
		add_error(
			status,
			"cannot_mutate_field",
			`Cannot mutate field of const reference: ${left_value_name}`,
			assign.left_value!.start,
		);
		return false;
	} else if (left_value.declaration === "var") {
		// STRUCT_PLAN_3 B4 — a trait-typed local holds a boxed handle. The
		// former shape-lock rules collapse into ownership rules:
		//   - a fresh temporary (constructor / call) boxes freely;
		//   - a bare value-struct local BOXES it — an implicit mv (the
		//     donor is invalidated here);
		//   - another trait local assigns the handle (alias semantics —
		//     the build's reassignment reclaim guards cover sharing);
		//   - a computed/field value of concrete type cannot box (the box
		//     would share its owned state with the owner that stays behind);
		//   - borrows and views cannot be boxed (T2).
		if (
			!is_compound &&
			assign.left_value.node_type === "value" &&
			is_trait_type(left_value.type.name, status) &&
			!left_value.type.is_array &&
			!left_value.type.is_ref
		) {
			const trait_name = left_value.type.name!;
			if (assign.right_value.node_type === "value") {
				const src_name = value_from_value_node(assign.right_value);
				const src_sv = /^[A-Za-z_][A-Za-z0-9_]*$/.test(src_name ?? "")
					? status.values.findLast((v) => v.name === src_name)
					: undefined;
				if (src_sv && (src_sv.type.is_ref || src_sv.type.is_view)) {
					add_error(status, "boxing_owns_instance", boxing_owns_error(), assign.right_value.start);
					return false;
				}
				if (src_sv && is_value_struct_conformer(src_sv.type.name, trait_name, status)) {
					// Boxing a borrowed mv-struct parameter is an implicit mv of a
					// value with no owner to give (B3).
					const boxing_param_error = borrowed_param_transfer_error(
						enclosing_function_param(status, src_name),
						status,
					);
					if (boxing_param_error) {
						add_error(
							status,
							"borrowed_parameter_transfer",
							boxing_param_error,
							assign.right_value.start,
						);
					} else {
						// Boxing a bare value-struct local is an implicit mv.
						if (!(assign.right_value as ValueNode).is_moved) {
							(assign.right_value as ValueNode).is_moved = true;
						}
						move_variable(src_name!, status);
					}
				}
				// A trait-typed source falls through: the handle aliases.
			} else if (assign.right_value.node_type !== "func_call") {
				// A branching RHS whose arms are uniformly fresh temporaries
				// of one conformer (or of the trait itself) joins into a temp
				// and boxes the winner — the same free contract a direct
				// func_call RHS takes.
				const init_type = type_from_value_node(assign.right_value, status);
				if (
					is_value_struct_conformer(init_type.name, trait_name, status) &&
					!boxable_branch_trait_name(assign.right_value, trait_name, status)
				) {
					add_error(status, "boxing_owns_instance", boxing_owns_error(), assign.right_value.start);
					return false;
				}
			}
		}
	}
	check_assigned_constraints(assign, status);
	if (is_writable_binding(left_value)) {
		if (!left_value.is_set) {
			check_unset_field_write(assign.left_value, left_value.name, left_value.type, status);
		}
		left_value.is_set = true;
		// For `i = i + 6` and the equivalent compound form `i += 6`, snapshot
		// the LHS's current bounds BEFORE clearing so track_assignment_bounds
		// can propagate them (e.g. `i >= 0` ⇒ `i >= 6`). Compound `+=`/`-=`
		// behave like `i = i ± N` for bounds purposes.
		const compound_op =
			is_compound && assign.operator ? assign.operator.replace(/=$/, "") : undefined;
		const is_trackable_compound = is_compound && (compound_op === "+" || compound_op === "-");
		const self_snapshot =
			left_value_name === left_value.name &&
			((!is_compound && is_self_shifted(assign.right_value, left_value.name)) ||
				is_trackable_compound)
				? snapshot_bounds(left_value.name, status)
				: undefined;
		// Clear range bounds: assignment invalidates for-loop range knowledge
		left_value.range_lower = undefined;
		left_value.range_upper = undefined;
		left_value.is_counter = undefined;
		// Offset-token invalidation: any stored fact on OTHER variables
		// referencing this name as an offset operand (`j < n - d`) is stale
		// once `d` is reassigned — sweep it before re-tracking.
		forget_written_place(assign.left_value, left_value, status);
		// The name was reassigned: place stamps naming it (`items[i]` — the
		// stamped index no longer describes the slot the borrow points into)
		// and `!=` disjointness facts on it die.
		downgrade_place_stamps(left_value.name, status);
		// Clear flow-sensitive bounds: assignment invalidates bounds from if/while
		left_value.upper_bound_expr = undefined;
		left_value.lower_bound_expr = undefined;
		left_value.upper_bound_exprs = undefined;
		left_value.lower_bound_exprs = undefined;
		left_value.upper_bound_inclusive_exprs = undefined;
		left_value.lower_bound_inclusive_exprs = undefined;
		left_value.nonzero_exprs = undefined;
		left_value.path_bounds = sibling_field_facts(assign.left_value, left_value, status);
		left_value.alias_of = undefined;
		if (left_value.declaration === "var") left_value.class_alias_of = undefined;
		// Clear compile-time string/array length: reassignment may change it.
		// Only a WHOLE-variable reassignment can: a write through an element
		// or field (`ns.at(0).v = 5`) leaves a fixed array's length intact,
		// and clearing it would fail every later `ns.at(k)` bounds proof.
		if (assign.left_value.node_type === "value") {
			// A string's goes on a type of its own: branch statuses share the
			// variable's, and this holds only on this path. A `ref` parameter's
			// type is its function's.
			const { type } = left_value;
			if ((type.name === "string" && !type.is_array) || (type.is_ref && type.length)) {
				left_value.type = clone_type(left_value.type);
			}
			left_value.type.length = undefined;
		}
		// Reassigning a bare variable reclaims its old value. For a `view`
		// borrow rooted here (a string/array slice into the old buffer), that
		// backing storage is freed at the reassignment, so the view dangles —
		// invalidate view borrows so a later read is rejected. Class
		// child-group borrows are intentionally left valid: deferred
		// reclamation keeps the old instance (and thus the borrow) alive until
		// scope exit, after the borrow's own scope ends. Object-level aliases
		// (class_alias_of) are likewise unaffected.
		if (assign.left_value.node_type === "value") {
			invalidate_view_borrows_of(status, left_value.name);
			// An ELEMENT borrow (`ref r = xs.at(0)` — the slot pointer, or a
			// pure element-borrow read) points INTO the displaced value's
			// storage: the displaced mv container is destroyed EAGERLY at the
			// reassignment (the old slab is freed), so the borrow dangles
			// immediately. Unlike class child-group borrows — which deferred
			// reclamation (`has_live_borrow`) keeps valid until scope exit —
			// element borrows are poisoned here. Hoisted alias temps revert
			// to their owning copy (the elision must stay invisible).
			revert_hoisted_element_borrows(status, left_value.name);
			invalidate_element_borrows_of(status, left_value.name);
		}
		// Re-track bounds if the RHS establishes new ones (e.g. cap = buf.get_cap()).
		// Skip for compound assignments (+=, -=, etc.) since the RHS is a delta,
		// not the new value — except `+=`/`-=` with a literal RHS, which we
		// rewrite as `i + N` / `i - N` so the shifted bound propagates (mirroring
		// `i = i + N`).
		let synthetic_rhs: BaseNode | undefined;
		if (is_trackable_compound) {
			synthetic_rhs = new OperationNode(
				assign.right_value.start,
				compound_op as "+" | "-",
				assign.left_value,
				assign.right_value,
				left_value.type,
			);
		}
		if ((!is_compound || synthetic_rhs) && left_value_name === left_value.name) {
			track_assignment_bounds(
				left_value.name,
				synthetic_rhs ?? assign.right_value,
				status,
				self_snapshot,
			);
			// A call RHS carries its return-contract bounds on the call node
			// (check_function_call); transfer them onto the variable so a
			// later `.at(m)` verifies — mirroring the declaration path and
			// the nested-call form.
			if (!is_compound) {
				apply_return_bounds_to_var(left_value.name, call_return_bounds(assign.right_value), status);
				// A fresh no-argument List constructor re-seeds the exact
				// length at 0 (mirroring the declaration path).
				record_fresh_list_length(left_value.name, assign.right_value, status);
				if (assign.left_value.node_type === "value" && !self_snapshot) {
					record_loop_store(left_value, status);
				}
			}
		}
		// `p.a = n`: what is known of the number holds for the field.
		if (!is_compound && assign.left_value.node_type === "access") {
			record_field_facts(assign.left_value, assign.right_value, status);
		}
		if (!is_compound) record_constructed_facts(assign.left_value, assign.right_value, status);
		// If the RHS is a string literal, record its length on the type so
		// subsequent constraint checks (e.g. slice bounds) can verify it.
		if (
			!is_compound &&
			left_value.type.name === "string" &&
			assign.right_value.node_type === "value" &&
			(assign.right_value as any).value.startsWith('"') &&
			(assign.right_value as any).value.endsWith('"')
		) {
			const lit = (assign.right_value as any).value;
			const len = string_literal_length(lit);
			left_value.type.length = new ValueNode(
				assign.right_value.start,
				len.toString(),
				new Type("int"),
			);
		}
	}
	// An `AsyncScoped` value (a started `Task`) belongs to the `async` block
	// it was made in: that block joins or cancels it, so it can't be kept in
	// a variable that outlives the block.
	const scope_depth = status.nursery_scope_depths?.at(-1);
	const right_holds_task = holds_async_scoped(assign.right_value, status);
	if (scope_depth !== undefined && (left_value.decl_depth ?? 0) < scope_depth && right_holds_task) {
		add_error(
			status,
			"outlives_async_block",
			`'${left_value.name}' outlives the 'async' block this task belongs to — the block waits for its tasks; read the result inside it, or 'let' it from an async value`,
			assign.right_value.start,
		);
	}
	// A closure capturing a task, re-bound: the new binding carries it on.
	if (right_holds_task && assign.left_value?.node_type === "value") {
		mark_holds_async_scoped(left_value.name, assign.right_value, status);
	}

	// Update is_null based on the RHS value (a field's is tracked by path, below)
	if (is_writable_binding(left_value) && assign.left_value.node_type === "value") {
		const rhs_is_null = value_may_be_null(assign.right_value, status);
		left_value.is_null = rhs_is_null || undefined;
	}
	// The same for a field path, now that the right side's type is known.
	if (assign.left_value.node_type === "access" && value_may_be_null(assign.right_value, status)) {
		const path = expr_to_string(assign.left_value);
		if (path) status.null_paths = new Set(status.null_paths).add(path);
	}

	// Make sure that the types match
	// * If this is a variable, it's the variable itself e.g. for `x = 5` we would
	//   check that the types of `x` and `5` match
	// * If this is an access, it's the field target e.g. for `person.address.zip
	//   = 1234` we would check that the types of `zip` and `1234` match
	//if (left_value)
	// Function-typed reassignment (`f = gt10`, or a lambda `r.f = (x) => …`):
	// the LHS is a func value whose declared signature lives on the StackValue
	// (func_params) or on the struct field; the RHS is either a bare function
	// name whose type_from_value is the opaque `func` marker, or a lambda
	// whose signature was merged in above. Skip the plain name equality check
	// (the signature compatibility is validated here) and only verify the
	// function shape.
	const lhs_func_params = lhs_value?.func_params ?? lambda_signature.params;
	const rhs_is_func_marker = type_from_value_node(assign.right_value, status).name === "func";
	const rhs_is_lambda = assign.right_value.node_type === "func";
	const rhs_value_name =
		assign.right_value.node_type === "value" ? (assign.right_value as ValueNode).value : undefined;
	const rhs_is_func_binding =
		!!rhs_value_name &&
		status.values.findLast((v) => v.name === rhs_value_name)?.func_params !== undefined;
	if (
		lhs_func_params !== undefined &&
		(rhs_is_func_marker || rhs_is_lambda || rhs_is_func_binding)
	) {
		if (!rhs_is_lambda && !rhs_is_func_binding) {
			const rhs_is_call =
				assign.right_value.node_type === "func_call" ||
				(assign.right_value.node_type === "access" &&
					(assign.right_value as AccessNode).access.node_type === "access_func");
			if (rhs_is_call) {
				// A call returning a func value (`g = make_adder(2)`): the
				// result transfers, like the declaration form.
			} else if (assign.right_value.node_type !== "value") {
				add_error(
					status,
					"expected_function_name",
					`Expected a function name`,
					assign.right_value.start,
				);
			} else {
				// Stamp the resolution: the build materializes the closure
				// descriptor at this value site (CLOSURE.md).
				// (A local or parameter of the same name holds its own.)
				const rhs_name = (assign.right_value as ValueNode).value;
				const rhs_fn = status.functions.findLast((f) => f.name === rhs_name);
				if (rhs_fn && !status.values.some((v) => v.name === rhs_name)) {
					set_resolved_function(assign.right_value as ValueNode, rhs_fn);
				}
			}
		}
		// Arity + parameter types + result must match the declared signature
		// (lambda params were merged from it above, so inferred parts compare
		// equal).
		check_func_argument_signature(
			{
				func_params: lhs_func_params,
				// A field target has no StackValue — its return type rides
				// `lambda_signature` (harvested from the field declaration).
				func_return_type: lhs_value?.func_return_type ?? lambda_signature.return_type,
			},
			assign.right_value,
			status,
			assign.right_value.start,
		);
	} else {
		// BASE↔CASE enum conversion (PERF_PLAN item 13(3)): stamp the
		// direction and skip the plain type check — the backends emit the
		// conversion (a temp + prefix copy + move-zero of the source;
		// `base_to_case` adds the runtime tag check and panics on variant
		// mismatch).
		const assign_lhs_type = type_from_value_node(assign.left_value, status);
		lift_literal_arms(assign.right_value, assign_lhs_type);
		const assign_rhs_type = type_from_value_node(assign.right_value, status);
		const conversion_direction = case_base_conversion_direction(
			assign_lhs_type?.name,
			assign_rhs_type?.name,
			status,
		);
		if (conversion_direction === "case_to_base") {
			assign.enum_case_conversion = { direction: conversion_direction };
		} else
			check_type_and_value_match(
				type_from_value_node(assign.left_value, status),
				type_from_value_node(assign.right_value, status),
				coercion_value(assign.right_value, status, type_from_value_node(assign.left_value, status)),
				status,
				assign.right_value.start,
				"assignment",
			);
	}

	// A view-typed field store (`line.text = doc.slice(0, 5)`): the instance
	// now carries a non-mv borrow rooted at the RHS's owner. Record it on
	// the ROOT variable of the access chain so escape checks (return /
	// outer-scope assignment) and source-mutation invalidation see the whole
	// instance's dependencies. Also rejects reading a view field whose source
	// was mutated — a fresh store here re-points (and un-stales) the field.
	if (
		assign.left_value.node_type === "access" &&
		(assign.left_value as AccessNode).access.node_type === "access_field"
	) {
		const lhs_access = assign.left_value as AccessNode;
		const lhs_field = lhs_access.access as AccessFieldNode;
		if (lhs_field.type?.is_view) {
			const located = root_and_path_of(lhs_access);
			const root = located?.root ?? root_var_of(lhs_access.target);
			const field = located?.path.join(".") ?? lhs_field.name;
			const infos = view_source_borrows(assign.right_value, status);
			const holder = status.values.findLast((v) => v.name === root);
			if (holder) note_retaken(holder, status, field);
			if (holder) check_views_outlive(holder, infos, assign, status);
			if (infos.size) {
				merge_view_borrows_into_var(root, infos, status, { field });
			} else {
				// Re-pointing from an unconditional source (a literal / const)
				// re-points exactly this field — sibling staleness survives.
				refresh_view_field(root, field, status);
			}
		} else if (lhs_field.type?.name && struct_has_view_fields(lhs_field.type.name, status)) {
			// An EMBEDDED view-carrying struct store (`o.inner = inner`, where
			// Inner declares `view` fields): the outer instance now carries
			// the value's borrows transitively. Merge the stored value's
			// recorded owners into the root so escape checks and
			// source-mutation invalidation cover the whole instance.
			const located = root_and_path_of(lhs_access);
			const held = held_views(assign.right_value, status);
			const holder = status.values.findLast((v) => v.name === located?.root);
			if (holder) check_views_outlive(holder, held.owners, assign, status);
			store_held_views(located?.root, located?.path.join("."), held, status);
		}
		if (!lhs_field.type?.is_view && field_can_displace(lhs_field.type, status)) {
			invalidate_borrows_of_store(status, lhs_access);
		}
	}

	// Reject reading a view field whose source was mutated is handled in
	// check_access_node; the LHS read above is exempt as an assignment target.

	// Reject byte-copying a struct that transitively owns heap resources from
	// another variable — both variables would free the same backing data
	// (double-free). Use `mv` (`b = mv a`) to transfer ownership or `.copy()`
	// for a deep copy. A `swap` assignment transfers ownership (the source is
	// replaced), so it is allowed; fresh allocations (constructors / function
	// returns) arrive as non-value nodes and are moves, not copies. This mirrors
	// the declaration-side check so the two copy sites are consistent.
	// EXCEPTION: a store into an OWNING-TYPED field (`self.art = owned`) is a
	// TRANSFER — ownership follows the field's type (B5) — so the copy rule
	// does not apply; the borrow rejection below governs instead.
	// A null chain ending in an owning field (`r = h?.q`) copies it out.
	if (!is_compound && !assign.swap) {
		const chain_message = null_chain_field_copy_error(assign.right_value, status);
		if (chain_message)
			add_error(status, "null_chain_copies_owning_field", chain_message, assign.right_value.start);
	}
	const lhs_is_owning_field_store =
		assign.left_value.node_type === "access" &&
		(assign.left_value as AccessNode).access.node_type === "access_field" &&
		lhs_field_access_owning(assign.left_value as AccessNode, status);
	// A raw pointer store (`p[i] = v`, unsafe code only) writes the value's
	// bytes: who owns them afterwards is the unsafe code's own bookkeeping.
	const lhs_is_raw_store = assign.left_value.node_type === "index" && !!status.in_unsafe;
	if (
		!is_compound &&
		!assign.swap &&
		!lhs_is_owning_field_store &&
		!lhs_is_raw_store &&
		assign.right_value.node_type === "value" &&
		!assign.right_value.is_moved
	) {
		// A `ref` source is copied all the same (deref_value_struct).
		const rhs_type = deref_value_struct(type_from_value_node(assign.right_value, status), status);
		// D3: a string LITERAL (or null) RHS is a fresh value, not a copy of
		// an existing binding — the mv-type copy rule must not fire on it.
		const raw = (assign.right_value as ValueNode).value;
		const fresh_value =
			typeof raw === "string" && ((raw.startsWith('"') && raw.endsWith('"')) || raw === "null");
		if (!fresh_value && rhs_type.name && is_owning_struct_type(rhs_type, status)) {
			add_error(
				status,
				"cannot_copy_string",
				rhs_type.name === "string"
					? `cannot copy a string by value — it owns its bytes; use 'mv' to transfer it, or .copy() for a deep copy`
					: `cannot copy '${rhs_type.name}' by value — it owns heap resources; use 'mv' to transfer it, or .copy() for a deep copy`,
				assign.right_value.start,
			);
		}
	}

	// `b = mv a` (no swap) transfers ownership: the source `a` is moved and may
	// not be used again until it is reassigned. (A swap revalidates the source,
	// so it is not marked; func-call `mv` params are marked in check_function_call.)
	if (assign.right_value.node_type === "value" && assign.right_value.is_moved) {
		// B3: a bare (non-`mv`) parameter of an owning mv struct type is a
		// borrow — no ownership transfer out of it is sound, swap or not
		// (the swap revalidates the callee's copy, not the caller's original).
		const transfer_error = borrowed_param_transfer_error(
			enclosing_function_param(status, (assign.right_value as ValueNode).value),
			status,
		);
		if (transfer_error) {
			add_error(status, "borrowed_parameter_transfer", transfer_error, assign.right_value.start);
		} else if (!assign.swap) {
			// A `ref` alias is not the owner (STRUCT_PLAN_3 §A3.3): `mv` cannot
			// transfer through it — mv the owner instead.
			const moved_src = status.values.findLast(
				(v) => v.name === (assign.right_value as ValueNode).value,
			);
			if (moved_src?.is_ref_binding) {
				add_error(
					status,
					"mv_of_ref",
					`'${(assign.right_value as ValueNode).value}' is a ref — mv the owner instead`,
					assign.right_value.start,
				);
			} else {
				// R3: a frozen root (borrowed by a spawned task until the `async`
				// block exits) cannot be moved out — the task's alias would dangle.
				enforce_root_not_frozen(
					(assign.right_value as ValueNode).value,
					status,
					assign.right_value.start,
				);
				move_variable((assign.right_value as ValueNode).value, status);
			}
		}
	}

	// A func local keeps its ownership stamps current across assignments:
	// the backends free a displaced closure only for a local that owns what
	// it holds and never borrows (DeclarationNode.closure_owner).
	if (lhs_value?.closure_decl && assign.left_value.node_type === "value" && !assign.operator) {
		const rhs = assign.right_value;
		const rhs_owned =
			rhs.node_type === "func_call" ||
			rhs.node_type === "access" ||
			value_owns_closure(rhs, status);
		assign.closure_decl = lhs_value.closure_decl;
		assign.closure_rhs_owned = rhs_owned;
		// What the local holds from here on: a borrowed value isn't its to
		// move on (`var k = g` copies it, and neither frees it).
		lhs_value.owns_closure = rhs_owned;
		if (rhs_owned) {
			lhs_value.closure_decl.closure_owner = true;
			// Given a new closure after a move out: track ownership at run
			// time (DeclarationNode.closure_reinit).
			if (reinit_after_move) lhs_value.closure_decl.closure_reinit = true;
		}
		if (borrows_closure(rhs, status)) {
			lhs_value.closure_decl.closure_borrower = true;
		}
	}

	// A capturing closure is MOVE-ONLY (CLOSURE.md Phase 2c): assigning it
	// (to a local or a func-typed field) transfers the heap descriptor, so the
	// source local is invalidated. Mark the RHS as moved so the backends don't
	// also free the donor.
	if (assign.right_value.node_type === "value") {
		const rhs_sv = status.values.findLast(
			(v) => v.name === (assign.right_value as ValueNode).value,
		);
		if (rhs_sv?.owns_closure) {
			assign.right_value.is_moved = true;
			move_variable((assign.right_value as ValueNode).value, status);
		}
	}

	// Check field constraints on assignment (e.g. foo.x = value where x has a constraint)
	if (assign.left_value.node_type === "access") {
		const access = assign.left_value as AccessNode;
		if (access.access.node_type === "access_field") {
			const field_access = access.access as AccessFieldNode;
			const target_type = type_from_value_node(access.target, status);
			const struct = structs_named(status.structs, target_type.name).at(-1);
			const field = struct?.fields.find((f) => f.name === field_access.name);
			// Write access for `const` / `readonly` fields:
			//  - `const`: immutable to Nomen code (a raw `#arch` body may still
			//    initialize one, as Array.length does), so every AST assignment
			//    is an error. A `view` field is normalized to `declaration:
			//    "const"` but stays re-pointable, so it is exempt.
			//  - `readonly`: assignable only from within the declaring
			//    struct/class's own methods — its body, `extend`s, and
			//    monomorphized clones (`func.scope` names the owner).
			const is_const_field = field?.declaration === "const" && !field.is_view_keyword;
			if (field && (is_const_field || field.is_readonly)) {
				if (is_const_field) {
					add_error(
						status,
						"cannot_assign_const",
						`Cannot assign to const field: ${field_access.name}`,
						field_access.start,
					);
					return false;
				}
				if (!inside_declaring_type(struct, status)) {
					add_error(
						status,
						"cannot_assign_readonly",
						`Cannot assign to readonly field '${field_access.name}' from outside ${struct?.name ?? "its declaring type"}`,
						field_access.start,
					);
					return false;
				}
			}
			// Assigning a field nested inside a readonly one (`obj.ro.inner = 1`)
			// writes the readonly field's storage too.
			const readonly_segment = readonly_field_on_path(access.target, status);
			if (readonly_segment) {
				add_error(
					status,
					"cannot_assign_readonly",
					`Cannot assign to readonly field '${readonly_segment.field}' from outside ${readonly_segment.struct_name}`,
					readonly_segment.start,
				);
				return false;
			}
			// Owning fields take ownership of their instance — a CLASS field
			// (`mv T f`) or an OWNING-STRUCT-typed field (`var T f`, B5:
			// ownership follows the field's type). Storing a BORROWED
			// reference (a non-`mv` parameter, a field / container borrow,
			// or an object alias) would let the field's destroy free an
			// instance its real owner frees too — double free on both
			// backends. Owner-carrying values stay legal and are the
			// established idiom: a fresh constructor/call (non-value RHS), an
			// explicit `mv`, a `mv` parameter, or an owned local
			// (`var TreeNode l = create_tree(...); node.left = l` — the
			// backends implicitly mv the local into the field).
			const field_is_owning_class =
				!!field &&
				(field.declaration === "mv" || is_owning_struct_type(field.type, status)) &&
				!!field.type.name &&
				!field.type.is_array &&
				(is_class_type(field.type.name, status) || is_owning_struct_type(field.type, status));
			if (
				field_is_owning_class &&
				assign.right_value.node_type === "value" &&
				!assign.right_value.is_moved &&
				!assign.swap
			) {
				const src_name = (assign.right_value as ValueNode).value;
				const src_sv = /^[A-Za-z_][A-Za-z0-9_]*$/.test(src_name)
					? status.values.findLast((v) => v.name === src_name)
					: undefined;
				if (src_sv) {
					// A parameter is a borrow unless declared `mv`; resolve it
					// off the enclosing FunctionNode (a `mv T p` parses with
					// declaration "var" + ParameterNode.is_moved). Locals carry
					// their borrow/alias status on the scope value.
					const enclosing_func = status.stack.findLast((n) => n.node_type === "func") as
						| FunctionNode
						| undefined;
					const src_param = enclosing_func?.params.find((p) => p.name === src_name);
					const src_is_borrow =
						(src_param !== undefined && !src_param.is_moved) ||
						!!src_sv.borrowed_from ||
						!!src_sv.class_alias_of;
					if (src_is_borrow) {
						add_error(
							status,
							"cannot_store_mv",
							`cannot store '${src_name}' into mv field '${field_access.name}' — the field takes ownership of a borrowed value; take a fresh instance, declare the parameter 'mv', or pass it with 'mv'`,
							assign.right_value.start,
						);
					} else {
						// The ownership-spelling rule, store side: an owned local
						// transferred into the field is a MOVE (the backends
						// suppress the local's cleanup, so later reads are
						// use-after-mv) — the transfer must be spelled, matching
						// the call-site rule a `mv` parameter demands. The bare
						// store used to move the donor silently; it is now the
						// error, and `field = mv local` is the spelling. (A swap
						// store exchanges — the donor is revalidated, not moved —
						// and a fresh call/literal RHS owns nothing to surrender,
						// so neither takes the marker.) Quick fix: insert `mv `
						// before the donor identifier.
						add_error(
							status,
							"owning_field_store_needs_mv",
							`storing '${src_name}' into owning field '${field_access.name}' moves it — write '${field_access.name} = mv ${src_name}' to spell the transfer`,
							assign.right_value.start,
							{
								title: `Insert 'mv' — write '${field_access.name} = mv ${src_name}'`,
								param_start: assign.right_value.start,
								insert_offset: assign.right_value.start,
								insert_text: "mv ",
							},
						);
					}
				}
			}
			if (field?.type?.name === "func") {
				const target_struct_node = structs_named(status.structs, target_type.name).at(-1);
				// An OWNING struct is move-only — the descriptor moves with the
				// struct and is never shared — so a capturing closure in its
				// func field is sound. Only a COPYABLE value struct shares.
				if (
					target_struct_node &&
					!target_struct_node.is_class &&
					!target_struct_node.is_owning &&
					value_owns_closure(assign.right_value, status)
				) {
					add_error(
						status,
						"capturing_closure_in_value_struct",
						`cannot store a capturing closure in func field '${field_access.name}' of value struct '${target_type.name}' — value structs are copyable and would share the descriptor; declare the struct \`mv\` instead`,
						assign.right_value.start,
					);
					return false;
				}
			}
		}
	}

	const rhs_type = type_from_value_node(assign.right_value, status);
	// STRUCT_PLAN_3 B2/T2: `Box<T>` is mv — a bare binding copy shares
	// the pointee across two owners (double-free). Require `mv`.
	if (
		assign.right_value.node_type === "value" &&
		!assign.right_value.is_moved &&
		!assign.swap &&
		!lhs_is_raw_store &&
		is_box_type(rhs_type.name, status.structs)
	) {
		add_error(
			status,
			"cannot_copy_box",
			`cannot copy '${rhs_type.name}' by value — a Box owns its pointee; use mv`,
			assign.right_value.start,
		);
		status.is_assignment_target = false;
		return false;
	}
	const rhs_is_field_access =
		assign.right_value.node_type === "access" &&
		(assign.right_value as AccessNode).access.node_type === "access_field";
	if (rhs_is_field_access && rhs_type.name) {
		if (is_class_type(rhs_type.name, status)) {
			// An instance-typed field (the class-tier naming persists for the
			// heap-instance tier — Box pointees) is a borrowed reference owned
			// by its parent; extracting it requires mv+swap so the parent's
			// slot is revalidated.
			if (!assign.swap) {
				add_error(
					status,
					"cannot_assign_mv",
					`cannot assign mv field '${rhs_type.name}' from another owner, use mv with swap`,
					assign.right_value.start,
				);
			}
		} else if (
			!assign.synthesized_copy_store &&
			!((assign.right_value as AccessNode).access as AccessFieldNode).generic_unwrap &&
			is_owning_struct_type_requiring_move(rhs_type, status)
		) {
			// A mv struct field cannot be byte-copied out (double-free); mv
			// it out with a swap that revalidates the field. A string-only mv
			// struct (e.g. a tuple with a string field) is a sound borrow instead.
			// The swap form (`f1.f = f2.f swap <replacement>`) revalidates the
			// SOURCE field — the read is the transfer's half, not a copy.
			if (!assign.right_value.is_moved && !assign.swap) {
				const field_name = (assign.right_value as AccessNode).access.name;
				add_error(
					status,
					"cannot_copy_owning_field",
					`cannot copy '${rhs_type.name}' out of field '${field_name}' by value — it owns heap resources; use 'mv ... swap <replacement>'${rhs_type.name === "string" ? ", or .copy() for a deep copy" : ""}`,
					assign.right_value.start,
				);
			} else if (!assign.swap) {
				const partial = check_partial_move(assign.right_value, status);
				if (partial?.error) {
					const { code, message } = partial.error;
					add_error(status, code, message, assign.right_value.start);
				} else if (!partial) {
					add_error(
						status,
						"mv_field_needs_swap",
						`mv out of a field requires a swap to revalidate it`,
						assign.right_value.start,
					);
				}
			}
		}
	}

	// A string variable that holds a borrow, re-pointed from an inner scope at
	// a `ref out` result that may lend a temporary argument (`at_or`'s
	// fallback): the temporary dies with the inner scope, the variable
	// doesn't. (An owning variable takes a copy instead, so it is fine.)
	if (
		!assign.swap &&
		!assign.operator &&
		left_value.borrowed_from !== undefined &&
		left_value.type?.name === "string" &&
		!left_value.type.is_array &&
		left_value.decl_depth !== undefined &&
		left_value.decl_depth < status.scope_depth &&
		lends_temporary(assign.right_value)
	) {
		add_error(
			status,
			"borrow_temporary_freed",
			`'${left_value.name}' would borrow a temporary that is freed at the end of this block --> '.copy()' the value`,
			assign.right_value.start,
		);
	}

	// Borrow-lifetime check: a borrowed class reference (a variable that holds
	// a borrow) may not be assigned to a variable declared in an outer scope —
	// that would let the borrow outlive the instance it points into. To mv
	// ownership out, use `mv` (with swap). Within the same/inner scope the
	// target simply becomes a borrow too.
	if (!assign.swap && left_value.declaration === "var") {
		const is_whole = assign.left_value.node_type === "value";
		const is_view = !!type_from_value_node(assign.left_value, status)?.is_view;
		const holds_views = is_whole && !is_view && type_can_carry_view_borrow(left_value.type, status);
		const held = held_views(holds_views ? assign.right_value : undefined, status);
		const rhs_borrow_depth = deepest([
			value_borrow_depth(assign.right_value, status, is_view),
			...[...held.owners.values()].map((info) => info.depth ?? status.scope_depth),
		]);
		const escapes =
			rhs_borrow_depth !== undefined &&
			left_value.decl_depth !== undefined &&
			left_value.decl_depth < rhs_borrow_depth;
		// (A string variable declared as a borrow stays one; others copy.)
		const keeps_borrow = is_view || left_value.borrowed_from !== undefined;
		if (escapes && assign.right_value.node_type === "func_call" && held.owners.size) {
			add_error(
				status,
				"borrow_escapes_scope_constructed",
				`borrow escapes its scope — the constructed value would outlive its 'view' source`,
				assign.right_value.start,
			);
		} else if (escapes) {
			const { start } = assign.right_value;
			const code = "borrow_escapes_scope_use";
			// (check_views_outlive may have said so.)
			const is_reported = status.errors.some((e) => e.code === code && e.start === start);
			if (!is_reported)
				add_error(
					status,
					code,
					`borrow escapes its scope — use 'mv' (with swap) to transfer ownership`,
					assign.right_value.start,
				);
		} else if (is_whole) {
			const edges =
				rhs_borrow_depth !== undefined || (keeps_borrow && lends_result(assign.right_value, status))
					? borrowed_edges(assign.right_value, status, is_view)
					: [];
			// The new value is a fresh borrow of its own owners, or none.
			left_value.borrow_depth = rhs_borrow_depth;
			set_edges(
				left_value,
				edges.filter((e) => e.owner !== left_value.name),
			);
			left_value.borrow_invalidated = false;
			left_value.invalidated_by = undefined;
		} else if (rhs_borrow_depth !== undefined) {
			// (A store through a borrow, `e.fuel = 3`, leaves it one.)
			left_value.borrow_depth = deepest([left_value.borrow_depth, rhs_borrow_depth]);
		}
		if (holds_views) {
			if (!escapes) check_views_outlive(left_value, held.owners, assign, status);
			// Every `view` field was given a new value.
			held.owners.delete(left_value.name);
			Object.assign(left_value, held_view_fields(held));
			set_stale_views(left_value.name, held, status);
		}
	}

	if (assign.left_value.node_type === "value") note_retaken(left_value, status);

	// Record whether a live field/method borrow OR object-level alias of the lhs
	// exists, so the build can decide between eager reclamation (no reference →
	// safe to free the old instance immediately, which is what makes loop
	// reassignment sound) and deferred reclamation (reference present → keep the
	// old instance alive until that reference's scope ends).
	if (!assign.swap) {
		assign.has_live_borrow = status.values.some(
			(v) =>
				edges_of(v).some((e) => e.owner === left_value_name) ||
				v.class_alias_of === left_value_name,
		);
	}

	if (assign.swap) {
		if (assign.right_value.node_type === "access") {
			reject_read_only_change(assign.right_value, status, assign.right_value.start);
			reject_swapped_field(assign.right_value, status, assign.right_value.start);
		}
		check_node(assign.swap, status);
		const left_type = type_from_value_node(assign.left_value, status);
		const swap_type = type_from_value_node(assign.swap, status);
		check_type_and_value_match(left_type, swap_type, undefined, status, assign.swap.start, "swap");
		check_swapped_in(
			assign.right_value,
			assign.swap,
			status,
			assign.left_value,
			assign.left_value.node_type === "value" ? (assign.left_value as ValueNode).value : undefined,
		);
	}

	return true;
}

/**
 * Returns true iff `value` is a shifted bound `name + N`, `N + name`,
 * `name - N`, or `N - name` for some integer N — i.e. an expression whose
 * flow-sensitive bounds can be derived by shifting `name`'s existing bounds.
 * Used to decide whether to snapshot the LHS's bounds before clearing them.
 */
/** Is this `a.b = ...` assignment's target an OWNING-typed field (a class
 *  field or a mv-struct-typed field, B5)? Such stores TRANSFER — the
 *  copy rule does not apply; the borrow rejection governs instead. */
/** The part of `value` an array local can't own, or undefined when it
 *  can own all of it: `null`, an `mv` transfer, a fresh array, or a branch
 *  whose every arm is one of those. */
function unownable_array_part(value: BaseNode): BaseNode | undefined {
	const v = ungroup(value);
	if (v.node_type === "value") {
		const ok = (v as ValueNode).value === "null" || !!(v as ValueNode).is_moved;
		return ok ? undefined : v;
	}
	if (is_branch_expression(v)) {
		for (const arm of collect_expression_branch_values(v) as BaseNode[]) {
			const part = unownable_array_part(arm);
			if (part) return part;
		}
		return undefined;
	}
	return is_owned_array_call(v) ? undefined : v;
}

/**
 * A store into a heap `Array<T>` slot. An array literal becomes a heap temp
 * moved into the slot (`x = mv _param_N`). For an owned LOCAL the store is
 * stamped so the backends free the displaced buffer; its RHS must be a
 * buffer the local can own — a fresh array, an `mv` transfer or `null` —
 * since a plain read would share another owner's buffer (double free).
 */
function check_heap_array_store(assign: AssignmentNode, status: CheckStatus): void {
	if (assign.operator || assign.swap) return;
	const slot_type = type_from_value_node(assign.left_value, status);
	if (slot_type?.storage_kind !== "heap_array" || slot_type.is_ref) return;
	const rhs = assign.right_value;
	// An owned array-valued chain temp (`y = xs?.copy()`) hands its buffer
	// over: `y = mv _param_N`.
	if (rhs.node_type === "value" && (rhs as ValueNode).is_owned_chain_temp) rhs.is_moved = true;
	if (rhs.node_type === "array") {
		const value_type = type_from_value_node(rhs, status);
		assign.right_value = hoist_heap_array_literal(rhs, value_type, slot_type, status);
	}
	if (assign.left_value.node_type !== "value") return;
	const name = (assign.left_value as ValueNode).value;
	const sv = status.values.findLast((v) => v.name === name);
	if (!sv || sv.is_param || sv.type?.is_ref) return;
	const value = assign.right_value;
	const is_null = value.node_type === "value" && (value as ValueNode).value === "null";
	// A non-array RHS is the type check's to reject.
	if (!type_from_value_node(value, status)?.is_array && !is_null) return;
	const part = unownable_array_part(value);
	if (part) {
		const src = value_from_value_node(part) || "the value";
		const fix =
			part.node_type === "value"
				? `transfer it with \`mv ${src}\`, or store a copy (\`${src}.copy()\`)`
				: "store a copy (`.copy()`)";
		add_error(
			status,
			"array_store_shares_buffer",
			`Storing '${src}' in the Array<T> variable '${name}' would share its buffer --> ${fix}`,
			part.start,
		);
		return;
	}
	assign.heap_array_local_store = true;
}

function lhs_field_access_owning(access: AccessNode, status: CheckStatus): boolean {
	const af = access.access as AccessFieldNode;
	const target_type = type_from_value_node(access.target, status);
	if (!target_type.name) return false;
	const struct = structs_named(status.structs, mono_type_name(target_type)).findLast(
		(s) => !s.is_generic,
	);
	const field = struct?.fields.find((f) => f.name === af.name);
	if (!field || !field.type.name || field.type.is_array || field.type.is_view) return false;
	return is_class_type(field.type.name, status) || is_owning_struct_type(field.type, status);
}

function is_self_shifted(value: AssignmentNode["right_value"], name: string): boolean {
	if (value.node_type !== "op") return false;
	const op = value as OperationNode;
	// `a = (a + 1) % n` asks what `a` was, for the sign of the remainder.
	if (op.op === "%") return true;
	if (op.op !== "+" && op.op !== "-") return false;
	const is_int_literal = (n: BaseNode) =>
		n.node_type === "value" && /^[+-]?\d+$/.test((n as ValueNode).value);
	const is_name = (n: BaseNode) => n.node_type === "value" && (n as ValueNode).value === name;
	return (
		(is_int_literal(op.left_value) && is_name(op.right_value)) ||
		(is_name(op.left_value) && is_int_literal(op.right_value))
	);
}

/**
 * Whether the binding named `name` is a `var` (mutable) local or field. Used to
 * enforce STRUCT_PLAN_3 §A3.1: mutation through a `ref` alias requires the
 * aliased source to be `var`. Unknown names are treated as non-var.
 */
function is_var_binding(name: string, status: CheckStatus): boolean {
	const sv = status.values.findLast((v) => v.name === name);
	return sv?.declaration === "var";
}

/** Reject a view stored where it could outlive what it points into. */
function check_views_outlive(
	holder: StackValue,
	infos: Map<string, BorrowInfo>,
	assign: AssignmentNode,
	status: CheckStatus,
): void {
	if (!views_outlived_by(holder, infos, status)) return;
	add_error(
		status,
		"borrow_escapes_scope_use",
		`borrow escapes its scope — '${holder.name}' may outlive what this view points into; set the field where the source is in scope`,
		assign.right_value.start,
	);
}
