import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * An INDEXED container: a struct with an `at(self, int i)` whose contract
 * bounds `i` by one of its own int fields (`i < self.length` on `List` and
 * `StableList`, `self.count` on `LinkedList`/`Tree`, `self.node_count` on
 * `Graph`, or any user struct with that shape). That field is the element
 * count: the checker tracks its value, and a `length` count lets `for x of`
 * iterate elements. These facts come from the shape, never the type's name.
 */
export interface IndexedShape {
	at: FunctionNode;
	/** The field `at`'s contract bounds the index by. */
	count_field: string;
}

const cache = new WeakMap<StructNode, IndexedShape | null>();

export function indexed_shape(struct: StructNode): IndexedShape | undefined {
	const cached = cache.get(struct);
	if (cached !== undefined) return cached ?? undefined;
	let found: IndexedShape | undefined;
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
	cache.set(struct, found ?? null);
	return found;
}

/** The struct of a value's type (generic, mono or plain), if it is indexed. */
export function indexed_shape_of(
	type: Type | undefined,
	status: CheckStatus,
): (IndexedShape & { struct: StructNode }) | undefined {
	if (!type?.name || type.is_array) return undefined;
	const struct = status.structs.find((s) => s.name === type.name);
	const shape = struct ? indexed_shape(struct) : undefined;
	return shape && struct ? { ...shape, struct } : undefined;
}

/** The first `self.<field>` (an int field of `struct`) a contract reads. */
function self_field_read(node: BaseNode | undefined, struct: StructNode): string | undefined {
	if (!node || typeof node !== "object") return undefined;
	if (node.node_type === "access") {
		const access = node as AccessNode;
		if (
			access.target.node_type === "value" &&
			(access.target as ValueNode).value === "self" &&
			access.access.node_type === "access_field"
		) {
			const name = (access.access as AccessFieldNode).name;
			const field = struct.fields.find((f) => f.name === name);
			if (field && (field.type?.name === "int" || !field.type?.name)) return name;
		}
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
