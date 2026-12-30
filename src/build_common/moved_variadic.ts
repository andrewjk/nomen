import { clone_type } from "../nodes/clone_node.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type TraitNode from "../nodes/TraitNode.ts";
import { struct_needs_destroy } from "./destroy_analysis.ts";
import { direct_string_fields } from "./has_string_fields.ts";
import { mono_type_name, type StructTable } from "./mono_name.ts";
import { moved_param_is_consumed } from "./scan_moved_param_consumed.ts";
import { structs_named } from "./structs_named.ts";

type VariadicTable = StructTable & { structs: StructNode[]; traits: TraitNode[] };

/**
 * The element struct of a `mv ...T` parameter whose elements the callee must
 * destroy at exit: a non-class struct with resources to reclaim, when
 * neither the pack nor a `for` binding over it is consumed by the body.
 */
export function moved_variadic_elem_struct(
	func: FunctionNode,
	param: FunctionNode["params"][number],
	status: VariadicTable,
): StructNode | undefined {
	if (!param.is_variadic || !param.is_moved || param.type.is_nullable) return undefined;
	const elem = clone_type(param.type);
	elem.is_array = false;
	const elem_struct = structs_named(status.structs, mono_type_name(elem)).find(
		(s) => !s.is_simple_type && !s.is_generic,
	);
	if (!elem_struct || elem_struct.is_class) return undefined;
	if (
		!struct_needs_destroy(elem_struct, status) &&
		!(elem_struct.is_owning && direct_string_fields(elem_struct).length > 0)
	) {
		return undefined;
	}
	if (moved_variadic_escapes(func, param.name, elem_struct.name, status)) return undefined;
	return elem_struct;
}

/** Whether the pack (or a `for` binding over it) escapes the function body. */
export function moved_variadic_escapes(
	func: FunctionNode,
	name: string,
	elem_name: string,
	status: VariadicTable,
): boolean {
	if (moved_param_is_consumed(func, name, undefined, status.structs, status.traits)) return true;
	let escapes = false;
	const walk = (n: unknown): void => {
		if (!n || typeof n !== "object" || escapes) return;
		const node = n as Record<string, unknown>;
		if (node.node_type === "for") {
			const list = node.list as { node_type?: string; value?: string } | undefined;
			const item = (node.item as { value?: string } | undefined)?.value;
			if (list?.node_type === "value" && list.value === name && item) {
				const body = { statements: node.statements } as unknown as FunctionNode;
				if (moved_param_is_consumed(body, item, elem_name, status.structs, status.traits)) {
					escapes = true;
					return;
				}
			}
		}
		for (const key of Object.keys(node)) {
			const v = node[key];
			if (Array.isArray(v)) v.forEach(walk);
			else if (v && typeof v === "object") walk(v);
		}
	};
	(func.statements ?? []).forEach(walk);
	return escapes;
}

/**
 * The trait of a `mv ...Trait` parameter whose elements (heap boxes or class
 * instances) the callee must destroy and free at exit, unless the pack or a
 * `for` binding over it escapes.
 */
export function moved_variadic_elem_trait(
	func: FunctionNode,
	param: FunctionNode["params"][number],
	status: VariadicTable,
): TraitNode | undefined {
	if (!param.is_variadic || !param.is_moved || param.type.is_nullable) return undefined;
	const trait = status.traits.find((t) => t.name === param.type.name);
	if (!trait) return undefined;
	if (moved_variadic_escapes(func, param.name, trait.name, status)) return undefined;
	return trait;
}
