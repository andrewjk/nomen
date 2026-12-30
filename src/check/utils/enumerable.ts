import add_error from "../../add_error.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * An `Enumerable<T>` conformer (core/System/Enumerable.nm): its `at(self,
 * int i)` contract bounds `i` by one of its own int fields (`i < self.length`
 * on `List`/`StableList`, `self.count` on `LinkedList`/`Tree`,
 * `self.node_count` on `Graph`, or a user conformer's own field). That field
 * is the element count: the checker tracks its value, and `for x of` counts
 * up to it reading `.at(i)`. Declared conformance is the trigger — a struct
 * with the same members but no `: Enumerable<T>` gets none of this — and the
 * bound is checked where the conformance is declared
 * (`check_enumerable_bound`).
 */
export interface EnumerableShape {
	at: FunctionNode;
	/** The field path below `self` that `at`'s contract bounds the index
	 *  by: `count`, or `items.length` for a container wrapping a List. */
	count_field: string;
}

const cache = new WeakMap<StructNode, EnumerableShape | null>();

export function enumerable_shape(struct: StructNode): EnumerableShape | undefined {
	if (!struct.traits.includes("Enumerable")) return undefined;
	const cached = cache.get(struct);
	if (cached !== undefined) return cached ?? undefined;
	const found = bounded_at(struct);
	cache.set(struct, found ?? null);
	return found;
}

/**
 * The error for an `Enumerable` conformer whose `at` doesn't bound its index
 * by one of its own int fields: `for x of` would have no count to iterate to.
 * Reported once, on the declaration (not on each monomorphization).
 */
export function check_enumerable_bound(struct: StructNode, status: CheckStatus): void {
	if (!struct.traits.includes("Enumerable") || struct.generic_name) return;
	if (!struct.functions.some((f) => f.name === "at")) return; // missing-method error covers it
	if (bounded_at(struct)) return;
	add_error(
		status,
		"enumerable_at_unbounded",
		`Type '${struct.source_name ?? struct.name}' conforms to 'Enumerable' but its 'at' doesn't bound the index by one of its int fields --> declare it as 'at = (self, int i: i >= 0 && i < self.count, ref out T)'`,
		struct.start,
	);
}

function bounded_at(struct: StructNode): EnumerableShape | undefined {
	let found: EnumerableShape | undefined;
	for (const f of struct.functions) {
		if (f.name !== "at" || f.is_static) continue;
		if (!f.params.some((p) => p.is_self_param)) continue;
		const params = f.params.filter((p) => !p.is_self_param);
		if (params.length !== 1 || params[0].type?.name !== "int") continue;
		const field = self_field_read(params[0].constraint, struct);
		if (field) {
			found = { at: f, count_field: field };
			break;
		}
	}
	return found;
}

/** The struct of a value's type (generic, mono or plain), if it is Enumerable. */
export function enumerable_shape_of(
	type: Type | undefined,
	status: CheckStatus,
): (EnumerableShape & { struct: StructNode }) | undefined {
	if (!type?.name || type.is_array) return undefined;
	const struct = structs_named(status.structs, type.name).at(0);
	const shape = struct ? enumerable_shape(struct) : undefined;
	return shape && struct ? { ...shape, struct } : undefined;
}

/**
 * The first `self.<path>` a contract reads, as a dotted path below `self`:
 * an int field of `struct` (`self.count` → "count"), or a field chain
 * (`self.items.length` → "items.length", a container wrapping a `List`).
 */
function self_field_read(node: BaseNode | undefined, struct: StructNode): string | undefined {
	if (!node || typeof node !== "object") return undefined;
	const chain = node.node_type === "access" ? field_chain(node) : undefined;
	if (chain && chain[0] === "self" && chain.length >= 2) {
		const field = struct.fields.find((f) => f.name === chain[1]);
		const is_int = field && (field.type?.name === "int" || !field.type?.name);
		if (field && (chain.length > 2 || is_int)) return chain.slice(1).join(".");
	}
	for (const key of Object.keys(node)) {
		if (key === "parent" || key === "scope" || key === "type") continue;
		const v = (node as unknown as Record<string, unknown>)[key];
		const items = Array.isArray(v) ? v : [v];
		for (const item of items) {
			if (item && typeof item === "object" && "node_type" in item) {
				const found = self_field_read(item as BaseNode, struct);
				if (found) return found;
			}
		}
	}
	return undefined;
}

/** `self.a.b` → ["self", "a", "b"]; undefined for anything but field reads. */
function field_chain(node: BaseNode): string[] | undefined {
	if (node.node_type === "value") return [(node as ValueNode).value];
	if (node.node_type !== "access") return undefined;
	const access = node as AccessNode;
	if (access.access.node_type !== "access_field") return undefined;
	const head = field_chain(access.target);
	return head ? [...head, (access.access as AccessFieldNode).name] : undefined;
}
