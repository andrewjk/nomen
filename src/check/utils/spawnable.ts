import type StructNode from "../../nodes/StructNode.ts";

/**
 * Does `X(...)` on this struct construct through the deferred-call special
 * form (docs/ASYNC.md, "The construction special form")? A struct that
 * conforms to `Spawnable<T>` and writes no `#init` of its own: `Thread` and
 * `Coroutine`, and any user launcher with the same handle fields. A
 * conformer that writes an `#init` (a wrapper over a `Thread`, say)
 * constructs ordinarily.
 */
export default function is_spawnable_construction(struct: StructNode | undefined): boolean {
	if (!struct?.traits.includes("Spawnable")) return false;
	return !struct.functions.some((f) => f.name === "#init" && !f.is_synthesized_init);
}
