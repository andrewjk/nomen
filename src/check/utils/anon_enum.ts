import add_error from "../../add_error.ts";
import EnumNode from "../../nodes/EnumNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import ParameterNode from "../../nodes/ParameterNode.ts";
import RootNode from "../../nodes/RootNode.ts";
import Type from "../../nodes/Type.ts";
import { flatten_nested_generic_arg } from "../check_function_call_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import { type_owns_heap } from "./ownership.ts";
import { clone_type, materialize_tuple_type, sanitize_type_name } from "./tuple_struct.ts";
import { struct_has_view_fields } from "./view_fields.ts";

export interface AnonEnumCase {
	name: string;
	types: Type[];
}

/**
 * Canonical, order-independent name for an auto-generated anonymous enum
 * with the given cases. Cases are sorted by name so that
 * `[.ok(int), .error]` and `[.error, .ok(int)]` produce the same type
 * (structural identity, mirroring anonymous structs). Because the generated
 * enum's declaration order IS the sorted order, tag values are deterministic
 * for every literal sharing the type.
 */
export function anon_enum_name(cases: AnonEnumCase[]): string {
	const sorted = [...cases].sort((a, b) => a.name.localeCompare(b.name));
	return (
		"_AnonEnum_" +
		sorted.map((c) => [c.name, ...c.types.map(sanitize_type_name)].join("_")).join("__")
	);
}

/**
 * Whether a payload type (recursively through type args, tuple elements, and
 * nested anon enum payloads) references a type parameter of the enclosing
 * generic context. Such a type can't be materialized yet; the enclosing
 * generic's own monomorphization substitutes it later.
 */
function contains_unresolved_param(t: Type, status: CheckStatus): boolean {
	if (status.type_params.includes(t.name)) return true;
	if (t.type_args?.some((a) => contains_unresolved_param(a, status))) return true;
	if (t.tuple_types?.some((a) => contains_unresolved_param(a, status))) return true;
	if (t.enum_cases?.some((c) => c.types.some((a) => contains_unresolved_param(a, status)))) {
		return true;
	}
	return false;
}

/**
 * Materialize a parsed anonymous enum case list into an auto-generated enum,
 * returning the enum node. Payload types are made concrete first: nested
 * tuples and anonymous enums materialize to their generated structs/enums,
 * and generic payloads (`List<int>`) flatten to their monomorphized names,
 * so the generated enum's case params always reference emitted types.
 * Reuses an existing enum if one with the same cases was already created.
 * Returns null when a payload references an unresolved type parameter of an
 * enclosing generic (deferred, mirroring struct monomorphization).
 */
export function get_or_create_anon_enum(
	cases: AnonEnumCase[],
	status: CheckStatus,
): EnumNode | null {
	if (cases.some((c) => c.types.some((t) => contains_unresolved_param(t, status)))) {
		return null;
	}

	// Views are second-class (SPEC Slicing): a payload is stored inside the
	// generated enum's tagged union — reject both a `view T` payload and a
	// payload typed a struct carrying `view` fields (the enum wrapper would
	// ferry the bundle past every scope-local boundary ban).
	for (const c of cases) {
		for (const t of c.types) {
			if (t.is_view) {
				add_error(
					status,
					"enum_payload_view",
					`enum case payloads cannot be 'view' — materialize the value ('.to_string()') or re-slice from the source on use`,
					t.start ?? 0,
				);
			} else if (t.name && struct_has_view_fields(t.name, status)) {
				add_error(
					status,
					"enum_payload_view_struct",
					`enum case payloads cannot be '${t.name}' — structs with 'view' fields are scope-local; store the fields (the views) instead`,
					t.start ?? 0,
				);
			}
		}
	}

	const sorted = [...cases].sort((a, b) => a.name.localeCompare(b.name));
	const name = anon_enum_name(sorted);
	const root = status.stack[0] as RootNode | undefined;
	const existing = status.enums.find((e) => e.name === name);
	if (existing) return existing;
	// The same anonymous enum may already have been materialized from a
	// different (cloned) check scope whose status.enums copy we don't share;
	// root.statements is the shared registry, so dedup against it too.
	const root_existing = root?.statements.find(
		(s) => s.node_type === "enum" && (s as EnumNode).name === name,
	) as EnumNode | undefined;
	if (root_existing) {
		status.enums.push(root_existing);
		return root_existing;
	}

	// Payload types must be concrete so the generated enum references emitted
	// types: nested tuples / anonymous enums materialize to their generated
	// types, and generic payloads (`List<int>`) flatten to their
	// monomorphized names (`List_int` — the same string `sanitize_type_name`
	// derives, so dedup is unaffected).
	const payload_type = (t: Type): Type => {
		if (t.name === "tuple" && t.tuple_types?.length) {
			return materialize_tuple_type(t, status);
		}
		if (t.name === "anon_enum" && t.enum_cases?.length) {
			return materialize_anon_enum_type(t, status);
		}
		if (t.type_args?.length) {
			return flatten_nested_generic_arg(t, status);
		}
		return t;
	};

	const node = new EnumNode(
		0,
		"private",
		name,
		sorted.map((c) => ({
			name: c.name,
			params: c.types.map((t, i) => new ParameterNode(0, `value${i}`, clone_type(payload_type(t)))),
		})),
	);
	// STRUCT_PLAN_3 B1 full cutover — an anonymous enum is Copyable iff every
	// payload is: any mv payload (`string`, a mono'd generic, …) makes
	// the generated enum mv (a generated enum cannot be spelled
	// `mv`). Payloads are concrete here (payload_type above).
	node.is_owning = sorted.some((c) => c.types.some((t) => type_owns_heap(payload_type(t), status)));

	status.enums.push(node);
	if (!status.types.includes(name)) {
		status.types.push(name);
	}

	// Register with root so the build phase emits the enum.
	if (root) {
		root.statements.push(node);
	}

	return node;
}

/**
 * Convert an anonymous enum Type (name === "anon_enum") into its materialized
 * enum Type. Returns a new Type whose name is the auto-generated enum name,
 * preserving `enum_cases` for rendering (mirroring how materialized tuples
 * keep `tuple_types`). Returns the type unchanged when a payload references
 * an unresolved type parameter (deferred until the enclosing generic is
 * monomorphized).
 */
export function materialize_anon_enum_type(type: Type, status: CheckStatus): Type {
	if (type.name !== "anon_enum" || !type.enum_cases?.length) return type;
	const node = get_or_create_anon_enum(type.enum_cases, status);
	if (!node) return type;
	const new_type = new Type(node.name);
	new_type.is_nullable = type.is_nullable;
	new_type.is_array = type.is_array;
	new_type.is_ref = type.is_ref;
	new_type.enum_cases = type.enum_cases;
	return new_type;
}

/**
 * ERRORS_PLAN composed sets / anonymous error sets: the `! E1, E2`
 * (composed) and `! [.case, ...]` (anonymous) forms put an anonymous enum in
 * a result slot of `func`'s return type (the success side may be one too,
 * e.g. `out [.ok, .redirect] ! [.notfound]`). Materialize every anonymous
 * argument so the Result mono is made over the enum monos rather than the
 * raw "anon_enum" placeholders, and stamp the error side's generated enum
 * (composed vs anonymous).
 */
export function materialize_result_anon_slots(func: FunctionNode, status: CheckStatus): void {
	const type_args = func.return_type?.type_args;
	if (!type_args?.length) return;
	const err_index = func.unit_result ? 0 : 1;
	const raw_err_slot = type_args[err_index];
	for (let arg_i = 0; arg_i < type_args.length; arg_i++) {
		const arg = type_args[arg_i];
		if (arg?.name === "anon_enum" && arg.enum_cases?.length) {
			type_args[arg_i] = materialize_anon_enum_type(arg, status);
		}
	}
	if (raw_err_slot?.name !== "anon_enum" || !raw_err_slot.enum_cases?.length) return;
	const materialized = type_args[err_index];
	// The generated enum must resolve as the error side: a composed set is a
	// composition over NAMED members (the gate checks each), while an
	// anonymous error set IS an error enum — stamp it so the `!`-gate and the
	// flat-arm rewrite accept it.
	const generated =
		materialized.name !== "anon_enum"
			? status.enums.findLast((e) => e.name === materialized.name)
			: undefined;
	if (generated) {
		if (raw_err_slot.is_composed_error_set) {
			generated.is_composed_error_set = true;
		} else {
			generated.is_error = true;
		}
	}
	// Parse stamped the RAW anon object as the member (a clone of the
	// function holds a copy of it); point it at the materialized type
	// (lifting and widening resolve members by name).
	const members = func.result_error_types;
	if (members?.length === 1 && (members[0] === raw_err_slot || members[0].name === "anon_enum")) {
		func.result_error_types = [materialized];
	}
}
