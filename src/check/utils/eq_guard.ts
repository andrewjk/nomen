import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";

const caches = {
	EQ: new WeakMap<FunctionNode, number[]>(),
	ORDER: new WeakMap<FunctionNode, number[]>(),
};

/**
 * The type-parameter indexes a generic method's body guards with
 * `<P>_HAS_EQ` (`if T_HAS_EQ { … }` in `List.contains`). The guard folds to
 * `false` when the argument has no `==`, so the body still compiles for
 * every instantiation — but the method then silently does nothing, so a
 * call needs `==` on those arguments. This is what makes a method an
 * equality search, whatever it's called. `ORDER` finds `<P>_HAS_ORDER`
 * guards (`List.sort`) the same way, for `<`.
 */
export default function eq_guarded_params(
	generic: StructNode,
	func: FunctionNode,
	guard: "EQ" | "ORDER" = "EQ",
): number[] {
	const cache = caches[guard];
	const cached = cache.get(func);
	if (cached) return cached;
	const names = new Map(generic.type_params.map((p, i) => [`${p}_HAS_${guard}`, i]));
	const found = new Set<number>();
	const seen = new Set<object>();
	const visit = (node: unknown): void => {
		if (!node || typeof node !== "object" || seen.has(node)) return;
		seen.add(node);
		if (Array.isArray(node)) {
			for (const item of node) visit(item);
			return;
		}
		const n = node as BaseNode;
		if (n.node_type === "value") {
			const index = names.get(String((n as ValueNode).value));
			if (index !== undefined) found.add(index);
		}
		for (const key of Object.keys(n)) {
			if (key === "parent" || key === "scope" || key === "type") continue;
			visit((n as unknown as Record<string, unknown>)[key]);
		}
	};
	if (names.size) visit(func.statements);
	const result = [...found];
	cache.set(func, result);
	return result;
}
