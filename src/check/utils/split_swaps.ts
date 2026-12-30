import add_error from "../../add_error.ts";
import { mono_type_name } from "../../build_common/mono_name.ts";
import { is_nullable_flagged_type } from "../../build_common/nullable_scalar.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import clone_node from "../../nodes/clone_node.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import check_node from "../check_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import { is_struct_without_heap } from "./ownership.ts";
import { replaces_ref_array } from "./replaces_ref_array.ts";
import { is_move_only } from "./take_owned.ts";
import { clone_type } from "./tuple_struct.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * `mv s swap x` on a whole variable is spelled as the two steps it is, ahead
 * of `statement`:
 *
 *     const _swap_0 = mv s   // a copy, of anything copyable
 *     s = x
 *
 * and `statement` reads `mv _swap_0`. What a `ref` parameter names is the
 * caller's, so a `string` or enum taken out of one is copied too: the caller
 * frees its own. Returns the steps, to be checked first.
 */
export function split_swaps(statement: BaseNode, status: CheckStatus): BaseNode[] {
	const steps: BaseNode[] = [];
	const take = (value: BaseNode, type: Type | undefined, is_var = false): DeclarationNode => {
		const name = `_swap_${status.var_name_counter.value++}`;
		const step = new DeclarationNode(
			value.start,
			"private",
			is_var ? "var" : "const",
			name,
			type,
			value,
		);
		steps.push(step);
		return step;
	};
	const read = (taken: DeclarationNode, moves = true): BaseNode => {
		const value = new ValueNode(taken.start, taken.name);
		if (moves) value.is_moved = true;
		return value;
	};
	const split = (
		donor: BaseNode | undefined,
		replacement: BaseNode,
		is_argument = false,
	): BaseNode | undefined => {
		if (replaces_ref_array(donor, status)) return undefined;
		const slot = swapped_variable(donor, status);
		if (!slot) return undefined;
		// (A local that owns nothing is swapped in place.)
		const in_place = !is_argument && !slot.is_ref && !slot.type.is_nullable;
		if (in_place && is_struct_without_heap(slot.type, status)) return undefined;
		const { start } = donor!;
		const place = (): BaseNode => {
			const copy = clone_node(donor!);
			copy.is_moved = undefined;
			return copy;
		};
		const source = place();
		const held = clone_type(slot.type);
		held.is_nullable = undefined;
		const moves = is_move_only(held, status);
		if (moves || (slot.type.name === "string" && !slot.is_ref)) source.is_moved = true;
		if (moves && source.node_type === "access") {
			((source as AccessNode).access as AccessFieldNode).swap_follows = true;
		}
		// (A `const` string would borrow the bytes; a `var` copies them.)
		const taken = take(source, slot.type, slot.is_ref && slot.type.name === "string");
		const name = replacement.node_type === "value" ? (replacement as ValueNode).value : "null";
		if (moves && name !== "null") replacement.is_moved = true;
		const store = new AssignmentNode(start, place(), replacement);
		// What a `ref`, field or `T?` held is the new binding's now: nothing for the store to free.
		store.displaced_is_alias = moves && (slot.is_ref || !!slot.type.is_nullable) && !slot.copies;
		steps.push(store);
		return read(taken, moves || slot.copies);
	};

	if (statement.node_type === "declare") {
		const decl = statement as DeclarationNode;
		const taken = decl.swap && split(decl.value, decl.swap);
		if (taken) {
			decl.value = taken;
			decl.swap = undefined;
		} else if (!decl.swap && !decl.type.name) {
			// `const t = mv s`, `mv t = s`: a copy here too, and so is `var t = s` of a
			// string (`s` may be given another before `t` is read).
			const slot = swapped_variable(decl.value, status);
			const is_var = decl.declaration === "var" && slot?.type.name === "string";
			if (slot?.is_ref && slot.copies && (takes_whole(decl) || is_var)) {
				decl.type = slot.type;
				if (slot.type.name === "string") decl.value!.is_moved = undefined;
			}
		}
	} else if (statement.node_type === "assign") {
		const assign = statement as AssignmentNode;
		const taken = assign.swap && split(assign.right_value, assign.swap);
		if (taken) {
			assign.right_value = taken;
			assign.swap = undefined;
		} else if (!assign.swap && assign.right_value.is_moved) {
			const slot = swapped_variable(assign.right_value, status);
			if (slot?.is_ref && slot.type.name === "string") assign.right_value.is_moved = undefined;
		}
	}

	const visit = (node: BaseNode, is_lazy: boolean): void => {
		const call = node as FunctionCallNode;
		for (const [index, replacement] of call.swap_params ?? []) {
			const donor = call.params[index];
			if (!donor?.is_moved && !call.move_param_indices?.includes(index)) continue;
			const [root] = names_in(donor);
			const reads = names_in(statement).filter((name) => name === root).length;
			const replaced = names_in(replacement).filter((name) => name === root).length;
			if (is_lazy || reads > 1 + replaced) {
				// Any other swap can be built inside the expression.
				if (!swapped_variable(donor, status)?.is_ref) continue;
				const value = place_name(donor);
				add_error(
					status,
					"swap_of_ref_in_expression",
					`'mv ${value} swap ...' is inside an expression that may not run it, or that reads '${value}' again --> bind it first: 'const old = mv ${value} swap ...'`,
					donor.start,
				);
				continue;
			}
			let taken = split(donor, replacement, true);
			if (!taken) {
				donor.is_moved = true;
				const step = take(donor, undefined);
				step.swap = replacement;
				taken = read(step);
			}
			call.params[index] = taken;
			call.swap_params!.delete(index);
		}
		if (BLOCKS.has(node.node_type)) {
			// The statements inside split their own.
			if (node.node_type === "func") return;
			const once = node.node_type === "if" || node.node_type === "match";
			for (const child of child_nodes(node)) {
				if (child.node_type !== "branch" && child.node_type !== "block") {
					visit(child, is_lazy || !once);
				}
			}
			return;
		}
		const right = LAZY.has((node as OperationNode).op) && (node as OperationNode).right_value;
		for (const child of child_nodes(node)) visit(child, is_lazy || child === right);
	};
	visit(statement, false);
	return steps;
}

const BLOCKS = new Set(["func", "if", "match", "switch", "while", "for", "block", "async_block"]);
const LAZY = new Set(["&&", "||", "??", "!!"]);

function takes_whole(decl: DeclarationNode): boolean {
	return !!decl.value?.is_moved || decl.declaration === "mv";
}

function names_in(node: BaseNode): string[] {
	const own = node.node_type === "value" ? [(node as ValueNode).value] : [];
	return own.concat(...child_nodes(node).map(names_in));
}

/** The variable `node` names, when a swap on it can be split: its type, without the `ref`. */
function swapped_variable(
	node: BaseNode | undefined,
	status: CheckStatus,
): { type: Type; is_ref: boolean; copies: boolean } | undefined {
	if (node?.node_type === "access") return swapped_field(node as AccessNode, status);
	if (node?.node_type !== "value") return undefined;
	const binding = status.values.findLast((v) => v.name === (node as ValueNode).value);
	if (!binding?.type.name || binding.is_ref_binding) return undefined;
	const type = clone_type(binding.type);
	const is_ref = !!type.is_ref;
	type.is_ref = undefined;
	if (type.is_array || type.is_view || type.name === "func") return undefined;
	if (type.is_nullable && !is_nullable_flagged_type(type, status)) return undefined;
	const is_string = type.name === "string";
	const copies = is_string || status.enums.some((e) => e.name === type.name);
	return { type: is_string ? new Type("string") : type, is_ref, copies };
}

/** A `T?` field with a null flag of its own: a swap in place would leave the flag. */
function swapped_field(
	access: AccessNode,
	status: CheckStatus,
): { type: Type; is_ref: boolean; copies: boolean } | undefined {
	if (access.access.node_type !== "access_field") return undefined;
	const field_name = (access.access as AccessFieldNode).name;
	const target = clone_node(access.target);
	const errors = status.errors.length;
	const checked = check_node(target, status);
	status.errors.length = errors;
	if (!checked) return undefined;
	const owner = mono_type_name(type_from_value_node(target, status));
	const field = structs_named(status.structs, owner)
		.at(-1)
		?.fields.find((f) => f.name === field_name);
	if (!field || !is_nullable_flagged_type(field.type, status)) return undefined;
	if (field.type.is_array || field.type.is_view) return undefined;
	return { type: clone_type(field.type), is_ref: true, copies: false };
}

/** `h.a.b`, for a message. */
export function place_name(node: BaseNode): string {
	if (node.node_type !== "access") return names_in(node)[0] ?? "...";
	const { target, access } = node as AccessNode;
	return `${place_name(target)}.${(access as AccessFieldNode).name}`;
}
