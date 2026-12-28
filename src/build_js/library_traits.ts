import { mono_type_name } from "../build_common/mono_name.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { expr } from "./build_node.ts";
import { trait_defaults } from "./build_struct_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { library_method_label, queue_library_method } from "./library_queue.ts";
import { js_name, type_label } from "./names.ts";

/**
 * A library type's value has no method table: calls to its methods are made
 * directly. One that an `extend` gives a trait can be passed as that trait,
 * where `__dispatch` needs a table, so what makes such a value adds it.
 */
export function with_trait_table(made: string, type: Type | undefined, status: BuildStatus) {
	if (!status.has_extended_library || !type?.name || type.is_array) return made;
	const name = mono_type_name(type);
	const struct = status.library_structs.find((s) => s.name === name && !s.is_generic);
	const traits = struct && extended_traits(struct, status);
	if (!traits?.length) return made;
	const table = type_label(name);
	if (!status.library_tables.has(table)) {
		status.library_tables.set(table, "");
		status.library_tables.set(table, trait_table(struct!, traits, status));
	}
	return `__with_type(${made}, ${table})`;
}

/** The traits an `extend` gives `struct`, or the generic it is made from. */
function extended_traits(struct: StructNode, status: BuildStatus): string[] {
	const template = status.library_structs.find((s) => s.name === struct.generic_name);
	return [struct, template].flatMap((s) => [...(s?.extended_traits?.keys() ?? [])]);
}

function trait_table(struct: StructNode, traits: string[], status: BuildStatus): string {
	const names = traits.flatMap(
		(name) => status.traits.find((t) => t.name === name)?.functions.map((f) => f.name) ?? [],
	);
	const entries = [...new Set(names)].flatMap((name) => {
		const func = struct.functions.find((f) => f.name === name && f.has_body && !f.is_generic);
		if (!func) return [];
		return [`${js_name(name)}: ${table_entry(struct, func, status)}`];
	});
	const own = new Set(struct.functions.map((f) => f.name));
	for (const [name, label] of trait_defaults(traits, status)) {
		if (!own.has(name)) entries.push(`${js_name(name)}: ${label}`);
	}
	return `{ ${entries.join(", ")} }`;
}

function table_entry(struct: StructNode, func: FunctionNode, status: BuildStatus): string {
	if (func.is_extension) {
		queue_library_method(struct, func, status);
		return library_method_label(struct, func);
	}
	// The library's own: the runtime may stand in for it, as it does for a call.
	const [self, ...rest] = func.params;
	const args = rest.map((p) => new ValueNode(0, p.name, p.type));
	const call = new AccessFunctionCallNode(0, func.name, func.return_type, args);
	const target = new ValueNode(0, "self", self.type.name ? self.type : new Type(struct.name));
	const body = expr(new AccessNode(0, target, call), status);
	return `(${["self", ...rest.map((p) => js_name(p.name))].join(", ")}) => ${body}`;
}
