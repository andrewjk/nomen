import { mono_type_name } from "../../build_common/mono_name.ts";
import string_literal_length from "../../build_common/string_literal_length.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import OperationNode from "../../nodes/OperationNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { reads_place } from "./assigned_constraint.ts";
import { expr_to_string } from "./flow_bounds.ts";
import { ungroup } from "./hoist_array_temp.ts";
import { record_field_facts } from "./value_facts.ts";

/**
 * What a struct's generated constructor sets each field to: `P(3)` sets `i` to
 * `3`. Undefined for a written `#init`, which may do anything, and for a value
 * that runs code, which can't be read a second time.
 */
function fields_set_by(node: BaseNode, status: CheckStatus): Map<string, BaseNode> | undefined {
	node = ungroup(node);
	if (node.node_type !== "func_call") return undefined;
	const call = node as FunctionCallNode;
	const struct = struct_made_by(call, status);
	if (!struct) return undefined;
	const inits = struct.functions.filter((f) => f.name === "#init");
	if (inits.length !== 1 || inits[0].has_body || call.param_names) return undefined;
	const params = inits[0].params.filter((p) => !p.is_self_param);
	if (params.length !== call.params.length) return undefined;
	const set = new Map<string, BaseNode>();
	for (const [i, arg] of call.params.entries()) {
		const value = without_temporary(arg, status);
		if (!only_reads(value, status)) return undefined;
		set.set(params[i].name, value);
	}
	return set;
}

function struct_made_by(call: FunctionCallNode, status: CheckStatus): StructNode | undefined {
	return (
		status.structs.findLast((s) => s.name === call.name && !s.is_generic) ??
		(call.type?.type_args?.length
			? structs_named(status.structs, mono_type_name(call.type)).at(-1)
			: undefined)
	);
}

/** The value of an argument that the checker moved into a variable of its own. */
function without_temporary(arg: BaseNode, status: CheckStatus): BaseNode {
	arg = ungroup(arg);
	if (arg.node_type !== "value") return arg;
	const { value: name } = arg as ValueNode;
	if (!name.startsWith("_param_")) return arg;
	const temp = status.allocations.findLast(
		(a) => a.node_type === "declare" && (a as DeclarationNode).name === name,
	) as DeclarationNode | undefined;
	return temp?.value ? ungroup(temp.value) : arg;
}

function only_reads(node: BaseNode, status: CheckStatus): boolean {
	node = ungroup(node);
	switch (node.node_type) {
		case "value":
			return true;
		case "op":
			return child_nodes(node).every((child) => only_reads(child, status));
		case "access": {
			const { target, access } = node as AccessNode;
			return access.node_type === "access_field" && only_reads(target, status);
		}
		case "func_call":
			return fields_set_by(node, status) !== undefined;
		default:
			return false;
	}
}

/** `goal` with each field read of a value being made (`P(3).i`) as what it is set to (`3`). */
export function read_constructed(goal: BaseNode, status: CheckStatus): BaseNode {
	if (goal.node_type === "op") {
		const { start, op, left_value, right_value, type } = goal as OperationNode;
		const left = left_value && read_constructed(left_value, status);
		const right = right_value && read_constructed(right_value, status);
		if (left === left_value && right === right_value) return goal;
		return new OperationNode(start, op, left, right, type);
	}
	if (goal.node_type !== "access") return goal;
	const { start, target, access } = goal as AccessNode;
	if (access.node_type !== "access_field") return goal;
	const { name } = access as AccessFieldNode;
	const owner = ungroup(read_constructed(target, status));
	const set = fields_set_by(owner, status)?.get(name);
	if (set) return set;
	if (name === "length" && owner.node_type === "value") {
		const text = (owner as ValueNode).value;
		if (text.startsWith('"')) return new ValueNode(start, String(string_literal_length(text)));
	}
	return owner === target ? goal : new AccessNode(start, owner, access);
}

/**
 * After `place = Range(a, b)`: what is known of `a` and `b` holds for its fields. Not
 * of one read from what `place` is part of: `r = Range(1, r.lo)` read the old `lo`.
 */
export function record_constructed_facts(
	place: BaseNode,
	value: BaseNode,
	status: CheckStatus,
): void {
	const root = expr_to_string(place, status)?.split(".")[0];
	if (!root) return;
	for (const [name, set] of fields_set_by(value, status) ?? []) {
		if (reads_place(set, root)) continue;
		const field = new AccessNode(place.start, place, new AccessFieldNode(place.start, name));
		record_field_facts(field, set, status);
		record_constructed_facts(field, set, status);
	}
}
