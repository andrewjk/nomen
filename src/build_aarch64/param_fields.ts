import type BuildStatus from "../build_c/BuildStatus.ts";
import { is_fixed_array, layout_align_to, layout_type_alignment } from "../build_common/layout.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import type ParameterNode from "../nodes/ParameterNode.ts";
import type Type from "../nodes/Type.ts";
import { emit_asm } from "./utils/code_buffer.ts";
import { NUM_REG_ARGS } from "./utils/stack_args.ts";
import { get_type_size, layout_fields, layout_header_size } from "./utils/struct_layout.ts";

/**
 * The line a function carries after its label for each parameter that points
 * at a struct:
 *
 *     // param_fields step x0 16 32 56 72
 *
 * x0 points at a struct whose words at those byte offsets are plain fields
 * (nested value structs included): a list's length and data pointer, an int,
 * a string's two halves. asm_field_licm.ts reads it, then drops it.
 */
export const PARAM_FIELDS = "// param_fields ";

/** Enough for any struct a hot loop reads; keeps a huge one's line short. */
const MAX_FIELDS = 64;

/** Emit the function's fact lines. The slots are the ABI's, as in the
 *  prologue: a pair (string, view, nullable scalar, variadic) takes two. */
export function emit_param_fields(
	params: ParameterNode[],
	label: string,
	first_slot: number,
	status: BuildStatus,
): void {
	let slot = first_slot;
	for (const param of params) {
		const type = param.type;
		if (slot >= NUM_REG_ARGS) return;
		const pair =
			param.is_variadic ||
			(!type.is_array &&
				(type.is_view ||
					(type.name === "string" && !type.is_ref) ||
					is_nullable_scalar_type(type, status)));
		if (!pair) {
			const offsets = param_field_offsets(type, status);
			if (offsets.length) {
				emit_asm(status, `${PARAM_FIELDS}${label} x${slot} ${offsets.join(" ")}\n`);
			}
		}
		slot += pair ? 2 : 1;
	}
}

/** The word offsets of `type`'s plain 8-byte fields, or none when the
 *  parameter isn't a plain pointer to a struct with a header word. */
function param_field_offsets(type: Type, status: BuildStatus): number[] {
	const out: number[] = [];
	if (type.is_array || type.is_view || type.is_pointer || type.is_nullable) return out;
	collect(type.name, 0, status, out);
	return out;
}

function collect(name: string, base: number, status: BuildStatus, out: number[]): void {
	const struct = status.structs.find((s) => s.name === name && !s.is_simple_type);
	// A struct without its header word can be as small as one field, and then
	// storing a list element may overwrite the field.
	if (!struct || struct.is_class || layout_header_size(struct) === 0) return;
	let offset = base + layout_header_size(struct);
	for (const field of layout_fields(struct, status)) {
		const type = field.type;
		offset = layout_align_to(offset, layout_type_alignment(type, status));
		const size = get_type_size(type, status);
		const value_struct =
			!type.is_array && !type.is_ref && !type.is_view && !type.is_pointer
				? status.structs.find((s) => s.name === type.name && !s.is_simple_type && !s.is_class)
				: undefined;
		const payload_enum = status.enums.some((e) => e.name === type.name && e.has_associated_data);
		if (out.length >= MAX_FIELDS) return;
		if (value_struct) collect(type.name, offset, status, out);
		else if (!is_fixed_array(type) && !payload_enum) {
			if (size === 8 || size === 16) out.push(offset);
			if (size === 16) out.push(offset + 8);
		}
		offset += size;
		if (is_nullable_struct_type(type, status)) offset += 8;
		else if (is_nullable_scalar_type(type, status)) offset += 1;
	}
}
