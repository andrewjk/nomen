import { structs_named } from "../../build_common/structs_named.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import FunctionNode from "../../nodes/FunctionNode.ts";
import ParameterNode from "../../nodes/ParameterNode.ts";
import RootNode from "../../nodes/RootNode.ts";
import StructNode from "../../nodes/StructNode.ts";
import Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import add_visible_struct from "./add_visible_struct.ts";
import { declares_mv_shallow, slot_requires_mv } from "./mv_rule.ts";
import { type_owns_heap } from "./ownership.ts";
import { clone_type, sanitize_type_name } from "./tuple_struct.ts";

/**
 * Canonical, order-independent name for an auto-generated anonymous struct
 * with the given named fields. Fields are sorted by name so that
 * `[ a = 1, b = 2 ]` and `[ b = 2, a = 1 ]` produce the same type
 * (structural identity, mirroring how tuples dedupe by element types).
 */
export function anon_struct_name(fields: { name: string; type: Type }[]): string {
	const sorted = [...fields].sort((a, b) => a.name.localeCompare(b.name));
	return "_Anon_" + sorted.map((f) => `${f.name}_${sanitize_type_name(f.type)}`).join("__");
}

/**
 * Materialize an anonymous struct (a `[ field = value, ... ]` literal used as
 * a standalone value) into an auto-generated struct, returning the struct.
 * The struct has one field per entry (named, with the inferred type) and an
 * auto-generated `#init`. Reuses an existing struct if one with the same
 * field names and types was already created.
 */
export function get_or_create_anon_struct(
	fields: { name: string; type: Type }[],
	status: CheckStatus,
): StructNode {
	const sorted = [...fields].sort((a, b) => a.name.localeCompare(b.name));

	const name = anon_struct_name(sorted);
	const existing = structs_named(status.structs, name).at(0);
	if (existing) return existing;

	const struct_fields = sorted.map(
		(f) =>
			new DeclarationNode(
				0,
				"pub",
				// The ownership-spelling rule reaches generated fields too: an
				// owning member slots in as `mv` — the same spelling a
				// hand-written struct must use; a value member keeps `var`.
				slot_requires_mv(f.type, status) || declares_mv_shallow(f.type, status) ? "mv" : "var",
				f.name,
				clone_type(f.type),
			),
	);

	const struct = new StructNode(0, "private", name, [], struct_fields, []);
	struct.is_synthetic = true;
	// STRUCT_PLAN_3 B1 full cutover — an anonymous struct is Copyable iff
	// every field is: any mv field makes the generated struct mv
	// (same derive as tuples; a generated struct cannot be spelled `mv`).
	struct.is_owning = struct_fields.some((f) => type_owns_heap(f.type, status));

	// Build #init params: self + one param per field, in field order.
	const self_param = new ParameterNode(0, "self", new Type(name));
	self_param.is_self_param = true;
	self_param.declaration = "var";
	const init_params: ParameterNode[] = [self_param];
	for (const field of struct_fields) {
		init_params.push(new ParameterNode(0, field.name, field.type));
	}
	const init_func = new FunctionNode(0, "pub", "#init", new Type(name), init_params);
	init_func.is_static = false;
	struct.functions.push(init_func);

	add_visible_struct(struct, status);
	status.types.push(name);

	// Register with root so the build phase emits the struct.
	const root = status.stack[0] as RootNode;
	if (root) {
		root.statements.push(struct);
	}

	return struct;
}
