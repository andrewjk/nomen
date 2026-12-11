import type FunctionNode from "../nodes/FunctionNode.ts";
import type StructNode from "../nodes/StructNode.ts";

/**
 * The struct's deep-copy method — the one the compiler calls on its own when
 * it copies a value of the struct (`Array.copy()` per element, a payload or
 * field copy, a wrapper's slot copy) — or undefined when it has none. That
 * is a zero-argument `copy(self)` that is either synthesized (an eligible
 * `mv struct` gets one automatically) or declared through `Copyable`. A
 * hand-written `copy` on a struct that doesn't declare `Copyable` is an
 * ordinary method: callers can call it, but the compiler never does
 * (docs/HARDCODED_NAMES.md §6).
 */
export function copy_protocol_method(struct: StructNode | undefined): FunctionNode | undefined {
	if (!struct) return undefined;
	const copy = struct.functions.find(
		(f) => f.name === "copy" && f.params.filter((p) => !p.is_self_param).length === 0,
	);
	if (!copy) return undefined;
	if (copy.is_synthesized_copy || struct.traits.includes("Copyable")) return copy;
	return undefined;
}

/** Whether the struct has a deep-copy method the compiler may call. */
export function has_copy_protocol(struct: StructNode | undefined): boolean {
	return !!copy_protocol_method(struct);
}
