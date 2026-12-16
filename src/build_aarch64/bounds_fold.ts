import type BuildStatus from "../build_c/BuildStatus.ts";
import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import { is_int_type, is_scalar_type, is_unsigned_int_type } from "../built_in_types.ts";
import { is_int_literal, parse_int_literal_bigint } from "../int_literal.ts";
import type AccessFieldNode from "../nodes/AccessFieldNode.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import type Type from "../nodes/Type.ts";
import type ValueNode from "../nodes/ValueNode.ts";

/**
 * Bounds-guard fold: `i >= 0 && i < buf.cap` (and its negation
 * `i < 0 || i >= buf.cap`) becomes one unsigned compare, `cmp i, cap;
 * b.lo` / `b.hs`, as C compilers do for `i < n` with a known non-negative
 * `n`. For 64-bit register values I and N with N >= 0 (signed),
 * `I >=s 0 && I <s N` holds exactly when `I <u N`: a non-negative I
 * compares the same either way, and a negative I reads as at least 2^63
 * unsigned, above every non-negative N.
 *
 * The fold therefore needs N >= 0 to be a real guarantee, not a guess:
 * for a negative N the original is false for every I, but `I <u N` is
 * true for every non-negative I. The only bound accepted is the `cap` of
 * a System `Buffer` with a scalar element type, which is `readonly` (only
 * Buffer's own methods write it) and kept non-negative by every one of
 * them (see the invariant note on `cap` in core/System/Buffer.nm: the
 * alloc family panics on a negative size). Owning element types are
 * refused because their alloc runs a compiler-specialized body instead.
 * Unsigned bounds are refused too: a `uint64` can exceed 2^63.
 *
 * The bound is a plain field read (a variable or field chain, no calls),
 * so evaluating it even when the original would have short-circuited on
 * `i >= 0` has no effect.
 */

let bounds_fold_on = true;

export function bounds_fold_enabled(): boolean {
	return bounds_fold_on;
}

/** Kill switch for the byte-identity A/B harness and tests. */
export function set_bounds_fold_enabled(enabled: boolean): void {
	bounds_fold_on = enabled;
}

export interface BoundsTest {
	/** The index variable (`i`). */
	index: ValueNode;
	/** The non-negative upper bound (`buf.cap`). */
	bound: BaseNode;
}

function unwrap_grouped(node: BaseNode | undefined): BaseNode | undefined {
	while (node?.node_type === "grouped") {
		node = (node as unknown as { value: BaseNode }).value;
	}
	return node;
}

function is_zero_literal(node: BaseNode | undefined): boolean {
	if (node?.node_type !== "value") return false;
	const v = (node as ValueNode).value;
	return is_int_literal(v) && parse_int_literal_bigint(v) === 0n;
}

/** A plain signed-integer local or parameter: the index side. */
function is_index_var(node: BaseNode | undefined): node is ValueNode {
	if (node?.node_type !== "value") return false;
	const v = (node as ValueNode).value;
	if (!/^[A-Za-z_]\w*$/.test(v) || v === "self" || is_int_literal(v)) return false;
	const type = type_from_value_node(node);
	if (!type?.name || type.is_nullable || type.is_pointer || type.storage_kind) return false;
	return is_int_type(type.name) && !is_unsigned_int_type(type.name);
}

/** `x >= 0` / `0 <= x` (or, negated, `x < 0` / `0 > x`): the index. */
function zero_side(node: BaseNode | undefined, negated: boolean): ValueNode | null {
	node = unwrap_grouped(node);
	if (node?.node_type !== "op") return null;
	const o = node as OperationNode;
	const [var_op, lit_op] = negated ? ["<", ">"] : [">=", "<="];
	if (o.op === var_op && is_zero_literal(o.right_value) && is_index_var(o.left_value)) {
		return o.left_value;
	}
	if (o.op === lit_op && is_zero_literal(o.left_value) && is_index_var(o.right_value)) {
		return o.right_value;
	}
	return null;
}

/** `x < y` / `y > x` (or, negated, `x >= y` / `y <= x`). */
function bound_side(node: BaseNode | undefined, negated: boolean): BoundsTest | null {
	node = unwrap_grouped(node);
	if (node?.node_type !== "op") return null;
	const o = node as OperationNode;
	const [var_op, bound_op] = negated ? [">=", "<="] : ["<", ">"];
	if (o.op === var_op && is_index_var(o.left_value) && o.right_value) {
		return { index: o.left_value, bound: o.right_value };
	}
	if (o.op === bound_op && is_index_var(o.right_value) && o.left_value) {
		return { index: o.right_value, bound: o.left_value };
	}
	return null;
}

/** A side-effect-free place: a variable (or `self`), or a field chain on one. */
function is_plain_place(node: BaseNode): boolean {
	if (node.node_type === "value") {
		const v = (node as ValueNode).value;
		return /^[A-Za-z_]\w*$/.test(v) && !is_int_literal(v);
	}
	if (node.node_type === "access") {
		const a = node as AccessNode;
		return a.access.node_type === "access_field" && is_plain_place(a.target);
	}
	return false;
}

/** The element type of a System `Buffer<T>` type (generic or monomorphized
 *  name), or undefined when `type` isn't one. Every struct the build knows
 *  by that name must come from the System library, so a user type that
 *  happens to be called `Buffer` never qualifies. */
function library_buffer_element(type: Type, status: BuildStatus): Type | undefined {
	const matches = status.structs.filter((s) => s.name === type.name);
	if (matches.length === 0 || matches.some((s) => !s.is_library)) return undefined;
	if (type.name === "Buffer") {
		return type.type_args?.length === 1 ? type.type_args[0] : undefined;
	}
	const mono = matches.find((s) => s.generic_name === "Buffer" && !s.is_generic);
	return mono?.source_type_args?.length === 1 ? mono.source_type_args[0] : undefined;
}

/** `buf.cap` for a scalar-element System Buffer: provably non-negative. */
export function is_nonneg_buffer_cap(node: BaseNode, status: BuildStatus): boolean {
	node = unwrap_grouped(node)!;
	if (node.node_type !== "access") return false;
	const a = node as AccessNode;
	if (a.access.node_type !== "access_field") return false;
	const field = a.access as AccessFieldNode;
	if (field.name !== "cap" || field.type?.name !== "int" || field.type.is_nullable) return false;
	if (!is_plain_place(a.target)) return false;
	const target_type = type_from_value_node(a.target);
	if (!target_type?.name || target_type.is_nullable || target_type.is_pointer) return false;
	if (target_type.storage_kind) return false;
	const elem = library_buffer_element(target_type, status);
	if (!elem?.name || elem.is_nullable || elem.is_pointer || elem.storage_kind) return false;
	return is_scalar_type(elem.name);
}

/**
 * `arr.length` for an array (fixed or heap): an array's length is set when it
 * is created (`Array.with` requires a non-negative count) and never goes
 * below zero, so it bounds an unsigned compare like a Buffer's cap.
 */
export function is_nonneg_array_length(node: BaseNode): boolean {
	node = unwrap_grouped(node)!;
	if (node.node_type !== "access") return false;
	const a = node as AccessNode;
	if (a.access.node_type !== "access_field") return false;
	const field = a.access as AccessFieldNode;
	if (field.name !== "length" || field.type?.name !== "int" || field.type.is_nullable) return false;
	if (!is_plain_place(a.target)) return false;
	const target_type = type_from_value_node(a.target);
	return !!target_type?.is_array && !target_type.is_nullable && !target_type.is_pointer;
}

/**
 * Match `i >= 0 && i < buf.cap` (or `arr.length`; either operand order,
 * either comparison spelling) for `&&`, or `i < 0 || i >= buf.cap` for `||`. Returns the
 * index and bound to compare unsigned, or null when the shape or the
 * bound's non-negativity can't be established.
 */
export function match_bounds_test(op_node: OperationNode, status: BuildStatus): BoundsTest | null {
	if (!bounds_fold_on) return null;
	if (op_node.op !== "&&" && op_node.op !== "||") return null;
	const negated = op_node.op === "||";
	const sides: [BaseNode | undefined, BaseNode | undefined][] = [
		[op_node.left_value, op_node.right_value],
		[op_node.right_value, op_node.left_value],
	];
	for (const [z, b] of sides) {
		const zero = zero_side(z, negated);
		if (!zero) continue;
		const bound = bound_side(b, negated);
		if (!bound || bound.index.value !== zero.value) continue;
		if (!is_nonneg_buffer_cap(bound.bound, status) && !is_nonneg_array_length(bound.bound)) {
			continue;
		}
		return bound;
	}
	return null;
}
