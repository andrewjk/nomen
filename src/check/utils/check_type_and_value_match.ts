import add_error from "../../add_error.ts";
import {
	mono_type_name,
	type_arg_needs_wrapper,
	type_arg_wrapper_name,
} from "../../build_common/mono_name.ts";
import { is_struct_type_param, structs_named } from "../../build_common/structs_named.ts";
import {
	ALL_INT_TYPES,
	UINT_TYPES,
	is_float_type,
	is_int_type,
	is_signed_float_type,
	is_unsigned_int_type,
	type_bits,
} from "../../built_in_types.ts";
import { is_int_literal, parse_int_literal, parse_int_literal_bigint } from "../../int_literal.ts";
import { clone_type } from "../../nodes/clone_node.ts";
import Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import { find_result_enum } from "./result_display.ts";
import type_name from "./type_name.ts";
import { wrapped_type_arg } from "./wrapped_args.ts";

export default function check_type_and_value_match(
	target_type: Type,
	value_type: Type,
	value: string | undefined,
	status: CheckStatus,
	i: number,
	node_type: string,
) {
	const effective_target = target_type.is_ref
		? new Type(target_type.name, target_type.is_static, target_type.is_array, target_type.length)
		: target_type;
	if (effective_target !== target_type) {
		effective_target.is_nullable = target_type.is_nullable;
		effective_target.type_args = target_type.type_args;
	}
	// `?` is the placeholder for a type whose resolution already failed
	// (an unresolved return type): the mismatch is that error's cascade.
	if (value_type.name === "?" || effective_target.name === "?") return;
	if (!effective_target.name && !value_type.name) {
		add_error_message(status, i, node_type, `unknown value ${value}`);
	} else if (!effective_target.name && value_type.name) {
		// ok
	} else if (effective_target.name && !value_type.name) {
		add_error_message(status, i, node_type, `unknown value ${value}`, type_name(effective_target));
	} else if (effective_target.name && value_type.name) {
		if (value_type.name === "null" && effective_target.is_nullable_array) {
			return;
		} else if (
			value_type.is_nullable_array &&
			!effective_target.is_nullable_array &&
			effective_target.is_array
		) {
			// `Array<int>?` into a plain `Array<int>`: test it against null
			// (or `??` a fallback) first.
			add_error_message(status, i, node_type, type_name(value_type), type_name(effective_target));
		} else if (effective_target.is_array !== value_type.is_array) {
			add_error_message(status, i, node_type, type_name(value_type), type_name(effective_target));
		} else if (
			effective_target.is_view &&
			effective_target.name === "string" &&
			!effective_target.view_of_elements &&
			value_type.is_view &&
			value_type.view_of_elements
		) {
			// A view of string ELEMENTS (`words.slice(0, 2)`) into a `view
			// string` (a view of one string's chars): the elements would be
			// read as chars (spell the parameter `view string[]`).
			add_error_message(
				status,
				i,
				node_type,
				`a view of ${value_type.name} elements`,
				`a view of a string's chars`,
			);
		} else if (
			effective_target.is_view &&
			effective_target.name === "string" &&
			effective_target.view_of_elements &&
			value_type.name === "string" &&
			!value_type.is_array &&
			!(value_type.is_view && value_type.view_of_elements)
		) {
			// A string (or a view of its chars) into a `view string[]` (a view
			// of string ELEMENTS): its chars would be read as strings.
			add_error_message(
				status,
				i,
				node_type,
				value_type.is_view ? `a view of a string's chars` : "a string",
				`a view of string elements`,
			);
		} else if (
			effective_target.is_view &&
			!effective_target.is_array &&
			effective_target.name !== "string" &&
			effective_target.name !== "char" &&
			!value_type.is_view &&
			value_type.name !== "null" &&
			structs_named(status.structs, value_type.name).length > 0 &&
			!is_type_param(effective_target.name, status)
		) {
			// A single struct into a `view T` (a slice of T elements): pass a
			// slice (`xs.slice(a, b)`) or the array itself. A plain `T`
			// parameter is the read-only borrow of one value.
			const name = type_name(value_type);
			add_error(
				status,
				"type_mismatch_expected",
				`Type mismatch in ${node_type}: ${name} (expected ${type_name(effective_target)}) --> a 'view ${effective_target.name}' is a slice of ${effective_target.name} elements: pass a slice ('xs.slice(a, b)'), or take a plain '${effective_target.name}' to borrow one ${name}`,
				i,
			);
		} else if (!nested_elem_chains_match(effective_target, value_type)) {
			// Nested-array element chains must agree in full depth and element
			// name (`int[][]` is not `string[][]`, and neither is
			// `int[][][]`).
			add_error_message(status, i, node_type, type_name(value_type), type_name(effective_target));
		} else if (value_type.name === "null" && effective_target.is_nullable) {
			return;
		} else if (effective_target.name === "null" && value_type.is_nullable) {
			return;
		} else if (effective_target.name !== value_type.name) {
			if (is_type_param(effective_target.name, status)) {
				return;
			}
			if (is_type_param(value_type.name, status)) {
				return;
			}
			if (can_coerce(effective_target.name, value_type.name, value)) {
				return;
			}

			const struct = structs_named(status.structs, value_type.name).at(0);
			if (struct?.traits.includes(effective_target.name)) {
				return;
			}

			if (value_type.name === "null" && !effective_target.is_nullable) {
				add_error_message(status, i, node_type, "null", type_name(effective_target));
				return;
			}

			if (value_type.type_args?.length) {
				const mono_name = mono_type_name(value_type);
				if (mono_name === effective_target.name) return;
			}
			if (effective_target.type_args?.length) {
				const mono_name = mono_type_name(effective_target);
				if (mono_name === value_type.name) return;
			}

			// A non-constant integer of the other signedness: name the cast. A
			// literal (or folded constant) that doesn't fit keeps the plain
			// mismatch — no cast is the right fix for an out-of-range value.
			const mixed_sign =
				(value !== undefined && is_int_literal(value)) ||
				effective_target.is_array ||
				value_type.is_array
					? undefined
					: mixed_sign_message(effective_target.name, value_type.name);
			if (mixed_sign) {
				add_error(status, "type_mismatch", `Type mismatch in ${node_type}: ${mixed_sign}`, i);
				return;
			}

			add_error_message(status, i, node_type, type_name(value_type), type_name(effective_target));
		} else if (!type_args_match(effective_target, value_type, status)) {
			// Same generic, different instantiation: `Box<float>` is not
			// `Box<int>` (the field layouts differ), and `Point<Screen>` is not
			// `Point<World>` even when the parameter appears in no field.
			add_error_message(
				status,
				i,
				node_type,
				type_name(source_level_type(value_type, status)),
				type_name(source_level_type(effective_target, status)),
			);
		}
	}
}

/**
 * A copy of `type` whose type arguments are spelled as written: an inferred
 * argument may already be materialized to its mono struct (`Box_float`) or
 * nullable wrapper (`_Wrap_int_opt`), which would leak into a diagnostic.
 */
function source_level_type(type: Type, status: CheckStatus, depth = 0): Type {
	if (!type.type_args?.length || depth > 8) return type;
	const out = clone_type(type);
	out.type_args = type.type_args.map((arg) => source_level_arg(arg, status, depth + 1));
	return out;
}

function source_level_arg(arg: Type, status: CheckStatus, depth: number): Type {
	const wrapped = wrapped_type_arg(arg.name);
	if (wrapped?.named_type) return arg;
	if (wrapped) return source_level_type(wrapped, status, depth);
	if (!arg.type_args?.length) {
		const mono = structs_named(status.structs, arg.name).find(
			(s) => s.generic_name && s.source_type_args?.length,
		);
		if (mono) {
			const spelled = clone_type(arg);
			spelled.name = mono.generic_name!;
			spelled.type_args = mono.source_type_args;
			return source_level_type(spelled, status, depth);
		}
	}
	return source_level_type(arg, status, depth);
}

/**
 * Pairwise agreement of two same-named generic types' type arguments,
 * recursing into nested instantiations. Lenient wherever an argument isn't
 * known concretely: an unresolved (`?`/empty) argument, a type parameter of
 * an enclosing generic, or one side carrying no arguments at all.
 */
function type_args_match(target: Type, value: Type, status: CheckStatus): boolean {
	const t_args = target.type_args;
	const v_args = value.type_args;
	if (!t_args?.length || !v_args?.length || t_args.length !== v_args.length) return true;
	return t_args.every((t, n) => type_arg_matches(target.name, t, v_args[n], status));
}

/** A type argument's name as the monomorphizer spells it in context
 *  (`int?` in `List<int?>` → `_Wrap_int_opt`, `List<int>` → `List_int`). */
function canonical_arg_name(generic_name: string, arg: Type): string {
	return type_arg_needs_wrapper(generic_name, arg)
		? type_arg_wrapper_name(arg)
		: mono_type_name(arg);
}

function type_arg_matches(generic_name: string, t: Type, v: Type, status: CheckStatus): boolean {
	if (!t?.name || !v?.name || t.name === "?" || v.name === "?") return true;
	if (is_type_param(t.name, status) || is_type_param(v.name, status)) return true;
	// An already-materialized argument (a wrapper or mono struct name) on
	// one side agrees with the source-level spelling on the other.
	const t_canon = canonical_arg_name(generic_name, t);
	const v_canon = canonical_arg_name(generic_name, v);
	if (t_canon === v_canon && (t.name !== v.name || t.type_args?.length !== v.type_args?.length)) {
		return true;
	}
	if (t.name !== v.name && t_canon !== v_canon) return false;
	if (!!t.is_array !== !!v.is_array) return false;
	if (!!t.is_nullable !== !!v.is_nullable) return false;
	if (!!t.is_nullable_array !== !!v.is_nullable_array) return false;
	return type_args_match(t, v, status);
}

function add_error_message(
	status: CheckStatus,
	i: number,
	node_type: string,
	value_type: string,
	expected_type?: string,
) {
	let message = `Type mismatch in ${node_type}: ${value_type}`;
	if (expected_type) {
		message += ` (expected ${expected_type})`;
	}
	// Returning a plain value against an explicit `out Result<T, E>` does
	// not lift — only the `!` spelling lifts (SPEC, the `T ! E` Result
	// Form). The two spellings type the same mono, so the bare mismatch
	// reads as a contradiction; teach both fixes instead.
	if (node_type === "return" && expected_type && find_result_enum(expected_type, status)) {
		message += ` — an explicit 'out Result<T, E>' does not lift: return '.ok(...)' or '.fail(...)', or declare the function 'out T ! E'`;
	}
	add_error(status, "type_mismatch", message, i);
}

function can_coerce(target_type: string, value_type: string, value: string | undefined) {
	if (value === "?") {
		return can_coerce_type(target_type, value_type);
	}
	if (value === undefined) {
		return can_coerce_type(target_type, value_type);
	}
	const num = parse_int_literal(value);
	if (!Number.isNaN(num) && is_int_type(target_type)) {
		const bits = type_bits(target_type);
		// 64-bit range checks use BigInt so values near 2^63/2^64 (e.g.
		// 0xFFFFFFFFFFFFFFFF) aren't rounded by JS's double and wrongly rejected.
		if (bits === 64) {
			return is_unsigned_int_type(target_type) ? uint64_is_valid(value) : int64_is_valid(value);
		}
		return is_unsigned_int_type(target_type) ? uint_is_valid(num, bits) : int_is_valid(num, bits);
	}
	if (is_float_type(target_type) && is_numeric_literal(value)) {
		// A numeric literal coerces into any float width; floats are signed.
		return true;
	}
	return can_coerce_type(target_type, value_type);
}

/** Integer or decimal literal (incl. sign/exponent), e.g. `2`, `-1.5`, `1e3`. */
function is_numeric_literal(value: string): boolean {
	return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value.trim());
}

// 64-bit range checks use BigInt so values near 2^63/2^64 (e.g.
// 0xFFFFFFFFFFFFFFFF) aren't rounded by JS's double and wrongly rejected.
function int64_is_valid(value: string): boolean {
	const n = parse_int_literal_bigint(value);
	if (n === null) return false;
	return n >= -(2n ** 63n) && n < 2n ** 63n;
}

function uint64_is_valid(value: string): boolean {
	const n = parse_int_literal_bigint(value);
	if (n === null) return false;
	return n >= 0n && n < 2n ** 64n;
}

function int_is_valid(int: number, bits: number) {
	const max = Math.pow(2, bits - 1);
	return int >= -1 * max && int < max;
}

function uint_is_valid(uint: number, bits: number) {
	const max = Math.pow(2, bits);
	return uint >= 0 && uint < max;
}

export function can_coerce_type(target_type: string, value_type: string): boolean {
	const target_idx = ALL_INT_TYPES.indexOf(target_type);
	const value_idx = ALL_INT_TYPES.indexOf(value_type);
	if (target_idx === -1 || value_idx === -1) {
		// Floats: a signed float accepts any float; an unsigned float accepts
		// only unsigned floats (a signed one may be negative).
		if (is_float_type(target_type) && is_float_type(value_type)) {
			return is_signed_float_type(target_type) || !is_signed_float_type(value_type);
		}
		return false;
	}
	const target_is_uint = UINT_TYPES.includes(target_type);
	const value_is_uint = UINT_TYPES.includes(value_type);
	const target_bits = type_bits(target_type);
	const value_bits = type_bits(value_type);
	// Same signedness: any type at least as wide (`int64` and `int` are both
	// 64 bits). Unsigned into signed: only a strictly wider type holds every
	// value (`uint32` into `int`).
	// Signed into unsigned: never implicitly (a negative value would turn
	// into a huge one) — only a constant that fits converts, through
	// `can_coerce`'s literal path.
	if (target_is_uint === value_is_uint) return target_bits >= value_bits;
	if (value_is_uint) return target_bits > value_bits;
	return false;
}

/**
 * The message for an integer conversion the checker refuses between types of
 * different signedness: name the cast that makes it explicit.
 */
function mixed_sign_message(target_type: string, value_type: string): string | undefined {
	if (!is_int_type(target_type) || !is_int_type(value_type)) return undefined;
	const target_is_uint = UINT_TYPES.includes(target_type);
	const value_is_uint = UINT_TYPES.includes(value_type);
	if (target_is_uint === value_is_uint) return undefined;
	if (target_is_uint) {
		return `cannot implicitly convert signed ${value_type} to unsigned ${target_type}; use 'as ${target_type}'`;
	}
	return `cannot implicitly convert unsigned ${value_type} to signed ${target_type} (it may not fit); use 'as ${target_type}'`;
}

function is_type_param(name: string, status: CheckStatus): boolean {
	if (status.type_params.includes(name)) return true;
	return is_struct_type_param(status.structs, name);
}

/**
 * Full-depth nested-element agreement: walk both `elem` chains level by
 * level. A chain mismatch at ANY depth (presence or element name) fails —
 * `int[][]` is not `int[][][]`, and neither is `string[][]`.
 */
function nested_elem_chains_match(target: Type, value: Type): boolean {
	let t = target.elem;
	let v = value.elem;
	while (t || v) {
		if (!t || !v) return false;
		if (t.name !== v.name) return false;
		t = t.elem;
		v = v.elem;
	}
	return true;
}
