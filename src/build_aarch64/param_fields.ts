import type BuildStatus from "../build_c/BuildStatus.ts";
import { is_fixed_array, layout_align_to, layout_type_alignment } from "../build_common/layout.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import { structs_named } from "../build_common/structs_named.ts";
import type ParameterNode from "../nodes/ParameterNode.ts";
import type Type from "../nodes/Type.ts";
import { mask_from_names } from "./asm_liveness.ts";
import { emit_asm } from "./utils/code_buffer.ts";
import { NUM_REG_ARGS } from "./utils/stack_args.ts";
import { FRAME_OBJECTS } from "./utils/stack_var.ts";
import { get_type_size, layout_fields, layout_header_size } from "./utils/struct_layout.ts";

/**
 * The line a function carries after its label for each parameter that points
 * at a struct:
 *
 *     // param_fields step x0 16 32* 56 72*
 *
 * x0 points at a struct whose words at those byte offsets are plain fields
 * (nested value structs included): a list's length and data pointer, an int,
 * a string's two halves. A `*` marks the data pointer of a Buffer. Each
 * Buffer owns its allocation, so two starred fields of one parameter never
 * point into the same memory. (Buffer.init_view borrows a slab, but only as
 * a StableList's staging field, whose slab no sibling field points at.)
 *
 * Read by asm_field_licm.ts and the passes after it; asm_late_dce.ts drops
 * the fact lines.
 */
export const PARAM_FIELDS = "// param_fields ";

/**
 * The line a function carries when it returns at most one word, in x0 (or
 * d0): nothing it leaves in x1 is read by its caller.
 *
 *     // one_word_return step
 */
export const ONE_WORD_RETURN = "// one_word_return ";

/**
 * The line a function carries when it returns nothing: its caller reads
 * neither x0 nor d0 either.
 *
 *     // no_return_value step
 */
export const NO_RETURN_VALUE = "// no_return_value ";

/**
 * The line a function carries when it writes its result through the caller's
 * buffer (x8): its caller reads no FP register.
 *
 *     // result_in_memory step
 */
export const RESULT_IN_MEMORY = "// result_in_memory ";

const FACTS = [PARAM_FIELDS, ONE_WORD_RETURN, NO_RETURN_VALUE, RESULT_IN_MEMORY, FRAME_OBJECTS];

/** Enough for any struct a hot loop reads; keeps a huge one's line short. */
const MAX_FIELDS = 64;

/** Emit the function's fact lines. The slots are the ABI's, as in the
 *  prologue: a pair (string, view, nullable scalar, variadic) takes two. */
export function emit_function_facts(
	params: ParameterNode[],
	returns: Type,
	in_memory: boolean,
	label: string,
	first_slot: number,
	status: BuildStatus,
): void {
	const plain =
		!returns.is_array &&
		!returns.is_view &&
		!returns.is_ref &&
		!returns.is_pointer &&
		!returns.is_nullable;
	// A bare `return` in the body makes the checker spell the type out.
	const nothing = plain && (returns.name === "" || returns.name === "void");
	if (nothing || (plain && ONE_WORD_TYPES.has(returns.name))) {
		emit_asm(status, `${ONE_WORD_RETURN}${label}\n`);
	}
	if (in_memory) emit_asm(status, `${RESULT_IN_MEMORY}${label}\n`);
	if (nothing) emit_asm(status, `${NO_RETURN_VALUE}${label}\n`);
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
const ONE_WORD_TYPES = new Set([
	"bool",
	"char",
	"float",
	"int",
	"int8",
	"int16",
	"int32",
	"int64",
	"uint8",
	"uint16",
	"uint32",
	"uint64",
]);

function param_field_offsets(type: Type, status: BuildStatus): string[] {
	const out: string[] = [];
	if (type.is_view || type.is_pointer || type.is_nullable) return out;
	// An array's length: the first word of an `Array<T>`, the word below the
	// elements of a `T[]`.
	if (type.is_array) return [type.is_array_heap ? "0" : "-8"];
	collect(type.name, 0, status, out);
	return out;
}

function collect(name: string, base: number, status: BuildStatus, out: string[]): void {
	const struct = structs_named(status.structs, name).find((s) => !s.is_simple_type);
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
				? structs_named(status.structs, type.name).find((s) => !s.is_simple_type && !s.is_class)
				: undefined;
		const payload_enum = status.enums.some((e) => e.name === type.name && e.has_associated_data);
		if (out.length >= MAX_FIELDS) return;
		if (value_struct) collect(type.name, offset, status, out);
		else if (!is_fixed_array(type) && !payload_enum) {
			const owned = field.name === "data" && /^(?:Handle)?Buffer(?:_|$)/.test(name);
			if (size === 8 || size === 16) out.push(`${offset}${owned && struct.is_library ? "*" : ""}`);
			if (size === 16) out.push(`${offset + 8}`);
		}
		offset += size;
		if (is_nullable_struct_type(type, status)) offset += 8;
		else if (is_nullable_scalar_type(type, status)) offset += 1;
	}
}

/** Whether `line` states a fact about its function rather than doing
 *  anything. */
export function is_fact_line(line: string): boolean {
	return FACTS.some((f) => line.startsWith(f));
}

export interface ParamFields {
	/** Offsets of plain 8-byte fields. */
	words: Set<number>;
	/** Those that hold a Buffer's data pointer. */
	owned: Set<number>;
}

/** A function's `// param_fields` lines, by parameter register. */
export function read_param_fields(chunk: string[]): Map<string, ParamFields> {
	const out = new Map<string, ParamFields>();
	let label = "";
	for (const line of chunk) {
		const l = /^([\w.$]+):$/.exec(line);
		// A body copied into another function leaves its label behind, so a
		// line under any other label says nothing about this function.
		if (l) {
			if (label) break;
			label = l[1];
		} else if (line.startsWith(PARAM_FIELDS)) {
			const [name, reg, ...offsets] = line.slice(PARAM_FIELDS.length).split(" ");
			if (name !== label) continue;
			out.set(reg, {
				words: new Set(offsets.map((o) => parseInt(o))),
				owned: new Set(offsets.filter((o) => o.endsWith("*")).map((o) => parseInt(o))),
			});
		}
	}
	return out;
}

/** Whether the chunk's function carries `fact`. The line must sit under the
 *  function's own label: a body copied elsewhere says nothing about its new
 *  home. */
function has_fact(chunk: string[], fact: string): boolean {
	const label = chunk.findIndex((l) => /^[\w.$]+:$/.test(l));
	if (label < 0) return false;
	const wanted = `${fact}${chunk[label].slice(0, -1)}`;
	// Only blanks, comments and the `_f = f` alias come between.
	for (let i = label + 1; i < chunk.length; i++) {
		if (chunk[i] === wanted) return true;
		if (!/^(?:\/\/.*|\..*|\S+ = \S+)?$/.test(chunk[i])) return false;
	}
	return false;
}

const SECOND_WORD = mask_from_names(["x1", "w1"]);
const RESULTS = mask_from_names(["x0", "w0", "x1", "w1", "d0", "d1"]);

/** Registers the caller ignores at this function's `ret`s, for
 *  transfer_mask's exclude_reads. */
export function unread_at_return(chunk: string[]): Uint32Array | undefined {
	const none = has_fact(chunk, NO_RETURN_VALUE);
	if (!none && !has_fact(chunk, ONE_WORD_RETURN)) return undefined;
	// A system call reads x0 and x1 as arguments, which the exclusion would
	// hide.
	if (chunk.some((l) => /^\s*svc\b/.test(l))) return undefined;
	return none ? RESULTS : SECOND_WORD;
}

/** How many of d0–d3 the caller may read at this function's `ret`s, or null
 *  when its facts don't say. */
export function fp_results(chunk: string[]): number | null {
	if (has_fact(chunk, NO_RETURN_VALUE) || has_fact(chunk, RESULT_IN_MEMORY)) return 0;
	return has_fact(chunk, ONE_WORD_RETURN) ? 1 : null;
}
