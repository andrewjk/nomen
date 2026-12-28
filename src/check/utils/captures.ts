import add_error from "../../add_error.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import { is_string_borrow } from "./borrow.ts";
import { record_move } from "./moved_variables.ts";
import { finisher_list, must_end_element, must_end_struct } from "./must_end.ts";
import { is_class_type, is_owning_struct_type_requiring_move } from "./ownership.ts";
import { struct_has_view_fields } from "./view_fields.ts";

/**
 * A func-typed variable's StackValue does NOT always carry type `func`: an
 * `out`-returning signature stores the RETURN type instead (`var func (out int)
 * f` stores `int`) and the signature lives on `func_params`/`func_return_type`
 * (mirrors the call resolver in check_function_call_node).
 */
function is_func_value(value: StackValue): boolean {
	return (
		value.type.name === "func" ||
		value.func_params !== undefined ||
		value.func_return_type !== undefined
	);
}

/** The StackValue's type normalized to `func` for a func-typed capture (so the
 *  backends emit a closure-descriptor env field, not the return type). */
function capture_type(value: StackValue): Type {
	return is_func_value(value) ? new Type("func") : value.type;
}

/**
 * Whether a func-typed initializer/RHS holds a capturing (heap) closure: a
 * lambda node with captures, or a value reference to a func-typed local that
 * itself owns one. Such values are MOVE-ONLY (CLOSURE.md Phase 2c).
 */
export function value_owns_closure(node: BaseNode | undefined, status: CheckStatus): boolean {
	if (!node) return false;
	if (node.node_type === "func") return !!(node as FunctionNode).captures?.length;
	if (node.node_type === "value") {
		const sv = status.values.findLast((v) => v.name === (node as { value?: string }).value);
		return !!sv?.owns_closure;
	}
	return false;
}

/**
 * Whether a func-typed initializer/RHS is another binding's closure, held
 * without owning it (`var g = f` for a func parameter `f`): the holder must
 * not free it. A function's own name is not a binding.
 */
export function borrows_closure(node: BaseNode | undefined, status: CheckStatus): boolean {
	if (!node || node.node_type !== "value") return false;
	const sv = status.values.findLast((v) => v.name === (node as { value?: string }).value);
	return !!sv && is_func_value(sv) && !sv.owns_closure;
}

/**
 * If `node` is a bare reference to a func-typed local that owns a capturing
 * closure, mark it moved (transferring the descriptor to the new owner). The
 * capture donor-local machinery already handles the capture case.
 */
export function move_closure_source(node: BaseNode | undefined, status: CheckStatus): void {
	if (!node || node.node_type !== "value") return;
	const name = (node as { value?: string }).value;
	if (!name) return;
	const sv = status.values.findLast((v) => v.name === name);
	if (!sv?.owns_closure) return;
	record_move(name, status);
	// Stamp the node so the backends route it through the existing mv
	// machinery (splice/mark-moved) rather than copying the descriptor.
	(node as { is_moved?: boolean }).is_moved = true;
}

/**
 * Closure capture analysis (CLOSURE.md Phase 2). Called from
 * `type_from_value` — the value-resolution funnel — so EVERY reference form is
 * covered (plain reads, method receivers like `n.to_string()`, assignment
 * targets), not just check_value_node's read path.
 *
 * Supported:
 *   - SCALAR and non-mv value-struct COPY-captures (Phase 2a/2c): the env
 *     holds an independent snapshot (scalars by value, structs by malloc'd
 *     byte copy).
 *   - OWNED string captures (Phase 2b, strdup'd into the env with a per-lambda
 *     env destructor).
 *   - OWNING value structs, classes and func values (Phase 2c part 2): captured
 *     by MOVE — the donating local is invalidated (use-after-mv) and the env
 *     destructor reclaims the transferred value.
 *
 * Everything else is rejected with a specific reason: borrowed parameters
 * (`ref`/`var`), arrays/views/pointers, traits (owned at runtime, dispatched
 * destruction is a follow-up), borrowed/aliased class references, and any
 * mv-capture of a parameter (callee-owned; the caller's cleanup still runs).
 */
export function capture_rejection(value: StackValue, status: CheckStatus): string | undefined {
	const type = value.type;
	if (value.lock_depth !== undefined) {
		return "it borrows the value a 'with' block holds, and the closure could run after the lock is released";
	}
	if (type.is_ref) return "a `ref`/`var` parameter is a borrow — capturing borrows comes later";
	if (type.is_view) return "views are borrowed slices";
	if (struct_has_view_fields(type.name, status)) {
		return `a '${type.name}' has 'view' fields, which are borrowed slices`;
	}
	if (type.is_array) return "arrays are heap-backed";
	if (type.is_pointer) return "raw pointers are not capturable";
	if (type.name === "null" || type.name === "void" || type.name === "?") {
		return `a ${type.name} value is not capturable`;
	}
	// A value that must be finished (utils/must_end.ts) would be dropped with
	// the closure, unfinished.
	const must_end = must_end_struct(type, status);
	const element = must_end_element(type, status);
	if (element) {
		return `each ${element.name} in it must be finished with ${finisher_list(element)}, and a closure would drop them unfinished`;
	}
	if (must_end) {
		return `a ${must_end.name} must be finished with ${finisher_list(must_end)}, and a closure would drop it unfinished`;
	}
	if (is_func_value(value)) {
		// A func-valued local is mv-captured (descriptor ownership). Its
		// StackValue type may be the RETURN type for an `out` signature, so it
		// must be classified before the class/trait checks below.
		if (value.is_param) return "capturing a function parameter by mv comes later";
		return undefined;
	}
	if (status.traits.find((t) => t.name === type.name)) {
		// A trait handle is an owned heap pointer (a boxed (vtable, instance)
		// — STRUCT_PLAN_3 B4) and can be mv-captured; its env destructor
		// dispatches through the trait's `<Trait>_destroy` shim. B4 retired
		// the inline value-struct representation, so every trait local has
		// the same pointer shape here.
		if (value.is_param && !value.is_moved) {
			return "capturing a borrowed trait parameter comes later";
		}
		return undefined;
	}
	if (is_class_type(type.name, status)) {
		// A class value is a heap pointer: moving it transfers ownership. A
		// borrowed (field/container accessor) or aliased (`var Box b = a`)
		// reference is not the closure's to own and would double-free.
		if (value.borrow_depth !== undefined || value.borrowed_from || value.class_alias_of) {
			return "a borrowed class reference is not owned and cannot be captured";
		}
		if (value.is_param && !value.is_moved) {
			return "capturing a borrowed class parameter comes later";
		}
	}
	if (is_string_borrow(value)) {
		return `it is borrowed from '${value.borrowed_from}' --> capture a copy ('const s = ${value.name}.copy()')`;
	}
	if (is_owning_struct_type_requiring_move(type, status) && value.is_param && !value.is_moved) {
		return is_string(type)
			? "it is a borrowed parameter --> capture a copy ('const s = name.copy()'), or take it as 'mv'"
			: "capturing a borrowed mv-struct parameter comes later";
	}
	return undefined;
}

function is_string(type: Type): boolean {
	return type.name === "string" && !type.is_array && !type.is_view;
}

/**
 * Whether capturing `value` transfers ownership (MOVE) or snapshots it (COPY).
 * Owning value structs, classes and func values mv; strings are deep-copied;
 * scalars and non-mv value structs copy. Kept in lockstep with
 * `capture_rejection` (rejections never reach here).
 */
function capture_is_move(value: StackValue, status: CheckStatus): boolean {
	if (is_func_value(value)) return true;
	const type = value.type;
	if (is_class_type(type.name, status)) return true;
	if (status.traits.find((t) => t.name === type.name)) return true;
	// String-only mv structs copy (their string fields are non-move at
	// local scope exit — see ownership.ts), matching a plain local copy.
	return is_owning_struct_type_requiring_move(type, status);
}

/**
 * If `name` refers to an enclosing function's value while a closure lambda's
 * body is being checked, record it as a capture on that lambda (validating the
 * capture kind first). Returns true when the reference was an outer one — the
 * caller still resolves its type normally.
 */
export function maybe_record_capture(
	name: string,
	decl_value: StackValue,
	decl_index: number,
	status: CheckStatus,
	use_start?: number,
): boolean {
	if (decl_index >= status.function_value_base || decl_value.is_global) return false;
	const lambda = status.enclosing_closure as FunctionNode | undefined;
	if (!lambda) return false; // plain nested function: check_value_node errors
	// The lambdas around this one that the value also comes from outside of:
	// each needs it to build the environment of the one inside it.
	const outer = (status.outer_closures ?? []).filter((o) => decl_index < o.value_base);
	const is_move = capture_is_move(decl_value, status) || undefined;
	// A string is copied into each environment (every call of the outer lambda
	// makes the inner one its own copy). Anything else would be moved out of the
	// outer lambda's environment, which works once, and that may run again.
	const unsupported =
		capture_rejection(decl_value, status) ??
		(outer.length && is_move && !is_string(decl_value.type)
			? "it would be moved out of the lambda around this one, which may run more than once --> pass it to the inner lambda as a parameter"
			: undefined);
	if (unsupported) {
		// Report once per (lambda, name) — type_from_value may run repeatedly
		// for the same reference.
		if (!status.reported_capture_errors) status.reported_capture_errors = new Set();
		const key = `${lambda.name ?? "<lambda>"}:${name}`;
		if (!status.reported_capture_errors.has(key)) {
			status.reported_capture_errors.add(key);
			add_error(
				status,
				"cannot_capture_closure",
				`Cannot capture '${name}' in a closure: ${unsupported}`,
				// At the reference in the lambda; a parameter has no
				// declaration position of its own.
				use_start ?? lambda.start ?? decl_value.start ?? 0,
			);
		}
		return true;
	}
	for (const closure of [...outer.map((o) => o.closure), lambda]) {
		closure.captures ??= [];
		if (closure.captures.some((c) => c.name === name)) continue;
		const from_outer = closure !== (outer[0]?.closure ?? lambda);
		closure.captures.push({
			name,
			type: capture_type(decl_value),
			is_move,
			// A struct PARAMETER is passed by address (`struct T *` in C), so
			// the C value-site copy must dereference it; a struct local is an
			// lvalue already, and so is the copy an outer lambda holds.
			by_address: (!from_outer && decl_value.is_param) || undefined,
		});
	}
	return true;
}
