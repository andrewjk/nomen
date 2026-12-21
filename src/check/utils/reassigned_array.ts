import type AccessNode from "../../nodes/AccessNode.ts";
import type ArrayValuesNode from "../../nodes/ArrayValuesNode.ts";
import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";

const CACHE = new WeakMap<FunctionNode, Map<string, BaseNode[]>>();

/** Links out of the tree (or back up it) that the walk must not follow. */
const SKIPPED_KEYS = new Set(["scope", "type", "resolved_function", "parent", "unwrap_source"]);

/**
 * The values a function body assigns to each name as a whole (`b = ...`,
 * not `b.x = ...` or `b.set(...)`), as written. Names only: a shadowing
 * binding of the same name is included.
 */
function whole_assignments(func: FunctionNode): Map<string, BaseNode[]> {
	const cached = CACHE.get(func);
	if (cached) return cached;
	const assigned = new Map<string, BaseNode[]>();
	const seen = new Set<object>();
	const walk = (value: unknown): void => {
		if (!value || typeof value !== "object" || seen.has(value)) return;
		seen.add(value);
		if (Array.isArray(value)) {
			for (const item of value) walk(item);
			return;
		}
		const node = value as BaseNode;
		if (node.node_type === "assign") {
			const assign = node as AssignmentNode;
			if (assign.left_value?.node_type === "value" && assign.right_value) {
				const name = (assign.left_value as ValueNode).value;
				assigned.set(name, [...(assigned.get(name) ?? []), assign.right_value]);
			}
		}
		for (const key of Object.keys(value)) {
			if (!SKIPPED_KEYS.has(key)) walk((value as Record<string, unknown>)[key]);
		}
	};
	walk(func.statements);
	CACHE.set(func, assigned);
	return assigned;
}

/** Whether `func` assigns the name as a whole anywhere (`s = ...`). */
export function is_whole_assigned(func: FunctionNode, name: string): boolean {
	return !!whole_assignments(func).get(name)?.length;
}

/**
 * Whether `func` later assigns the array local `decl` a value whose length
 * can differ from its initializer's: a call result (`b = grow(n)`), a
 * concatenation or repeat (`b = b + [1]`), or (for a binding declared `T[]`)
 * a literal with another element count. Such a local can't live in fixed storage sized by its first value.
 * A same-length literal, a copy or a move of another array keeps the fixed
 * form (and its compile-time length).
 */
export default function reassigned_with_other_length(
	func: FunctionNode,
	decl: DeclarationNode,
	declared_unsized: boolean,
): boolean {
	const initial =
		decl.value?.node_type === "array" ? (decl.value as ArrayValuesNode).values.length : undefined;
	return (whole_assignments(func).get(decl.name) ?? []).some((written) => {
		let value = written;
		while (value.node_type === "grouped") value = (value as unknown as { value: BaseNode }).value;
		switch (value.node_type) {
			case "func_call":
			case "op":
				return true;
			// A branch's arms may each be any length (an inferred literal's
			// length still types the binding).
			case "if":
			case "match":
			case "switch":
				return declared_unsized || initial === undefined;
			case "array":
				// Only for a binding declared `T[]`: an inferred one takes
				// its literal's length as its type, and a literal of another
				// length is the "lengths must match" error.
				return declared_unsized && (value as ArrayValuesNode).values.length !== initial;
			case "access": {
				const access = (value as AccessNode).access as { node_type: string; name?: string };
				return access.node_type === "access_func" && access.name !== "copy";
			}
			default:
				return false;
		}
	});
}
