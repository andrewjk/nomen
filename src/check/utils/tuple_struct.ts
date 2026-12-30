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

/**
 * Returns the canonical name used for an auto-generated tuple struct
 * with the given element types.
 */
export function tuple_struct_name(tuple_types: Type[]): string {
	return "_Tuple_" + tuple_types.map((t) => sanitize_type_name(t)).join("_");
}

export function sanitize_type_name(t: Type): string {
	if (t.is_array) {
		// The element: a nested array's row (`elem`), or the base type with
		// its args and nullability (`int?[]` → `Arr_int_opt`). A nullable
		// ARRAY (`int[]?`) is marked after it.
		let element: Type;
		if (t.elem) {
			element = t.elem;
		} else {
			element = new Type(t.name);
			element.type_args = t.type_args;
			element.is_nullable = t.is_nullable;
		}
		return "Arr_" + sanitize_type_name(element) + (t.is_nullable_array ? "_optarr" : "");
	}
	// A nested tuple spells its own struct's name, the one an element type
	// that has already been resolved to that struct carries (a generic's
	// substituted `[[int, string], string]` and the literal written for it
	// must name the same struct).
	if (t.tuple_types?.length) return tuple_struct_name(t.tuple_types);
	if (t.enum_cases?.length && t.name === "anon_enum") {
		const sorted = [...t.enum_cases].sort((a, b) => a.name.localeCompare(b.name));
		return (
			"Enum_" + sorted.map((c) => [c.name, ...c.types.map(sanitize_type_name)].join("_")).join("__")
		);
	}
	let n = t.name.replace(/[^A-Za-z0-9]/g, "_");
	if (t.type_args?.length) {
		n += "_" + t.type_args.map(sanitize_type_name).join("_");
	}
	if (t.is_nullable) n += "_opt";
	// A `view string` element isn't the owned one of `[string, int]`.
	if (t.is_view) n = `view_${n}`;
	return n;
}

export function clone_type(t: Type): Type {
	const new_t = new Type(t.name, t.is_static, t.is_array, t.length);
	new_t.storage_kind = t.storage_kind;
	new_t.is_ref = t.is_ref;
	new_t.is_view = t.is_view;
	new_t.is_nullable = t.is_nullable;
	new_t.is_return_type = t.is_return_type;
	new_t.type_args = t.type_args?.map(clone_type);
	new_t.tuple_types = t.tuple_types?.map(clone_type);
	new_t.elem = t.elem ? clone_type(t.elem) : undefined;
	new_t.view_of_elements = t.view_of_elements;
	new_t.is_nullable_array = t.is_nullable_array;
	new_t.enum_cases = t.enum_cases?.map((c) => ({
		name: c.name,
		types: c.types.map(clone_type),
	}));
	new_t.func_params = t.func_params;
	new_t.func_return_type = t.func_return_type ? clone_type(t.func_return_type) : undefined;
	return new_t;
}

/**
 * Materialize a tuple type into an anonymous struct, returning the struct name.
 * The struct has fields `_0`, `_1`, ... and an auto-generated `#init`.
 * Reuses an existing struct if one with the same element types was already created.
 */
export function get_or_create_tuple_struct(tuple_types: Type[], status: CheckStatus): StructNode {
	// Recursively materialize any nested tuple types first
	for (const t of tuple_types) {
		if (t.tuple_types?.length) {
			get_or_create_tuple_struct(t.tuple_types, status);
		}
	}

	const name = tuple_struct_name(tuple_types);
	const existing = structs_named(status.structs, name).at(0);
	if (existing) return existing;
	// A struct made during a check whose struct list was rolled back since
	// (a speculative pass) is still in the root, which the build emits:
	// register that one again rather than emitting a second definition.
	const tuple_root = status.stack[0] as RootNode | undefined;
	const rooted = tuple_root?.statements?.find(
		(n) => n.node_type === "struct" && (n as StructNode).name === name,
	) as StructNode | undefined;
	if (rooted) {
		add_visible_struct(rooted, status);
		if (!status.types.includes(name)) status.types.push(name);
		return rooted;
	}

	// Create fields `_0`, `_1`, ... with materialized element types.
	// Nested tuple elements must be materialized so the generated struct
	// has concrete field types (e.g. `_Tuple_int_string`, not `tuple`).
	// An element that IS a tuple needs the nested struct's derived flag —
	// `type_owns_heap` cannot see through a raw `tuple` name, so a
	// `[[int, string], bool]` element would classify as value and its field
	// would miss the mv spelling its own storage demands.
	const element_owns = (t: Type): boolean => {
		if (t.tuple_types?.length) {
			return !!get_or_create_tuple_struct(t.tuple_types, status).is_owning;
		}
		return slot_requires_mv(t, status) || declares_mv_shallow(t, status);
	};
	const fields = tuple_types.map((t, i) => {
		const field_type =
			t.name === "tuple" && t.tuple_types?.length
				? materialize_tuple_type(t, status)
				: clone_type(t);
		// The ownership-spelling rule reaches generated fields too: an owning
		// element slots in as `mv _i` — the same spelling a hand-written
		// struct must use; a value element keeps `var`.
		return new DeclarationNode(0, "pub", element_owns(t) ? "mv" : "var", `_${i}`, field_type);
	});

	const struct = new StructNode(0, "private", name, [], fields, []);
	struct.is_synthetic = true;
	// STRUCT_PLAN_3 B1 full cutover — a tuple is Copyable iff every element
	// is: any mv element (`string`, a `List`, a nested tuple holding one, …)
	// makes the generated struct mv, mirroring the enum-mono derive. The
	// verifier would otherwise reject the generated struct outright (a
	// generated struct cannot be spelled `mv`).
	// A dynamic `Array<T>` element owns its buffer too (check_struct_node's
	// Copyable verifier counts a heap-array field as owning).
	struct.is_owning = tuple_types.some((t) => {
		if (t.tuple_types?.length) {
			return !!get_or_create_tuple_struct(t.tuple_types, status).is_owning;
		}
		return type_owns_heap(t, status) || is_owned_heap_array(t);
	});

	// Build #init params: self + one param per field, matching positions
	const self_param = new ParameterNode(0, "self", new Type(name));
	self_param.is_self_param = true;
	self_param.declaration = "var";
	const init_params: ParameterNode[] = [self_param];
	for (const field of fields) {
		init_params.push(new ParameterNode(0, field.name, field.type));
	}
	const init_func = new FunctionNode(0, "pub", "#init", new Type(name), init_params);
	init_func.is_static = false;
	struct.functions.push(init_func);

	add_visible_struct(struct, status);
	status.types.push(name);

	// Register with root so the build phase emits the struct
	const root = status.stack[0] as RootNode;
	if (root) {
		root.statements.push(struct);
	}

	return struct;
}

/** A dynamic `Array<T>` held by value: its holder owns the buffer. */
export function is_owned_heap_array(t: Type): boolean {
	return t.storage_kind === "heap_array" && !t.is_ref;
}

/**
 * Convert a tuple Type (name === "tuple") into its materialized struct Type.
 * Returns a new Type whose name is the auto-generated tuple struct name.
 */
export function materialize_tuple_type(type: Type, status: CheckStatus): Type {
	if (type.name !== "tuple" || !type.tuple_types?.length) return type;
	// A tuple over a generic body's own type parameters (`[A, B]` in
	// `func f<A, B>`) has no layout until specialization substitutes them;
	// emitting `_Tuple_A_B` would declare fields of type `A`.
	if (type.tuple_types.some((t) => names_type_param(t, status))) return type;
	const struct = get_or_create_tuple_struct(type.tuple_types, status);
	const new_type = new Type(struct.name);
	new_type.is_nullable = type.is_nullable;
	new_type.is_array = type.is_array;
	new_type.is_ref = type.is_ref;
	// Preserve tuple_types (materialized) for callers that need element types.
	// Recursively materialize nested tuple element types so that downstream
	// checks (e.g. tuple value matching) compare materialized struct names
	// instead of raw "tuple" types.
	new_type.tuple_types = type.tuple_types.map((t) => materialize_tuple_type(t, status));
	return new_type;
}

function names_type_param(t: Type, status: CheckStatus): boolean {
	if (status.type_params.includes(t.name)) return true;
	return (
		!!t.type_args?.some((a) => names_type_param(a, status)) ||
		!!t.tuple_types?.some((a) => names_type_param(a, status))
	);
}
