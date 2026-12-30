import add_error from "../add_error.ts";
import { enum_copy_is_deep } from "../build_common/box_clone.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { structs_named } from "../build_common/structs_named.ts";
import {
	ALL_FLOAT_TYPES,
	ALL_INT_TYPES,
	SIGNED_FLOAT_TYPES,
	UINT_TYPES,
	type_bits,
} from "../built_in_types.ts";
import CastNode from "../nodes/CastNode.ts";
import type Type from "../nodes/Type.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import { case_base_conversion_direction } from "./utils/case_enum.ts";
import check_type_exists from "./utils/check_type_exists.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import type_name from "./utils/type_name.ts";

export function can_implicit_cast(from: string, to: string): boolean {
	const from_idx = ALL_INT_TYPES.indexOf(from);
	const to_idx = ALL_INT_TYPES.indexOf(to);
	if (from_idx !== -1 && to_idx !== -1) {
		if (from === to) return true;
		const from_bits = type_bits(from);
		const to_bits = type_bits(to);
		if (to_bits > from_bits) return true;
		const from_is_uint = UINT_TYPES.includes(from);
		const to_is_uint = UINT_TYPES.includes(to);
		if (from_is_uint && to_is_uint && to_bits === from_bits) return true;
		return false;
	}
	if (from_idx !== -1 && SIGNED_FLOAT_TYPES.includes(to)) return true;
	if (UINT_TYPES.includes(from) && SIGNED_FLOAT_TYPES.includes(to)) return true;
	return false;
}

/** Whether two types of one name are one type: `List<int>` isn't a `List<uint8>`. */
function has_same_layout(from: Type, to: Type): boolean {
	const element = (type: Type) => (type.elem ? type_name(type) : "");
	if (!!from.is_array !== !!to.is_array || element(from) !== element(to)) return false;
	if (!from.type_args?.length || !to.type_args?.length) return true;
	return mono_type_name(from) === mono_type_name(to);
}

export default function check_cast_node(node: CastNode, status: CheckStatus) {
	check_node(node.value, status);
	check_type_exists(node.target_type, status, node.start);

	const value_type = type_from_value_node(node.value, status);
	const from = value_type.name;
	const to = node.target_type.name;

	if (!from) {
		add_error(status, "cannot_cast_unknown", "Cannot cast unknown type", node.start);
		return;
	}
	if (!to) {
		add_error(status, "cannot_cast_unknown", "Cannot cast to unknown type", node.start);
		return;
	}
	// `as` is a closed numeric/bool/char allowlist — it is a value conversion,
	// never a way to fabricate a reference. Reject any `ref`/`view` target
	// outright so an integer value cannot be (mis)typed as a pointer (cve-rs
	// probe: `int as ref int`). Without this the checker compares only `.name`
	// ("int"), letting the cast slip through as an int→int conversion.
	if (node.target_type.is_ref || node.target_type.is_view) {
		add_error(
			status,
			"cast_cannot_produce_reference",
			`Cannot cast to ${type_name(node.target_type)}: 'as' cannot produce a reference`,
			node.start,
		);
		return;
	}
	if (from === to && has_same_layout(value_type, node.target_type)) return;

	// `unsafe` pointer casts: integer ↔ `ptr T`, and `string` → `ptr char`
	// (the fat string's data pointer). These fabricate/discard references,
	// so they are illegal outside an unsafe context.
	if (node.target_type.is_pointer || value_type.is_pointer) {
		if (!status.in_unsafe) {
			add_error(
				status,
				"pointer_cast_needs_unsafe",
				`Pointer casts require an unsafe context — wrap it in an 'unsafe' block or an 'unsafe func'`,
				node.start,
			);
			return;
		}
		if (node.target_type.is_pointer && value_type.is_pointer) return; // ptr→ptr word cast
		if (value_type.is_pointer && to === "uint64") return;
		if (value_type.is_pointer && to === "int") return;
		if (value_type.is_pointer && to === "uint") return;
		if (!value_type.is_pointer && node.target_type.is_pointer) {
			const from_is_int = ALL_INT_TYPES.includes(from);
			if (from_is_int) return;
			// `string as ptr char` — the fat value's backing bytes.
			if (from === "string" && to === "char") return;
		}
		// A struct/class pointer reinterpreted as an integer (e.g.
		// `self as uint64` to reach a header word / inline storage).
		const from_struct = structs_named(status.structs, from).at(0);
		if (!value_type.is_pointer && from_struct && to === "uint64") return;
		add_error(
			status,
			"cannot_cast_unsafe",
			`Cannot cast from ${type_name(value_type)} to ${type_name(node.target_type)} in unsafe code (integer ↔ ptr only, or string → ptr char)`,
			node.start,
		);
		return;
	}

	// BASE↔CASE enum cast (PERF_PLAN item 13(3), the checked case cast): the
	// widening direction (`case_val as Res`) is a sound prefix copy; the
	// narrowing direction (`r as Res.ok`) carries a RUNTIME tag check and
	// panics on variant mismatch — explicit and call-site visible, the
	// `_or_panic` philosophy (an implicit assignment conversion would be the
	// language's only implicit runtime panic). Both directions COPY: the
	// result is an independent value, the source keeps ownership — no moved
	// stamping. An enum whose payloads have no deep-copy story (a Box
	// payload) cannot ride the copy — use match. A case↔case pair between
	// different cases/enums never gets here (the direction detector returns
	// undefined and the generic error below reports).
	const enum_case_direction = case_base_conversion_direction(to, from, status);
	if (enum_case_direction) {
		const mono_name = enum_case_direction === "base_to_case" ? to : from;
		const mono = status.enums.find((e) => e.name === mono_name && e.is_case_mono);
		const parent = mono?.parent_enum;
		const parent_enum = parent ? status.enums.find((e) => e.name === parent) : undefined;
		if (parent_enum && !enum_copy_is_deep(parent_enum, status)) {
			add_error(
				status,
				"cannot_cast_payload_enum",
				`Cannot cast ${parent} values: a case payload without a deep-copy story cannot ride the checked case cast — use match`,
				node.start,
			);
			return;
		}
		node.enum_case_conversion = { direction: enum_case_direction };
		// The result type is the target annotation itself (the case mono for
		// narrowing, the parent for widening): type_from_value_node answers
		// `target_type` for casts, so the surrounding expression check sees
		// it with no further stamping.
		return;
	}

	const from_idx = ALL_INT_TYPES.indexOf(from);
	const to_idx = ALL_INT_TYPES.indexOf(to);
	const from_is_float = ALL_FLOAT_TYPES.includes(from);
	const to_is_float = ALL_FLOAT_TYPES.includes(to);
	const from_is_bool = from === "bool";
	const to_is_bool = to === "bool";

	if (from_idx !== -1 && to_idx !== -1) return;
	if (from_idx !== -1 && to_is_float) return;
	if (from_is_float && to_idx !== -1) return;
	if (from_is_float && to_is_float) return;
	if (from_is_bool && to_idx !== -1) return;
	if (from_idx !== -1 && to_is_bool) return;
	if (from === "char" && to_idx !== -1) return;
	if (from_idx !== -1 && to === "char") return;

	const source_struct = structs_named(status.structs, from).find((s) => !s.is_simple_type);
	if (source_struct) {
		const as_func = source_struct.functions.find((f) => f.name === "as");
		if (as_func) {
			const return_type = as_func.return_type.name;
			if (return_type !== to) {
				add_error(
					status,
					"cannot_cast_operator",
					`Cannot cast from ${from} to ${to}: as operator returns ${return_type}`,
					node.start,
				);
			}
			node.operator_func = {
				struct_name: from,
				func_name: "as",
			};
			return;
		}
	}

	add_error(
		status,
		"cannot_cast",
		`Cannot cast from ${type_name(value_type)} to ${type_name(node.target_type)}`,
		node.start,
	);
}
