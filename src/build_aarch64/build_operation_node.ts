import type BuildStatus from "../build_c/BuildStatus.ts";
import { enum_with_data_side, static_enum_case } from "../build_c/utils/enum_eq.ts";
import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import decode_char_literal from "../build_common/decode_char_literal.ts";
import emission_label from "../build_common/emission_label.ts";
import { is_child } from "../build_common/in_place_push.ts";
import flatten_null_chain, {
	chain_value_type,
	has_null_chain,
} from "../build_common/null_chain.ts";
import { nullable_branch_join, returned_nullable_join } from "../build_common/nullable_join.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import {
	has_flag_name,
	is_nullable_enum_with_data,
	is_nullable_struct_type,
} from "../build_common/nullable_struct.ts";
import string_literal_length from "../build_common/string_literal_length.ts";
import {
	is_call_expression,
	is_owned_result,
	is_producer_call,
	lazy_scope_value,
	drop_taken_temp,
	takes_temp,
} from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import {
	tuple_join_arm_copies,
	tuple_join_string_fields,
} from "../build_common/tuple_join_copies.ts";
import {
	get_built_in_type,
	is_float_type as name_is_float_type,
	is_scalar_type,
	is_signed_type,
	is_unsigned_int_type as name_is_unsigned_int_type,
	type_bits,
} from "../built_in_types.ts";
import { is_box_type } from "../check/utils/box.ts";
import { mangled_label } from "../check/utils/function_overload.ts";
import { is_int_literal, parse_int_literal_bigint, to_decimal_string } from "../int_literal.ts";
import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import EnumNode from "../nodes/EnumNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type IfElseNode from "../nodes/IfElseNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { match_bounds_test } from "./bounds_fold.ts";
import {
	emit_address_of,
	emit_direct_field_load,
	is_checked_scalar_at,
	string_at_inline_base,
} from "./build_access_node.ts";
import { get_source_address } from "./build_assignment_node.ts";
import { emit_nursery_joins_on_return_a64 } from "./build_async_block_node.ts";
import build_if_else_node from "./build_if_else_node.ts";
import build_node from "./build_node.ts";
import { slp_pair_enabled } from "./slp_pair.ts";
import aarch64_size from "./utils/aarch64_size.ts";
import { emit_free, emit_strdup } from "./utils/audit.ts";
import {
	all_scope_frames,
	emit_destroy_for_decl,
	emit_enum_payload_frees_at,
	emit_heap_slots_cleanup_for_return,
	emit_moved_local_cleanup,
	mark_local_moved_flag,
	emit_borrow_carrier_exit_free,
	is_field_struct_borrow,
} from "./utils/auto_destroy.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import { emit_constant_divide, emit_power_of_two_divide } from "./utils/constant_divide.ts";
import { find_enum_for_case } from "./utils/enum_case.ts";
import { int_nonneg } from "./utils/int_ranges.ts";
import { scalar_load_instr } from "./utils/ptr_access.ts";
import {
	allocate_stack_space,
	emit_var_address,
	emit_var_load,
	emit_var_store,
} from "./utils/stack_var.ts";
import { emit_pair_load_x29, emit_pair_store_x29 } from "./utils/string_pair.ts";
import {
	get_enum_case_index,
	get_enum_payload_offset,
	get_enum_size,
	get_enum_sret_size,
	get_field_has_offset,
	get_field_offset,
	get_struct_size,
} from "./utils/struct_layout.ts";
import { trait_field_flag_distance, trait_of_target } from "./utils/trait_field_offset.ts";
import { emit_view_string_arg, is_view_value } from "./utils/view_value.ts";

const FLOAT_TREE_FIRST = 16; // d16..d31 — scalar (64-bit) view of v16..v31
const INLINE_BUFFER_ACCESSORS = new Set([
	"load_float",
	"store_float",
	"load_int",
	"store_int",
	"load_u32",
	"store_u32",
]);

/**
 * Whether a tree may emit a call (or anything else that could clobber a
 * float expression tree's d16+ temps). Only the typed Buffer accessors and,
 * when `status` is given, an array `.at(i)` that inlines to a plain strided
 * load count as call-free: user inline methods do not, since their bodies
 * may build float trees of their own from the same register pool.
 */
export function tree_has_call(node: BaseNode, seen: Set<unknown>, status?: BuildStatus): boolean {
	if (!node || typeof node !== "object" || seen.has(node)) return false;
	seen.add(node);
	const n = node as unknown as Record<string, unknown>;
	if (n.node_type === "func_call" || n.node_type === "spawn") return true;
	if (n.node_type === "access") {
		const acc = (n as { access?: { node_type?: string; name?: string; params?: unknown[] } })
			.access;
		if (acc && acc.node_type === "access_func") {
			const array_at =
				!!status && acc.name === "at" && at_inline_is_call_free(n.target as BaseNode, status);
			if (!INLINE_BUFFER_ACCESSORS.has(acc.name ?? "") && !array_at) return true;
		}
	}
	for (const key of Object.keys(n)) {
		if (key === "parent" || key === "scope") continue;
		const v = n[key];
		if (Array.isArray(v)) {
			for (const item of v) {
				if (tree_has_call(item, seen, status)) return true;
			}
		} else if (v && typeof v === "object" && "node_type" in (v as object)) {
			if (tree_has_call(v as unknown as BaseNode, seen, status)) return true;
		}
	}
	return false;
}

/**
 * Status-aware call-free scan (ASM_PLAN_2 tranche F). Like tree_has_call,
 * but an inline METHOD whose aarch64 expansion cannot clobber
 * caller-saved registers counts as call-free: its body is raw `#arch:
 * aarch64` text (or statements with none of the same) containing no
 * `bl`/`blr`. This is what lets BigInt's `mul_wide_hi`/`load_int`/
 * `store_int`-shaped limb loops qualify for the caller-saved extension
 * pools. Flat `func_call`s stay calls (the flat inliner can bail to a
 * real `bl`), as do plain/trait/virtual method calls and any inline
 * method whose raw text branches to a subroutine (BigInt `div128` →
 * ___udivti3 is correctly NOT call-free).
 */
/**
 * Whether a `.at(i)` call inlines to a pure strided load/store with no `bl`
 * — the same shapes build_access_method's inline fast path covers: a value
 * target or a fixed-size struct-field target, non-class element. Fixed
 * arrays load inline regardless of the index expression; dynamic/class
 * shapes dispatch to a real method call. (ASM_PLAN_3: makes struct-array
 * loop bodies call-free so the ext pools can promote their locals —
 * nbody's advance inner loop.)
 */
function at_inline_is_call_free(
	target: BaseNode | undefined,
	status: BuildStatus,
	checked?: AccessFunctionCallNode,
): boolean {
	if (!target) return false;
	const resolve_array_type = (): Type | undefined => {
		if (target.node_type === "value") return type_from_value_node(target);
		if (target.node_type === "access") {
			const inner = target as AccessNode;
			if (inner.access.node_type !== "access_field") return undefined;
			const field_type = (inner.access as { type?: Type }).type;
			if (field_type?.is_array) return field_type;
		}
		return undefined;
	};
	const t = resolve_array_type();
	if (!t?.is_array) return false;
	if (checked) {
		return (
			target.node_type === "value" &&
			is_checked_scalar_at(t, checked) &&
			!status.function_variadic_params?.has((target as ValueNode).value)
		);
	}
	// A dynamic (heap) array of a scalar element, read through a plain local
	// or parameter, always takes the inline strided path (build_access_node's
	// can_inline arm). Any other dynamic shape (struct, string, enum or
	// nested elements, or a field receiver) may dispatch to a real method
	// call, so only fixed-length arrays qualify for those.
	const fixed = !!t.length && (t.length.start ?? -1) >= 0;
	if (!fixed) {
		return target.node_type === "value" && !t.elem && !t.is_view && is_scalar_type(t.name ?? "");
	}
	if (target.node_type === "value") {
		const name = (target as unknown as { value?: string }).value;
		if (typeof name === "string" && status.heap_array_vars?.has(name)) return false;
	}
	const elem_struct = structs_named(status.structs, t.name).find((s) => !s.is_simple_type);
	if (elem_struct?.is_class) return false;
	return true;
}

/** A fixed-length array's `set` of a SCALAR element is the same inline
 *  store `at` is a load (build_access_node's can_inline arm): no library
 *  call, no displaced-element destroy. Struct, string, enum and nested
 *  elements keep the conservative verdict — their `set` may copy or free. */
function set_inline_is_call_free(target: BaseNode | undefined, status: BuildStatus): boolean {
	if (!at_inline_is_call_free(target, status)) return false;
	const t =
		target?.node_type === "value"
			? type_from_value_node(target)
			: ((target as AccessNode | undefined)?.access as { type?: Type } | undefined)?.type;
	if (!t || t.elem) return false;
	return is_scalar_type(t.name ?? "");
}

export function tree_is_call_free(
	node: BaseNode,
	status: BuildStatus,
	seen: Set<unknown>,
): boolean {
	if (!node || typeof node !== "object" || seen.has(node)) return true;
	seen.add(node);
	const n = node as unknown as Record<string, unknown>;
	if (n.node_type === "spawn") return false;
	if (n.node_type === "func_call") return false;
	// A raw asm block that branches out (`bl _realloc`) is a call, wherever
	// it sits — inline bodies wrap their raw arms in an `#if META.arch`.
	if (n.node_type === "raw") {
		const raw = n as { value?: string; is_c?: boolean };
		return raw.is_c ? false : !/\bbl\b|\bblr\b/.test(raw.value ?? "");
	}
	// A struct operator op (`s + t` → `bl string_add` + `bl _free`) emits
	// real calls — an `op` node is NOT call-free just because it lowers
	// through the operation builder. The deferred ==/!= marker counts too:
	// it may resolve to a custom `eq`/`ne` call at emit time.
	if (n.node_type === "op" && (n as { operator_func?: unknown }).operator_func) return false;
	// A null chain's method-call hop (`s?.hash()`) is a real `bl` on the
	// non-null path (the hop is an access_func directly under the chain,
	// not an `access` node, so the arm below never sees it).
	if (
		n.node_type === "null_access" &&
		(n as { access?: { node_type?: string } }).access?.node_type === "access_func"
	) {
		return false;
	}
	if (n.node_type === "access") {
		const acc = (n as { access?: { node_type?: string; name?: string; mangled_name?: string } })
			.access;
		if (acc && acc.node_type === "access_func") {
			if (
				!INLINE_BUFFER_ACCESSORS.has(acc.name ?? "") &&
				!(acc.name === "at" && at_inline_is_call_free(n.target as BaseNode, status)) &&
				!(
					acc.name === "at_or_panic" &&
					at_inline_is_call_free(
						n.target as BaseNode,
						status,
						acc as unknown as AccessFunctionCallNode,
					)
				) &&
				!(acc.name === "set" && set_inline_is_call_free(n.target as BaseNode, status)) &&
				string_at_inline_base(
					n.target as BaseNode,
					acc as unknown as AccessFunctionCallNode,
					status,
				) === undefined &&
				!inline_method_is_call_free(n.target as BaseNode | undefined, acc, status)
			) {
				return false;
			}
			// call-free inline expansion — keep scanning receiver + args
		}
	}
	for (const key of Object.keys(n)) {
		if (key === "parent" || key === "scope") continue;
		const v = n[key];
		if (Array.isArray(v)) {
			for (const item of v) {
				if (is_child(item)) {
					if (!tree_is_call_free(item as BaseNode, status, seen)) return false;
				}
			}
		} else if (v && typeof v === "object" && "node_type" in (v as object)) {
			if (!tree_is_call_free(v as unknown as BaseNode, status, seen)) return false;
		}
	}
	return true;
}

function inline_method_is_call_free(
	target: BaseNode | undefined,
	acc: { name?: string; mangled_name?: string },
	status: BuildStatus,
): boolean {
	let type_name = target ? type_from_value_node(target)?.name : undefined;
	if (
		!type_name &&
		target?.node_type === "value" &&
		(target as ValueNode).value === "self" &&
		status.current_struct
	) {
		type_name = status.current_struct.name;
	}
	if (!type_name) return false;
	const struct = structs_named(status.structs, type_name).at(0);
	if (!struct) return false;
	const func = struct.functions.find(
		(f) =>
			f.is_inline &&
			f.name === acc.name &&
			(acc.mangled_name ? mangled_label(f, struct.name) === acc.mangled_name : true),
	);
	if (!func) return false;
	return func_statements_call_free(func.statements ?? [], status, new Set());
}

function func_statements_call_free(
	statements: BaseNode[],
	status: BuildStatus,
	seen: Set<unknown>,
): boolean {
	for (const stmt of statements) {
		if ((stmt as unknown as { node_type?: string }).node_type === "raw") {
			const text = (stmt as unknown as { value?: string }).value ?? "";
			if (text && /\bbl\b|\bblr\b/.test(text)) return false;
		} else if (!tree_is_call_free(stmt, status, seen)) {
			return false;
		}
	}
	return true;
}

export function float_tree_ok(node: BaseNode, budget: { n: number }): boolean {
	if (budget.n <= 0) return false;
	budget.n--;
	if (node.node_type === "grouped") {
		const inner = (node as unknown as { value?: BaseNode }).value;
		return !!inner && float_tree_ok(inner, budget);
	}
	if (node.node_type === "op") {
		const op = node as OperationNode;
		if (is_float_type(node) && !is_comparison((node as OperationNode).op)) {
			// `%` lowers to a libm `fmod` CALL — a call clobbers v0–v31, so
			// it can never join a call-free float tree (the normal
			// operation path emits the call).
			if (op.op === "%") return false;
			// float binary: both sides must themselves be tree-able
			if (!op.left_value || !op.right_value) return false;
			return float_tree_ok(op.left_value, budget) && float_tree_ok(op.right_value, budget);
		}
		// non-float or comparison op: leaf via build_float_operand
		return true;
	}
	// value / access / cast / etc.: materialized via build_float_operand
	// or build_node (call-free verified by tree_has_call).
	return true;
}

/**
 * Next float-tree temp number (d16+), skipping v-registers that host a
 * live field-pair SLP lane (a scalar write to dM zeroes vM's upper half
 * — see slp_pair.ts). Pairs consume budget at the float_tree_ok gates
 * (call sites subtract the reserved count), so the skip never runs past
 * the pool for a tree that passed its budget check.
 */
function tree_temp(next: { v: number }, status: BuildStatus): number {
	let idx = FLOAT_TREE_FIRST + next.v++;
	while (idx <= 31 && status.slp_pair_vregs?.has(`v${idx}`)) {
		idx = FLOAT_TREE_FIRST + next.v++;
	}
	return idx;
}

export function alloc_float_tree_temp(next: { v: number }, status: BuildStatus): string {
	return `d${tree_temp(next, status)}`;
}

export function build_float_tree(
	node: BaseNode,
	dest: string,
	next: { v: number },
	status: BuildStatus,
): string {
	// Returns the register holding the node's value (usually `dest`).
	// Promoted float variables are read IN PLACE as instruction sources —
	// zero copies. Fresh d-temps (d16+) only materialize interior results;
	// monotonic per-statement counter, so a 14-node tree fits the pool.
	const src_reg = (side: BaseNode | undefined): string | null => {
		if (!side || side.node_type !== "value") return null;
		const name = (side as unknown as ValueNode).value;
		if (typeof name !== "string" || status.function_param_regs?.has(name)) return null;
		// Index-constant unrolling: an induction read is the copy's
		// compile-time constant — its (int) register never holds a float,
		// but the invariant "an induction-constant name never resolves to a
		// register" is enforced uniformly (mandelbrot corruption receipt).
		if (status.induction_const?.has(name)) return null;
		const reg = status.register_allocations?.get(name);
		return reg && reg.startsWith("d") ? reg : null;
	};

	if (node.node_type === "grouped") {
		const inner = (node as unknown as { value?: BaseNode }).value;
		if (inner) return build_float_tree(inner, dest, next, status);
		return dest;
	}
	if (node.node_type === "op") {
		const op = node as OperationNode;
		if (
			is_float_type(node) &&
			!is_comparison((node as OperationNode).op) &&
			op.left_value &&
			op.right_value
		) {
			// Field-pair SLP square-sum (ASM_PLAN_4): `X*X + Y*Y` where X/Y
			// are a planned lane pair (X promoted to dN = lane 0, Y in
			// vN.d[1]) squares both lanes with one fmul.2d and reduces with
			// faddp — bit-identical to the scalar form (faddp computes
			// v.d[0] + v.d[1], the same left+right operand order).
			// Unrolled copies plan pairs too (try_emit_slp_pair), so Y's lane
			// is filled whenever the pair is planned.
			if (slp_pair_enabled() && op.op === "+") {
				const square_name = (n: BaseNode | undefined): string | null => {
					if (!n || n.node_type !== "op") return null;
					const m = n as OperationNode;
					if (m.op !== "*" || !m.left_value || !m.right_value) return null;
					const l = m.left_value;
					const r = m.right_value;
					if (l.node_type !== "value" || r.node_type !== "value") return null;
					const ln = (l as ValueNode).value;
					if (typeof ln !== "string" || ln !== (r as ValueNode).value) return null;
					if (status.function_param_regs?.has(ln)) return null;
					if (status.induction_const?.has(ln)) return null;
					return ln;
				};
				const xn = square_name(op.left_value);
				const yn = xn ? square_name(op.right_value) : null;
				if (xn && yn) {
					// X in dN (lane 0), Y its planned partner in vN.d[1].
					const hints = status.slp_pair_hints;
					if (hints?.get(xn) === yn && !status.register_allocations?.has(yn)) {
						const xreg = status.register_allocations?.get(xn);
						if (xreg && xreg.startsWith("d")) {
							const n1 = parseInt(xreg.slice(1), 10);
							if (n1 >= 3) {
								const tmp = `v${tree_temp(next, status)}`;
								emit_asm(status, `fmul ${tmp}.2d, v${n1}.2d, v${n1}.2d\n`);
								emit_asm(status, `faddp ${dest}, ${tmp}.2d\n`);
								return dest;
							}
						}
					}
				}
			}
			const ls = src_reg(op.left_value);
			const lreg = ls ?? `d${tree_temp(next, status)}`;
			if (!ls) build_float_tree(op.left_value, lreg, next, status);
			const rs = src_reg(op.right_value);
			const rreg = rs ?? `d${tree_temp(next, status)}`;
			if (!rs) build_float_tree(op.right_value, rreg, next, status);
			emit_asm(status, `${map_float_op(op.op)} ${dest}, ${lreg}, ${rreg}\n`);
			return dest;
		}
	}
	// Leaf: materialize into dest (promoted reg fmov, slot ldr, literal
	// pool load, inline Buffer accessor, cast — call-free verified).
	build_float_operand(node, dest, status);
	return dest;
}

// ---- Int expression-tree allocation (ASM_PLAN_2 tranche F) ----
//
// The int analog of build_float_tree: interior results of call-free
// integer expression trees allocate into the emitter-untouched x10-x11
// pool, promoted operands are read IN PLACE as instruction sources, and
// the root lands directly in the assignment target's register. Same
// ops, same order — bit-exact.
//
// Pool discipline (mirrors the float split: tree d16-d23 vs promotion
// d24-d31): tree temps x10-x11 are live ONLY within the single
// statement being emitted, and the only statement-level emitters that
// touch x10/x11 (array-store write barriers, NEON preheader, trait
// dispatch) cannot appear inside a call-free pure int-op tree; inline
// accessor bodies use x0-x9 only. The loop promotion's caller-saved
// ext pool lives in x12-x15 — disjoint from tree temps.

const INT_TREE_FIRST = 10;
export const INT_TREE_POOL = 2; // x10..x11

const INT_TREE_OPS = new Set(["+", "-", "*", "/", "<<", ">>", "&", "|", "^"]);

/** Number of fresh x-temps the tree needs (each non-promoted child of an
 *  arith node materializes into its own register; the root's register is
 *  provided by the caller). */
export function count_int_tree_allocs(node: BaseNode, status: BuildStatus): number {
	const src_reg = (side: BaseNode | undefined): string | null => {
		if (!side || side.node_type !== "value") return null;
		const name = (side as ValueNode).value;
		if (typeof name !== "string" || status.function_param_regs?.has(name)) return null;
		// Index-constant unrolling (ASM_PLAN_2 tranche E): an induction read
		// must fold to the copy's compile-time constant via build_operand —
		// the promoted register still holds the PRE-LOOP init during
		// emission, so an in-place read would return a stale value (the
		// mandelbrot corruption receipt, first bad commit 44e05e79).
		if (status.induction_const?.has(name)) return null;
		const reg = status.register_allocations?.get(name);
		return reg && reg.startsWith("x") ? reg : null;
	};
	let n = node;
	while (n.node_type === "grouped") {
		n = (n as unknown as { value?: BaseNode }).value as BaseNode;
	}
	if (n.node_type === "op") {
		const op = n as OperationNode;
		if (INT_TREE_OPS.has(op.op) && op.left_value && op.right_value && !is_float_type(n)) {
			let count = 0;
			if (!src_reg(op.left_value)) count += 1 + count_int_tree_allocs(op.left_value, status);
			if (!src_reg(op.right_value)) count += 1 + count_int_tree_allocs(op.right_value, status);
			return count;
		}
	}
	return 0;
}

export function build_int_tree(
	node: BaseNode,
	dest: string,
	next: { v: number },
	status: BuildStatus,
): string {
	// Returns the register holding the node's value (usually `dest`).
	// The depth marker fences cross-statement access-staging pins (tranche
	// L): while a tree is mid-build its x10/x11 temps are LIVE, so an
	// inline-Buffer-accessor leaf must not fill a pin register.
	int_tree_depth++;
	try {
		return build_int_tree_inner(node, dest, next, status);
	} finally {
		int_tree_depth--;
	}
}

/** Non-negative while an int expression tree is mid-build (its x10/x11
 * temps are live). Access-staging fills are gated on this being zero. */
export let int_tree_depth = 0;

function build_int_tree_inner(
	node: BaseNode,
	dest: string,
	next: { v: number },
	status: BuildStatus,
): string {
	let n = node;
	while (n.node_type === "grouped") {
		n = (n as unknown as { value?: BaseNode }).value as BaseNode;
	}
	if (n.node_type === "op") {
		const op = n as OperationNode;
		if (INT_TREE_OPS.has(op.op) && op.left_value && op.right_value && !is_float_type(n)) {
			const src_reg = (side: BaseNode | undefined): string | null => {
				if (!side || side.node_type !== "value") return null;
				const name = (side as ValueNode).value;
				if (typeof name !== "string" || status.function_param_regs?.has(name)) return null;
				// Index-constant unrolling (ASM_PLAN_2 tranche E): an induction
				// read must fold to the copy's compile-time constant via
				// build_operand — the promoted register still holds the
				// PRE-LOOP init during emission, so an in-place read would
				// return a stale value (the mandelbrot corruption receipt,
				// first bad commit 44e05e79).
				if (status.induction_const?.has(name)) return null;
				const reg = status.register_allocations?.get(name);
				return reg && reg.startsWith("x") ? reg : null;
			};
			const ls = src_reg(op.left_value);
			const lreg = ls ?? `x${INT_TREE_FIRST + next.v++}`;
			if (!ls) build_int_tree(op.left_value, lreg, next, status);
			ensure_newline(status);
			const rs = src_reg(op.right_value);
			const rreg = rs ?? `x${INT_TREE_FIRST + next.v++}`;
			const unsigned = divide_is_unsigned(op, status);
			// A literal divisor: its register holds the reciprocal instead.
			const divisor = op.op === "/" && !rs ? literal_divisor(op) : undefined;
			if (
				divisor !== undefined &&
				(emit_power_of_two_divide(false, dest, lreg, rreg, divisor, unsigned, status) ||
					emit_constant_divide(dest, lreg, rreg, divisor, unsigned, status))
			) {
				if (op_result_wraps(op)) emit_sized_wrap(dest, op.type?.name, status);
				return dest;
			}
			if (!rs) build_int_tree(op.right_value, rreg, next, status);
			ensure_newline(status);
			emit_asm(status, `${map_op(op.op, unsigned)} ${dest}, ${lreg}, ${rreg}\n`);
			if (op_result_wraps(op)) emit_sized_wrap(dest, op.type?.name, status);
			return dest;
		}
	}
	// Leaf: materialize into dest (promoted-reg mov, slot ldr, immediate,
	// inline Buffer accessor, cast, call — call-free verified upstream).
	build_operand(n, dest, status);
	ensure_newline(status);
	return dest;
}

let string_counter = 0;
let coalesce_counter = 0;
let view_cmp_counter = 0;
let sc_counter = 0;
let cond_branch_counter = 0;

export function reset_string_counter() {
	string_counter = 0;
	coalesce_counter = 0;
	view_cmp_counter = 0;
	sc_counter = 0;
	cond_branch_counter = 0;
}

/** Inverse of an AArch64 condition code. */
function invert_cond(c: string): string {
	switch (c) {
		case "eq":
			return "ne";
		case "ne":
			return "eq";
		case "lt":
			return "ge";
		case "ge":
			return "lt";
		case "le":
			return "gt";
		case "gt":
			return "le";
		case "lo":
			return "hs";
		case "hs":
			return "lo";
		case "ls":
			return "hi";
		case "hi":
			return "ls";
		case "mi":
			return "pl";
		case "pl":
			return "mi";
		default:
			return "ne";
	}
}

/**
 * Condition code for a comparison operator after `fcmp`. The integer
 * mnemonics differ for the less-than family: fcmp sets N = "less than"
 * directly, so `<` is `mi` (not `lt`, which is N!=V and mis-fires on NaN
 * where V=1), and `<=` is `ls`. With these, NaN compares false for every
 * ordered condition and true for `ne` — matching IEEE 754 (and C)
 * semantics, where the historical raw bit-pattern integer `cmp` returned
 * wrong results for NaN and ordered -0.0 < +0.0.
 */
function map_float_cmp(op: string): string {
	switch (op) {
		case ">":
			return "gt";
		case "<":
			return "mi";
		case "==":
			return "eq";
		case "!=":
			return "ne";
		case ">=":
			return "ge";
		case "<=":
			return "ls";
		default:
			return "eq";
	}
}

/**
 * A `&&` / `||` / `!` expression used as a VALUE (`return a && b`,
 * `ok = !(x || y)`): branch through it exactly like a condition
 * (emit_cond_branch — short-circuit order, compare-and-branch per leaf,
 * range folds) and load 1 or 0 at the two ends, instead of materializing
 * every leaf's 0/1 with `cset` and re-testing it at each level.
 */
function emit_logical_value(node: BaseNode, status: BuildStatus) {
	const id = sc_counter++;
	const is_false = `.Lsc_skip_${id}`;
	const done = `.Lsc_done_${id}`;
	emit_cond_branch(node, is_false, false, status);
	ensure_newline(status);
	emit_asm(status, `mov x0, #1\n`);
	emit_asm(status, `b ${done}\n`);
	emit_asm(status, `${is_false}:\n`);
	emit_asm(status, `mov x0, #0\n`);
	emit_asm(status, `${done}:\n`);
}

/**
 * Branch-aware condition lowering for `if` heads and `while` conditions.
 * Emits code that branches to `target` exactly when `node` evaluates to
 * `on_true`, else falls through. This replaces the generic
 * materialize-then-test shape (`cmp; cset x0, cc; cmp x0, #0; b.eq`) with a
 * direct `b.cc` / `b.<inverse-cc>` after the operand comparison, and lowers
 * `&&` / `||` chains as short-circuit branch trees — the bounds-check guard
 * idiom `i >= 0 && i < cap` drops from ~14 instructions to ~6. Operand
 * evaluation (right-then-left, spill discipline, unsigned condition codes)
 * matches build_operation_node's comparison path exactly, so semantics are
 * unchanged. Comparisons of two integer literals fall back to the value
 * path to keep the constant fold.
 */
export function emit_cond_branch(
	node: BaseNode,
	target: string,
	on_true: boolean,
	status: BuildStatus,
) {
	// Parentheses only group: `a || (b && c)` branches like `a || b && c`
	// instead of materializing the group's 0/1 and testing it (build_node
	// builds a group as its inner value).
	while (node.node_type === "grouped") {
		node = (node as unknown as { value: BaseNode }).value;
	}
	if (node.node_type === "op") {
		const op_node = node as OperationNode;
		const op = op_node.op;
		if (op === "!" && op_node.right_value) {
			emit_cond_branch(op_node.right_value, target, !on_true, status);
			return;
		}
		if ((op === "&&" || op === "||") && emit_range_cond_branch(op_node, target, on_true, status)) {
			return;
		}
		if ((op === "&&" || op === "||") && emit_bounds_cond_branch(op_node, target, on_true, status)) {
			return;
		}
		if (op === "&&" && op_node.left_value && op_node.right_value) {
			if (!on_true) {
				// False if either side is false: branch out on the first
				// false (short-circuits the right side).
				emit_cond_branch(op_node.left_value, target, false, status);
				emit_cond_branch(op_node.right_value, target, false, status);
				return;
			}
			// True only if both are true: a false left side skips the
			// (not taken) branch entirely.
			const skip = `.Lcb_${cond_branch_counter++}`;
			emit_cond_branch(op_node.left_value, skip, false, status);
			emit_cond_branch(op_node.right_value, target, true, status);
			emit_asm(status, `${skip}:\n`);
			return;
		}
		if (op === "||" && op_node.left_value && op_node.right_value) {
			if (on_true) {
				emit_cond_branch(op_node.left_value, target, true, status);
				emit_cond_branch(op_node.right_value, target, true, status);
				return;
			}
			const skip = `.Lcb_${cond_branch_counter++}`;
			emit_cond_branch(op_node.left_value, skip, true, status);
			emit_cond_branch(op_node.right_value, target, false, status);
			emit_asm(status, `${skip}:\n`);
			return;
		}
		// Float comparisons branch directly off `fcmp` (IEEE semantics —
		// see map_float_cmp). Applies whenever both operands are
		// float-typed; build_float_operand handles literals, promoted
		// d-register vars, stack vars, and nested expressions.
		const left_f =
			op_node.left_value !== undefined &&
			is_float_type(op_node.left_value) &&
			!!op_node.right_value;
		const right_f = op_node.right_value !== undefined && is_float_type(op_node.right_value);
		if (is_comparison(op) && left_f && right_f) {
			status.float_result_in_d0 = false;
			// Spill-order elimination: complex-left builds FIRST; spill only
			// when both sides are complex.
			const left_simple_f = is_simple(op_node.left_value!);
			const need_spill = !left_simple_f && !is_simple(op_node.right_value!);
			if (!left_simple_f) {
				build_float_operand(op_node.left_value!, "d0", status);
				ensure_newline(status);
				if (need_spill) {
					emit_asm(status, `str d0, [sp, #-16]!\n`);
					build_float_operand(op_node.right_value!, "d0", status);
					ensure_newline(status);
					emit_asm(status, `fmov d1, d0\n`);
					emit_asm(status, `ldr d0, [sp], #16\n`);
				} else {
					build_float_operand(op_node.right_value!, "d1", status);
					ensure_newline(status);
				}
			} else {
				build_float_operand(op_node.right_value!, "d1", status);
				ensure_newline(status);
				build_float_operand(op_node.left_value!, "d0", status);
				ensure_newline(status);
			}
			emit_asm(status, `fcmp d0, d1\n`);
			const cond = map_float_cmp(op);
			emit_asm(status, `b.${on_true ? cond : invert_cond(cond)} ${target}\n`);
			return;
		}
		// Direct-branch fast path for comparisons the value builder lowers
		// to a plain `cmp x1, x2` on bit patterns: both operands plain
		// non-literal value nodes of SCALAR type. Everything else — struct
		// equality via operator_func, enum-with-data tag/payload compares,
		// nullable-struct `== null`, string/view equality — must fall back
		// to build_node, which performs the special lowering.
		const left_scalar =
			op_node.left_value !== undefined &&
			is_scalar_type(type_from_value_node(op_node.left_value)?.name ?? "");
		const right_scalar =
			op_node.right_value !== undefined &&
			is_scalar_type(type_from_value_node(op_node.right_value)?.name ?? "");
		if (
			is_comparison(op) &&
			left_scalar &&
			right_scalar &&
			!left_f &&
			!right_f &&
			op_node.left_value?.node_type === "value" &&
			op_node.right_value?.node_type === "value" &&
			!is_int_literal((op_node.left_value as ValueNode).value) &&
			!is_int_literal((op_node.right_value as ValueNode).value)
		) {
			// Spill-order elimination: complex-left builds FIRST; spill
			// only when both sides are complex.
			const left_simple_i = is_simple(op_node.left_value);
			const need_spill = !left_simple_i && !is_simple(op_node.right_value);
			if (!left_simple_i) {
				build_operand(op_node.left_value, "x1", status);
				ensure_newline(status);
				if (need_spill) {
					emit_asm(status, `str x1, [sp, #-16]!\n`);
					build_operand(op_node.right_value, "x1", status);
					ensure_newline(status);
					emit_asm(status, `mov x2, x1\n`);
					emit_asm(status, `ldr x1, [sp], #16\n`);
				} else {
					build_operand(op_node.right_value, "x2", status);
					ensure_newline(status);
				}
			} else {
				build_operand(op_node.right_value, "x2", status);
				ensure_newline(status);
				build_operand(op_node.left_value, "x1", status);
				ensure_newline(status);
			}
			const unsigned = int_op_is_unsigned(op_node);
			emit_asm(status, `cmp x1, x2\n`);
			const cond = map_cmp(op, unsigned);
			emit_asm(status, `b.${on_true ? cond : invert_cond(cond)} ${target}\n`);
			return;
		}
		if (
			is_comparison(op) &&
			emit_literal_cond_branch(op_node, target, on_true, status, left_scalar, right_scalar)
		) {
			return;
		}
	}
	// Fallback: materialize the boolean (0/1) into x0 and test it. Keeps
	// the constant-fold path (literal comparisons) and arbitrary boolean
	// expressions working unchanged.
	if (is_value_flow(node) && !status.return_assign) {
		build_value_flow_in_x0(node, status);
	} else {
		build_node(node, status);
	}
	ensure_newline(status);
	emit_asm(status, `cmp x0, #0\n`);
	emit_asm(status, `${on_true ? "bne" : "beq"} ${target}\n`);
}

/** The value of an integer or character literal; undefined for anything else. */
function scalar_literal(node: ValueNode): bigint | undefined {
	const int = parse_int_literal_bigint(node.value);
	if (int !== null) return int;
	const char = decode_char_literal(node.value);
	return char === undefined ? undefined : BigInt(char);
}

/** One side of a range test: a bare integer or char variable against a
 *  literal, normalized to `x op k` (op ∈ <, <=, >, >=). */
function range_bound(
	node: BaseNode | undefined,
): { name: string; node: BaseNode; op: string; k: bigint } | null {
	while (node?.node_type === "grouped") {
		node = (node as unknown as { value: BaseNode }).value;
	}
	if (node?.node_type !== "op") return null;
	const o = node as OperationNode;
	if (!["<", "<=", ">", ">="].includes(o.op)) return null;
	const lv = o.left_value;
	const rv = o.right_value;
	if (lv?.node_type !== "value" || rv?.node_type !== "value") return null;
	const l_lit = scalar_literal(lv as ValueNode) !== undefined;
	const r_lit = scalar_literal(rv as ValueNode) !== undefined;
	if (l_lit === r_lit) return null;
	const var_node = (l_lit ? rv : lv) as ValueNode;
	if (!/^[A-Za-z_]\w*$/.test(var_node.value) || var_node.value === "self") return null;
	const type = type_from_value_node(var_node);
	if (!type || type.is_nullable || is_float_type(var_node) || !is_scalar_type(type.name))
		return null;
	const k = scalar_literal((l_lit ? lv : rv) as ValueNode);
	if (k === undefined) return null;
	return { name: var_node.value, node: var_node, op: l_lit ? SWAPPED_CMP[o.op] : o.op, k };
}

/**
 * Range tests on one variable fold to a single unsigned compare, as C
 * compilers do: `x >= lo && x <= hi` is `(x - lo) <=u (hi - lo)` for every
 * 64-bit x (the subtraction wraps values below lo past hi - lo), and
 * `x < lo || x > hi` is its negation. Bounds are literals with
 * 0 ≤ lo ≤ hi and both differences encodable as 12-bit immediates.
 */
function emit_range_cond_branch(
	op_node: OperationNode,
	target: string,
	on_true: boolean,
	status: BuildStatus,
): boolean {
	const a = range_bound(op_node.left_value);
	const b = range_bound(op_node.right_value);
	if (!a || !b || a.name !== b.name) return false;
	// Inclusive bounds: `x > k` is `x >= k + 1`, `x < k` is `x <= k - 1`.
	const lower = (r: typeof a): bigint | null =>
		r.op === ">=" ? r.k : r.op === ">" ? r.k + 1n : null;
	const upper = (r: typeof a): bigint | null =>
		r.op === "<=" ? r.k : r.op === "<" ? r.k - 1n : null;
	let lo: bigint | null;
	let hi: bigint | null;
	if (op_node.op === "&&") {
		lo = lower(a) ?? lower(b);
		hi = upper(a) ?? upper(b);
		if (lower(a) !== null && lower(b) !== null) return false;
	} else {
		// `x < lo || x > hi`: the outside of [lo, hi].
		const below = (r: typeof a): bigint | null =>
			r.op === "<" ? r.k : r.op === "<=" ? r.k + 1n : null;
		const above = (r: typeof a): bigint | null =>
			r.op === ">" ? r.k : r.op === ">=" ? r.k - 1n : null;
		if (below(a) !== null && below(b) !== null) return false;
		lo = below(a) ?? below(b);
		hi = above(a) ?? above(b);
	}
	if (lo === null || hi === null || lo < 0n || hi < lo || lo > 4095n || hi - lo > 4095n) {
		return false;
	}
	const unsigned = is_unsigned_type(a.node);
	if (!unsigned && hi > 0x7fffffffffffffffn) return false;
	build_operand(a.node, "x1", status);
	ensure_newline(status);
	if (lo > 0n) emit_asm(status, `sub x1, x1, #${lo}\n`);
	emit_asm(status, `cmp x1, #${hi - lo}\n`);
	// In range ⇔ `ls`; the `||` form is true outside the range.
	const in_range = op_node.op === "&&" ? on_true : !on_true;
	emit_asm(status, `b.${in_range ? "ls" : "hi"} ${target}\n`);
	return true;
}

/**
 * `i >= 0 && i < buf.cap` → `cmp i, cap; b.lo` (and `i < 0 || i >= buf.cap`
 * → the same compare, branching on `hs`), when the bound is provably
 * non-negative — see bounds_fold.ts for the equivalence and the guarantee.
 * Operands build like the direct-branch fast path (the bound first, then
 * the plain index variable, which can't clobber x2).
 */
function emit_bounds_cond_branch(
	op_node: OperationNode,
	target: string,
	on_true: boolean,
	status: BuildStatus,
): boolean {
	const m = match_bounds_test(op_node, status);
	if (!m) return false;
	build_operand(m.bound, "x2", status);
	ensure_newline(status);
	build_operand(m.index, "x1", status);
	ensure_newline(status);
	emit_asm(status, `cmp x1, x2\n`);
	// In range ⇔ `lo`; the `||` form is true outside the range.
	const in_range = op_node.op === "&&" ? on_true : !on_true;
	emit_asm(status, `b.${in_range ? "lo" : "hs"} ${target}\n`);
	return true;
}

// A comparison with its operands swapped: `5 < x` is `x > 5`.
const SWAPPED_CMP: Record<string, string> = {
	"<": ">",
	">": "<",
	"<=": ">=",
	">=": "<=",
	"==": "==",
	"!=": "!=",
};

/**
 * Literal fast path for emit_cond_branch: a plain scalar value against an
 * integer or char literal (either side) branches straight off the value's register
 * instead of materializing a 0/1 and testing it. The value path compares
 * `cmp x1, x2` with the literal sign-extended into x2; these forms set the
 * same flags (or test the same bit) for the condition used:
 *   - `== 0` / `!= 0`        → `cbz` / `cbnz`
 *   - 0 ≤ k ≤ 4095           → `cmp x1, #k`
 *   - −4095 ≤ k < 0 (signed) → `cmn x1, #−k` (only C differs from the
 *     `cmp` form, and no signed or equality condition reads C)
 * Anything else returns false and takes the general path. (No `tbz`/`tbnz`
 * sign test: several asm passes don't treat them as branches — asm_opt's
 * store sinking, coalescing, liveness — so they stay unemitted.)
 */
function emit_literal_cond_branch(
	op_node: OperationNode,
	target: string,
	on_true: boolean,
	status: BuildStatus,
	left_scalar: boolean,
	right_scalar: boolean,
): boolean {
	const lv = op_node.left_value;
	const rv = op_node.right_value;
	if (lv?.node_type !== "value" || rv?.node_type !== "value") return false;
	const l_lit = scalar_literal(lv as ValueNode) !== undefined;
	const r_lit = scalar_literal(rv as ValueNode) !== undefined;
	if (l_lit === r_lit) return false;
	const value_node = l_lit ? rv : lv;
	if (!(l_lit ? right_scalar : left_scalar)) return false;
	const type = type_from_value_node(value_node);
	if (!type || type.is_nullable || is_float_type(value_node)) return false;
	const big = scalar_literal((l_lit ? lv : rv) as ValueNode);
	if (big === undefined) return false;
	if (big > 4095n || big < -4095n) return false;
	const k = Number(big);
	const op = l_lit ? SWAPPED_CMP[op_node.op] : op_node.op;
	const unsigned = is_unsigned_type(value_node);
	if (k < 0 && unsigned) return false;
	build_operand(value_node, "x1", status);
	ensure_newline(status);
	if (k === 0 && (op === "==" || op === "!=")) {
		const branch_if_zero = (op === "==") === on_true;
		emit_asm(status, `${branch_if_zero ? "cbz" : "cbnz"} x1, ${target}\n`);
		return true;
	}
	emit_asm(status, k < 0 ? `cmn x1, #${-k}\n` : `cmp x1, #${k}\n`);
	const cond = map_cmp(op, unsigned);
	emit_asm(status, `b.${on_true ? cond : invert_cond(cond)} ${target}\n`);
	return true;
}

function is_comparison(op: string): boolean {
	return [">", "<", "==", "!=", ">=", "<="].includes(op);
}

/** Strip parenthesized wrappers: `(a < b)` parses to grouped(op). */
function unwrap_grouped(node: BaseNode): BaseNode {
	if (node.node_type === "grouped") {
		return unwrap_grouped((node as unknown as { value: BaseNode }).value);
	}
	return node;
}

/**
 * Whether a condition can be materialized as a single `cset` by
 * emit_cond_cset: a comparison over two plain scalar value nodes (the
 * same gate emit_cond_branch's direct-branch fast path uses), optionally
 * negated by `!`. Compound conditions (`&&`/`||`), float comparisons,
 * literal-vs-literal (constant fold), and every special lowering
 * (struct equality, enum tags, nullable null-checks, strings) reject.
 */
export function cond_is_cset_eligible(node: BaseNode): boolean {
	const n = unwrap_grouped(node);
	if (n.node_type !== "op") return false;
	const op_node = n as OperationNode;
	if (op_node.op === "!") {
		const inner = op_node.left_value ?? op_node.right_value;
		return !!inner && cond_is_cset_eligible(inner);
	}
	if (!is_comparison(op_node.op)) return false;
	const lv = op_node.left_value;
	const rv = op_node.right_value;
	if (!lv || !rv) return false;
	const lu = unwrap_grouped(lv);
	const ru = unwrap_grouped(rv);
	if (lu.node_type !== "value" || ru.node_type !== "value") return false;
	if (is_float_type(lu) || is_float_type(ru)) return false;
	if (!is_scalar_type(type_from_value_node(lu)?.name ?? "")) return false;
	if (!is_scalar_type(type_from_value_node(ru)?.name ?? "")) return false;
	// Literal-vs-literal keeps the constant-fold path.
	if (is_int_literal((lu as ValueNode).value) && is_int_literal((ru as ValueNode).value)) {
		return false;
	}
	return true;
}

/**
 * Materialize a comparison into `cset x0, cc` with no branch — the
 * value-path analog of emit_cond_branch's direct-branch fast path, with
 * identical operand evaluation (right→x2, left→x1, spill-order
 * elimination, unsigned condition codes). Precondition:
 * cond_is_cset_eligible(node) returned true ( ASM_PLAN_3 tranche B).
 */
export function emit_cond_cset(node: BaseNode, status: BuildStatus, dest_reg = "x0"): void {
	const n = unwrap_grouped(node);
	const op_node = n as OperationNode;
	if (op_node.op === "!") {
		emit_cond_cset((op_node.left_value ?? op_node.right_value)!, status);
		emit_asm(status, `eor x0, x0, #1\n`);
		if (dest_reg !== "x0") {
			emit_asm(status, `mov ${dest_reg}, x0\n`);
		}
		return;
	}
	const lv = unwrap_grouped(op_node.left_value!);
	const rv = unwrap_grouped(op_node.right_value!);
	// Spill-order elimination: complex-left builds FIRST; spill only
	// when both sides are complex.
	const left_simple = is_simple(lv);
	const need_spill = !left_simple && !is_simple(rv);
	if (!left_simple) {
		build_operand(lv, "x1", status);
		ensure_newline(status);
		if (need_spill) {
			emit_asm(status, `str x1, [sp, #-16]!\n`);
			build_operand(rv, "x1", status);
			ensure_newline(status);
			emit_asm(status, `mov x2, x1\n`);
			emit_asm(status, `ldr x1, [sp], #16\n`);
		} else {
			build_operand(rv, "x2", status);
			ensure_newline(status);
		}
	} else {
		build_operand(rv, "x2", status);
		ensure_newline(status);
		build_operand(lv, "x1", status);
		ensure_newline(status);
	}
	const unsigned = int_op_is_unsigned(op_node);
	emit_asm(status, `cmp x1, x2\n`);
	emit_asm(status, `cset ${dest_reg}, ${map_cmp(op_node.op, unsigned)}\n`);
}

/**
 * Load an enum-with-data operand's case tag (the case's ordinal index) into
 * `target_reg`. A static case reference emits its index immediately; a
 * runtime enum value is built — a variable or struct-field access yields the
 * tag word directly, while constructor forms and calls leave the ADDRESS of
 * a tag+payload temp in x0 (the same convention declarations rely on), whose
 * first word is the tag.
 */
function build_enum_tag_operand(
	operand: BaseNode,
	enum_node: EnumNode,
	target_reg: string,
	status: BuildStatus,
) {
	const case_name = static_enum_case(operand, enum_node, status);
	if (case_name) {
		const idx = enum_node.cases.findIndex((c) => c.name === case_name);
		// Tag VALUE = declaration index (case monos carry the base tag).
		emit_asm(status, `mov ${target_reg}, #${enum_node.cases[idx]?.tag_index ?? idx}\n`);
		return;
	}
	let node = operand;
	while (node.node_type === "grouped") {
		node = (node as unknown as { value: BaseNode }).value;
	}
	// An enum-with-data VARIABLE reference yields the ADDRESS of its
	// tag+payload blob (build_value_node) — same as constructor forms — so
	// the tag is loaded through it. Params in registers hold the blob address
	// too (by-address convention).
	const var_name = node.node_type === "value" ? (node as ValueNode).value : undefined;
	const is_enum_var =
		var_name !== undefined &&
		((node as ValueNode).type?.name === enum_node.name ||
			status.scoped_declarations?.some(
				(d) => d.name === var_name && d.type.name === enum_node.name,
			));
	const yields_address =
		node.node_type === "func_call" ||
		(node.node_type === "value" && (node as ValueNode).is_enum_shorthand) ||
		is_enum_var ||
		(node.node_type === "access" &&
			(node as unknown as { access: { node_type: string } }).access.node_type === "access_func");
	build_operand(node, "x0", status);
	ensure_newline(status);
	if (yields_address) {
		emit_asm(status, `ldr ${target_reg}, [x0]\n`);
	} else if (target_reg !== "x0") {
		emit_asm(status, `mov ${target_reg}, x0\n`);
	}
}

function map_cmp(op: string, unsigned: boolean = false): string {
	if (unsigned) {
		switch (op) {
			case ">":
				return "hi";
			case "<":
				return "lo";
			case "==":
				return "eq";
			case "!=":
				return "ne";
			case ">=":
				return "hs";
			case "<=":
				return "ls";
			default:
				return "eq";
		}
	}
	switch (op) {
		case ">":
			return "gt";
		case "<":
			return "lt";
		case "==":
			return "eq";
		case "!=":
			return "ne";
		case ">=":
			return "ge";
		case "<=":
			return "le";
		default:
			return "eq";
	}
}

/**
 * The literal divisor of an integer `/` or `%` (`n / 10`) that
 * emit_constant_divide may replace with a reciprocal multiply. Not for
 * int32/uint32, which divide in w registers.
 */
function literal_divisor(node: OperationNode): bigint | undefined {
	if (node.op !== "/" && node.op !== "%") return undefined;
	if (is_float_type(node) || is_float_type(node.left_value) || is_float_type(node.right_value)) {
		return undefined;
	}
	if (w32_divide_type(node)) return undefined;
	const right = node.right_value;
	if (right?.node_type !== "value") return undefined;
	const known = (right as ValueNode).const_int;
	if (known !== undefined) return known;
	const text = (right as ValueNode).value;
	if (typeof text !== "string" || !is_int_literal(text)) return undefined;
	return parse_int_literal_bigint(text) ?? undefined;
}

function map_op(op: string, unsigned: boolean = false): string {
	switch (op) {
		case "+":
			return "add";
		case "-":
			return "sub";
		case "*":
			return "mul";
		case "/":
			return unsigned ? "udiv" : "sdiv";
		case "%":
			return "mod";
		case "<<":
			return "lsl";
		case ">>":
			return unsigned ? "lsr" : "asr";
		case "&":
			return "and";
		case "|":
			return "orr";
		case "^":
			return "eor";
		default:
			return "add";
	}
}

function emit_immediate(target_reg: string, value: string, status: BuildStatus) {
	// Normalise any integer literal (hex/oct/bin/decimal, optional sign) to a
	// decimal string — the aarch64 assembler only accepts decimal immediates
	// (or a quoted `=N` literal-pool load), not `#0x..`/`#0o..`/`#0b..`. Use
	// BigInt for the magnitude check so large 64-bit constants aren't rounded
	// by JS's double (and so `parseInt(.., 10)` doesn't mis-parse hex as 0).
	const dec = to_decimal_string(value);
	const n = parse_int_literal_bigint(value);
	if (n !== null && n >= 0n && n <= 65535n) {
		emit_asm(status, `mov ${target_reg}, #${dec}\n`);
	} else {
		emit_asm(status, `ldr ${target_reg}, =${dec}\n`);
	}
}

export function build_operand(node: BaseNode, target_reg: string, status: BuildStatus) {
	if (node.node_type === "value") {
		const raw_value = (node as ValueNode).value;
		// Bare `self` keyword only — see build_value_node.
		const value = raw_value === "self" ? "_self" : raw_value;
		if (value === "true" || value === "false") {
			emit_immediate(target_reg, value === "true" ? "1" : "0", status);
			return;
		}
		if (is_int_literal(value)) {
			emit_immediate(target_reg, value, status);
			return;
		}
		// Full-unroll index substitution (ASM_PLAN_2 tranche E): an
		// induction read inside an unrolled copy is a compile-time
		// constant (checked before the promoted lookup — the induction's
		// register still holds its pre-loop init during emission).
		const const_idx = raw_value !== undefined ? status.induction_const?.get(raw_value) : undefined;
		if (const_idx !== undefined) {
			emit_immediate(target_reg, String(const_idx), status);
			return;
		}
		// Promoted-operand direct-source (ASM_PLAN_2 tranche D): an integer
		// variable living in a promoted x-register is read IN PLACE — one
		// `mov` (or none when the target IS the register) instead of the
		// `mov x0, xN; mov target, x0` double shuffle. Kills the per-
		// iteration register shuffling in every loop condition and update.
		if (!status.function_param_regs?.has(raw_value) && !status.function_param_regs?.has(value)) {
			const promoted = status.register_allocations?.get(raw_value);
			if (promoted && promoted.startsWith("x")) {
				if (promoted !== target_reg) {
					emit_asm(status, `mov ${target_reg}, ${promoted}\n`);
				}
				return;
			}
		}
		const paramReg = status.function_param_regs?.get(value);
		if (paramReg) {
			if (status.function_param_vars?.has(value) || status.function_ref_params?.has(value)) {
				const param_type_name = (node as ValueNode).type?.name;
				// A trait-typed value is a POINTER (vtable-bearing instance),
				// exactly like a class — the register holds the value itself,
				// so it moves verbatim; only non-class/non-trait var/ref
				// params ride the pointer-to-storage dereference.
				const is_class =
					(param_type_name &&
						structs_named(status.structs, param_type_name).find((s) => s.is_class)) ||
					(!!param_type_name && !!status.traits.find((t) => t.name === param_type_name));
				if (is_class) {
					if (paramReg !== target_reg) {
						emit_asm(status, `mov ${target_reg}, ${paramReg}\n`);
					}
				} else {
					emit_asm(status, `ldr ${target_reg}, [${paramReg}]\n`);
				}
			} else if (paramReg !== target_reg) {
				emit_asm(status, `mov ${target_reg}, ${paramReg}\n`);
			}
			return;
		}
		// Slot-resident scalar direct-source (ASM_PLAN_2 tranche H): a plain
		// scalar local living in a stack slot loads DIRECTLY into the target
		// register — no `build_node → x0 → mov` round-trip. The gate mirrors
		// build_value_node's scalar slot branch exactly (no arrays, enums,
		// strings, refs, or class vars), so the emitted load is the same
		// width/signedness instruction — just into `target_reg` instead of x0.
		{
			const slot_offset = status.stack_offsets?.get(value);
			const vtype = (node as ValueNode).type;
			const type_name = vtype?.name || "";
			if (
				slot_offset !== undefined &&
				!vtype?.is_array &&
				type_name !== "string" &&
				type_name !== "func" &&
				!status.function_ref_params?.has(raw_value) &&
				!status.function_ref_params?.has(value) &&
				!status.class_vars?.has(raw_value) &&
				!status.class_vars?.has(value) &&
				// A promoted variable's home is its REGISTER (x-promoted reads
				// returned above; d-promoted floats would otherwise read the
				// stale sync slot) — never the slot.
				!status.register_allocations?.has(raw_value) &&
				!status.register_allocations?.has(value) &&
				!status.enums.find((e) => e.name === type_name && e.has_associated_data)
			) {
				const size = aarch64_size(type_name);
				const signed = is_signed_type(type_name);
				if (size === 1) {
					emit_asm(
						status,
						signed
							? `ldrsb ${target_reg}, [x29, #${slot_offset}]\n`
							: `ldrb ${target_reg.replace("x", "w")}, [x29, #${slot_offset}]\n`,
					);
				} else if (size === 2) {
					emit_asm(
						status,
						signed
							? `ldrsh ${target_reg}, [x29, #${slot_offset}]\n`
							: `ldrh ${target_reg.replace("x", "w")}, [x29, #${slot_offset}]\n`,
					);
				} else if (size === 4) {
					emit_asm(
						status,
						signed
							? `ldrsw ${target_reg}, [x29, #${slot_offset}]\n`
							: `ldr ${target_reg.replace("x", "w")}, [x29, #${slot_offset}]\n`,
					);
				} else {
					emit_asm(status, `ldr ${target_reg}, [x29, #${slot_offset}]\n`);
				}
				return;
			}
		}
		const char_code = decode_char_literal(value);
		if (char_code !== undefined) {
			if (char_code <= 65535) {
				emit_asm(status, `mov ${target_reg}, #${char_code}\n`);
			} else {
				emit_asm(status, `ldr ${target_reg}, =${char_code}\n`);
			}
			return;
		}
		if (value.startsWith('"')) {
			const label = `_str_op_${string_counter++}`;
			status.strings!.set(label, value);
			// Fat-string literal: emit the (ptr, len) pair.
			emit_asm(status, `adr ${target_reg}, ${label}\n`);
			const n = parseInt(target_reg.substring(1), 10);
			emit_asm(status, `mov x${n + 1}, #${string_literal_length(value)}\n`);
			return;
		}
	}
	// Single-field direct-source (tranche H): `x.field` off a named receiver
	// loads straight into the target register — no x0 round-trip. Every
	// special-cased shape is rejected inside the helper and falls back to
	// build_node unchanged.
	if (emit_direct_field_load(node, target_reg, status)) {
		return;
	}
	build_node(node, status);
	if (target_reg !== "x0") {
		ensure_newline(status);
		emit_asm(status, `mov ${target_reg}, x0\n`);
	}
}

function is_simple(node: BaseNode): boolean {
	return node.node_type === "value";
}

function is_float_type(node: BaseNode): boolean {
	const type = type_from_value_node(node);
	return name_is_float_type(type?.name || "");
}

function is_unsigned_type(node: BaseNode): boolean {
	const type = type_from_value_node(node);
	return name_is_unsigned_int_type(type?.name || "");
}

let w32_divide_on = true;

/** Kill switch for the 32-bit `sdiv`/`udiv` form of int32/uint32 `/` and `%`. */
export function set_w32_divide_enabled(enabled: boolean): void {
	w32_divide_on = enabled;
}

/**
 * The 32-bit division form: an int32/uint32 `/` or `%` whose operands are
 * both 32-bit-or-narrower ints divides in w registers (`sdiv w3, w1, w2`),
 * which is cheaper than the 64-bit form. Sub-word operands ride x
 * registers in their canonical form (sign-extended when signed,
 * zero-extended when unsigned), so the low 32 bits ARE the operands and
 * the 32-bit quotient is the 64-bit one — wrapped, for `INT32_MIN / -1`.
 * Returns the result type (the caller re-canonicalizes an int32 result
 * with `sxtw`; a w write already zero-extends a uint32 one), or undefined
 * when the operand types can't be established as 32-bit — then the 64-bit
 * form stays.
 */
function w32_divide_type(node: OperationNode): "int32" | "uint32" | undefined {
	if (!w32_divide_on || (node.op !== "/" && node.op !== "%")) return undefined;
	const result = node.type?.name;
	if (result !== "int32" && result !== "uint32") return undefined;
	for (const side of [node.left_value, node.right_value]) {
		if (!side) return undefined;
		const info = get_built_in_type(type_from_value_node(side)?.name ?? "");
		if (!info || info.kind !== "int" || (info.bytes ?? 8) > 4) return undefined;
	}
	return result;
}

/** `xN` → `wN` (operands of the 32-bit division form). */
function w_view(reg: string): string {
	return `w${reg.slice(1)}`;
}

/** Register width of an integer operand's type. */
function int_operand_bits(node: BaseNode): number {
	return type_bits(type_from_value_node(node)?.name || "") || 64;
}

function is_nonneg_int_literal(node: BaseNode): boolean {
	if (node.node_type !== "value") return false;
	const value = (node as ValueNode).value;
	if (typeof value !== "string" || !is_int_literal(value)) return false;
	const big = parse_int_literal_bigint(value);
	return big !== null && big !== undefined && big >= 0n;
}

/**
 * Whether an integer op's signedness-sensitive instruction (`/`, `%`, `>>`,
 * an ordering compare) takes the unsigned form. Same-signedness operands
 * decide it outright. A MIXED pair follows C's usual arithmetic conversions
 * (which the C backend gets for free), so the two backends agree:
 *
 * - `>>`: only the shifted value's type matters (asr vs lsr).
 * - a non-negative literal reads the same either way: the other side
 *   decides (`u32 / 10` keeps udiv).
 * - an unsigned operand of 16 bits or fewer — or a uint32 against a 64-bit
 *   signed one — converts to the signed type, so the op is signed. Both
 *   values sit exactly in 64-bit registers (zero- / sign-extended), so the
 *   signed 64-bit instruction gives the exact result (`int32 -100 /
 *   uint16 7` is -14; it used to pick udiv).
 * - otherwise (uint32 vs a 32-bit-or-narrower signed type, uint64 vs any
 *   signed type) C goes unsigned, and so does this.
 */
/**
 * Whether a `/` or `%` may take the unsigned form: an unsigned op, or a
 * signed 64-bit one whose dividend is known non-negative (utils/int_ranges)
 * and whose divisor is a positive constant, where both give the same
 * result. An `lsr` or `and` then replaces the signed fix-ups.
 */
function divide_is_unsigned(op: OperationNode, status: BuildStatus): boolean {
	if (int_op_is_unsigned(op)) return true;
	if (op.op !== "/" && op.op !== "%") return false;
	const d = literal_divisor(op);
	if (d === undefined || d <= 0n) return false;
	if (type_from_value_node(op)?.name !== "int") return false;
	return int_nonneg(op.left_value, status.current_function);
}

function int_op_is_unsigned(op: OperationNode): boolean {
	const left_unsigned = is_unsigned_type(op.left_value);
	if (op.op === ">>") return left_unsigned;
	const right_unsigned = is_unsigned_type(op.right_value);
	if (left_unsigned === right_unsigned) return left_unsigned;
	const [u_side, s_side] = left_unsigned
		? [op.left_value, op.right_value]
		: [op.right_value, op.left_value];
	if (is_nonneg_int_literal(s_side)) return true;
	const u_bits = int_operand_bits(u_side);
	if (u_bits <= 16) return false;
	if (u_bits === 32 && int_operand_bits(s_side) === 64) return false;
	return true;
}

/**
 * Whether an op's 64-bit register result can leave its sized integer type's
 * range, so it must be wrapped (emit_sized_wrap). `/` overflows for a signed
 * MIN / -1 (`int32 -2147483648 / -1` is 2^31 in the register) and for a
 * signed quotient in an unsigned-typed op (`uint16 / int32`, which the
 * checker accepts); `%` only for the latter.
 */
function op_result_wraps(op: OperationNode): boolean {
	if (WRAPPING_OPS.has(op.op)) return true;
	if (op.op !== "/" && op.op !== "%") return false;
	const mixed = is_unsigned_type(op.left_value) !== is_unsigned_type(op.right_value);
	if (mixed) return true;
	return op.op === "/" && !is_unsigned_type(op.left_value);
}

export function build_float_operand(node: BaseNode, target_reg: string, status: BuildStatus) {
	if (node.node_type === "value") {
		const raw = (node as ValueNode).value;
		// Bare `self` keyword only — see build_value_node.
		const value = raw === "self" ? "_self" : raw;
		if (/^(\+|-)*\d+.\d+$/.test(value)) {
			const label = `_float_op_${string_counter++}`;
			const data = `${label}: .double ${value}\n.p2align 2\n`;
			if (status.function_return_label) {
				if (!status.function_data) status.function_data = "";
				status.function_data += data;
			} else {
				emit_asm(status, data);
			}
			emit_asm(status, `adr x3, ${label}\n`);
			emit_asm(status, `ldr ${target_reg}, [x3]\n`);
			return;
		}
		if (/^(\+|-)*\d+$/.test(value)) {
			emit_asm(status, `ldr x3, =${to_decimal_string(value)}\n`);
			emit_asm(status, `scvtf ${target_reg}, x3\n`);
			return;
		}
		// An inline body's float param rides an x callee-saved register as raw
		// bits (function_param_regs). Check it BEFORE the promotion/slot fast
		// paths — the caller's register_allocations / stack_offsets may hold a
		// DIFFERENT variable with the same name (emit paths like this one are
		// what made a same-named inline param alias the caller's local).
		const param_reg = status.function_param_regs?.get(value);
		if (param_reg) {
			emit_asm(status, `fmov ${target_reg}, ${param_reg}\n`);
			return;
		}
		const alloc_reg_op = status.register_allocations?.get(value);
		if (alloc_reg_op) {
			emit_asm(status, `fmov ${target_reg}, ${alloc_reg_op}\n`);
			return;
		}
		const offset = status.stack_offsets?.get(value);
		if (offset !== undefined) {
			// A `ref`-bound local's slot holds a POINTER to the aliased slot
			// (the element borrow) — load the pointer, then the value through
			// it. The plain slot load would read the pointer's bits as the
			// float.
			if (status.function_ref_params?.has(value)) {
				emit_asm(status, `ldr x9, [x29, #${offset}]\n`);
				emit_asm(status, `ldr ${target_reg}, [x9]\n`);
				return;
			}
			emit_asm(status, `ldr ${target_reg}, [x29, #${offset}]\n`);
			return;
		}
	}
	const child_is_float = is_float_type(node);
	if (child_is_float) {
		status.float_result_in_d0 = true;
	}
	build_node(node, status);
	ensure_newline(status);
	if (child_is_float && !status.float_result_in_d0) {
		if (target_reg !== "d0") {
			emit_asm(status, `fmov ${target_reg}, d0\n`);
		}
	} else {
		status.float_result_in_d0 = false;
		emit_asm(status, `fmov ${target_reg}, x0\n`);
	}
}

function map_float_op(op: string): string {
	switch (op) {
		case "+":
			return "fadd";
		case "-":
			return "fsub";
		case "*":
			return "fmul";
		case "/":
			return "fdiv";
		default:
			return "fmul";
	}
}

function is_struct_type(node: BaseNode, status: BuildStatus): boolean {
	const type = type_from_value_node(node as ValueNode);
	return !!structs_named(status.structs, type.name).find((s) => !s.is_simple_type);
}

function build_operator_operand(node: BaseNode, target_reg: string, status: BuildStatus) {
	if (node.node_type === "value" && is_struct_type(node, status)) {
		const name = (node as ValueNode).value;
		emit_var_address(status, target_reg, name);
		return;
	}
	// A struct/class field access operand (e.g. `self.funds`) must be passed by
	// address — build_operand would load its first word as a value.
	if (node.node_type === "access" && is_struct_type(node, status)) {
		emit_address_of(node, status);
		ensure_newline(status);
		if (target_reg !== "x0") {
			emit_asm(status, `mov ${target_reg}, x0\n`);
		}
		return;
	}
	build_operand(node, target_reg, status);
}

/** Emit a nullable-chain hop's null indicator into `x1` (nonzero = non-null):
 *  the in-band ptr half for strings, the `_has` companion word otherwise. */
function load_null_hop(hop: BaseNode, _status: BuildStatus): boolean {
	const t = type_from_value_node(hop);
	if (t?.is_nullable_array) return true;
	// Only NULLABLE hops carry a condition (a non-nullable member's chain
	// result is null exactly when an earlier hop is, already tested).
	if (!t?.is_nullable) return false;
	return true;
}
function emit_null_hop(hop: BaseNode, status: BuildStatus) {
	const t = type_from_value_node(hop);
	// A nullable heap array (in-band null pointer) or a nullable string (the
	// in-band ptr half) loads its pointer word.
	// A trait handle is an in-band null pointer too.
	const trait_handle =
		!!t?.is_nullable && !t.is_ref && status.traits.some((tr) => tr.name === t.name);
	if (t?.is_nullable_array || (t?.is_nullable && t.name === "string") || trait_handle) {
		build_operand(hop, "x1", status);
		ensure_newline(status);
	} else {
		load_nullable_has(hop, "x1", status);
	}
}

/** Branch to `fail_label` when the chain has a null hop (all hops tested in
 *  order; hop paths are pure, so re-reading them is safe). */
export function emit_null_hop_tests(hops: BaseNode[], fail_label: string, status: BuildStatus) {
	for (const hop of hops) {
		if (!load_null_hop(hop, status)) continue;
		emit_null_hop(hop, status);
		ensure_newline(status);
		emit_asm(status, `cmp x1, #0\n`);
		emit_asm(status, `b.eq ${fail_label}\n`);
	}
}

export default function build_operation_node(node: OperationNode, status: BuildStatus) {
	// The assignment's destination hint belongs to THIS (root) op only: take
	// it now, so a root that doesn't use it (`%`, a comparison, a
	// short-circuit) can't leave it for a nested operand — `t = (t * 3 + k)
	// % m` once emitted the inner `+` into t's register and dropped the `%`.
	// An unused hint is re-armed afterwards: the assignment reads a hint
	// still set as "not consumed" and emits its writeback mov.
	const root = { hint: status.int_dest_hint, used: false };
	status.int_dest_hint = undefined;
	build_operation_node_root(join_nullable_operands(node, status), status, root);
	if (!root.used && root.hint !== undefined) status.int_dest_hint = root.hint;
	if (op_result_wraps(node)) {
		// The root emits into the hint register when it took one (the same
		// test the int direct-source path applies), else x0.
		const dest = root.used && root.hint && /^x(1[2-5]|2[3-8])$/.test(root.hint) ? root.hint : "x0";
		emit_sized_wrap(dest, node.type?.name, status);
	}
}

/**
 * `(if c -> 0 else -> null) ?? 7`: the flag travels beside the value, so an
 * `if`/`match`/`switch` that can be null is joined into a local first.
 */
function join_nullable_operands(node: OperationNode, status: BuildStatus): OperationNode {
	if (node.op !== "??" && node.op !== "==" && node.op !== "!=") return node;
	const hoist = (operand: BaseNode): BaseNode => {
		const type = operand && type_from_value_node(operand);
		const join = nullable_branch_join(type, operand, status);
		if (!join) return operand;
		const { statements, value } = returned_nullable_join(node.start, type, join, status);
		for (const statement of statements) build_node(statement, status);
		// `??` hands the local on; a test leaves it to its scope exit.
		value.takes_temp = node.op === "??";
		return value;
	};
	const left_value = hoist(node.left_value);
	const right_value = node.op === "??" ? node.right_value : hoist(node.right_value);
	if (left_value === node.left_value && right_value === node.right_value) return node;
	return Object.assign(Object.create(Object.getPrototypeOf(node)), node, {
		left_value,
		right_value,
	}) as OperationNode;
}

/** The ops whose result can leave a sized integer's range. */
const WRAPPING_OPS = new Set<string>(["+", "-", "*", "<<", "u-"]);

/**
 * Wrap `reg` to a sized integer type's width (SPEC "Integer Overflow"):
 * registers are 64-bit, so `uint8 200 + 100` computes 300 — a comparison or
 * a wider use would see it unless the result is narrowed here, the way a
 * store to the variable's slot narrows it.
 */
export function emit_sized_wrap(reg: string, type_name: string | undefined, status: BuildStatus) {
	const w = `w${reg.slice(1)}`;
	let line: string | undefined;
	switch (type_name) {
		case "uint8":
			line = `and ${reg}, ${reg}, #0xFF`;
			break;
		case "int8":
			line = `sxtb ${reg}, ${w}`;
			break;
		case "uint16":
			line = `and ${reg}, ${reg}, #0xFFFF`;
			break;
		case "int16":
			line = `sxth ${reg}, ${w}`;
			break;
		case "uint32":
			line = `and ${reg}, ${reg}, #0xFFFFFFFF`;
			break;
		case "int32":
			line = `sxtw ${reg}, ${w}`;
			break;
	}
	if (!line) return;
	ensure_newline(status);
	emit_asm(status, `${line}\n`);
}

function build_operation_node_root(
	node: OperationNode,
	status: BuildStatus,
	root: { hint: string | undefined; used: boolean },
) {
	// Resolve a deferred == / != operator (set during generic-body checking
	// when the operands were unresolved type params) against the now-concrete
	// operand type. If the struct defines `eq`/`ne`, dispatch to it; otherwise
	// clear the marker so the builtin comparison path handles it.
	if (node.operator_func?.deferred) {
		// After monomorphization, at least one operand has a concrete
		// substituted type (ValueNodes are substituted; access-func results
		// like `load_T()` may keep the generic "T"). Try both sides.
		let left_type = type_from_value_node(node.left_value);
		let struct = structs_named(status.structs, left_type.name).at(0);
		if (!struct) {
			const right_type = type_from_value_node(node.right_value);
			struct = structs_named(status.structs, right_type.name).at(0);
		}
		const target = node.operator_func.func_name;
		const dual = target === "eq" ? "ne" : "eq";
		let func = struct?.functions.find((f) => f.name === target);
		let invert = false;
		if (!func && struct) {
			func = struct.functions.find((f) => f.name === dual);
			invert = !!func;
		}
		if (func && struct) {
			node.operator_func = {
				struct_name: struct.name,
				func_name: func.name,
				invert,
			};
		} else {
			node.operator_func = undefined;
		}
	}

	if (node.op === "!") {
		// `!(a && b)` / `!(a || b)`: branch on the group like a condition
		// (below) instead of materializing its 0/1 and inverting it.
		let inner: BaseNode | undefined = node.right_value;
		while (inner?.node_type === "grouped") {
			inner = (inner as unknown as { value: BaseNode }).value;
		}
		const inner_op = inner?.node_type === "op" ? (inner as OperationNode).op : undefined;
		if (inner_op === "&&" || inner_op === "||") {
			emit_logical_value(node, status);
			return;
		}
		build_node(node.right_value, status);
		ensure_newline(status);
		emit_asm(status, `cmp x0, #0\n`);
		emit_asm(status, `cset x0, eq\n`);
		return;
	}

	// Unary minus: evaluate the operand into x0, then negate it.
	if (node.op === "u-") {
		build_node(node.right_value, status);
		ensure_newline(status);
		if (is_float_type(node.right_value!)) {
			// A double's negation flips only the sign bit — integer `neg`
			// (two's-complement of the bit pattern) is not that.
			emit_asm(status, `fmov d0, x0\n`);
			emit_asm(status, `fneg d0, d0\n`);
			emit_asm(status, `fmov x0, d0\n`);
		} else {
			emit_asm(status, `neg x0, x0\n`);
		}
		return;
	}

	// `!!` (result coalescing, ERRORS_PLAN): evaluate the Result once, pick
	// the ok payload or the fallback. The Result value builds as an ADDRESS
	// in x0 (call temps and struct locals alike); the tag word sits at +0
	// and the payload at its layout offset. The spilled base pointer is
	// RELOADED after the right operand's build (a call in the fallback
	// clobbers every caller-saved register). A string payload loads as the
	// (ptr, len) pair; a struct payload yields its address; anything else
	// loads the slot (a `Box` payload is its pointer, so it loads too).
	if (node.op === "!!") {
		const left_type = type_from_value_node(node.left_value);
		const mono = left_type?.name ?? "";
		const found = find_enum_for_case(`${mono}_ok`, status);
		const ok_case = found?.enum_node.cases.find((c) => c.name === "ok");
		const field = node.coalesce_ok_field || ok_case?.params[0]?.name || "value";
		const tag_index = found ? get_enum_case_index(mono, "ok", status) : 0;
		const payload_off = get_enum_payload_offset(mono, "ok", field, status);
		// String ownership mirrors the C backend (audit-verified shapes in
		// test/errors.test.ts): a PRODUCER arm (a call) transfers its fresh
		// buffer; a variable read or a literal aliases its owner or rodata,
		// so the pair is strdup'd into an independently owned copy.
		const left_is_producer = is_owned_result(node.left_value);
		const right_is_producer = is_producer_call(node.right_value);
		const is_string = node.type?.name === "string";
		build_operand(node.left_value, "x0", status);
		drop_taken_temp(node.left_value, status);
		ensure_newline(status);
		const spill = allocate_stack_space(status, 8);
		emit_asm(status, `str x0, [x29, #${spill}]\n`);
		emit_asm(status, `ldr w9, [x0]\n`);
		emit_asm(status, `cmp w9, #${tag_index}\n`);
		const have_label = `.Lrcoalesce_have_${coalesce_counter++}`;
		const done_label = `.Lrcoalesce_done_${coalesce_counter++}`;
		emit_asm(status, `b.eq ${have_label}\n`);
		// The lowered `!! return` unwrap: the ok case is proven by the
		// guard, so there is no fallback arm to build. An owning payload
		// moves out (the checker stamps the hidden binding), so the
		// binding's scope-exit reclaim must not free it too.
		if (
			node.unchecked_ok &&
			node.left_value.node_type === "value" &&
			(node.left_value as ValueNode).is_moved
		) {
			if (!status.moved) status.moved = new Set();
			status.moved.add((node.left_value as ValueNode).value);
		}
		// A tuple holding strings: the binding owns every string field on
		// both arms, so an arm copies the fields it doesn't hand over
		// (tuple_join_copies.ts), into a slot of its own.
		const tuple_fields = tuple_join_string_fields(node.type, status);
		// Decided before the arms are built: building `mv s` drops `s` from
		// the heap strings.
		const left_copies = tuple_fields
			? tuple_join_arm_copies(node.left_value, tuple_fields, status.heap_strings)
			: [];
		const right_copies = tuple_fields
			? tuple_join_arm_copies(node.right_value, tuple_fields, status.heap_strings)
			: [];
		if (!node.unchecked_ok) {
			// A call's Result is a temp nobody else owns: taking the fallback
			// drops it, so an owning error payload (an `mv error` case carrying
			// a string, say) is freed here. A variable's Result is reclaimed by
			// its owner's scope exit instead. (The tag is already known not to
			// be ok, and the walk is tag-guarded besides.)
			if (left_is_producer) {
				emit_asm(status, `ldr x0, [x29, #${spill}]\n`);
				emit_enum_payload_frees_at(status, mono, "x0", 0, new Set(["ok"]));
			}
			build_operand(node.right_value, "x0", status);
			ensure_newline(status);
			if (is_string && !right_is_producer) {
				emit_strdup(status);
				ensure_newline(status);
			}
			if (tuple_fields) {
				emit_tuple_join_copy(status, node.type!.name, right_copies);
			}
			clear_fallback_moved_arrays(node.right_value, status);
		}
		emit_asm(status, `b ${done_label}\n`);
		emit_asm(status, `${have_label}:\n`);
		emit_asm(status, `ldr x9, [x29, #${spill}]\n`);
		if (tuple_fields && !node.unchecked_ok) {
			emit_asm(status, `add x0, x9, #${payload_off}\n`);
			emit_tuple_join_copy(status, node.type!.name, left_copies);
		} else if (is_string) {
			emit_asm(status, `ldp x0, x1, [x9, #${payload_off}]\n`);
			if (!left_is_producer) {
				// ptr in x0, len rides x1 across the strdup (emit_strdup's ABI)
				emit_strdup(status);
			}
		} else if (
			node.type?.is_array ||
			(node.type &&
				!is_scalar_type(node.type.name) &&
				!is_box_type(node.type.name, status.structs) &&
				!is_plain_enum(node.type.name, status))
		) {
			emit_asm(status, `add x0, x9, #${payload_off}\n`);
		} else {
			emit_asm(status, `ldr x0, [x9, #${payload_off}]\n`);
		}
		emit_asm(status, `${done_label}:\n`);
		// The coalesce yields an OWNED string on every arm (the alias arms
		// strdup, the producer arms transfer) — report it so a declaration
		// initializer marks the binding heap-owned and the scope-exit free
		// fires (check_heap).
		if (is_string) {
			status.last_result_is_heap = true;
		}
		return;
	}

	// `!` postfix (ERRORS_PLAN): evaluate the Result once, then either
	// RETURN the error from the enclosing function or yield the ok payload.
	// Enum-with-data returns ride sret (the caller's x8 buffer, saved at
	// [x29, return_buffer_stack_offset]) — the fail path writes the fail
	// Result straight into that buffer (producer arms move the payload
	// bytes; alias arms strdup strings), runs the destroy-walking early
	// return (skipping the binding being initialized — its slot is empty),
	// and branches to the return label. The ok path yields the payload with
	// the `!!` ownership rules.
	if (node.op === "p!") {
		const left_type = type_from_value_node(node.left_value);
		const mono = left_type?.name ?? "";
		const found = find_enum_for_case(`${mono}_ok`, status);
		const enum_node = found?.enum_node;
		const ok_case = enum_node?.cases.find((c) => c.name === "ok");
		const fail_case = enum_node?.cases.find((c) => c.name === "fail");
		const ok_field = node.coalesce_ok_field || ok_case?.params[0]?.name || "value";
		const fail_field = node.propagate_fail_field || fail_case?.params[0]?.name || "err";
		const ok_tag = found ? get_enum_case_index(mono, "ok", status) : 0;
		const ok_off = get_enum_payload_offset(mono, "ok", ok_field, status);
		const has_fail_payload = !!fail_case?.params.length;
		const fail_off = has_fail_payload
			? get_enum_payload_offset(mono, "fail", fail_field, status)
			: 0;
		const left_is_producer = is_owned_result(node.left_value);
		const is_string = node.type?.name === "string";
		const fail_string_payload = fail_case?.params[0]?.type.name === "string";

		build_operand(node.left_value, "x0", status);
		drop_taken_temp(node.left_value, status);
		ensure_newline(status);
		const spill = allocate_stack_space(status, 8);
		emit_asm(status, `str x0, [x29, #${spill}]\n`);
		emit_asm(status, `ldr w9, [x0]\n`);
		emit_asm(status, `cmp w9, #${ok_tag}\n`);
		const have_label = `.Lrprop_have_${coalesce_counter++}`;
		const done_label = `.Lrprop_done_${coalesce_counter++}`;
		emit_asm(status, `b.eq ${have_label}\n`);
		// FAIL: write the fail Result into the caller's sret buffer. The tag
		// store is 64-bit — the enum convention (`mov x1, #idx; str x1,
		// [x0]` in the inline ctor, and the match's 64-bit `ldr x9, [x0]`
		// tag reads) keeps the padding half zero; a 32-bit store would let
		// stack garbage leak into every tag comparison downstream.
		const pi = node.propagate_into;
		const payload_name = fail_case?.params[0]?.type.name;
		// Payload copy width: one word for scalars, the full aggregate size
		// for struct/enum payloads (an enum payload is at least tag + union —
		// a single-word copy truncates it). Enum sizes come from the enum
		// layout (get_struct_size does not know enum monos).
		const payload_enum = payload_name
			? status.enums.find((e) => e.name === payload_name)
			: undefined;
		const payload_struct =
			!payload_enum && payload_name
				? structs_named(status.structs, payload_name).find((s) => !s.is_simple_type)
				: undefined;
		const payload_size = payload_enum
			? get_enum_size(payload_enum.name, status)
			: payload_struct
				? get_struct_size(payload_struct.name, status)
				: 8;
		const payload_words = Math.ceil(payload_size / 8);
		// The returned value is the ENCLOSING function's result mono — a unit
		// enclosing (`out ! E`) shares the fail layout but not the ok case.
		const rv_mono = status.function_return_type?.name ?? mono;
		const ps = node.propagate_set;
		const wrap = pi ?? ps;
		const outer_tag = wrap
			? get_enum_case_index(wrap.outer_mono, "fail", status)
			: get_enum_case_index(rv_mono, "fail", status);
		const outer_off = wrap
			? get_enum_payload_offset(wrap.outer_mono, "fail", wrap.outer_field, status)
			: get_enum_payload_offset(rv_mono, "fail", fail_field, status);
		emit_asm(status, `ldr x8, [x29, #${status.return_buffer_stack_offset ?? 0}]\n`);
		emit_asm(status, `mov x10, #${outer_tag}\n`);
		emit_asm(status, `str x10, [x8]\n`);
		if (pi) {
			// Composed set widening: the origin-tagged member value narrates
			// into the RETURN Result's fail slot — anon tag at +0 of the
			// payload, member bytes at the anon case's payload offset.
			const anon_tag = get_enum_case_index(pi.mono, pi.case, status);
			const anon_off = get_enum_payload_offset(pi.mono, pi.case, pi.field, status);
			emit_asm(status, `mov x10, #${anon_tag}\n`);
			emit_asm(status, `str x10, [x8, #${outer_off}]\n`);
			emit_asm(status, `ldr x9, [x29, #${spill}]\n`);
			for (let i = 0; i < payload_words; i++) {
				emit_asm(status, `ldr x2, [x9, #${fail_off + i * 8}]\n`);
				emit_asm(status, `str x2, [x8, #${outer_off + anon_off + i * 8}]\n`);
			}
		} else if (ps) {
			// The same from a smaller set: whichever member it holds.
			const set_done = `.Lrprop_set_${coalesce_counter++}`;
			emit_asm(status, `ldr x9, [x29, #${spill}]\n`);
			emit_asm(status, `ldr x10, [x9, #${fail_off}]\n`);
			ps.cases.forEach((c, i) => {
				const next = `.Lrprop_set_${coalesce_counter++}`;
				const last = i === ps.cases.length - 1;
				const from_off = fail_off + get_enum_payload_offset(ps.mono, c.from, c.from_field, status);
				const to_off = outer_off + get_enum_payload_offset(ps.into, c.to, c.to_field, status);
				if (!last) {
					emit_asm(status, `cmp x10, #${get_enum_case_index(ps.mono, c.from, status)}\n`);
					emit_asm(status, `b.ne ${next}\n`);
				}
				emit_asm(status, `mov x11, #${get_enum_case_index(ps.into, c.to, status)}\n`);
				emit_asm(status, `str x11, [x8, #${outer_off}]\n`);
				for (let w = 0; w < Math.ceil(get_enum_size(c.member, status) / 8); w++) {
					emit_asm(status, `ldr x2, [x9, #${from_off + w * 8}]\n`);
					emit_asm(status, `str x2, [x8, #${to_off + w * 8}]\n`);
				}
				if (!last) {
					emit_asm(status, `b ${set_done}\n`);
					emit_asm(status, `${next}:\n`);
				}
			});
			emit_asm(status, `${set_done}:\n`);
		} else if (has_fail_payload) {
			emit_asm(status, `ldr x9, [x29, #${spill}]\n`);
			if (fail_string_payload) {
				emit_asm(status, `ldp x0, x1, [x9, #${fail_off}]\n`);
				if (!left_is_producer) {
					// The alias arm strdups (ptr in x0, len rides x1).
					emit_strdup(status);
				}
				ensure_newline(status);
				emit_asm(status, `stp x0, x1, [x8, #${outer_off}]\n`);
			} else {
				for (let i = 0; i < payload_words; i++) {
					emit_asm(status, `ldr x2, [x9, #${fail_off + i * 8}]\n`);
					emit_asm(status, `str x2, [x8, #${outer_off + i * 8}]\n`);
				}
			}
		}
		// The destroy-walking early return (the generic return epilogue's
		// walk), skipping the binding being initialized.
		emit_nursery_joins_on_return_a64(status);
		const finalized = status.moved ?? new Set<string>();
		for (const decl of all_scope_frames(status).flat()) {
			// The in-flight binding (a user `var x = ...!`) and any HOISTED
			// temp whose initializer IS this p! node hold nothing yet.
			if (node.in_flight_binding && decl.name === node.in_flight_binding) continue;
			if ((decl as { value?: unknown }).value === node) continue;
			if (finalized.has(decl.name)) {
				emit_moved_local_cleanup(status, decl);
				continue;
			}
			if (emit_borrow_carrier_exit_free(status, decl)) continue;
			if (is_field_struct_borrow(decl)) continue;
			emit_destroy_for_decl(
				status,
				decl.name,
				decl.type.name,
				undefined,
				decl.type.type_args,
				decl.type.is_nullable,
			);
		}
		emit_heap_slots_cleanup_for_return(status);
		emit_asm(status, `b ${status.function_return_label}\n`);
		// OK: yield the payload (a value-less operand yields nothing).
		emit_asm(status, `${have_label}:\n`);
		if (!node.coalesce_ok_field) {
			emit_asm(status, `mov x0, #0\n`);
		} else {
			emit_asm(status, `ldr x9, [x29, #${spill}]\n`);
			if (is_string) {
				emit_asm(status, `ldp x0, x1, [x9, #${ok_off}]\n`);
				if (!left_is_producer) {
					emit_strdup(status);
				}
			} else if (
				node.type?.is_array ||
				(node.type &&
					!is_scalar_type(node.type.name) &&
					!is_box_type(node.type.name, status.structs) &&
					!is_plain_enum(node.type.name, status))
			) {
				emit_asm(status, `add x0, x9, #${ok_off}\n`);
			} else {
				emit_asm(status, `ldr x0, [x9, #${ok_off}]\n`);
			}
			// The propagated value is an OWNED string (the producer transfers,
			// the alias arm dups) — report it so a declaration initializer
			// marks the binding heap-owned and the scope-exit free fires.
			if (is_string) {
				status.last_result_is_heap = true;
			}
		}
		emit_asm(status, `${done_label}:\n`);
		return;
	}

	// `??` (null-coalescing) is lazy: the right operand is only evaluated when
	// the left is null. This matters when the fallback allocates (e.g.
	// `x ?? Box(99)`) — eagerly evaluating it would leak the unused instance.
	if (node.op === "??" && node.null_array_coalesce) {
		// `xs ?? fallback` on an `Array<T>?`: the left's buffer pointer, or
		// (only when it is null) the fallback's — both borrowed.
		const done_label = `.Lnac_done_${coalesce_counter++}`;
		build_node(node.left_value, status);
		ensure_newline(status);
		if (node.null_array_fallback) {
			const build_label = `.Lnac_build_${coalesce_counter++}`;
			emit_asm(status, `cbz x0, ${build_label}\n`);
			emit_asm(status, `mov x0, xzr\n`);
			emit_asm(status, `b ${done_label}\n`);
			emit_asm(status, `${build_label}:\n`);
		} else {
			emit_asm(status, `cbnz x0, ${done_label}\n`);
		}
		build_node(node.right_value, status);
		ensure_newline(status);
		emit_asm(status, `${done_label}:\n`);
		return;
	}
	if (node.op === "??") {
		// Nullable chaining (ERRORS_PLAN): `a?.b ?? fallback` — test the
		// chain's hops, build the guarded value path or the fallback (lazy)
		// into a slot, then yield it. Strings ride the (x0, x1) pair slot.
		const flat_chain = flatten_null_chain(node.left_value, (t, f) => {
			const st = structs_named(status.structs, t).findLast((s) => !s.is_generic);
			return st?.fields.find((fld) => fld.name === f)?.type;
		});
		if (flat_chain) {
			const is_str = node.type?.name === "string";
			const slot = allocate_stack_space(status, is_str ? 16 : 8);
			const fallback_label = `.Lnull_coalesce_fb_${coalesce_counter++}`;
			const done_label = `.Lnull_coalesce_done_${coalesce_counter++}`;
			// Per-arm ownership (mirrors `!!`): a PRODUCER arm (a call) yields
			// its fresh buffer directly; an alias arm (a variable/field read,
			// a literal) is strdup'd into an independently owned copy.
			const value_is_producer = is_producer_call(flat_chain.value);
			const right_is_producer = is_producer_call(node.right_value);
			const emit_arm = (arm: BaseNode, producer: boolean) => {
				build_operand(arm, "x0", status);
				ensure_newline(status);
				if (is_str && !producer) emit_strdup(status);
				ensure_newline(status);
				if (is_str) {
					emit_asm(status, `stp x0, x1, [x29, #${slot}]\n`);
				} else {
					emit_asm(status, `str x0, [x29, #${slot}]\n`);
				}
			};
			// A final member that is itself nullable joins the null test
			// (a field read only: a call would run twice).
			const final_is_field =
				flat_chain.value.node_type === "access" &&
				(flat_chain.value as AccessNode).access.node_type === "access_field";
			emit_null_hop_tests(
				final_is_field ? [...flat_chain.hops, flat_chain.value] : flat_chain.hops,
				fallback_label,
				status,
			);
			emit_arm(flat_chain.value, value_is_producer);
			emit_asm(status, `b ${done_label}\n`);
			emit_asm(status, `${fallback_label}:\n`);
			emit_arm(node.right_value, right_is_producer);
			emit_asm(status, `${done_label}:\n`);
			if (is_str) {
				emit_asm(status, `ldp x0, x1, [x29, #${slot}]\n`);
			} else {
				emit_asm(status, `ldr x0, [x29, #${slot}]\n`);
			}
			if (is_str) {
				status.last_result_is_heap = true;
			}
			return;
		}
		// Nullable struct/scalar `??` checks the `_has` flag instead of the
		// value. The left operand's value (struct address or scalar) must
		// survive across the flag load and be the result when non-null.
		const left_t = type_from_value_node(node.left_value);
		const left_is_nullable_struct = is_nullable_struct_type(left_t, status);
		const left_is_nullable_scalar = is_nullable_scalar_type(left_t, status);
		const left_is_nullable_enum =
			!!left_t?.is_nullable && get_enum_sret_size(left_t.name, status) !== undefined;
		const left_is_nullable_call =
			(left_is_nullable_struct || left_is_nullable_scalar || left_is_nullable_enum) &&
			is_call_expression(node.left_value);
		// A struct builds to its address, whatever reads it.
		const build_right = () => {
			if (left_is_nullable_struct) get_source_address(node.right_value, status);
			else build_operand(node.right_value, "x0", status);
			drop_taken_temp(node.right_value, status);
		};
		if (left_is_nullable_call) {
			// A nullable scalar/enum/struct CALL result (free call or method call)
			// lives in a temp: x0 = temp address, the value blob at +0, and
			// the flag word after the blob (+8 for scalars).
			// Spill the whole value and build the call once only.
			const by_address = left_is_nullable_enum || left_is_nullable_struct;
			const blob = left_is_nullable_enum
				? get_enum_sret_size(left_t!.name, status)!
				: left_is_nullable_struct
					? get_struct_size(left_t!.name, status)
					: 8;
			const flag_offset = blob;
			build_operand(node.left_value, "x0", status);
			ensure_newline(status);
			const spill = allocate_stack_space(status, blob);
			for (let off = 0; off < blob; off += 8) {
				emit_asm(status, `ldr x1, [x0, #${off}]\n`);
				emit_asm(status, `str x1, [x29, #${spill + off}]\n`);
			}
			emit_asm(status, `ldr x2, [x0, #${flag_offset}]\n`);
			const have_label = `.Lcoalesce_have_${coalesce_counter++}`;
			const done_label = `.Lcoalesce_done_${coalesce_counter++}`;
			emit_asm(status, `cmp x2, #0\n`);
			emit_asm(status, `b.ne ${have_label}\n`);
			build_right();
			ensure_newline(status);
			emit_asm(status, `b ${done_label}\n`);
			emit_asm(status, `${have_label}:\n`);
			// Yield the value: scalars as the word itself; enum/struct blobs
			// as the ADDRESS of the spilled blob (structs build to addresses).
			if (by_address) {
				emit_asm(status, `add x0, x29, #${spill}\n`);
			} else {
				// The callee stored only the scalar's own width: the rest of
				// the word is whatever the buffer held.
				emit_asm(status, `add x9, x29, #${spill}\n`);
				emit_asm(status, `${scalar_load_instr(left_t.name, aarch64_size(left_t.name))}\n`);
			}
			emit_asm(status, `${done_label}:\n`);
			return;
		}
		if (left_is_nullable_struct || left_is_nullable_scalar || left_is_nullable_enum) {
			drop_taken_temp(node.left_value, status);
			if (left_is_nullable_struct) get_source_address(node.left_value, status);
			else build_operand(node.left_value, "x0", status);
			ensure_newline(status);
			const spill = allocate_stack_space(status, 8);
			emit_asm(status, `str x0, [x29, #${spill}]\n`);
			load_nullable_has(node.left_value, "x0", status);
			ensure_newline(status);
			if (takes_temp(node.left_value)) {
				mark_local_moved_flag(status, (node.left_value as ValueNode).value);
			}
			const have_label = `.Lcoalesce_have_${coalesce_counter++}`;
			const done_label = `.Lcoalesce_done_${coalesce_counter++}`;
			emit_asm(status, `cmp x0, #0\n`);
			emit_asm(status, `b.ne ${have_label}\n`);
			build_right();
			ensure_newline(status);
			emit_asm(status, `b ${done_label}\n`);
			emit_asm(status, `${have_label}:\n`);
			emit_asm(status, `ldr x0, [x29, #${spill}]\n`);
			emit_asm(status, `${done_label}:\n`);
			return;
		}
		// Nullable STRING `??`: null is the in-band fat zero — the null test
		// is the ptr half (the pair rides x0/x1). Per-arm ownership (mirrors
		// the chain `??` path and `!!`): a PRODUCER arm yields DIRECTLY —
		// dup'ing a fresh buffer leaks the original; an alias arm (a
		// variable/field read, a literal) is strdup'd into an independently
		// owned copy. The producer test is the backend's owned-temp
		// classifier (heap_returning_functions / owned_return / interpolation
		// shapes): a plain free function returning a literal hands back a
		// RODATA pair (this backend's borrow-return normalization only fires
		// for methods/closures/heap-classified callees), so a node_type-only
		// call test would alias rodata into a heap-marked binding and free it
		// at scope exit. The result is owned on every arm, so the declaration
		// initializer records the binding heap-owned and the scope-exit free
		// fires (check_heap keys on the flag) — the same reporting the chain
		// path does.
		if (left_t?.is_nullable && left_t.name === "string") {
			const slot = allocate_stack_space(status, 16);
			const have_label = `.Lcoalesce_have_${coalesce_counter++}`;
			const done_label = `.Lcoalesce_done_${coalesce_counter++}`;
			const left_is_producer = is_owned_heap_temp(node.left_value, status);
			const right_is_producer = is_owned_heap_temp(node.right_value, status);
			build_operand(node.left_value, "x0", status);
			ensure_newline(status);
			emit_asm(status, `cmp x0, #0\n`);
			emit_asm(status, `b.eq ${done_label}\n`);
			if (!left_is_producer) emit_strdup(status);
			ensure_newline(status);
			emit_asm(status, `stp x0, x1, [x29, #${slot}]\n`);
			emit_asm(status, `b ${have_label}\n`);
			emit_asm(status, `${done_label}:\n`);
			build_operand(node.right_value, "x0", status);
			ensure_newline(status);
			if (!right_is_producer) emit_strdup(status);
			ensure_newline(status);
			emit_asm(status, `stp x0, x1, [x29, #${slot}]\n`);
			emit_asm(status, `${have_label}:\n`);
			emit_asm(status, `ldp x0, x1, [x29, #${slot}]\n`);
			status.last_result_is_heap = true;
			return;
		}
		build_operand(node.left_value, "x0", status);
		ensure_newline(status);
		emit_asm(status, `cmp x0, #0\n`);
		const label = `.Lcoalesce_have_${coalesce_counter++}`;
		emit_asm(status, `b.ne ${label}\n`);
		build_operand(node.right_value, "x0", status);
		ensure_newline(status);
		emit_asm(status, `${label}:\n`);
		return;
	}

	// Nullable chaining (ERRORS_PLAN): `a?.b != null` is "every hop is
	// non-null"; `== null` is its negation.
	if (
		(node.op === "==" || node.op === "!=") &&
		is_null_literal(node.left_value) !== is_null_literal(node.right_value)
	) {
		const chain_side = flatten_null_chain(node.left_value, (t, f) => {
			const st = structs_named(status.structs, t).findLast((s) => !s.is_generic);
			return st?.fields.find((fld) => fld.name === f)?.type;
		})
			? node.left_value
			: flatten_null_chain(node.right_value, (t, f) => {
						const st = structs_named(status.structs, t).findLast((s) => !s.is_generic);
						return st?.fields.find((fld) => fld.name === f)?.type;
				  })
				? node.right_value
				: undefined;
		if (chain_side) {
			const flat = flatten_null_chain(chain_side, (t, f) => {
				const st = structs_named(status.structs, t).findLast((s) => !s.is_generic);
				return st?.fields.find((fld) => fld.name === f)?.type;
			})!;
			const null_label = `.Lnull_cmp_null_${coalesce_counter++}`;
			const done_label = `.Lnull_cmp_done_${coalesce_counter++}`;
			emit_asm(status, `mov x0, #1\n`);
			emit_null_hop_tests(flat.hops, null_label, status);
			emit_asm(status, `b ${done_label}\n`);
			emit_asm(status, `${null_label}:\n`);
			emit_asm(status, `mov x0, #0\n`);
			emit_asm(status, `${done_label}:\n`);
			emit_asm(status, `cmp x0, #0\n`);
			emit_asm(status, `cset x0, ${node.op === "==" ? "eq" : "ne"}\n`);
			return;
		}
	}
	// `x == null` / `x != null` on a fresh heap nullable string
	// (`find(x) != null`): nothing else owns the string, so test its ptr
	// half, free it, and yield the test.
	if (
		(node.op === "==" || node.op === "!=") &&
		is_null_literal(node.left_value) !== is_null_literal(node.right_value)
	) {
		const side = is_null_literal(node.left_value) ? node.right_value : node.left_value;
		const t = type_from_value_node(side);
		if (t?.is_nullable && t.name === "string" && is_owned_heap_temp(side, status)) {
			build_operand(side, "x0", status);
			ensure_newline(status);
			emit_asm(status, `cmp x0, #0\n`);
			emit_asm(status, `cset x1, ${node.op === "==" ? "eq" : "ne"}\n`);
			emit_asm(status, `str x1, [sp, #-16]!\n`);
			emit_free(status);
			emit_asm(status, `ldr x0, [sp], #16\n`);
			return;
		}
	}
	// `x == null` / `x != null` against a nullable struct or nullable scalar:
	// compare its companion `_has` flag rather than the value (0/false are
	// real scalar values, so an in-band compare would conflate them).
	if (
		(node.op === "==" || node.op === "!=") &&
		is_null_literal(node.left_value) !== is_null_literal(node.right_value)
	) {
		const nullable_flagged_side = (n: BaseNode) => {
			const t = type_from_value_node(n);
			const r =
				is_nullable_struct_type(t, status) ||
				is_nullable_scalar_type(t, status) ||
				(!!t?.is_nullable && get_enum_sret_size(t.name, status) !== undefined);
			return r;
		};
		const nullable_side = nullable_flagged_side(node.left_value)
			? node.left_value
			: node.right_value;
		const side_type = type_from_value_node(nullable_side);
		if (
			is_nullable_struct_type(side_type, status) ||
			is_nullable_scalar_type(side_type, status) ||
			is_nullable_enum_with_data(side_type, status)
		) {
			load_nullable_has(nullable_side, "x1", status);
			ensure_newline(status);
			// has==1 means non-null. `== null` → !has (eq 0); `!= null` → has (ne 0).
			emit_asm(status, `cmp x1, #0\n`);
			emit_asm(status, `cset x0, ${node.op === "==" ? "eq" : "ne"}\n`);
			return;
		}
	}

	// `==`/`!=` on an enum with associated data compares the TAG only. The
	// operands are multi-word values (tag + payload): a variable or field
	// access builds to its tag word, while constructor forms and calls leave
	// the ADDRESS of a tag+payload temp in x0 — the generic path would compare
	// a tag against an address. Mirrors `match`, which discriminates on the tag.
	if (
		(node.op === "==" || node.op === "!=") &&
		enum_with_data_side(node.left_value, node.right_value, status)
	) {
		const enum_node = enum_with_data_side(node.left_value, node.right_value, status)!;
		build_enum_tag_operand(node.right_value, enum_node, "x2", status);
		emit_asm(status, `str x2, [sp, #-16]!\n`);
		build_enum_tag_operand(node.left_value, enum_node, "x1", status);
		emit_asm(status, `ldr x2, [sp], #16\n`);
		emit_asm(status, `cmp x1, x2\n`);
		emit_asm(status, `cset x0, ${node.op === "==" ? "eq" : "ne"}\n`);
		return;
	}

	// `a == b` with a nullable scalar side (a variable or field read) compares
	// the null flags too: two nulls are equal, null never equals a value, and
	// the values count only when both are present (a null slot's value is 0).
	if ((node.op === "==" || node.op === "!=") && nullable_scalar_compare(node, status)) {
		// Each side lands as (value x0, flag x1).
		const pair = (side: BaseNode) => {
			const t = chain_value_type(side) ?? type_from_value_node(side);
			if (nullable_scalar_temp_side(side, status)) {
				// A call or chain result: x0 = the ADDRESS of its temp,
				// value @0 (natural width) and flag @+8.
				build_operand(side, "x0", status);
				ensure_newline(status);
				emit_asm(status, `ldr x1, [x0, #8]\n`);
				emit_asm(status, `${sized_scalar_load(t!.name, "x0", "x0")}\n`);
				return;
			}
			build_operand(side, "x0", status);
			ensure_newline(status);
			if (is_nullable_scalar_type(t, status)) {
				emit_asm(status, `str x0, [sp, #-16]!\n`);
				load_nullable_has(side, "x1", status);
				ensure_newline(status);
				emit_asm(status, `ldr x0, [sp], #16\n`);
			} else {
				emit_asm(status, `mov x1, #1\n`);
			}
		};
		// Left first; the comparison itself is symmetric.
		pair(node.left_value);
		emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
		pair(node.right_value);
		emit_asm(status, `ldp x3, x2, [sp], #16\n`); // left value, left flag
		emit_asm(status, `cmp x0, x3\n`);
		emit_asm(status, `cset x4, eq\n`); // values equal
		emit_asm(status, `cmp x1, #0\n`);
		emit_asm(status, `cset x5, eq\n`); // right is null
		emit_asm(status, `orr x4, x4, x5\n`);
		emit_asm(status, `cmp x1, x2\n`);
		emit_asm(status, `cset x5, eq\n`); // same nullness
		emit_asm(status, `and x0, x4, x5\n`);
		if (node.op === "!=") emit_asm(status, `eor x0, x0, #1\n`);
		return;
	}

	// A string comparison (`a == b`) with a VIEW operand must not dispatch to
	// string_eq/strcmp: a view into the middle of a buffer is not
	// NUL-terminated. Compare as slices: equal lengths, then equal bytes
	// (memcmp). An owned operand is measured with strlen for the comparison.
	if (
		(node.op === "==" || node.op === "!=") &&
		node.operator_func?.struct_name === "string" &&
		(is_view_value(node.left_value, status) || is_view_value(node.right_value, status))
	) {
		const id = view_cmp_counter++;
		const len_ne_label = `.Lview_cmp_len_ne_${id}`;
		const done_label = `.Lview_cmp_done_${id}`;
		const left_owned = is_owned_heap_temp(node.left_value, status);
		const right_owned = is_owned_heap_temp(node.right_value, status);
		if (left_owned || right_owned) {
			// An owned temp operand (`list.at_or_panic(i) == key`) is compared
			// and then freed: nothing else owns it. Frame: left pair at
			// [sp], right pair at [sp, #16], result at [sp, #32].
			emit_view_string_arg(node.left_value, status);
			emit_asm(status, `stp x0, x1, [sp, #-48]!\n`);
			emit_view_string_arg(node.right_value, status);
			emit_asm(status, `stp x0, x1, [sp, #16]\n`);
			emit_asm(status, `ldr x2, [sp, #8]\n`);
			emit_asm(status, `cmp x1, x2\n`);
			emit_asm(status, `b.ne ${len_ne_label}\n`);
			emit_asm(status, `mov x2, x1\n`);
			emit_asm(status, `ldr x1, [sp]\n`);
			emit_asm(status, `bl _memcmp\n`);
			emit_asm(status, `cmp x0, #0\n`);
			emit_asm(status, `cset x0, ${node.op === "==" ? "eq" : "ne"}\n`);
			emit_asm(status, `b ${done_label}\n`);
			emit_asm(status, `${len_ne_label}:\n`);
			emit_asm(status, `mov x0, #${node.op === "!=" ? 1 : 0}\n`);
			emit_asm(status, `${done_label}:\n`);
			emit_asm(status, `str x0, [sp, #32]\n`);
			if (right_owned) {
				emit_asm(status, `ldr x0, [sp, #16]\n`);
				emit_free(status);
			}
			if (left_owned) {
				emit_asm(status, `ldr x0, [sp]\n`);
				emit_free(status);
			}
			emit_asm(status, `ldr x0, [sp, #32]\n`);
			emit_asm(status, `add sp, sp, #48\n`);
			return;
		}
		// (ptr, len) for the left operand, spilled; then the right.
		emit_view_string_arg(node.left_value, status);
		emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
		emit_view_string_arg(node.right_value, status);
		emit_asm(status, `ldr x2, [sp, #8]\n`);
		emit_asm(status, `cmp x1, x2\n`);
		emit_asm(status, `b.ne ${len_ne_label}\n`);
		emit_asm(status, `mov x2, x1\n`); // size
		emit_asm(status, `ldr x1, [sp]\n`); // left ptr
		emit_asm(status, `bl _memcmp\n`);
		emit_asm(status, `cmp x0, #0\n`);
		emit_asm(status, `cset x0, ${node.op === "==" ? "eq" : "ne"}\n`);
		emit_asm(status, `b ${done_label}\n`);
		emit_asm(status, `${len_ne_label}:\n`);
		emit_asm(status, `mov x0, #0\n`);
		if (node.op === "!=") {
			emit_asm(status, `mov x0, #1\n`);
		}
		emit_asm(status, `${done_label}:\n`);
		emit_asm(status, `add sp, sp, #16\n`);
		return;
	}

	if (node.operator_func) {
		// An enum-with-data operator result uses sret like a struct (see
		// build_function_node) — preset x8 with a caller-owned temp.
		const return_struct = structs_named(status.structs, node.type?.name).find(
			(s) => !s.is_simple_type && !s.is_class,
		);
		const return_enum_size = get_enum_sret_size(node.type?.name, status);
		let return_temp_offset: number | undefined;
		if (return_struct || return_enum_size !== undefined) {
			// Allocate the result sret buffer; x8 is (re)preset immediately
			// before the operator call — see the note there.
			return_temp_offset = allocate_stack_space(
				status,
				return_struct ? get_struct_size(node.type!.name, status) : return_enum_size!,
			);
		}

		// Check if operands are owned heap temps before building them. A
		// string COMPARISON (`a == b` dispatched to string's #op_eq/#op_ne)
		// yields bool, so gating on the op's result type alone misses it —
		// the strdup'd call result / concat consumed by the comparison never
		// got freed (1 leak per operation; the C backend frees the same
		// shapes via its is_string_cmp arm). Mirrors the result-string gate
		// for `+`/`*`.
		const is_string_cmp =
			(node.op === "==" || node.op === "!=") && node.operator_func.struct_name === "string";
		const right_is_heap =
			(node.type?.name === "string" || is_string_cmp) &&
			is_owned_heap_temp(node.right_value, status);
		const left_is_heap =
			(node.type?.name === "string" || is_string_cmp) &&
			is_owned_heap_temp(node.left_value, status);

		if (node.type?.name === "string" || node.operator_func.struct_name === "string") {
			// Fat-string operator call: each operand is a (ptr, len) pair.
			// Evaluate left, spill its pair; evaluate right and move it to
			// (x2, x3); reload left into (x0, x1); call. Owned-temp frees happen
			// after the call (the callee has copied by then), and a string
			// result's pair is spilled across the frees.
			const left_spill_pair = allocate_stack_space(status, 16, 16);
			build_operator_operand(node.left_value, "x0", status);
			ensure_newline(status);
			emit_pair_store_x29(status, left_spill_pair);

			// Self = left pair in (x0, x1); other = right pair in (x2, x3). The
			// right one is only spilled when it has to be freed after the call.
			const right_spill_pair = right_is_heap ? allocate_stack_space(status, 16, 16) : 0;
			build_operator_operand(node.right_value, "x0", status);
			ensure_newline(status);
			if (right_is_heap) emit_pair_store_x29(status, right_spill_pair);
			emit_asm(status, `mov x2, x0\n`);
			emit_asm(status, `mov x3, x1\n`);
			emit_pair_load_x29(status, left_spill_pair);

			const op_label =
				node.operator_func.mangled_name ||
				`${node.operator_func.struct_name}_${node.operator_func.func_name}`;
			emit_asm(status, `bl ${op_label}\n`);

			const returns_string = node.type?.name === "string";
			let result_pair_spill: number | undefined;
			if (returns_string || left_is_heap || right_is_heap) {
				result_pair_spill = allocate_stack_space(status, 16, 16);
				emit_pair_store_x29(status, result_pair_spill);
			}

			if (left_is_heap) {
				emit_asm(status, `ldr x0, [x29, #${left_spill_pair}]\n`);
				emit_free(status);
			}
			if (right_is_heap) {
				emit_asm(status, `ldr x0, [x29, #${right_spill_pair}]\n`);
				emit_free(status);
			}
			if (result_pair_spill !== undefined) {
				emit_pair_load_x29(status, result_pair_spill);
			}
			if (node.operator_func.invert) {
				emit_asm(status, `cmp x0, #0\n`);
				emit_asm(status, `cset x0, eq\n`);
			}
			if (returns_string) {
				status.last_result_is_heap = true;
			}
			return;
		}

		// Evaluate left, spill it (the right's evaluation may clobber x0),
		// then the right, spilled for the free below.
		const left_spill = allocate_stack_space(status, 8);
		build_operator_operand(node.left_value, "x0", status);
		ensure_newline(status);
		emit_asm(status, `str x0, [x29, #${left_spill}]\n`);

		const right_spill = allocate_stack_space(status, 8);
		build_operator_operand(node.right_value, "x0", status);
		ensure_newline(status);
		emit_asm(status, `str x0, [x29, #${right_spill}]\n`);
		emit_asm(status, `mov x1, x0\n`);
		emit_asm(status, `ldr x0, [x29, #${left_spill}]\n`);

		// Re-establish the result sret buffer AFTER operand evaluation: a
		// CALL operand clobbers x8 (the indirect-result register), so a
		// preset made before the operands was lost and the operator wrote
		// its result into the operand call's temp instead of ours (the
		// `p + mk(...)` corruption — x0/x1 carry the operand addresses and
		// are untouched by this add).
		if (return_temp_offset !== undefined && (return_struct || return_enum_size !== undefined)) {
			emit_asm(status, `add x8, x29, #${return_temp_offset}\n`);
		}

		const label =
			node.operator_func.mangled_name ||
			`${node.operator_func.struct_name}_${node.operator_func.func_name}`;
		emit_asm(status, `bl ${label}\n`);

		// Save result before freeing heap temps (emit_free clobbers x0).
		const has_heap_temps = left_is_heap || right_is_heap;
		let result_spill: number | undefined;
		if (has_heap_temps) {
			result_spill = allocate_stack_space(status, 8);
			emit_asm(status, `str x0, [x29, #${result_spill}]\n`);
		}

		if (return_temp_offset !== undefined && (return_struct || return_enum_size !== undefined)) {
			emit_asm(status, `add x0, x29, #${return_temp_offset}\n`);
		}

		// Free owned heap temp operands AFTER the operator has consumed them.
		if (left_is_heap) {
			emit_asm(status, `ldr x0, [x29, #${left_spill}]\n`);
			emit_free(status);
		}
		if (right_is_heap) {
			emit_asm(status, `ldr x0, [x29, #${right_spill}]\n`);
			emit_free(status);
		}

		// Restore result if it was spilled.
		if (result_spill !== undefined) {
			emit_asm(status, `ldr x0, [x29, #${result_spill}]\n`);
		}

		// `!=` dispatched to a struct's `eq` (or `==` to `ne`): invert the
		// boolean call result in x0.
		if (node.operator_func.invert) {
			emit_asm(status, `cmp x0, #0\n`);
			emit_asm(status, `cset x0, eq\n`);
		}

		// Operator functions that return strings produce heap-allocated results.
		if (node.type?.name === "string") {
			status.last_result_is_heap = true;
		}
		return;
	}

	const is_float =
		is_float_type(node) || is_float_type(node.left_value) || is_float_type(node.right_value);

	// Constant folding: if both operands are literals, compute at compile
	// time. BigInt arithmetic (the int_literal.ts route) keeps full 64-bit
	// precision — a JS `number` rounds beyond 2^53 and its String() prints
	// ~17 significant digits, so the old parseInt fold turned
	// `-9223372036854775807 - 1` into the out-of-range literal
	// `-9223372036854776000`, whose two's-complement bit pattern (wrapped
	// into the register) reads back as 9223372036854775616. Arithmetic
	// wraps to signed 64 bits — `add`/`sub`/`mul` wrap identically — and
	// shift counts are masked to the low 6 bits like `lsl`/`asr` (LSLV/ASRV
	// read the count register's low 6 bits, so a negative count folds the
	// same way it runs).
	if (
		!is_float &&
		node.left_value.node_type === "value" &&
		node.right_value.node_type === "value"
	) {
		const lv_raw = (node.left_value as ValueNode).value;
		const rv_raw = (node.right_value as ValueNode).value;
		if (/^(\+|-)*\d+$/.test(lv_raw) && /^(\+|-)*\d+$/.test(rv_raw)) {
			const left = parse_int_literal_bigint(lv_raw);
			const right = parse_int_literal_bigint(rv_raw);
			if (left !== null && right !== null) {
				// Two's-complement wrap into signed 64 bits — the width of
				// every register these folded constants land in.
				const wrap64 = (v: bigint) => ((v + (1n << 63n)) % (1n << 64n)) - (1n << 63n);
				let result: bigint | undefined;
				switch (node.op) {
					case "+":
						result = wrap64(left + right);
						break;
					case "-":
						result = wrap64(left - right);
						break;
					case "*":
						result = wrap64(left * right);
						break;
					case "/":
						if (right !== 0n) result = left / right;
						break;
					case "%":
						if (right !== 0n) result = left % right;
						break;
					case "<<":
						result = wrap64(left << (right & 63n));
						break;
					case ">>":
						result = left >> (right & 63n);
						break;
					case "&":
						result = left & right;
						break;
					case "|":
						result = left | right;
						break;
					case "^":
						result = left ^ right;
						break;
					case "&&":
						result = left !== 0n && right !== 0n ? 1n : 0n;
						break;
					case "||":
						result = left !== 0n || right !== 0n ? 1n : 0n;
						break;
					case "==":
						result = left === right ? 1n : 0n;
						break;
					case "!=":
						result = left !== right ? 1n : 0n;
						break;
					case "<":
						result = left < right ? 1n : 0n;
						break;
					case ">":
						result = left > right ? 1n : 0n;
						break;
					case "<=":
						result = left <= right ? 1n : 0n;
						break;
					case ">=":
						result = left >= right ? 1n : 0n;
						break;
				}
				if (result !== undefined) {
					emit_immediate("x0", result.toString(), status);
					ensure_newline(status);
					return;
				}
			}
		}
	}

	if (is_float && is_comparison(node.op)) {
		// Float comparisons lower to `fcmp` — IEEE semantics (NaN compares
		// false for ordered conditions, -0.0 == +0.0) where the historical
		// raw bit-pattern integer `cmp` gave wrong answers, and the flags
		// are set directly for a following cset/branch.
		status.float_result_in_d0 = false;
		// Spill-order elimination (ASM_PLAN_2 tranche B): complex-left +
		// simple-right builds the left FIRST (nothing live to destroy) so
		// the simple right lands in d1 untouched; only both-complex spills
		// (the left, around the right's eval).
		const left_simple = is_simple(node.left_value);
		const need_float_spill = !left_simple && !is_simple(node.right_value);
		if (!left_simple) {
			build_float_operand(node.left_value, "d0", status);
			ensure_newline(status);
			if (need_float_spill) {
				emit_asm(status, `str d0, [sp, #-16]!\n`);
				build_float_operand(node.right_value, "d0", status);
				ensure_newline(status);
				emit_asm(status, `fmov d1, d0\n`);
				emit_asm(status, `ldr d0, [sp], #16\n`);
			} else {
				build_float_operand(node.right_value, "d1", status);
				ensure_newline(status);
			}
		} else {
			build_float_operand(node.right_value, "d1", status);
			ensure_newline(status);
			build_float_operand(node.left_value, "d0", status);
			ensure_newline(status);
		}
		emit_asm(status, `fcmp d0, d1\n`);
		emit_asm(status, `cset x0, ${map_float_cmp(node.op)}\n`);
		return;
	}

	// ---- Float expression-tree v-register allocation (ASM_PLAN_2 tranche C)
	//
	// The float expression compiler used hardwired scratch (d0/d1): every
	// complex operand paid a spill or a d0 round-trip, and every result a
	// writeback fmov. When a float expression tree is CALL-FREE (calls
	// clobber v0–v31) and small enough, allocate it into the untouched
	// v16–v31 pool instead: every intermediate result gets its own v-reg,
	// promoted operands are used in place, and the root lands directly in
	// the assignment target's register. Bit-exact — same ops, same order.
	if (is_float && !is_comparison(node.op)) {
		const caller_wants_d0 = status.float_result_in_d0 ?? false;
		status.float_result_in_d0 = false;

		// Destination hint (tranche C): the ROOT float op emits directly
		// into the assignment target's promoted register — no d0 + fmov
		// writeback. Consume-once: cleared here so nested sub-operations
		// keep the scratch discipline (and the target's OLD value stays
		// readable until this final instruction, which reads its sources
		// before writing).
		const dest =
			status.float_dest_hint && /^[d][3-9]|d1[0-9]|d2[0-9]|d3[01]$/.test(status.float_dest_hint)
				? status.float_dest_hint
				: "d0";
		const hinted = dest !== "d0";
		status.float_dest_hint = undefined;
		// Float remainder: AArch64 has no scalar remainder instruction —
		// lower to the libm `fmod` call (truncated semantics, matching the
		// integer `%` sign rule; the result comes back in d0). A call
		// clobbers caller-saved v-registers, so the dest hint above is
		// consumed and the operands are always spilled instead of assuming
		// `d1` survives a complex or call-bearing operand build.
		if (node.op === "%") {
			build_float_operand(node.left_value!, "d0", status);
			ensure_newline(status);
			emit_asm(status, `str d0, [sp, #-16]!\n`);
			build_float_operand(node.right_value!, "d0", status);
			ensure_newline(status);
			emit_asm(status, `fmov d1, d0\n`);
			emit_asm(status, `ldr d0, [sp], #16\n`);
			emit_asm(status, `bl _fmod\n`);
			if (!caller_wants_d0) emit_asm(status, `fmov x0, d0\n`);
			return;
		}
		const emit_fop = (mnemonic: string, a: string, b: string) => {
			emit_asm(status, `${mnemonic} ${dest}, ${a}, ${b}\n`);
		};
		const tail = () => {
			if (hinted) {
				// Result already in the target register.
				return;
			}
			if (caller_wants_d0) {
				status.float_result_in_d0 = false;
			} else {
				emit_asm(status, `fmov x0, d0\n`);
			}
		};

		// Promoted-operand direct-source selection (ASM_PLAN_2 tranche B):
		// an operand that already lives in a promoted d-register is used
		// IN PLACE as the instruction source — no fmov round-trips through
		// the d0/d1 scratch pair. `fsub`/`fdiv` operand order is preserved
		// by naming the left source first in the instruction.
		const promoted_source = (side: BaseNode | undefined): string | null => {
			if (!side || side.node_type !== "value") return null;
			const name = (side as ValueNode).value;
			if (!name || status.function_param_regs?.has(name)) return null;
			// Index-constant unrolling: an induction read is the copy's
			// compile-time constant — it can never be float-typed, but the
			// invariant "an induction-constant name never resolves to a
			// register" is enforced uniformly (mandelbrot corruption receipt).
			if (status.induction_const?.has(name)) return null;
			const reg = status.register_allocations?.get(name);
			return reg && reg.startsWith("d") ? reg : null;
		};
		const ls = promoted_source(node.left_value);
		const rs = promoted_source(node.right_value);
		if (ls && rs) {
			emit_fop(map_float_op(node.op), ls, rs);
			tail();
			return;
		}
		if (ls) {
			build_float_operand(node.right_value, "d0", status);
			ensure_newline(status);
			emit_fop(map_float_op(node.op), ls, "d0");
			tail();
			return;
		}
		if (rs) {
			build_float_operand(node.left_value, "d0", status);
			ensure_newline(status);
			emit_fop(map_float_op(node.op), "d0", rs);
			tail();
			return;
		}

		// FMA contraction (fast_math — the `-ffp-contract=fast` analog):
		// `a*b ± c` / `c ± a*b` fuse into a single-rounding fmadd family
		// form. Uniform spill scheme keeps any operand shapes safe: c → d0
		// → spill, n → d0 → spill, m → d0 → d1, pop n → d0 / c → d2.
		if (status.fast_math && (node.op === "+" || node.op === "-")) {
			const fma_dest =
				status.float_dest_hint && /^[d]([3-9]|1[0-9]|2[0-9]|3[01])$/.test(status.float_dest_hint)
					? status.float_dest_hint
					: "d0";
			const hinted_fma = fma_dest !== "d0";
			status.float_dest_hint = undefined;
			const mul_of = (side: BaseNode | undefined): OperationNode | null => {
				if (!side) return null;
				let n = side;
				while (n.node_type === "grouped") {
					n = (n as unknown as { value: BaseNode }).value;
				}
				if (n.node_type !== "op" || (n as OperationNode).op !== "*") return null;
				return n as OperationNode;
			};
			const left_mul = mul_of(node.left_value);
			const right_mul = left_mul ? null : mul_of(node.right_value);
			const mul = left_mul ?? right_mul;
			if (mul && mul.left_value && mul.right_value && is_float_type(mul)) {
				const c_node = left_mul ? node.right_value : node.left_value;
				// `fmadd d, n, m, a` = a + n*m, `fmsub` = a - n*m,
				// `fnmsub` = n*m - a (and `fnmadd` = -a - n*m, unused):
				// left_mul:  n*m + c → fmadd,  n*m - c → fnmsub
				// right_mul: c + n*m → fmadd,  c - n*m → fmsub
				const mnemonic = node.op === "+" ? "fmadd" : left_mul ? "fnmsub" : "fmsub";
				build_float_operand(c_node!, "d0", status);
				emit_asm(status, `str d0, [sp, #-16]!\n`);
				build_float_operand(mul.left_value, "d0", status);
				emit_asm(status, `str d0, [sp, #-16]!\n`);
				build_float_operand(mul.right_value, "d0", status);
				emit_asm(status, `fmov d1, d0\n`);
				emit_asm(status, `ldr d0, [sp], #16\n`);
				emit_asm(status, `ldr d2, [sp], #16\n`);
				emit_asm(status, `${mnemonic} ${fma_dest}, d0, d1, d2\n`);
				if (hinted_fma) {
					// Result already in the target register.
				} else if (caller_wants_d0) {
					status.float_result_in_d0 = false;
				} else {
					emit_asm(status, `fmov x0, d0\n`);
				}
				return;
			}
		}

		// Spill-order elimination (ASM_PLAN_2 tranche B): spill only when
		// both sides are complex; complex-left + simple-right builds the
		// left FIRST so the simple right never sits in a clobbered register.
		const left_simple = is_simple(node.left_value);
		const need_float_spill = !left_simple && !is_simple(node.right_value);
		if (!left_simple) {
			// Complex left evaluates first (nothing live to destroy). If the
			// right is complex too, its eval would clobber d0 — spill the
			// LEFT around it; a simple right just lands in d1 untouched.
			build_float_operand(node.left_value, "d0", status);
			ensure_newline(status);
			if (need_float_spill) {
				emit_asm(status, `str d0, [sp, #-16]!\n`);
				build_float_operand(node.right_value, "d0", status);
				ensure_newline(status);
				emit_asm(status, `fmov d1, d0\n`);
				emit_asm(status, `ldr d0, [sp], #16\n`);
			} else {
				build_float_operand(node.right_value, "d1", status);
				ensure_newline(status);
			}
		} else {
			build_float_operand(node.right_value, "d1", status);
			ensure_newline(status);
			build_float_operand(node.left_value, "d0", status);
			ensure_newline(status);
		}
		emit_asm(status, `${map_float_op(node.op)} ${dest}, d0, d1\n`);
		if (caller_wants_d0) {
			status.float_result_in_d0 = false;
		} else {
			emit_asm(status, `fmov x0, d0\n`);
		}
		return;
	}

	// `&&` / `||` SHORT-CIRCUIT: the right operand must not be evaluated when
	// the left decides the result (`i < n && items.at(i)...` — evaluating the
	// right unconditionally reads past the end on the loop-exit iteration).
	// Mirrors C's && / || semantics, which the C backend inherits for free.
	if (node.op === "&&" || node.op === "||") {
		emit_logical_value(node, status);
		return;
	}

	// ---- Int direct-source selection + destination hint (tranche F) ----
	//
	// Operands already living in promoted x-registers are used IN PLACE as
	// instruction sources (the int analog of tranche B), and the ROOT op
	// emits straight into the assignment/declaration target's register
	// when int_dest_hint set one (callee-saved x23-x28 only — a call in
	// the RHS would clobber caller-saved ext-pool registers x10-x15
	// before this root reads its sources). Comparisons (cset), `%` (msub
	// needs a fourth register) and short-circuits keep the x0 path.
	if (!is_float && !is_comparison(node.op) && node.op !== "%") {
		const hint = root.hint && /^x(1[2-5]|2[3-8])$/.test(root.hint) ? root.hint : undefined;
		root.used = true;
		const int_source = (side: BaseNode | undefined): string | null => {
			if (!side || side.node_type !== "value") return null;
			const name = (side as ValueNode).value;
			if (typeof name !== "string" || status.function_param_regs?.has(name)) return null;
			// Index-constant unrolling (ASM_PLAN_2 tranche E): an induction
			// read must fold to the copy's compile-time constant via
			// build_operand — the promoted register still holds the PRE-LOOP
			// init during emission, so an in-place read would return a stale
			// value (the mandelbrot corruption receipt, first bad commit
			// 44e05e79).
			if (status.induction_const?.has(name)) return null;
			const reg = status.register_allocations?.get(name);
			return reg && reg.startsWith("x") ? reg : null;
		};
		const unsigned = divide_is_unsigned(node, status);
		const mnemonic = map_op(node.op, unsigned);
		// `/` on int32/uint32 divides in w registers (w32_divide_type).
		const w32 = w32_divide_type(node);
		const emit_op = (dest: string, a: string, b: string): void => {
			if (w32) {
				emit_asm(status, `${mnemonic} ${w_view(dest)}, ${w_view(a)}, ${w_view(b)}\n`);
				if (w32 === "int32") emit_asm(status, `sxtw ${dest}, ${w_view(dest)}\n`);
			} else {
				emit_asm(status, `${mnemonic} ${dest}, ${a}, ${b}\n`);
			}
		};
		const ls = int_source(node.left_value);
		const rs = int_source(node.right_value);
		if (ls && rs) {
			const dest = hint ?? "x0";
			// A `const` divisor held in a register still divides by its
			// known value.
			const known = node.op === "/" ? literal_divisor(node) : undefined;
			if (
				known !== undefined &&
				(emit_power_of_two_divide(false, dest, ls, "x0", known, unsigned, status) ||
					emit_constant_divide(dest, ls, "x0", known, unsigned, status))
			) {
				return;
			}
			emit_op(dest, ls, rs);
			return;
		}
		if (ls) {
			const divisor = node.op === "/" ? literal_divisor(node) : undefined;
			if (
				divisor !== undefined &&
				(emit_power_of_two_divide(false, hint ?? "x0", ls, "x0", divisor, unsigned, status) ||
					emit_constant_divide(hint ?? "x0", ls, "x0", divisor, unsigned, status))
			) {
				return;
			}
			build_operand(node.right_value, "x0", status);
			ensure_newline(status);
			emit_op(hint ?? "x0", ls, "x0");
			return;
		}
		if (rs) {
			build_operand(node.left_value, "x0", status);
			ensure_newline(status);
			const known = node.op === "/" ? literal_divisor(node) : undefined;
			if (
				known !== undefined &&
				(emit_power_of_two_divide(false, hint ?? "x0", "x0", "x1", known, unsigned, status) ||
					emit_constant_divide(hint ?? "x0", "x0", "x1", known, unsigned, status))
			) {
				return;
			}
			emit_op(hint ?? "x0", "x0", rs);
			return;
		}
		const hint_divisor = hint && node.op === "/" ? literal_divisor(node) : undefined;
		if (hint && hint_divisor !== undefined) {
			build_operand(node.left_value, "x1", status);
			ensure_newline(status);
			if (emit_power_of_two_divide(false, hint, "x1", "x2", hint_divisor, unsigned, status)) {
				return;
			}
			if (emit_constant_divide(hint, "x1", "x2", hint_divisor, unsigned, status)) return;
			build_operand(node.right_value, "x2", status);
			ensure_newline(status);
			emit_op(hint, "x1", "x2");
			return;
		}
		if (hint) {
			// Both operands need materializing — build into the x1/x2
			// scratch pair (same spill-order discipline as the generic
			// path below) and emit straight into the target register.
			const left_simple = is_simple(node.left_value);
			const need_spill = !left_simple && !is_simple(node.right_value);
			if (!left_simple) {
				build_operand(node.left_value, "x1", status);
				ensure_newline(status);
				if (need_spill) {
					emit_asm(status, `str x1, [sp, #-16]!\n`);
					build_operand(node.right_value, "x1", status);
					ensure_newline(status);
					emit_asm(status, `mov x2, x1\n`);
					emit_asm(status, `ldr x1, [sp], #16\n`);
				} else {
					build_operand(node.right_value, "x2", status);
					ensure_newline(status);
				}
			} else {
				build_operand(node.right_value, "x2", status);
				ensure_newline(status);
				build_operand(node.left_value, "x1", status);
				ensure_newline(status);
			}
			emit_op(hint, "x1", "x2");
			return;
		}
	}

	// A literal divisor (`n / 10`, `n % 10`): a high multiply by its
	// reciprocal (utils/constant_divide.ts), the quotient into x0 (or x3,
	// which `%`'s msub reads, with the divisor reloaded into x2).
	const generic_divisor = !is_comparison(node.op) ? literal_divisor(node) : undefined;
	let operands_built = false;
	if (generic_divisor !== undefined) {
		build_operand(node.left_value, "x1", status);
		ensure_newline(status);
		const divide_unsigned = divide_is_unsigned(node, status);
		const remainder = node.op === "%";
		if (
			emit_power_of_two_divide(
				remainder,
				"x0",
				"x1",
				"x2",
				generic_divisor,
				divide_unsigned,
				status,
			)
		) {
			return;
		}
		const quotient = node.op === "%" ? "x3" : "x0";
		if (emit_constant_divide(quotient, "x1", "x2", generic_divisor, divide_unsigned, status)) {
			if (node.op === "%") {
				build_operand(node.right_value, "x2", status);
				ensure_newline(status);
				emit_asm(status, `msub x0, x3, x2, x1\n`);
			}
			return;
		}
		build_operand(node.right_value, "x2", status);
		ensure_newline(status);
		operands_built = true;
	}

	// Spill-order elimination (ASM_PLAN_2 tranche B): complex-left builds
	// FIRST (nothing live to destroy); spill only when both sides are
	// complex (the right's eval would clobber x1).
	const left_simple_op = is_simple(node.left_value);
	const need_spill = !left_simple_op && !is_simple(node.right_value);

	if (operands_built) {
		// Both are in x1/x2 already.
	} else if (!left_simple_op) {
		build_operand(node.left_value, "x1", status);
		if (need_spill) {
			ensure_newline(status);
			emit_asm(status, `str x1, [sp, #-16]!\n`);
			build_operand(node.right_value, "x1", status);
			ensure_newline(status);
			emit_asm(status, `mov x2, x1\n`);
			emit_asm(status, `ldr x1, [sp], #16\n`);
		} else {
			build_operand(node.right_value, "x2", status);
			ensure_newline(status);
		}
	} else {
		build_operand(node.right_value, "x2", status);
		ensure_newline(status);
		build_operand(node.left_value, "x1", status);
		ensure_newline(status);
	}

	const unsigned = int_op_is_unsigned(node);

	if (is_comparison(node.op)) {
		emit_asm(status, `cmp x1, x2\n`);
		emit_asm(status, `cset x0, ${map_cmp(node.op, unsigned)}\n`);
	} else {
		const op = map_op(node.op, unsigned);
		const w32 = w32_divide_type(node);
		if (op === "mod") {
			const div_op = unsigned ? "udiv" : "sdiv";
			if (w32) {
				emit_asm(status, `${div_op} w3, w1, w2\n`);
				emit_asm(status, `msub w0, w3, w2, w1\n`);
				if (w32 === "int32") emit_asm(status, `sxtw x0, w0\n`);
			} else {
				emit_asm(status, `${div_op} x3, x1, x2\n`);
				emit_asm(status, `msub x0, x3, x2, x1\n`);
			}
		} else if (w32) {
			emit_asm(status, `${op} w0, w1, w2\n`);
			if (w32 === "int32") emit_asm(status, `sxtw x0, w0\n`);
		} else {
			emit_asm(status, `${op} x0, x1, x2\n`);
		}
	}
}

// Whether an operand node produces a fresh heap string that is safe to free
// once consumed (nested concat/repeat, interpolation, or a *_to_string call).
// Variables, literals, and arbitrary function calls are NOT freed here because
// they may be static or owned elsewhere.
export function is_owned_heap_temp(node: BaseNode, status?: BuildStatus): boolean {
	if (lazy_scope_value(node) && (node as IfElseNode).return_type?.name === "string") return true;
	// Method calls land in an `access` node wrapping an `access_func` (e.g.
	// `Ansi.green(...)`). Unwrap and check the mangled `StructName_func` label,
	// and pull the result type off the access_func since the wrapping access
	// node doesn't always carry it.
	let target_value: string | undefined;
	let target_type_name: string | undefined;
	let check_node = node;
	// A parenthesized operand `("a" + "b") + "c"` wraps the inner expression
	// in a grouped node — the classification below keys on node_type, so a
	// grouped owned temp escaped the spill-and-free and leaked (the C
	// backend's is_owned_heap_temp has the same gap). Unwrap first.
	while (check_node.node_type === "grouped") {
		check_node = (check_node as unknown as { value: BaseNode }).value;
	}
	let check_type_name = (check_node as { type?: { name?: string } }).type?.name;
	if (check_node.node_type === "access") {
		const access_node = check_node as unknown as {
			access?: { node_type?: string; type?: { name?: string } };
			target?: { value?: string; type?: { name?: string } };
		};
		if (access_node.access?.node_type !== "access_func") return false;
		target_value = access_node.target?.value;
		target_type_name = access_node.target?.type?.name;
		if (!target_type_name && (node as any).target) {
			try {
				target_type_name = type_from_value_node((node as any).target)?.name;
			} catch {
				target_type_name = undefined;
			}
		}
		check_node = access_node.access as unknown as BaseNode;
		check_type_name = access_node.access?.type?.name;
	}
	// A borrow-position `to_string()` (STRING_PLAN tranche 3) passes the
	// receiver's pair through — it is a borrow of the caller's string, not an
	// owned temp, so the operator must not free it after consuming it.
	if ((check_node as unknown as { borrow_to_string?: boolean }).borrow_to_string) return false;
	if (check_type_name !== "string") return false;
	if (check_node.node_type === "op") return true;
	if (check_node.node_type === "func_call" || check_node.node_type === "access_func") {
		// A func-VALUE indirect call — `f()` on a func-typed param/local
		// (is_func_param) or `s.render()` on a func-typed struct field
		// (is_func_field_call). The callee's return classification is
		// unknowable at the call site, so closures normalize their string
		// returns to heap (build_return_node) and named-function thunks dup
		// borrow returns (materialize_func_value_a64); every such string
		// result is therefore owned and the operator must free it once it has
		// consumed it. (The C backend has the same rule via its blanket
		// string-call free.)
		if (
			!(check_node as unknown as { type?: { is_view?: boolean } }).type?.is_view &&
			((check_node as unknown as { is_func_param?: boolean }).is_func_param ||
				(check_node as unknown as { is_func_field_call?: boolean }).is_func_field_call)
		) {
			return true;
		}
		const raw_name = (check_node as unknown as { name: string }).name;
		const mangled = (check_node as unknown as { mangled_name?: string }).mangled_name || raw_name;
		const dbg =
			process.env.NOMEN_DBG_TEMP && typeof mangled === "string" && mangled.indexOf("replace") >= 0;
		const dbg_heap_set = status?.heap_returning_functions;
		const dbg_resolved = (
			check_node as unknown as {
				resolved_function?: { label_name?: string; name: string; returns_string_borrow?: boolean };
			}
		).resolved_function;
		if (dbg) {
			console.error(
				`DBG temp: mangled=${mangled} target=${target_value} heap=${dbg_heap_set?.has(mangled)} ownedret=${!!(check_node as unknown as { owned_return?: boolean }).owned_return} resborrow=${dbg_resolved?.returns_string_borrow}`,
			);
		}
		if (mangled.startsWith("_string_interpolate_")) return true;
		if (mangled.endsWith("_to_string") && mangled !== "string_to_string") return true;
		// A bare `.to_string()` on a non-string target (e.g. `n.to_string()`,
		// emitted as `int_to_string`) returns a fresh owned heap string. The
		// AST method name is just `to_string` with no type prefix, so match it
		// via the target's type rather than the mangled label.
		if (raw_name === "to_string" && target_type_name && target_type_name !== "string") return true;
		// `.to_string()` on a `view string` receiver (named or an inline
		// `.slice(...)` chain) MATERIALIZES a fresh owned heap copy — safe to
		// free once consumed. (`to_string` on an owned string is the
		// `string_to_string` identity, a borrow — excluded by is_view_value.)
		if (
			raw_name === "to_string" &&
			status &&
			node.node_type === "access" &&
			is_view_value((node as AccessNode).target, status)
		) {
			return true;
		}
		const heap_set = status?.heap_returning_functions;
		if (heap_set?.has(mangled)) return true;
		// Non-overloaded struct methods don't carry a precomputed mangled_name on
		// the AST; the build phase emits them as `StructName_func`. Try that.
		if (heap_set && target_value && heap_set.has(`${target_value}_${raw_name}`)) return true;
		// A nested function's emission label is `<parent>_<name>` (e.g.
		// `main_render`), which no AST name above carries — consult the
		// resolved callee's own label (the same set is keyed by
		// emission_label). Without this, an owned call result consumed by a
		// string operator escaped the spill-and-free (a per-call leak).
		const resolved = (
			check_node as unknown as {
				resolved_function?: { label_name?: string; name: string; returns_string_borrow?: boolean };
			}
		).resolved_function;
		if (resolved) {
			if (heap_set?.has(emission_label(resolved))) return true;
			if (resolved.returns_string_borrow === false) return true;
		}
		// A `mov out string` call transfers ownership by signature — the
		// checker stamps owned_return regardless of the name patterns above
		// (this includes `string.to_string`, whose result is an OWNED copy
		// since the signature flipped, even though the mangled label is still
		// excluded by the identity carve-out).
		if ((check_node as unknown as { owned_return?: boolean }).owned_return) return true;
		return false;
	}
	return false;
}

function is_null_literal(node: BaseNode): boolean {
	return node.node_type === "value" && (node as ValueNode).value === "null";
}

/**
 * Load a nullable-struct lvalue's companion `_has` flag into `target_reg`.
 * Handles:
 *   - a bare LOCAL variable (flag at `has_flag_name(name)` stack offset)
 *   - a bare PARAMETER variable (the param's pointer is in a callee-saved
 *     register; the flag is at `[reg + struct_size]`, immediately after the
 *     inline struct value)
 *   - a field access `obj.field` (flag at the field's has-offset within obj)
 *   - a function call result (the call materialised the result into a temp
 *     with both the struct value and the flag; load the flag from
 *     `[temp + struct_size]`)
 */
export function load_nullable_has(node: BaseNode, target_reg: string, status: BuildStatus) {
	if (node.node_type === "value") {
		const name = (node as ValueNode).value;
		// A nullable struct PARAMETER: the param's pointer lives in a
		// callee-saved register (callee_map / function_param_regs). The flag
		// lives at `[ptr + struct_size]` in the caller's combined storage.
		const param_reg = status.function_param_regs?.get(name);
		if (param_reg) {
			const t = (node as ValueNode).type;
			if (t?.name) {
				const struct_size = get_struct_size(t.name, status);
				ensure_newline(status);
				if (target_reg !== param_reg) {
					emit_asm(status, `mov ${target_reg}, ${param_reg}\n`);
				}
				emit_asm(status, `ldr ${target_reg}, [${target_reg}, #${struct_size}]\n`);
				return;
			}
		}
		emit_var_load(status, target_reg, has_flag_name(name), 8);
		return;
	}
	if (node.node_type === "access" && (node as any).access.node_type === "access_field") {
		const access = node as any;
		const target_type = type_from_value_node(access.target);
		const field_name = access.access.name;
		const target_trait = trait_of_target(target_type, status);
		if (target_trait) {
			// A trait-declared field: its address comes from the conformer's
			// vtable; the flag sits at a fixed distance past the value.
			emit_address_of(node, status);
			ensure_newline(status);
			if (target_reg !== "x0") emit_asm(status, `mov ${target_reg}, x0\n`);
			const flag_off = trait_field_flag_distance(status, target_trait, field_name);
			const scalar_field = is_nullable_scalar_type(access.access.type, status);
			const wreg = target_reg.replace("x", "w");
			const load_op = scalar_field ? `ldrb ${wreg}` : `ldr ${target_reg}`;
			emit_asm(status, `${load_op}, [${target_reg}, #${flag_off}]\n`);
			return;
		}
		if (target_type?.name) {
			const has_off = get_field_has_offset(target_type.name, field_name, status);
			// Resolve the target object's base address into x0 (NOT its value —
			// ref params must not be dereferenced here), then load the flag.
			get_source_address(access.target, status);
			ensure_newline(status);
			if (target_reg !== "x0") {
				emit_asm(status, `mov ${target_reg}, x0\n`);
			}
			// A nullable SCALAR field's flag is a single byte (matching C's
			// `unsigned char <f>_has;` member); a nullable struct field's is
			// an 8-byte word.
			const scalar_field = is_nullable_scalar_type(access.access.type, status);
			const wreg = target_reg.replace("x", "w");
			const load_op = scalar_field ? `ldrb ${wreg}` : `ldr ${target_reg}`;
			if (has_off === 0) {
				emit_asm(status, `${load_op}, [${target_reg}]\n`);
			} else {
				emit_asm(status, `${load_op}, [${target_reg}, #${has_off}]\n`);
			}
			return;
		}
	}
	// Function call result — a free call or a method call (`access` wrapping
	// an `access_func`): the call was materialised into a temp with the
	// flag after the value (a nullable SCALAR return rides the x8 sret
	// buffer's flag word at +8; a nullable struct's flag sits at
	// `[temp + struct_size]`). Resolve the temp's address and load.
	if (
		node.node_type === "func_call" ||
		(node.node_type === "access" && (node as any).access.node_type === "access_func")
	) {
		const t = type_from_value_node(node);
		if (t?.name) {
			const flag_offset = is_nullable_scalar_type(t, status)
				? 8
				: (get_enum_sret_size(t.name, status) ?? get_struct_size(t.name, status));
			// Build the call expression: it leaves x0 = address of the temp
			// (struct value start). Load the flag from there.
			build_operand(node, target_reg, status);
			ensure_newline(status);
			emit_asm(status, `ldr ${target_reg}, [${target_reg}, #${flag_offset}]\n`);
			return;
		}
	}
	// Fallback: build the value (shouldn't happen for valid nullable lvalues).
	build_operand(node, target_reg, status);
}

/**
 * Whether `l == r` compares a nullable integer-like SCALAR (an lvalue: a
 * variable or a field read — a call result keeps its own lowering) against
 * another one or a plain value. A `null` literal side is the null test.
 */
function nullable_scalar_compare(node: OperationNode, status: BuildStatus): boolean {
	const l = node.left_value;
	const r = node.right_value;
	if (is_null_literal(l) || is_null_literal(r)) return false;
	const is_lvalue = (n: BaseNode) =>
		n.node_type === "value" ||
		(n.node_type === "access" && (n as AccessNode).access?.node_type === "access_field");
	const nullable = (n: BaseNode) => {
		const t = chain_value_type(n) ?? type_from_value_node(n);
		return (
			!!t?.is_nullable &&
			t.name !== "string" &&
			!t.name.startsWith("float") &&
			is_nullable_scalar_type(t, status)
		);
	};
	const ln = nullable(l);
	const rn = nullable(r);
	if (!ln && !rn) return false;
	const handled = (n: BaseNode) => is_lvalue(n) || nullable_scalar_temp_side(n, status);
	return (!ln || handled(l)) && (!rn || handled(r));
}

/** A nullable scalar operand that builds to the ADDRESS of a temp (value
 *  @0, flag @+8): a call returning one, or a chain (`a?.n`, `a?.b.n`). */
function nullable_scalar_temp_side(n: BaseNode, status: BuildStatus): boolean {
	const t = chain_value_type(n) ?? type_from_value_node(n);
	if (!t?.is_nullable || !is_nullable_scalar_type(t, status) || t.name.startsWith("float")) {
		return false;
	}
	return is_call_expression(n) || has_null_chain(n);
}

/** Load a scalar of `type_name` from `[addr]` into `dst` at its natural
 *  width (sign-extending signed ints). */
function sized_scalar_load(type_name: string, dst: string, addr: string): string {
	const size = aarch64_size(type_name);
	const signed = /^int\d*$/.test(type_name);
	const w = dst.replace(/^x/, "w");
	if (size === 1) return signed ? `ldrsb ${dst}, [${addr}]` : `ldrb ${w}, [${addr}]`;
	if (size === 2) return signed ? `ldrsh ${dst}, [${addr}]` : `ldrh ${w}, [${addr}]`;
	if (size === 4) return signed ? `ldrsw ${dst}, [${addr}]` : `ldr ${w}, [${addr}]`;
	return `ldr ${dst}, [${addr}]`;
}

/**
 * A `!!` fallback that hands a hoisted heap array to its owner (`!! [0]`,
 * the literal wrapped in a generic payload's ctor): clear the temp's slot
 * on this arm only, and null-guard its scope-exit free, so the ok path
 * (where the fallback never ran) still reclaims the buffer. The ctor may be
 * built inline, which skips the call-site move marking.
 */
function clear_fallback_moved_arrays(fallback: BaseNode, status: BuildStatus): void {
	if (fallback.node_type !== "func_call") return;
	const call = fallback as FunctionCallNode;
	for (const idx of call.move_param_indices ?? []) {
		const arg = call.params[idx];
		if (arg?.node_type !== "value") continue;
		const name = (arg as ValueNode).value;
		if (!status.heap_array_vars?.has(name)) continue;
		emit_var_store(status, "xzr", name, 8);
		if (!status.nullable_heap_array_vars) status.nullable_heap_array_vars = new Set();
		status.nullable_heap_array_vars.add(name);
	}
}

/**
 * A payload-free enum is a single tag word: a Result's ok payload of that
 * type loads by value (like a scalar), not by address.
 */
function is_plain_enum(name: string, status: BuildStatus): boolean {
	return status.enums.some((e) => e.name === name && !e.has_associated_data);
}

/** A value-position `if` / `match` / `switch` (not a statement). */
function is_value_flow(node: BaseNode): boolean {
	if (node.node_type !== "if" && node.node_type !== "match" && node.node_type !== "switch") {
		return false;
	}
	const n = node as { in_statement_position?: boolean; is_statement?: boolean };
	return !n.in_statement_position && !n.is_statement;
}

let cond_join_counter = 0;

/**
 * Build a value-position `if`/`match`/`switch` used as a condition (`while if
 * c -> ok(s.substring(i, j)) else -> false`) into x0 through a join slot:
 * an arm's scope cleanup (freeing that substring) runs after its value is
 * computed and would clobber a value left in x0.
 */
function build_value_flow_in_x0(node: BaseNode, status: BuildStatus): void {
	join_value_flow(node, 8, undefined, false, status);
}

/** Build a value-position branch through a join slot of `size` bytes, leaving
 *  the value in x0 (a struct's address, a string's x0/x1 pair). */
function join_value_flow(
	node: BaseNode,
	size: number,
	struct_size: number | undefined,
	owned_string: boolean,
	status: BuildStatus,
): void {
	const temp = `_cond_join_${cond_join_counter++}`;
	status.stack_offsets!.set(temp, allocate_stack_space(status, size, struct_size ? 16 : 8));
	const old_return_assign = status.return_assign;
	const old_size = status.return_assign_size;
	const old_struct_size = status.return_assign_struct_size;
	const old_flag = status.return_assign_flag_offset;
	const old_tuple = status.tuple_join_owned;
	const old_owned = status.join_needs_owned_string;
	status.return_assign = temp;
	status.return_assign_size = size;
	status.return_assign_struct_size = struct_size;
	status.return_assign_flag_offset = undefined;
	status.tuple_join_owned = undefined;
	status.join_needs_owned_string = owned_string;
	build_if_else_or_flow(node, status);
	status.return_assign = old_return_assign;
	status.return_assign_size = old_size;
	status.return_assign_struct_size = old_struct_size;
	status.return_assign_flag_offset = old_flag;
	status.tuple_join_owned = old_tuple;
	status.join_needs_owned_string = old_owned;
	ensure_newline(status);
	if (struct_size) emit_var_address(status, "x0", temp);
	else emit_var_load(status, "x0", temp, size);
}

/** The flow itself: build_node routes a lazy scope back here. */
function build_if_else_or_flow(node: BaseNode, status: BuildStatus): void {
	if (node.node_type === "if") build_if_else_node(node as IfElseNode, status);
	else build_node(node, status);
}

/** A value in a scope of its own (check/utils/scope_lazy_value.ts): its
 *  temporaries are freed in the arm, after the value reaches the join slot. */
export function build_lazy_scope(node: IfElseNode, status: BuildStatus): void {
	const type = node.return_type;
	// A nullable call's value is the address of its (value, flag) temp.
	const plain = !type.is_array && !type.is_ref && !type.is_pointer && !type.is_nullable;
	if (type.name === "string" && !type.is_array) {
		join_value_flow(node, 16, undefined, !type.is_view, status);
		return;
	}
	const is_struct =
		plain &&
		structs_named(status.structs, type.name).some(
			(s) => !s.is_simple_type && !s.is_class && !s.is_generic,
		);
	const struct_size = is_struct
		? get_struct_size(type.name, status)
		: plain
			? get_enum_sret_size(type.name, status)
			: undefined;
	join_value_flow(node, struct_size ?? 8, struct_size, false, status);
}

/**
 * x0 holds a tuple's address: when `copies` names fields, copy the tuple
 * into a slot of its own with those string fields duplicated, and leave the
 * slot's address in x0 (the source — a variable, a Result's payload — keeps
 * its own strings).
 */
function emit_tuple_join_copy(status: BuildStatus, struct_name: string, copies: string[]) {
	if (!copies.length) return;
	const size = get_struct_size(struct_name, status);
	const slot = allocate_stack_space(status, size, 16);
	const slot_address = (reg: string) => {
		emit_asm(status, `mov ${reg}, #${slot}\n`);
		emit_asm(status, `add ${reg}, x29, ${reg}\n`);
	};
	slot_address("x10");
	for (let off = 0; off < size; off += 8) {
		emit_asm(status, `ldr x9, [x0, #${off}]\n`);
		emit_asm(status, `str x9, [x10, #${off}]\n`);
	}
	for (const f of copies) {
		const off = get_field_offset(struct_name, f, status);
		slot_address("x10");
		emit_asm(status, `ldp x0, x1, [x10, #${off}]\n`);
		emit_strdup(status);
		ensure_newline(status);
		slot_address("x10");
		emit_asm(status, `stp x0, x1, [x10, #${off}]\n`);
	}
	slot_address("x0");
}
