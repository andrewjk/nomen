import add_error from "../../add_error.ts";
import is_compiler_temp_name from "../../build_common/is_compiler_temp_name.ts";
import { call_returns_borrow } from "../../build_common/string_return_analysis.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import { is_box_type } from "./box.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * The read-only variable whose own storage `target` names: a `const` local, a
 * plain parameter, or plain `self`. Undefined when changing `target` is fine.
 *
 * Follows fields (`q.m`, `w.s.m`, and `b.__value`, the rewrite of a `Box`'s
 * `b.bump()`) and elements a method lends (`q.items.at(i)`). A `Box` owns its
 * pointee (SPEC, "Box"), so a const box's pointee is const too. A `ref`, a
 * `view`, a class handle or a trait value along the way leads to someone
 * else's storage, which a const handle may still change.
 */
export function read_only_root(target: BaseNode, status: CheckStatus): StackValue | undefined {
	// The library's deliberate exceptions: a slot's address, a layout cache.
	if (status.in_unsafe) return undefined;
	let node: BaseNode = target;
	for (;;) {
		const type = type_from_value_node(node, status);
		if (!type || type.is_view) return undefined;
		// An atomic is there to be changed through shared, read-only access.
		if (type.name?.startsWith("Atomic")) return undefined;
		if (
			type.name &&
			!is_box_type(type.name, status.structs) &&
			structs_named(status.structs, type.name).some((s) => s.is_class)
		) {
			return undefined;
		}
		if (node.node_type === "value") {
			const name = (node as ValueNode).value;
			let binding = status.values.findLast((v) => v.name === name);
			// A `ref` alias changes the variable it was taken from. (A lock's
			// `with` binding is the way to change what the lock guards.)
			const followed = new Set<StackValue>();
			while (binding?.ref_source && !binding.is_with_binding && !followed.has(binding)) {
				followed.add(binding);
				const source: string = binding.ref_source;
				binding = status.values.findLast((v) => v.name === source);
				if (binding?.type.is_view) return undefined;
			}
			// A local that borrows is as const as what it borrows from.
			if (binding?.type.is_const_ref) return binding;
			if (!binding || binding.borrowed_from || binding.type.is_ref) return undefined;
			// A destructured temporary hands its fields over to the pattern.
			if (binding.declaration !== "const" || is_compiler_temp_name(binding.name)) return undefined;
			return binding;
		}
		if (node.node_type !== "access") return undefined;
		const { access, target: base } = node as AccessNode;
		if (access.node_type === "access_func") {
			// Only a borrow (`ref out T`) is part of the receiver.
			if (!call_returns_borrow(access)) return undefined;
		} else if (access.node_type !== "access_field" || type.is_ref) {
			return undefined;
		}
		node = base;
	}
}

/** Report a change to `target` if it is a read-only variable's storage. */
export function reject_read_only_change(
	target: BaseNode,
	status: CheckStatus,
	start: number,
): boolean {
	const root = read_only_root(target, status);
	if (!root) return false;
	report_read_only_change(root, status, start);
	return true;
}

export function report_read_only_change(
	root: StackValue,
	status: CheckStatus,
	start: number,
): void {
	if (root.name === "self") {
		add_error(
			status,
			"cannot_mutate_self",
			`Cannot mutate 'self' — it is immutable; declare as 'ref self' to allow mutation`,
			start,
		);
		return;
	}
	const hint = root.is_param ? ` — declare the parameter 'ref' to change the caller's value` : "";
	add_error(status, "update_const", `Update to const: ${root.name}${hint}`, start);
}
