import add_error from "../../add_error.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import type LetNode from "../../nodes/LetNode.ts";
import type MatchNode from "../../nodes/MatchNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import check_node from "../check_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import { is_string_borrow } from "./borrow.ts";
import { ungroup } from "./hoist_array_temp.ts";
import { forget_move } from "./moved_variables.ts";
import {
	is_owning_struct_type_requiring_move,
	struct_needs_destroy,
	type_owns_heap,
} from "./ownership.ts";
import { clone_type } from "./tuple_struct.ts";
import type_name from "./type_name.ts";
import { written_type } from "./wrapped_args.ts";

/**
 * Whether a value of `type` has exactly one owner and no implicit copy: a
 * `mv struct` or an enum with owning payloads. (A string, and a tuple's
 * strings, are copied where they are read; an array has rules of its own.)
 */
export function is_move_only(type: Type | undefined, status: CheckStatus): boolean {
	if (!type?.name || type.name === "string") return false;
	if (type.is_array || type.is_ref || type.is_view || type.is_nullable) return false;
	if (type.name === "tuple" || type.name.startsWith("_Tuple_")) return false;
	const en = status.enums.findLast((e) => e.name === type.name);
	if (en) return !!en.has_associated_data && type_owns_heap(type, status);
	return is_owning_struct_type_requiring_move(type, status);
}

/** `is_move_only` for a payload: a `T[]` or a `T?` one belongs to the result too. */
function is_payload_owned(type: Type | undefined, status: CheckStatus): boolean {
	if (type?.is_array) return !type.is_view && !type.is_ref;
	if (!type?.is_nullable) return is_move_only(type, status);
	const present = clone_type(type);
	present.is_nullable = undefined;
	return is_move_only(present, status);
}

/** The plain variable `node` reads, if that's all it is. */
function read_variable(node: BaseNode | undefined, status: CheckStatus) {
	if (!node) return undefined;
	const value = ungroup(node) as ValueNode;
	if (value.node_type !== "value" || value.takes_temp || value.is_enum_shorthand) return undefined;
	const binding = status.values.findLast((v) => v.name === value.value);
	return binding ? { value, binding } : undefined;
}

/** Whether `node` is a bare variable of a move-only type. */
export function is_move_only_variable(node: BaseNode, status: CheckStatus): boolean {
	const read = read_variable(node, status);
	return !!read && is_move_only(read.binding.type, status);
}

/**
 * `mv r` where the value is taken apart in place (`mv r !! x`, `(mv r)!`,
 * `match mv r`) or yielded (`let mv r`): bind it ahead of the statement
 * (`const __t_N = mv r`), so `r` is given up as by any other move, and read
 * that binding as the temp it is (ValueNode.takes_temp).
 */
export function take_moved_operand(node: BaseNode, status: CheckStatus): BaseNode {
	const read = read_variable(node, status);
	if (!read?.value.is_moved || !is_move_only(read.binding.type, status)) return node;
	return bind_taken(read.value, status);
}

/** As `take_moved_operand`, for an operand of `??`: a `T?` moves like a `T`. */
export function take_moved_side(node: BaseNode, moved: boolean, status: CheckStatus): BaseNode {
	const read = read_variable(node, status);
	if (!read || !(moved || read.value.is_moved)) return node;
	if (read.binding.type.is_array || !is_payload_owned(read.binding.type, status)) return node;
	read.value.is_moved = true;
	return bind_taken(read.value, status);
}

/**
 * `a ?? b` handing on a struct that `a` or `b` still owns would leave it with
 * two owners. Reports it, for a `value` that is taken over.
 */
export function reject_borrowed_coalesce(value: BaseNode, status: CheckStatus): boolean {
	const sides = coalesce_sides(value, status);
	const borrowed = sides.find((side) => side.is_borrowed && !side.temp);
	if (!borrowed) {
		for (const { temp } of sides) if (temp) temp.transferred_to_outer = true;
		return false;
	}
	const { node } = borrowed;
	const fix =
		node.node_type === "value"
			? `'mv ${(node as ValueNode).value}'`
			: `'mv ... swap <replacement>' or .copy()`;
	add_error(
		status,
		"cannot_copy_string",
		`cannot copy '${type_name((ungroup(value) as OperationNode).type)}' by value — it owns heap resources; use ${fix}`,
		node.start,
	);
	return true;
}

/**
 * Whether `value`, an argument a call borrows, is an `a ?? b` whose sides both
 * stay with their owners, so that a temp holding it frees nothing. One side
 * alone can't be freed or not by the same temp: reports it.
 */
export function borrows_coalesce(value: BaseNode, status: CheckStatus): boolean {
	const sides = coalesce_sides(value, status);
	if (!sides.length) return false;
	if (sides.every((side) => side.is_borrowed)) return true;
	reject_borrowed_coalesce(value, status);
	return false;
}

/**
 * `(f() ?? Ow("d")).s` or `f() == null` makes a struct just to look at it:
 * name it, so it is freed with the statement's other temps. A value that stays
 * with its owner is left as it is.
 */
export function hoist_viewed_struct(node: BaseNode, type: Type, status: CheckStatus): BaseNode {
	const value = ungroup(node);
	const is_choice = coalesce_sides(value, status).length > 0;
	const call = unwrapped_result(value) ?? value;
	// (`r !! return` is `__r_0 !! 0` by now, and nothing else frees `__r_0`.)
	const is_guarded = !!(value as OperationNode).unchecked_ok && struct_needs_destroy(type, status);
	if (is_choice ? borrows_coalesce(value, status) : !is_struct_call(call, type, status)) {
		if (!is_guarded) return node;
	}
	const name = `_param_${status.var_name_counter.value++}`;
	status.allocations.push(new DeclarationNode(value.start, "private", "const", name, type, value));
	return new ValueNode(value.start, name, type);
}

/** The `r` in a `r !! x`, `r!` or `try r`, whose payload the unwrap takes. */
function unwrapped_result(value: BaseNode): BaseNode | undefined {
	if (value.node_type === "op" && (value as OperationNode).op === "p!") {
		return ungroup((value as OperationNode).left_value);
	}
	const match = value as MatchNode;
	return match.node_type === "match" && match.from_try ? ungroup(match.value) : undefined;
}

/** Whether `value` is a call that returns a struct its caller has to free. */
function is_struct_call(value: BaseNode, type: Type, status: CheckStatus): boolean {
	const access = (value as BaseNode & { access?: BaseNode }).access;
	const is_call =
		value.node_type === "func_call" ||
		(value.node_type === "access" && access?.node_type === "access_func");
	if (!is_call || type.is_array) return false;
	return is_payload_owned(type, status) && struct_needs_destroy(type, status);
}

interface CoalesceSide {
	node: BaseNode;
	is_borrowed: boolean;
	/** The temp holding the copy a container read made: it can give it up. */
	temp?: DeclarationNode;
}

/** The values a `??` on a move-only struct chooses between. */
function coalesce_sides(value: BaseNode, status: CheckStatus): CoalesceSide[] {
	const op = ungroup(value) as OperationNode;
	if (op.node_type !== "op" || op.op !== "??" || !is_move_only(op.type, status)) return [];
	// (Two copies of a struct that holds nothing to free do no harm.)
	if (!struct_needs_destroy(op.type, status)) return [];
	return [op.left_value, op.right_value].flatMap((side) => {
		const nested = coalesce_sides(side, status);
		if (nested.length) return nested;
		const node = ungroup(side);
		const read = node as ValueNode;
		const is_borrowed =
			node.node_type === "access"
				? (node as BaseNode & { access: BaseNode }).access.node_type === "access_field"
				: node.node_type === "value" &&
					!read.is_moved &&
					!read.takes_temp &&
					!read.is_enum_shorthand &&
					status.values.some((v) => v.name === read.value);
		return [{ node, is_borrowed, temp: unwrapped_temp(node, status) }];
	});
}

/** The pending temp a `T?` element was read into (`l.at(0)` on a `List<Ow?>`). */
function unwrapped_temp(node: BaseNode, status: CheckStatus): DeclarationNode | undefined {
	if (node.node_type !== "access") return undefined;
	const { target, access } = node as AccessNode;
	if (!(access as AccessFieldNode).generic_unwrap || target.node_type !== "value") return undefined;
	const name = (target as ValueNode).value;
	const decl = status.allocations.find((d) => d.name === name);
	return decl?.is_ref_binding ? undefined : decl;
}

function bind_taken(value: ValueNode, status: CheckStatus): ValueNode {
	const name = `__t_${status.var_name_counter.value++}`;
	const decl = new DeclarationNode(value.start, "private", "const", name, undefined, value);
	// Not a statement of the block being checked: its own temps stay pending.
	status.stack.push(decl);
	check_node(decl, status);
	status.stack.pop();
	status.allocations.push(decl);
	const read = new ValueNode(value.start, name);
	read.takes_temp = true;
	return read;
}

/**
 * Unwrapping a result that something else owns (`r !! x`, `r!`, `try r`)
 * would leave its payload with two owners. Reports it.
 */
export function reject_borrowed_unwrap(
	operand: BaseNode,
	payload: Type | undefined,
	status: CheckStatus,
): void {
	if (!is_move_only(payload, status)) return;
	const what = type_name(written_type(payload!));
	const value = ungroup(operand);
	if (value.node_type === "value") {
		if ((value as ValueNode).takes_temp || (value as ValueNode).is_moved) return;
		const name = (value as ValueNode).value;
		add_error(
			status,
			"unwrap_borrows_payload",
			`cannot take the '${what}' out of '${name}', which still owns it --> move the whole result with 'mv ${name}', or read it in place with 'match'`,
			operand.start,
		);
		return;
	}
	if (value.node_type !== "access") return;
	if ((value as BaseNode & { access: BaseNode }).access.node_type !== "access_field") return;
	add_error(
		status,
		"unwrap_borrows_payload",
		`cannot take the '${what}' out of a field, which still owns it --> read it in place with 'match', and '.copy()' what you keep`,
		operand.start,
	);
}

/**
 * A match binding borrows its payload from the matched value. Moving it out
 * (`mv v`, `return v`, `-> v`) needs a match that owns the value: reports a
 * match that doesn't, and returns true.
 */
export function reject_borrowed_payload_move(value: ValueNode, status: CheckStatus): boolean {
	if (value.is_case_move || value.takes_temp) return false;
	// The arm `r!!`/`try` generates: reject_borrowed_unwrap reported it.
	if (value.value.startsWith("_try_val_")) return false;
	const binding = status.values.findLast((v) => v.name === value.value);
	if (!binding?.case_binding_of || !is_payload_owned(binding.type, status)) return false;
	const from = binding.case_binding_of;
	const fix = from.startsWith("'")
		? `match on 'mv ${from.slice(1, -1)}', or use '${value.value}.copy()'`
		: `use '${value.value}.copy()'`;
	add_error(
		status,
		"borrows_payload_still",
		`'${value.value}' borrows its payload from ${from}, which still owns it, so it cannot be moved --> ${fix}`,
		value.start,
	);
	return true;
}

/**
 * `mv t` of a string that `t` only borrows (`const t = xs.at(0)`,
 * `view t = n.tag`): its owner would free it too.
 */
export function reject_borrowed_string_move(
	value: ValueNode,
	status: CheckStatus,
	to_variable = false,
): boolean {
	if (value.is_case_move || value.takes_temp) return false;
	const binding = status.values.findLast((v) => v.name === value.value);
	if (!binding || binding.case_binding_of || !is_string_borrow(binding)) return false;
	// `for p of array { xs.push(mv p) }` gives away a copy: the array keeps its
	// own. A variable (`mv u = p`) would share the array's string instead.
	if (!to_variable && binding.is_loop_item && !binding.is_ref_binding) return false;
	const is_reported = status.errors.some(
		(e) => e.code === "borrows_payload_still" && e.start === value.start,
	);
	if (is_reported) return true;
	add_error(
		status,
		"borrows_payload_still",
		`'${value.value}' is borrowed from '${binding.borrowed_from}', which still owns it, so it cannot be moved --> use '${value.value}.copy()'`,
		value.start,
	);
	return true;
}

/**
 * `let w` hands a move-only variable to the branch's value. One the branch
 * declared itself is at its last use, so it moves (as `return w` does); any
 * other needs the `mv` spelled.
 */
export function take_yielded_variable(node: LetNode, status: CheckStatus): boolean {
	const read = read_variable(node.value, status);
	if (!read || read.value.is_case_move) return true;
	if (read.binding.case_binding_of) return !reject_borrowed_payload_move(read.value, status);
	if (read.binding.type.is_array || !is_payload_owned(read.binding.type, status)) return true;
	let back = false;
	if (!read.value.is_moved) {
		// `l = match x { ... case _ -> l }` keeps what `l` holds: it moves out
		// and back in.
		const target = status.stack.findLast((n) => n.node_type === "assign") as
			| AssignmentNode
			| undefined;
		back = (target?.left_value as ValueNode | undefined)?.value === read.value.value;
		const block = status.stack.at(-1) as BaseNode & { statements?: BaseNode[] };
		const own =
			back ||
			block?.statements?.some(
				(s) => s.node_type === "declare" && (s as DeclarationNode).name === read.value.value,
			);
		if (!own) {
			add_error(
				status,
				"cannot_copy_string",
				`cannot copy '${read.binding.type.name}' by value — it owns heap resources; use 'mv' to transfer it, or .copy() for a deep copy`,
				node.value.start,
			);
			return false;
		}
		read.value.is_moved = true;
	}
	node.value = bind_taken(read.value, status);
	if (back) forget_move(read.value.value, status);
	return true;
}

/**
 * Whether `branch` moves the binding `name` out: `mv name`, or the whole
 * binding as a `return` or `let` value.
 */
export function moves_binding(branch: BaseNode, name: string): boolean {
	const is_name = (n: BaseNode | undefined): boolean => {
		const v = n && (ungroup(n) as ValueNode);
		return v?.node_type === "value" && v.value === name;
	};
	const visit = (n: BaseNode): boolean => {
		if (n.node_type === "func") return false;
		if (is_name(n) && n.is_moved) return true;
		const call = n as { params?: BaseNode[]; move_param_indices?: number[] };
		if (call.move_param_indices?.some((i) => is_name(call.params?.[i]))) return true;
		if (
			(n.node_type === "return" || n.node_type === "let") &&
			is_name((n as { value?: BaseNode } & BaseNode).value)
		) {
			return true;
		}
		return child_nodes(n).some(visit);
	};
	return visit(branch);
}
