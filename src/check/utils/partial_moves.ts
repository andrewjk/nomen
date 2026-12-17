import { mono_type_name } from "../../build_common/mono_name.ts";
import type { ErrorCode } from "../../error_codes.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * Partial moves: `mv root.field` (no swap) takes one field out of a value the
 * function owns — a local, an `mv` parameter, or the receiver of a consuming
 * method — and the root then frees only its remaining fields.
 *
 * Allowed when:
 *  - the root is owned here (not a borrowed parameter or `ref` binding) and
 *    is a value struct;
 *  - the type has no `#destroy` (which would see a hollow field) and no
 *    finishers (it must be finished instead) — except on `self` inside one
 *    of the type's own finishers, where `#destroy` doesn't run;
 *  - the root is not a module-level global;
 *  - the move happens in the block that declares the root (a parameter: the
 *    function body's top level), so it happens on every path past it and
 *    the backends need no runtime flags.
 *
 * The move is recorded in `moved_variables` as `root.field`.
 */
export function check_partial_move(
	value: BaseNode,
	status: CheckStatus,
): { error?: { code: ErrorCode; message: string } } | undefined {
	if (value.node_type !== "access") return undefined;
	const access = value as AccessNode;
	if (access.access.node_type !== "access_field" || access.target.node_type !== "value") {
		return undefined;
	}
	const root = (access.target as ValueNode).value;
	const field = (access.access as AccessFieldNode).name;
	// Calls can be checked more than once (overload resolution, re-checks,
	// sometimes on a throwaway status clone): re-record, don't re-judge.
	if (access.partial_move) {
		(status.moved_variables ??= new Set()).add(`${root}.${field}`);
		return {};
	}
	const binding = status.values.findLast((v) => v.name === root);
	if (!binding || binding.type.is_array || binding.type.is_nullable || binding.type.is_ref) {
		return undefined;
	}
	const name = binding.type.type_args?.length ? mono_type_name(binding.type) : binding.type.name;
	const struct =
		status.structs.findLast((s) => s.name === name) ??
		status.structs.findLast((s) => s.name === binding.type.name);
	if (!struct || struct.is_class || struct.is_simple_type) return undefined;
	if (!struct.fields.some((f) => f.name === field)) return undefined;

	// A module-level binding is a global any function can read: a moved-out
	// field can't be tracked there (the swap form still works).
	const func = status.current_function as FunctionNode | undefined;
	if (!func || binding.decl_depth === 0) return undefined;
	const in_own_finisher = root === "self" && !!func?.is_final && binding.is_param;
	if (binding.is_param && !binding.is_moved && !in_own_finisher) return undefined;
	if (binding.is_ref_binding || binding.is_slot_borrow) return undefined;

	const has_destroy = struct.functions.some((f) => f.name === "#destroy");
	const has_finishers = struct.functions.some((f) => f.is_final);
	if ((has_destroy || has_finishers) && !in_own_finisher) {
		return {
			error: {
				code: "cannot_move_field_out",
				message: has_destroy
					? `cannot mv '${field}' out of '${root}' — ${struct.name} has a #destroy, which would run on the rest; take it apart in a 'final func' of ${struct.name}, or use 'mv ... swap <replacement>'`
					: `cannot mv '${field}' out of '${root}' — ${struct.name} must be finished; take it apart in one of its 'final func's`,
			},
		};
	}
	const home_depth = binding.is_param ? status.function_body_depth : binding.decl_depth;
	if (home_depth === undefined || home_depth !== status.scope_depth) {
		return {
			error: {
				code: "field_move_outside_block",
				message: `cannot mv '${field}' out of '${root}' here — a field can only be moved out in the block that declares '${root}' (or use 'mv ... swap <replacement>')`,
			},
		};
	}
	const key = `${root}.${field}`;
	if (status.moved_variables?.has(key) || status.moved_variables?.has(root)) {
		return { error: { code: "use_after_mv", message: `Variable '${key}' used after mv` } };
	}
	(status.moved_variables ??= new Set()).add(key);
	access.partial_move = true;
	return {};
}

/** Whether any field of `root` has been moved out. */
export function is_partially_moved(root: string, status: CheckStatus): boolean {
	if (!status.moved_variables?.size) return false;
	const prefix = `${root}.`;
	for (const name of status.moved_variables) if (name.startsWith(prefix)) return true;
	return false;
}
