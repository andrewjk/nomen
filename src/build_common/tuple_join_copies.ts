import type BuildStatus from "../build_c/BuildStatus.ts";
import { is_whole_assigned } from "../check/utils/reassigned_array.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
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

/**
 * The string fields a store of `value` into a tuple that owns every string
 * field must copy: what the value doesn't hand over. Like
 * tuple_join_arm_copies, plus:
 *
 * - a branch (`if`/`match`/`switch`): none — its arms copy for themselves;
 * - a `!!` join: none — it already owns every field;
 * - a match binding whose payload the match hands out (`moves_payload`):
 *   none;
 * - a moved tuple local: the fields its owner hadn't recorded as owned
 *   (`recorded`), since the rest move over with it;
 * - any other variable: every field (its owner keeps its own).
 */
export function tuple_store_copies(
	value: BaseNode,
	fields: string[],
	heap_strings: Set<string> | undefined,
	recorded: (name: string) => Set<string>,
	moved_owns = false,
): string[] {
	let v = value;
	while (v.node_type === "grouped") v = (v as unknown as { value: BaseNode }).value;
	switch (v.node_type) {
		case "if":
		case "match":
		case "switch":
			return [];
		case "op":
			return (v as OperationNode).op === "!!"
				? []
				: tuple_join_arm_copies(v, fields, heap_strings, moved_owns);
		case "value": {
			const named = v as ValueNode;
			if (named.moves_payload) return [];
			if (!named.is_moved) return fields;
			const owned = recorded(String(named.value));
			return fields.filter((f) => !owned.has(f));
		}
		default:
			return tuple_join_arm_copies(v, fields, heap_strings, moved_owns);
	}
}

/**
 * The string fields of a tuple local that owns all of them, or undefined
 * when it keeps the per-field records (only the fields its initializer
 * handed over are its own). A local owns every field when stores into it
 * could otherwise leave it owning some fields on one path and not another:
 * a `var` the function assigns as a whole later, and a local a branch
 * (`match`, `if`, `switch`) yields into. Each store then copies what its
 * value doesn't hand over (tuple_store_copies).
 */
export function tuple_local_owned_fields(
	decl: DeclarationNode,
	status: BuildStatus,
): string[] | undefined {
	if (decl.name.startsWith("_tuple_dst_") || !decl.value) return undefined;
	if (decl.declaration !== "var" && decl.declaration !== "const") return undefined;
	const fields = tuple_join_string_fields(decl.type, status);
	if (!fields) return undefined;
	let init = decl.value;
	while (init?.node_type === "grouped") init = (init as unknown as { value: BaseNode }).value;
	if (
		init &&
		(init.node_type === "if" || init.node_type === "match" || init.node_type === "switch")
	) {
		return fields;
	}
	const func = status.current_function;
	if (decl.declaration === "var" && func && is_whole_assigned(func, decl.name)) return fields;
	return undefined;
}
