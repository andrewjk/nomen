import { mono_type_name } from "../../build_common/mono_name.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import EnumNode from "../../nodes/EnumNode.ts";
import StructNode from "../../nodes/StructNode.ts";
import TraitNode from "../../nodes/TraitNode.ts";
import Type from "../../nodes/Type.ts";
import build_bitset_node from "../build_bitset_node.ts";
import build_enum_node from "../build_enum_node.ts";
import build_struct_body from "../build_struct_body.ts";
import type BuildStatus from "../BuildStatus.ts";
import { should_emit_definition } from "./is_system_definition.ts";

/**
 * Emit an enum's typedef, but first emit every type it embeds BY VALUE, in
 * dependency order.
 *
 * The C backend writes enum typedefs to the HEADER, and a tagged-union enum
 * (`has_associated_data`) embeds its case payloads as union members — so each
 * payload type's full definition must already appear in the header before the
 * enum's own typedef. Dependency-ordered emission matters because payload
 * types may live NESTED inside a function body (the test harness wraps
 * main-less input in `pub func main` via parse_with_imports, so every
 * user-declared type lands there): their typedefs are otherwise only emitted
 * when the enclosing function body is built (emit_nested_declarations), which
 * runs AFTER the root enum pass — so a monomorphized enum hoisted to root
 * scope (e.g. `Option<Color>` created by `Option.some(Color.red)` with both
 * enums declared inside main) would reference `Color` before its typedef
 * exists, failing clang with "unknown type name".
 *
 * Idempotent (build_enum_node's emitted_enums guard), so pulling a nested
 * enum forward never double-emits it when the enclosing body is built later.
 * Mirrors emit_struct_in_order's dependency handling for value structs.
 */
export default function emit_enum_in_order(node: EnumNode, status: BuildStatus) {
	if (node.is_generic) return;
	// Respect the system/user TU split: a system enum belongs in system.h and
	// must not be pulled into the user TU (which reaches it via the include),
	// and vice versa. Callers that already gate with should_emit_definition
	// are unaffected; dependency pulls (emit_enum_deps_for_struct) now inherit
	// the same gate automatically.
	if (!should_emit_definition(node, status.emit_mode, status.structs, status.system_struct_names)) {
		return;
	}
	if (status.emitted_enums?.has(node.name)) return;
	for (const c of node.cases) {
		for (const p of c.params) {
			emit_by_value_dep(p.type, status);
		}
	}
	build_enum_node(node, status);
}

/**
 * Emit the definition of `type` when it is embedded by value as an enum case
 * payload: another enum (recursively, dependency-ordered), a bitset, or a
 * value struct. Refs/views/heap arrays are pointers (forward declarations
 * suffice), classes are pointer-typed, and generic templates have no concrete
 * layout — none impose ordering.
 */
function emit_by_value_dep(type: Type, status: BuildStatus): void {
	if (type.is_ref || type.is_view || type.is_array_heap) return;
	const name = mono_type_name(type);
	const dep_enum = status.enums.find((e) => e.name === name && !e.is_generic);
	if (dep_enum) {
		emit_enum_in_order(dep_enum, status);
		return;
	}
	const dep_bitset = status.bitsets.find((b) => b.name === name);
	if (dep_bitset) {
		build_bitset_node(dep_bitset, status);
		return;
	}
	const dep_struct = structs_named(status.structs, name).find(
		(s) => !s.is_generic && !s.is_simple_type && !s.is_class,
	);
	if (dep_struct) {
		emit_struct_typedef_to_header(dep_struct, status);
	}
}

/**
 * Pull every enum typedef a struct depends on — its fields AND its method
 * signatures (params and return type) — into the header before the struct is
 * emitted. A monomorphized container (`List<Maybe>`, `Buffer<Maybe>`) hoisted
 * to root scope names the enum in its method prototypes, which the struct
 * pass emits to the header; the enum itself may live nested inside a function
 * body (the test harness wraps main-less input in `func main`), so it is not
 * part of the root-statement enum pass and would otherwise land AFTER those
 * prototypes ("unknown type name 'Maybe'"). Idempotent via emitted_enums.
 */
export function emit_enum_deps_for_struct(struct: StructNode, status: BuildStatus): void {
	const pull = (type: Type) => {
		if (!type?.name) return;
		if (type.is_ref || type.is_view || type.is_array_heap) return;
		const name = mono_type_name(type);
		const enum_node = status.enums.find((e) => e.name === name && !e.is_generic);
		if (enum_node) emit_enum_in_order(enum_node, status);
		// A bitset declared in a function body (`List<Perm>`) is otherwise
		// typedef'd only when that body is built, after these prototypes.
		const bitset = status.bitsets.find((b) => b.name === name);
		if (
			bitset &&
			should_emit_definition(bitset, status.emit_mode, status.structs, status.system_struct_names)
		) {
			build_bitset_node(bitset, status);
		}
	};
	for (const field of struct.fields) {
		pull(field.type);
	}
	for (const fn of struct.functions) {
		if (fn.is_generic) continue;
		if (fn.return_type) pull(fn.return_type);
		for (const p of fn.params) {
			if (p.type) pull(p.type);
		}
	}
}

/**
 * Emit a value struct's typedef into the HEADER instead of its usual .m
 * position, because an enum typedef (header) embeds it by value and C needs
 * the complete type at that point. Idempotent via build_struct_body's
 * emitted_struct_bodies guard, which also makes the later struct-definition
 * pass skip the body (the .m sees it through the header include).
 *
 * Fields of enum type must precede this struct's typedef INSIDE the header,
 * so pull those first (idempotent via emitted_enums). Embedded value structs
 * recurse through build_struct_body into the same swapped header buffer.
 */
function emit_struct_typedef_to_header(struct: StructNode, status: BuildStatus): void {
	if (status.emitted_struct_bodies?.has(struct.name)) return;
	emit_header_enum_deps(struct, status);
	for (const trait_name of struct.traits) {
		const trait = status.traits.find((t) => t.name === trait_name) as TraitNode | undefined;
		if (!trait) continue;
		for (const field of trait.fields) {
			emit_struct_enum_field_dep(field.type, status);
		}
	}
	const swap = status.code;
	const saved_flag = status.struct_body_to_header;
	const saved_mark = status.struct_body_header_mark_code_emitted;
	status.code = status.headers;
	status.struct_body_to_header = true;
	status.struct_body_header_mark_code_emitted = true;
	try {
		build_struct_body(struct, status);
	} finally {
		status.headers = status.code;
		status.code = swap;
		status.struct_body_to_header = saved_flag;
		status.struct_body_header_mark_code_emitted = saved_mark;
	}
}

/**
 * Pull the enum typedefs a struct's header body needs: its own enum fields
 * and those of every value struct it embeds (build_struct_body emits the
 * embedded ones first, inside the same header buffer). Run BEFORE a header
 * buffer swap — an enum emitted during the swap writes `status.headers`,
 * which the swap then overwrites. Without the embedded walk a hoisted
 * `Outer { Value v }` put `Value { JsonKind kind; }` in the header ahead of
 * the `JsonKind` typedef.
 */
export function emit_header_enum_deps(
	struct: StructNode,
	status: BuildStatus,
	seen: Set<StructNode> = new Set(),
): void {
	if (seen.has(struct)) return;
	seen.add(struct);
	for (const field of struct.fields) {
		emit_struct_enum_field_dep(field.type, status);
		const type = field.type;
		if (type.is_ref || type.is_array || type.is_view || type.is_array_heap) continue;
		const name = mono_type_name(type);
		const dep = structs_named(status.structs, name).find(
			(n) => !n.is_simple_type && !n.is_generic && !n.is_class,
		);
		if (dep) emit_header_enum_deps(dep, status, seen);
	}
}

/** Pull a struct field's enum-type dependency (header-internal ordering). */
function emit_struct_enum_field_dep(type: Type, status: BuildStatus): void {
	if (type.is_ref || type.is_view || type.is_array_heap) return;
	const name = mono_type_name(type);
	const dep_enum = status.enums.find((e) => e.name === name && !e.is_generic);
	if (dep_enum) {
		emit_enum_in_order(dep_enum, status);
	}
	// A bitset field (a `Perm?[]` element's wrapper slot, say) needs its
	// typedef first too; the emission is idempotent.
	const dep_bitset = status.bitsets.find((b) => b.name === name);
	if (dep_bitset) build_bitset_node(dep_bitset, status);
}
