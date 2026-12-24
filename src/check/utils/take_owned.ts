import add_error from "../../add_error.ts";
import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import type LetNode from "../../nodes/LetNode.ts";
import type Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import check_node from "../check_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import { wrapped_type_arg } from "./generic_arg_wrap.ts";
import { ungroup } from "./hoist_array_temp.ts";
import { is_owning_struct_type_requiring_move, type_owns_heap } from "./ownership.ts";
import { clone_type } from "./tuple_struct.ts";
import type_name from "./type_name.ts";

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
	const what = type_name(wrapped_type_arg(payload!.name) ?? payload!);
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
 * `let w` hands a move-only variable to the branch's value. One the branch
 * declared itself is at its last use, so it moves (as `return w` does); any
 * other needs the `mv` spelled.
 */
export function take_yielded_variable(
	node: LetNode,
	status: CheckStatus,
): boolean {
	const read = read_variable(node.value, status);
	if (!read || read.value.is_case_move) return true;
	if (read.binding.case_binding_of) return !reject_borrowed_payload_move(read.value, status);
	if (!is_move_only(read.binding.type, status)) return true;
	let back = false;
	if (!read.value.is_moved) {
		// `l = match x { ... case _ -> l }` keeps what `l` holds: it moves out
		// and back in.
		const target = status.stack.findLast((n) => n.node_type === "assign") as
			| AssignmentNode
			| undefined;
		back = (target?.left_value as ValueNode | undefined)?.value === read.value.value;
		const block = status.stack.at(-1) as BaseNode & { statements?: BaseNode[] };
		const own = back || block?.statements?.some(
			(s) => s.node_type === "declare" && (s as DeclarationNode).name === read.value.value,
		);
		if (!own) {
			add_error(
				status,
				"cannot_copy_string",
				`cannot copy '${read.binding.type.name}' by value — it owns heap resources; use .copy() or mv`,
				node.value.start,
			);
			return false;
		}
		read.value.is_moved = true;
	}
	node.value = bind_taken(read.value, status);
	if (back) status.moved_variables?.delete(read.value.value);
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
