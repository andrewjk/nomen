import { structs_named } from "../build_common/structs_named.ts";
import { get_built_in_type } from "../built_in_types.ts";
import type CastNode from "../nodes/CastNode.ts";
import type GroupedNode from "../nodes/GroupedNode.ts";
import { expr, place_argument } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { user_call_label } from "./names.ts";
import { kind_of } from "./types.ts";

/** Emit a JS expression for an `as` cast between the numeric/bool/char
 *  families. Sized int targets wrap with BigInt.asIntN/asUintN, matching the
 *  C backend's truncation. */
export default function build_cast_node(node: CastNode, status: BuildStatus): string {
	const value = expr(node.value, status);
	// Parentheses carry no stamped type: read the kind of the expression
	// they wrap, so `(48 + n) as char` converts like `code as char`.
	let inner = node.value;
	while (inner?.node_type === "grouped") inner = (inner as GroupedNode).value;
	const from = kind_of(inner);
	const to = kind_of(node);
	const target = node.target_type;

	// A struct's custom cast (`func #op_as`) — the checker resolved the target
	// method; call it.
	const cast_struct = node.operator_func
		? structs_named(status.structs, node.operator_func?.struct_name).at(0)
		: undefined;
	if (node.operator_func && cast_struct) {
		const { struct_name, func_name, mangled_name } = node.operator_func;
		return `${user_call_label(cast_struct, struct_name, func_name, mangled_name)}(${value})`;
	}

	// Enum base ↔ case conversions share the object representation; the
	// narrowing direction checks the tag at runtime.
	if (node.enum_case_conversion) {
		if (node.enum_case_conversion.direction === "case_to_base") return value;
		const mono = status.enums.find((e) => e.name === node.target_type.name && e.is_case_mono);
		const enum_node = status.enums.find((e) => e.name === mono?.parent_enum);
		const case_index = enum_node?.cases.findIndex((c) => c.name === mono?.cases[0].name) ?? -1;
		if (enum_node && case_index !== -1) {
			return `__enum_to_case(${value}, ${case_index}${place_argument(node.start, status)})`;
		}
		return value;
	}

	// Int to int wraps at the target's width and signedness (`300 as uint8` is
	// 44, `-1 as uint` is 2^64 - 1) — before the same-kind shortcut below.
	if (to === "int" && from === "int") {
		const info = get_built_in_type(target.name);
		// The storage width (`bits` is the literal range: 32 for `int`).
		const bits = (info?.bytes ?? 8) * 8;
		return info?.signed === false
			? `BigInt.asUintN(${bits}, ${value})`
			: `BigInt.asIntN(${bits}, ${value})`;
	}

	if (from === to) return value;

	if (to === "float") return `Number(${value})`;
	if (to === "int" && from === "float") {
		// Truncate and saturate at the target's range (NaN is 0) — the
		// native backends' conversion.
		const info = get_built_in_type(target.name);
		const bits = BigInt(info?.bits ?? 64);
		const signed = info?.signed !== false;
		const max = signed ? (1n << (bits - 1n)) - 1n : (1n << bits) - 1n;
		const min = signed ? -(1n << (bits - 1n)) : 0n;
		return `__float_to_int(${value}, ${min}n, ${max}n)`;
	}
	if (to === "int" && from === "char") return `BigInt(${value}.charCodeAt(0))`;
	if (to === "int" && from === "bool") return `(${value} ? 1n : 0n)`;
	if (to === "bool" && from === "int") return `(${value} !== 0n)`;
	if (to === "char" && from === "int") return `String.fromCharCode(Number(${value}))`;
	if (to === "char" && from === "bool") return `(${value} ? "\\x01" : "\\x00")`;
	if (to === "string" && from !== "string") return `__to_string(${value})`;

	// Same-family no-ops (e.g. int32 → int, float32 → float) already returned
	// above; anything else is outside the JS subset.
	return value;
}
