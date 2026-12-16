import type BuildStatus from "../build_c/BuildStatus.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type Type from "../nodes/Type.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import { direct_string_fields } from "./has_string_fields.ts";
import { is_producer_call } from "./string_return_analysis.ts";
import tuple_return_owned_element from "./tuple_return_owned_element.ts";

/**
 * `r !! fallback` yielding a tuple that holds strings: the binding owns every
 * string field, on both arms. This picks the fields an arm must copy so that
 * holds: none for a call's result (a fresh value the binding takes over),
 * the fields of a tuple literal whose element doesn't already own its string
 * (a literal, a borrowed variable — `mv s` and fresh expressions own theirs),
 * and every field of anything else (a variable's value, which its owner
 * keeps).
 *
 * Returns undefined when the type isn't a tuple with string fields.
 */
export function tuple_join_string_fields(
	type: Type | undefined,
	status: BuildStatus,
): string[] | undefined {
	if (!type?.name?.startsWith("_Tuple_") || type.is_array || type.is_nullable) return undefined;
	const st = status.structs.find((s) => s.name === type.name && !s.is_simple_type);
	const fields = st ? direct_string_fields(st).map((f) => f.name) : [];
	return fields.length ? fields : undefined;
}

/**
 * The string fields `arm` must copy (see tuple_join_string_fields).
 * `moved_owns`: a moved value always hands over an owned string (the C
 * backend, where every string local owns its buffer and isn't listed in
 * `heap_strings`).
 */
export function tuple_join_arm_copies(
	arm: BaseNode,
	fields: string[],
	heap_strings: Set<string> | undefined,
	moved_owns = false,
): string[] {
	if (arm.node_type === "func_call") {
		const call = arm as FunctionCallNode;
		if (String(call.name ?? "").startsWith("_Tuple_")) {
			return fields.filter((f) => {
				const element = call.params[parseInt(f.replace(/^_/, ""), 10)];
				if (!element) return true;
				if (moved_owns && element.node_type === "value" && (element as ValueNode).is_moved) {
					return false;
				}
				return !tuple_return_owned_element(element, heap_strings, true);
			});
		}
	}
	return is_producer_call(arm) ? [] : fields;
}
